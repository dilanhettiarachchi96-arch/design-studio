#!/usr/bin/env node
/**
 * Share-image worker CLI.
 *
 *   node src/index.ts --once                     one pass, then exit (cron/launchd)
 *   node src/index.ts --watch                    poll every pollSeconds
 *   node src/index.ts --once --dry-run           say what would happen, change nothing
 *   node src/index.ts --once --limit 5           backfill the five oldest
 *   node src/index.ts --once --since 2026-01-01  backfill from a date
 *   node src/index.ts --once --lang ta           only Tamil articles
 *   node src/index.ts --once --id my-article     retry one article (resets its state)
 *   node src/index.ts --status                   how many rows need work, then exit
 *
 * Adapters come from worker.config.json plus the environment:
 *   store    json (fixture file) | postgres (DATABASE_URL)
 *   storage  local (publish folder) | supabase (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + SUPABASE_BUCKET)
 * Nothing in this file reads or prints a secret beyond handing it to an adapter.
 */
import { promises as fs, existsSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonArticleStore, LocalStorage, PgArticleStore, SupabaseStorage } from './adapters.ts';
import { FakeRenderer, StudioRenderer } from './renderer.ts';
import { runPass, runOne, type PassDeps } from './worker.ts';
import { createLogger } from './log.ts';
import type { ArticleStore, StorageAdapter, WorkerConfig } from './types.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));           // design/worker/src
const WORKER_ROOT = path.resolve(HERE, '..');                         // design/worker
const STUDIO_ROOT = path.resolve(WORKER_ROOT, '..');                  // design

/* ------------------------------------------------------------------- args --- */

function parseArgs(argv: string[]): { flags: Record<string, string | boolean> } {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) flags[key] = true;
    else { flags[key] = next; i++; }
  }
  return { flags };
}

const { flags } = parseArgs(process.argv.slice(2));
const flag = (name: string) => flags[name];
const flagStr = (name: string) => (typeof flags[name] === 'string' ? (flags[name] as string) : undefined);
const flagNum = (name: string, fallback: number) => {
  const raw = flags[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`--${name} must be a number`);
  return value;
};

/* ----------------------------------------------------------------- config --- */

interface WorkerFileConfig {
  brand?: string;
  store?: { kind?: 'json' | 'postgres'; fixture?: string };
  storage?: { kind?: 'local' | 'supabase'; localDir?: string; bucket?: string; publicBaseUrl?: string };
  concurrency?: number;
  retries?: number;
  backoffMs?: number[];
  pollSeconds?: number;
  logCapMB?: number;
}

async function loadWorkerConfig(): Promise<{ config: WorkerConfig; file: WorkerFileConfig }> {
  const filePath = flagStr('config') ?? path.join(WORKER_ROOT, 'worker.config.json');
  const file = existsSync(filePath)
    ? JSON.parse(await fs.readFile(filePath, 'utf8')) as WorkerFileConfig
    : {};

  // One source of truth for the disk floor: the studio's own config.json. Falling
  // back to the worker's file keeps this runnable if the studio moved.
  let floor = 2.5;
  try {
    const studioConfig = JSON.parse(await fs.readFile(path.join(STUDIO_ROOT, 'config.json'), 'utf8'));
    if (typeof studioConfig?.disk?.hardFloorGB === 'number') floor = studioConfig.disk.hardFloorGB;
  } catch { /* keep the fallback */ }

  const brand = flagStr('brand') ?? process.env.STUDIO_BRAND ?? file.brand ?? 'serendib-journal';
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(brand)) throw new Error(`brand id "${brand}" looks invalid`);

  const config: WorkerConfig = {
    brand,
    storeId: brand,
    outputRoot: path.join(WORKER_ROOT, 'out'),
    concurrency: flagNum('concurrency', file.concurrency ?? 1),
    retries: flagNum('retries', file.retries ?? 3),
    backoffMs: file.backoffMs ?? [2000, 8000, 20000],
    pollSeconds: flagNum('poll', file.pollSeconds ?? 30),
    diskFloorGB: flagNum('floor', floor),
    logCapMB: file.logCapMB ?? 5,
    workDir: path.join(WORKER_ROOT, 'work'),
  };
  if (config.concurrency > 2) {
    throw new Error('concurrency above 2 is not supported on this machine (8 GB RAM)');
  }
  return { config, file };
}

/* --------------------------------------------------------------- adapters --- */

/** Config-file paths anchor to the worker root; CLI flags anchor to the cwd. */
function resolveFrom(base: string, value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(base, value);
}

function makeStore(kind: 'json' | 'postgres', file: WorkerFileConfig, fixture?: string): ArticleStore {
  if (kind === 'json') {
    const target = fixture
      ? resolveFrom(process.cwd(), fixture)
      : resolveFrom(WORKER_ROOT, file.store?.fixture ?? 'work/articles.json');
    return new JsonArticleStore(target);
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('store=postgres needs DATABASE_URL in the environment (never in a file)');
  }
  return new PgArticleStore({ connectionString });
}

function makeStorage(kind: 'local' | 'supabase', file: WorkerFileConfig): StorageAdapter {
  if (kind === 'local') {
    const dirFlag = flagStr('publish-dir');
    const dir = dirFlag
      ? resolveFrom(process.cwd(), dirFlag)
      : resolveFrom(WORKER_ROOT, file.storage?.localDir ?? 'publish');
    const base = process.env.STUDIO_PUBLIC_BASE_URL ?? file.storage?.publicBaseUrl ?? 'file://';
    return new LocalStorage(dir, base);
  }
  const projectUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = process.env.SUPABASE_BUCKET ?? file.storage?.bucket ?? 'media';
  if (!projectUrl || !serviceKey) {
    throw new Error('storage=supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment');
  }
  return new SupabaseStorage({ projectUrl, serviceKey, bucket });
}

function diskFreeGB(target: string): number {
  let probe = path.resolve(target);
  while (!existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const stats = statfsSync(probe);
  return (stats.bavail * stats.bsize) / 1024 ** 3;
}

/* -------------------------------------------------------------------- main --- */

async function main(): Promise<number> {
  const { config, file } = await loadWorkerConfig();
  const logger = createLogger({ dir: path.join(WORKER_ROOT, 'logs'), capMB: config.logCapMB, echo: flag('quiet') ? false : true });

  const storeKind = (flagStr('store') ?? file.store?.kind ?? 'json') as 'json' | 'postgres';
  const storageKind = (flagStr('storage') ?? file.storage?.kind ?? 'local') as 'local' | 'supabase';
  const store = makeStore(storeKind, file, flagStr('fixture'));
  const storage = makeStorage(storageKind, file);
  const useFake = !!flag('fake-renderer') || process.env.STUDIO_WORKER_FAKE === '1';
  const renderer = useFake
    ? new FakeRenderer()
    : new StudioRenderer({ studioBin: path.join(STUDIO_ROOT, 'bin/studio') });

  const deps: PassDeps = {
    store, storage, renderer, logger, config,
    diskFreeGB: () => diskFreeGB(config.workDir),
  };

  try {
    if (flag('status')) {
      const pending = await store.listPending({ limit: 1000 });
      const free = deps.diskFreeGB();
      process.stdout.write(JSON.stringify({
        store: store.name, storage: storage.name, brand: config.brand,
        pending: pending.length, freeGB: Number(free.toFixed(2)), floorGB: config.diskFloorGB,
        pauseNeeded: free < config.diskFloorGB,
      }, null, 2) + '\n');
      return 0;
    }

    const opts = {
      dryRun: !!flag('dry-run'),
      limit: flags.limit !== undefined ? flagNum('limit', 0) : undefined,
      since: flagStr('since'),
      lang: flagStr('lang') as 'si' | 'en' | 'ta' | undefined,
      force: !!flag('force'),
    };

    if (flagStr('id')) {
      await runOne(deps, flagStr('id')!);
      const pending = await store.listPending({});
      const summary = await runPass(deps, { ...opts, dryRun: !!flag('dry-run') });
      process.stdout.write(JSON.stringify({ mode: 'one', pendingAfter: pending.length, summary }, null, 2) + '\n');
      return summary.failed ? 1 : 0;
    }

    if (flag('watch')) {
      logger.info('watch.start', { pollSeconds: config.pollSeconds, brand: config.brand });
      let stopping = false;
      const stop = () => { stopping = true; logger.info('watch.stop', {}); };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      while (!stopping) {
        await runPass(deps, { ...opts, dryRun: false });
        if (stopping) break;
        await new Promise((resolve) => setTimeout(resolve, config.pollSeconds * 1000));
      }
      return 0;
    }

    const summary = await runPass(deps, opts);
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    if (summary.paused) {
      // A paused pass is not a failure: cron should not retry-storm, but the log
      // makes the reason obvious.
      logger.warn('pass.pausedExit', { reason: summary.pauseReason });
      return 0;
    }
    return summary.failed ? 1 : 0;
  } finally {
    await store.close?.().catch(() => undefined);
    logger.close();
  }
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    process.stderr.write(`✗ ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
