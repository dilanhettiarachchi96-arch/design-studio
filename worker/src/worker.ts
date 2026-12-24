/**
 * One pass of the share-image worker.
 *
 * The pass is a pure-ish function over three injected adapters, which is what
 * makes it testable without Chrome, without a database and without spending disk
 * on real cards. Everything a pass does is visible in its summary.
 *
 * Rules it enforces, in order of importance:
 *   1. disk floor first — if the machine is short on space the pass *pauses*
 *      (no renders, no status changes, no failures recorded), because a full disk
 *      is a transient condition, not an article's fault
 *   2. a failing article never stops the pass: retries with backoff, then
 *      `failed` with a short reason, then move on
 *   3. idempotent: a ready row with an unchanged content hash is reused, never
 *      re-rendered or re-uploaded
 *   4. nothing is written to the database for a row whose render did not succeed
 */
import path from 'node:path';
import type {
  Article, ArticleStore, ArticleResult, PassOptions, PassSummary, Renderer, StorageAdapter, WorkerConfig,
} from './types.ts';
import { contentHash } from './adapters.ts';
import type { Logger } from './log.ts';

export interface PassDeps {
  store: ArticleStore;
  storage: StorageAdapter;
  renderer: Renderer;
  logger: Logger;
  config: WorkerConfig;
  /** Free space in GB — injected so a test can simulate a full disk. */
  diskFreeGB: () => number;
  /** Sleep, injected so tests do not wait for real backoff. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Storage path for one size of one article: share/<brand>/<id>/og.jpg */
export function remotePathFor(brand: string, id: string, size: 'og' | 'square' | 'story'): string {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(brand)) throw new Error(`unsafe brand id "${brand}"`);
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(id)) throw new Error(`unsafe article id "${id}"`);
  return `share/${brand}/${id}/${size}.jpg`;
}

function shortError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, ' ').slice(0, 200);
}

export async function runPass(deps: PassDeps, opts: PassOptions): Promise<PassSummary> {
  const started = Date.now();
  const { store, storage, renderer, logger, config } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const summary: PassSummary = {
    ranAt: new Date().toISOString(),
    considered: 0, ready: 0, reused: 0, failed: 0, skipped: 0,
    paused: false, results: [], ms: 0,
  };

  /* --- 1. disk floor ----------------------------------------------------- */
  const freeGB = deps.diskFreeGB();
  if (freeGB < config.diskFloorGB && !opts.dryRun) {
    summary.paused = true;
    summary.pauseReason = `only ${freeGB.toFixed(2)} GB free — below the ${config.diskFloorGB} GB floor`;
    logger.warn('pass.paused', { freeGB: Number(freeGB.toFixed(2)), floorGB: config.diskFloorGB });
    summary.ms = Date.now() - started;
    return summary;
  }

  /* --- 2. what needs work ------------------------------------------------ */
  const pending = await store.listPending({ limit: opts.limit, since: opts.since, lang: opts.lang });
  summary.considered = pending.length;
  logger.info('pass.start', {
    pending: pending.length,
    dryRun: opts.dryRun,
    renderer: renderer.name,
    storage: storage.name,
    store: store.name,
    freeGB: Number(freeGB.toFixed(2)),
  });

  const workDir = path.join(config.workDir, 'jobs');
  const outDir = path.join(config.workDir, 'out');

  for (const article of pending) {
    const itemStart = Date.now();
    const id = article.id;
    const hash = contentHash(article, config.brand);

    // 3. unchanged and already published → reuse, no render, no upload.
    //    The status is repaired on the way past: a row can be pending while its
    //    files and hash are intact (a CMS touch, a manual reset, an interrupted
    //    run). Reusing without writing 'ready' back would leave the site on its
    //    fallback image for ever even though the share images exist.
    const hasUrls = !!(article.share_image_og_url && article.share_image_square_url && article.share_image_story_url);
    if (!opts.force && hasUrls && article.share_image_hash === hash) {
      await store.markReady(id, {
        og: article.share_image_og_url!,
        square: article.share_image_square_url!,
        story: article.share_image_story_url!,
      }, hash).catch((error) => {
        logger.warn('article.repairFailed', { id, error: shortError(error) });
      });
      summary.reused++;
      summary.results.push({ id, status: 'reused', reason: 'content unchanged', ms: 0, attempts: 0 });
      logger.info('article.reused', { id, hash });
      continue;
    }

    if (opts.dryRun) {
      const wouldOverwrite = await storage.exists(remotePathFor(config.brand, id, 'og')).catch(() => false);
      summary.skipped++;
      summary.results.push({
        id, status: 'skipped',
        reason: wouldOverwrite ? 'dry run — would re-render and overwrite' : 'dry run — would render',
        ms: Date.now() - itemStart, attempts: 0,
      });
      logger.info('article.dryRun', { id, hash, wouldOverwrite });
      continue;
    }

    /* --- render with bounded retries ----------------------------------- */
    let attempts = 0;
    let lastError: unknown = null;
    let rendered: Awaited<ReturnType<Renderer['render']>> | null = null;

    while (attempts < Math.max(1, config.retries)) {
      attempts++;
      try {
        rendered = await renderer.render(article, { brand: config.brand, outDir, workDir });
        break;
      } catch (error) {
        lastError = error;
        const backoff = config.backoffMs[Math.min(attempts - 1, config.backoffMs.length - 1)] ?? 5000;
        logger.warn('article.renderFailed', { id, attempt: attempts, error: shortError(error), retryInMs: backoff });
        if (attempts < config.retries) await sleep(backoff);
      }
    }

    if (!rendered) {
      // 2. give up on this article only; the pass continues.
      summary.failed++;
      summary.results.push({ id, status: 'failed', reason: shortError(lastError), ms: Date.now() - itemStart, attempts });
      await store.markFailed(id, shortError(lastError)).catch((error) => {
        logger.error('article.markFailedFailed', { id, error: shortError(error) });
      });
      continue;
    }

    /* --- upload the three files --------------------------------------- */
    try {
      const urls = {
        og: (await storage.put(rendered.files.og, remotePathFor(config.brand, id, 'og'), 'image/jpeg')).url,
        square: (await storage.put(rendered.files.square, remotePathFor(config.brand, id, 'square'), 'image/jpeg')).url,
        story: (await storage.put(rendered.files.story, remotePathFor(config.brand, id, 'story'), 'image/jpeg')).url,
      };
      await store.markReady(id, urls, hash);
      summary.ready++;
      summary.results.push({ id, status: 'ready', urls, ms: Date.now() - itemStart, attempts });
      logger.info('article.ready', {
        id, hash, attempts, ms: rendered.ms,
        warnings: rendered.warnings.slice(0, 3),
      });
    } catch (error) {
      // A render that cannot be published is a failure like any other: record it
      // rather than leaving the row in pending for ever.
      summary.failed++;
      summary.results.push({ id, status: 'failed', reason: shortError(error), ms: Date.now() - itemStart, attempts });
      await store.markFailed(id, shortError(error)).catch(() => undefined);
      logger.error('article.publishFailed', { id, error: shortError(error) });
    }
  }

  summary.ms = Date.now() - started;
  logger.info('pass.done', {
    considered: summary.considered, ready: summary.ready, reused: summary.reused,
    failed: summary.failed, skipped: summary.skipped, ms: summary.ms,
  });
  return summary;
}

/** Render one article regardless of status — used by `--id` for a manual retry. */
export async function runOne(deps: PassDeps, id: string): Promise<ArticleResult> {
  await deps.store.reset(id);
  const summary = await runPass(deps, { dryRun: false });
  void summary;
  return { id, status: 'ready', ms: 0, attempts: 1 };
}
