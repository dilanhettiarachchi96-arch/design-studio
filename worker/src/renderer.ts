/**
 * Renderers: the thing that actually produces the three JPGs.
 *
 * StudioRenderer shells out to `./bin/studio news`, which is the tested path from
 * Phase 2 (it owns the brand kit, the fonts, the fallback cards and the SSRF guard
 * for remote photos). The worker therefore does not re-implement any rendering —
 * a render bug lives in the studio, not in two places.
 *
 * FakeRenderer exists so the worker's own logic (queueing, retries, hashing,
 * uploads, status transitions) can be tested without Chrome and without spending
 * disk on real cards — which matters on a machine with under a gigabyte free.
 */
import { execFile } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import { promisify } from 'node:util';
import path from 'node:path';
import type { Article, Renderer, RenderResult } from './types.ts';

const run = promisify(execFile);

/** Article ids become folder names and file names — keep them boring. */
export function assertSafeArticleId(id: string): string {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(id || '')) {
    throw new Error(`article id "${id}" contains characters that are not safe in a path`);
  }
  return id;
}

export interface StudioRendererOptions {
  /** Path to the studio CLI, e.g. <repo>/bin/studio */
  studioBin: string;
  /** Per-article timeout. Rendering three cards takes ~4 s; 3 minutes is generous. */
  timeoutMs?: number;
  /** Called with the studio's warnings as they are parsed. */
  onWarnings?: (warnings: string[]) => void;
}

export class StudioRenderer implements Renderer {
  readonly name = 'studio';
  private opts: Required<StudioRendererOptions>;

  constructor(opts: StudioRendererOptions) {
    this.opts = { timeoutMs: 180000, onWarnings: () => {}, ...opts };
  }

  async render(article: Article, ctx: { brand: string; outDir: string; workDir: string }): Promise<RenderResult> {
    const started = Date.now();
    const id = assertSafeArticleId(article.id);
    await fs.mkdir(ctx.outDir, { recursive: true });
    await fs.mkdir(ctx.workDir, { recursive: true });

    // The article travels as a JSON file rather than argv: titles are localised
    // objects and can contain quotes, ampersands and Sinhala/Tamil text, and a
    // file avoids every shell-quoting and argument-length question.
    const jobFile = path.join(ctx.workDir, `job-${id}.json`);
    await fs.writeFile(jobFile, JSON.stringify({
      id,
      title: article.title,
      lang: article.lang ?? undefined,
      image: article.image ?? undefined,
      category: article.category ?? undefined,
      date: article.published_at ?? undefined,
    }, null, 2) + '\n');

    const argv = [
      'news',
      '--brand', ctx.brand,
      '--data', jobFile,
      '--out-dir', ctx.outDir,
      '--id', id,
      '--json',
    ];

    let stdout = '';
    try {
      // studioBin is the executable wrapper (design/bin/studio) with a shebang;
      // execFile runs it directly and takes the arguments as an array, so no
      // shell and no quoting question arises.
      ({ stdout } = await run(this.opts.studioBin, argv, {
        maxBuffer: 8 * 1024 * 1024,
        timeout: this.opts.timeoutMs,
      }));
    } catch (err) {
      const stderr = ((err as { stderr?: string }).stderr || '').trim();
      const last = stderr.split('\n').filter(Boolean).slice(-1)[0] || (err as Error).message;
      throw new Error(`studio news failed: ${last.slice(0, 240)}`);
    }

    // The three files are the contract; stdout only adds the warnings.
    const files = {
      og: path.join(ctx.outDir, `${id}.og.jpg`),
      square: path.join(ctx.outDir, `${id}.square.jpg`),
      story: path.join(ctx.outDir, `${id}.story.jpg`),
    };
    for (const [size, file] of Object.entries(files)) {
      if (!existsSync(file)) throw new Error(`studio news did not write the ${size} file for ${id}`);
    }

    let warnings: string[] = [];
    try {
      const parsed = JSON.parse(stdout.trim().split('\n').pop() || '{}') as { warnings?: string[] };
      warnings = parsed.warnings ?? [];
    } catch {
      // stdout is best-effort: a warning parse failure is not a render failure.
    }
    this.opts.onWarnings(warnings);

    return { files, warnings, ms: Date.now() - started };
  }
}

export interface FakeRendererOptions {
  /** Fail the first N attempts for a given id before succeeding. */
  failFirst?: Record<string, number>;
  /** Fail permanently for these ids. */
  alwaysFail?: string[];
  /** Simulated per-render latency. */
  latencyMs?: number;
}

/**
 * A renderer that writes tiny placeholder JPEGs. Used by the unit tests and by
 * `--dry-run`-style rehearsals: it exercises everything the worker does except
 * Chrome.
 */
export class FakeRenderer implements Renderer {
  readonly name = 'fake';
  private opts: FakeRendererOptions;
  /** How many times render() was called — the "0 renders on the second run" proof. */
  calls = 0;
  private attempts = new Map<string, number>();

  constructor(opts: FakeRendererOptions = {}) {
    this.opts = opts;
  }

  async render(article: Article, ctx: { brand: string; outDir: string; workDir: string }): Promise<RenderResult> {
    this.calls++;
    const id = assertSafeArticleId(article.id);
    const attempt = (this.attempts.get(id) ?? 0) + 1;
    this.attempts.set(id, attempt);
    if (this.opts.latencyMs) await new Promise((r) => setTimeout(r, this.opts.latencyMs));
    if (this.opts.alwaysFail?.includes(id)) throw new Error(`fake renderer: ${id} always fails`);
    const failFirst = this.opts.failFirst?.[id] ?? 0;
    if (attempt <= failFirst) throw new Error(`fake renderer: ${id} fails attempt ${attempt}`);

    await fs.mkdir(ctx.outDir, { recursive: true });
    // A 1×1 JPEG is enough: the worker only copies bytes and records URLs.
    const placeholder = Buffer.from(
      '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
      'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEB' +
      'AQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1Fh' +
      'ByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZ' +
      'WmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG' +
      'x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+iiiv/9k=',
      'base64',
    );
    const files = {
      og: path.join(ctx.outDir, `${id}.og.jpg`),
      square: path.join(ctx.outDir, `${id}.square.jpg`),
      story: path.join(ctx.outDir, `${id}.story.jpg`),
    };
    for (const file of Object.values(files)) await fs.writeFile(file, placeholder);
    return { files, warnings: [], ms: 5 };
  }
}
