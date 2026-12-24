/**
 * News-site integration: one article in → OG + square + story JPGs out.
 *
 * Two commands sit on top of this:
 *   studio news        one article, one run
 *   studio news-batch  many articles from JSONL, with resume
 *
 * The interesting parts are all defensive:
 *   * remote images are fetched through assertPublicUrl() + downloadImage(), which
 *     refuse non-http(s) schemes, credentials in the URL, and any host that
 *     resolves to a private, loopback, link-local or otherwise reserved address —
 *     the classic SSRF path when a CMS lets an editor paste an image URL
 *   * downloads are capped by bytes and sniffed by magic number, so an HTML error
 *     page saved as photo.jpg is rejected instead of rendering as a grey box
 *   * a failing article never stops a batch, and an article whose image cannot be
 *     fetched gets a deterministic typographic fallback (style 1–3 from its id)
 *     instead of a broken image
 *   * already-rendered ids are skipped, so re-running a batch resumes
 */
import { promises as fs, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dns from 'node:dns/promises';
import net from 'node:net';
import { createHash } from 'node:crypto';
import {
  ROOT, StudioError, loadConfig, ensureDir, assertDiskSpace, humanBytes, slugify, relFromCwd,
} from './util.ts';
import { loadBrand, type Brand } from './brand.ts';
import { loadTemplateMeta, launchBrowser, renderJob, type RenderResult } from './render.ts';
import { startServer } from './server.ts';

export interface NewsArticle {
  id?: string;
  title: string | Record<string, string>;
  image?: string;
  category?: string;
  date?: string;
  lang?: 'si' | 'en' | 'ta';
  excerpt?: string;
  credit?: string;
  url?: string;
  site?: string;
  variant?: number;
  /** Set by the CLI when the article has no usable photo (1–3). */
  fallback?: number;
}

export interface NewsPaths { og: string; square: string; story: string }

export interface NewsResult {
  id: string;
  status: 'rendered' | 'resumed' | 'failed';
  paths?: NewsPaths;
  warnings: string[];
  error?: string;
  ms: number;
  imageSource?: 'local' | 'remote' | 'fallback' | 'none';
}

/* ------------------------------------------------------------------ SSRF --- */

const BLOCKED_V4 = [
  /^0\./, /^10\./, /^100\.(6[4-9]|[7-9]\d|1[0-2]\d)\./, /^127\./, /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^192\.0\.0\./, /^192\.0\.2\./, /^192\.168\./,
  /^198\.1[89]\./, /^198\.51\.100\./, /^203\.0\.113\./, /^22[4-9]\./, /^23\d\./, /^24\d\./, /^255\./,
];

/** True for any address a request must never be sent to. */
export function isBlockedAddress(address: string): boolean {
  const version = net.isIP(address);
  if (version === 4) return BLOCKED_V4.some((re) => re.test(address));
  if (version === 6) {
    const a = address.toLowerCase().replace(/^\[|\]$/g, '');
    if (a === '::' || a === '::1') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(a)) return true;          // fc00::/7 unique local
    if (/^fe[89ab][0-9a-f]:/.test(a)) return true;          // fe80::/10 link local
    // IPv4-mapped (::ffff:127.0.0.1) and IPv4-compatible forms.
    const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return isBlockedAddress(mapped[1]);
    return false;
  }
  return true;   // not an IP at all: caller must not treat it as safe
}

export interface UrlCheck { ok: boolean; reason?: string; addresses?: string[] }

/**
 * Validate a URL before any request is made: scheme, credentials, host shape, and
 * every A/AAAA record. Returns the resolved addresses so the caller can pin the
 * connection if it wants to; a failure reason is user-facing text.
 */
export async function assertPublicUrl(raw: string): Promise<UrlCheck> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `scheme "${url.protocol}" is not allowed (http/https only)` };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'credentials in the URL are not allowed' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, reason: `host "${host}" is not routable` };
  }
  if (net.isIP(host)) {
    return isBlockedAddress(host)
      ? { ok: false, reason: `address ${host} is private or reserved` }
      : { ok: true, addresses: [host] };
  }
  let addresses: string[] = [];
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    addresses = records.map((r) => r.address);
  } catch (err) {
    return { ok: false, reason: `cannot resolve ${host} (${(err as NodeJS.ErrnoException).code || 'DNS error'})` };
  }
  if (!addresses.length) return { ok: false, reason: `no addresses for ${host}` };
  const blocked = addresses.filter(isBlockedAddress);
  if (blocked.length) {
    return { ok: false, reason: `${host} resolves to a private or reserved address (${blocked[0]})` };
  }
  return { ok: true, addresses };
}

/* ------------------------------------------------------------- downloader --- */

export interface DownloadedImage {
  file: string;
  bytes: number;
  contentType: string;
  kind: string;
  ms: number;
  url: string;
  finalUrl: string;
}

const IMAGE_KINDS: Array<{ kind: string; ext: string; test: (b: Buffer) => boolean }> = [
  { kind: 'jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { kind: 'png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { kind: 'gif', ext: 'gif', test: (b) => b.subarray(0, 3).toString() === 'GIF' },
  { kind: 'webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  { kind: 'avif', ext: 'avif', test: (b) => b.subarray(4, 8).toString() === 'ftyp' && /avif|heic|mif1/.test(b.subarray(8, 24).toString('latin1')) },
];

export function sniffImage(head: Buffer): { kind: string; ext: string } | null {
  for (const candidate of IMAGE_KINDS) {
    if (head.length >= 12 && candidate.test(head)) return { kind: candidate.kind, ext: candidate.ext };
  }
  return null;
}

export interface DownloadOptions {
  cacheDir?: string;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** Keep the file after the caller is done (default: the CLI deletes it). */
  keep?: boolean;
}

/**
 * Fetch a remote image to a local temp file, with every limit the prompt asks
 * for: http(s) only, private addresses refused (and re-checked on each redirect),
 * 10 MB cap enforced while streaming, content-type *and* magic-number checks, and
 * a hard timeout. The returned path is inside the studio's own work folder.
 */
export async function downloadImage(rawUrl: string, opts: DownloadOptions = {}): Promise<DownloadedImage> {
  const maxBytes = opts.maxBytes ?? 10 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 15000;
  const maxRedirects = opts.maxRedirects ?? 3;
  const cacheDir = opts.cacheDir ?? path.join(ROOT, 'work/news-cache');
  await ensureDir(cacheDir);

  const started = Date.now();
  let current = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = await assertPublicUrl(current);
    if (!check.ok) {
      throw new StudioError(`refusing to download ${current}: ${check.reason}`,
        'Only public http(s) image URLs are fetched.');
    }

    let response: Response;
    try {
      response = await fetch(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          // Identify honestly; some CDNs 403 an empty UA.
          'user-agent': 'studio-design/1.0 (+local design studio; image fetch)',
          accept: 'image/*;q=0.9,*/*;q=0.1',
        },
      });
    } catch (err) {
      const name = (err as Error).name;
      throw new StudioError(name === 'TimeoutError'
        ? `timed out after ${timeoutMs} ms fetching ${current}`
        : `could not fetch ${current}: ${(err as Error).message}`);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) throw new StudioError(`${current} redirected without a Location header`);
      current = new URL(location, current).toString();
      continue;                                     // re-validated at the top of the loop
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new StudioError(`${current} returned HTTP ${response.status}`);
    }

    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (contentType && !contentType.startsWith('image/')) {
      await response.body?.cancel().catch(() => {});
      throw new StudioError(`${current} is ${contentType}, not an image`);
    }

    const chunks: Buffer[] = [];
    let total = 0;
    const body = response.body;
    if (!body) throw new StudioError(`${current} returned no body`);
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new StudioError(`${current} is larger than the ${humanBytes(maxBytes)} limit`,
            'Ask for a smaller variant of the image, e.g. a resized CDN URL.');
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }

    const buffer = Buffer.concat(chunks);
    const sniffed = sniffImage(buffer.subarray(0, 24));
    if (!sniffed) {
      throw new StudioError(`${current} does not look like an image (checked the first bytes)`,
        'An HTML error page saved as .jpg will fail here rather than render as a grey box.');
    }

    const hash = createHash('sha1').update(rawUrl).digest('hex').slice(0, 16);
    const file = path.join(cacheDir, `${hash}.${sniffed.ext}`);
    await fs.writeFile(file, buffer);

    return {
      file, bytes: buffer.byteLength, contentType: contentType || `image/${sniffed.kind}`,
      kind: sniffed.kind, ms: Date.now() - started, url: rawUrl, finalUrl: current,
    };
  }

  throw new StudioError(`${rawUrl} redirected more than ${maxRedirects} times`);
}

/* --------------------------------------------------------------- fallback --- */

/** Deterministic style picker — same id always gets the same card. */
export function fallbackStyleFor(id: string): 1 | 2 | 3 {
  let hash = 5381;
  for (let i = 0; i < id.length; i++) hash = ((hash << 5) + hash + id.charCodeAt(i)) >>> 0;
  return (1 + (hash % 3)) as 1 | 2 | 3;
}

/* ---------------------------------------------------------------- renders --- */

export interface NewsSetOptions {
  brandId: string;
  article: NewsArticle;
  outDir: string;
  /** Local image path or remote URL; omitted → typographic fallback. */
  image?: string;
  variant?: number;
  /** OG byte ceiling (YouTube-scale previews get slow above ~300 KB). */
  ogMaxBytes?: number;
  concurrency?: number;
  keepCache?: boolean;
  quiet?: boolean;
}

const SIZES = ['og', 'square', 'story'] as const;

/** Render one article's three cards. Never throws for a missing image. */
export async function renderNewsSet(
  server: Awaited<ReturnType<typeof startServer>>,
  browser: Awaited<ReturnType<typeof launchBrowser>>,
  opts: NewsSetOptions,
): Promise<NewsResult> {
  const started = Date.now();
  const article = opts.article;
  const id = article.id || slugify(String(typeof article.title === 'string' ? article.title : 'article'), 40);
  const warnings: string[] = [];
  let imageSource: NewsResult['imageSource'] = 'none';
  let imagePath: string | undefined;
  let downloaded: DownloadedImage | undefined;

  await ensureDir(opts.outDir);

  /* --- resolve the photo ------------------------------------------------- */
  const rawImage = opts.image ?? article.image;
  if (rawImage) {
    if (/^https?:\/\//i.test(rawImage)) {
      try {
        downloaded = await downloadImage(rawImage, { keep: opts.keepCache });
        imagePath = downloaded.file;
        imageSource = 'remote';
        if (!opts.quiet) {
          process.stderr.write(`  · fetched ${humanBytes(downloaded.bytes)} ${downloaded.kind} in ${downloaded.ms} ms\n`);
        }
      } catch (err) {
        warnings.push(`image fetch failed: ${(err as Error).message}`);
        imageSource = 'fallback';
      }
    } else {
      const local = path.resolve(rawImage);
      if (existsSync(local)) {
        imagePath = local;
        imageSource = 'local';
      } else {
        warnings.push(`image not found: ${rawImage}`);
        imageSource = 'fallback';
      }
    }
  } else {
    imageSource = 'fallback';
  }

  /* --- build the design data -------------------------------------------- */
  const data: NewsArticle & { fallback?: number } = {
    title: article.title,
    lang: article.lang,
    category: article.category,
    date: article.date,
    excerpt: article.excerpt,
    credit: article.credit,
    url: article.url,
    site: article.site,
    variant: article.variant ?? opts.variant,
  };
  if (imagePath) data.image = imagePath;
  if (!imagePath) {
    // Deterministic typographic card instead of a broken image.
    data.fallback = fallbackStyleFor(id);
  }

  /* --- render the three sizes ------------------------------------------- */
  const paths: Partial<NewsPaths> = {};
  const templates = { og: 'news-og', square: 'news-square', story: 'news-story' } as const;

  for (const size of SIZES) {
    const template = templates[size];
    const outFile = path.join(opts.outDir, `${id}.${size}.jpg`);
    const result = await renderJob(server, browser, {
      template,
      brandId: opts.brandId,
      data,
      format: 'jpg',
      outFile,
      force: true,
      scale: 2,
      maxBytes: size === 'og' ? (opts.ogMaxBytes ?? 300 * 1024) : undefined,
      slugHint: id,
    });
    paths[size] = result.file;
    for (const w of result.warnings) warnings.push(`${size}: ${w}`);
  }

  if (downloaded && !opts.keepCache) {
    // The prompt asks for the temp download to be removed after use.
    await fs.rm(downloaded.file, { force: true }).catch(() => {});
  }

  return {
    id,
    status: 'rendered',
    paths: paths as NewsPaths,
    warnings,
    ms: Date.now() - started,
    imageSource,
  };
}

/** True when a previous run left a complete, non-trivial trio for this id. */
export function outputsExist(outDir: string, id: string): boolean {
  const files = SIZES.map((s) => path.join(outDir, `${id}.${s}.jpg`));
  return files.every((f) => {
    try {
      return statSync(f).size > 1024;
    } catch {
      return false;
    }
  });
}

/* ------------------------------------------------------------------ batch --- */

export interface BatchOptions {
  brandId: string;
  inputFile: string;
  outDir: string;
  concurrency?: number;
  limit?: number;
  variant?: number;
  keepCache?: boolean;
  quiet?: boolean;
  onProgress?: (result: NewsResult, index: number, total: number) => void;
}

export interface BatchSummary {
  results: NewsResult[];
  resultsFile: string;
  total: number;
  rendered: number;
  resumed: number;
  failed: number;
  ms: number;
  msPerRendered: number;
}

/** Parse JSON Lines, keeping line numbers for error messages. */
export async function readJsonl(file: string): Promise<Array<{ line: number; value: NewsArticle }>> {
  const text = await fs.readFile(file, 'utf8');
  const out: Array<{ line: number; value: NewsArticle }> = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) return;
    try {
      const value = JSON.parse(line) as NewsArticle;
      if (!value || typeof value !== 'object' || !value.title) {
        throw new Error('missing "title"');
      }
      out.push({ line: i + 1, value });
    } catch (err) {
      throw new StudioError(`${relFromCwd(file)} line ${i + 1}: ${(err as Error).message}`,
        'Each line must be one JSON object with at least {"title": "…"}.');
    }
  });
  return out;
}

/**
 * Render many articles, two at a time by default, one browser instance for the
 * whole run. A failure is recorded and the batch continues; ids that already have
 * a complete trio are skipped, so re-running resumes instead of redoing work.
 */
export async function runNewsBatch(opts: BatchOptions): Promise<BatchSummary> {
  const config = loadConfig();
  const started = Date.now();
  const { brand } = await loadBrand(opts.brandId);
  await loadTemplateMeta('news-og');           // fail fast if templates are missing
  await ensureDir(opts.outDir);
  assertDiskSpace(opts.outDir, 'a news batch');

  const entries = (await readJsonl(opts.inputFile)).slice(0, opts.limit ?? undefined);
  const resultsFile = path.join(opts.outDir, 'results.jsonl');

  const server = await startServer({ quiet: true });
  const browser = await launchBrowser();
  const results: NewsResult[] = [];
  let rendered = 0, resumed = 0, failed = 0;
  let appended = '';

  const concurrency = Math.max(1, Math.min(4, opts.concurrency ?? 2));

  try {
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = cursor++;
        if (index >= entries.length) return;
        const { value: article } = entries[index];
        const id = article.id || slugify(String(typeof article.title === 'string' ? article.title : 'article'), 40);
        const startedItem = Date.now();

        // Resume: a complete trio from an earlier run is left alone.
        if (outputsExist(opts.outDir, id)) {
          const result: NewsResult = {
            id, status: 'resumed',
            paths: {
              og: path.join(opts.outDir, `${id}.og.jpg`),
              square: path.join(opts.outDir, `${id}.square.jpg`),
              story: path.join(opts.outDir, `${id}.story.jpg`),
            },
            warnings: [], ms: Date.now() - startedItem,
          };
          results.push(result); resumed++;
          opts.onProgress?.(result, results.length, entries.length);
          appended += JSON.stringify(result) + '\n';
          continue;
        }

        try {
          const result = await renderNewsSet(server, browser, {
            brandId: brand.id,
            article: { ...article, id },
            outDir: opts.outDir,
            variant: opts.variant,
            keepCache: opts.keepCache,
            quiet: opts.quiet,
          });
          results.push(result); rendered++;
          opts.onProgress?.(result, results.length, entries.length);
          appended += JSON.stringify(result) + '\n';
          // Append-as-we-go: a crash mid-batch still leaves a usable manifest.
          await fs.appendFile(resultsFile, JSON.stringify(result) + '\n');
          appended = '';
        } catch (err) {
          const result: NewsResult = {
            id, status: 'failed', error: (err as Error).message,
            warnings: [], ms: Date.now() - startedItem,
          };
          results.push(result); failed++;
          opts.onProgress?.(result, results.length, entries.length);
          await fs.appendFile(resultsFile, JSON.stringify(result) + '\n').catch(() => {});
          appended = '';
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    if (appended) await fs.appendFile(resultsFile, appended).catch(() => {});
    // Write the full manifest once at the end so the file is complete even if a
    // few appends raced.
    await fs.writeFile(resultsFile, results.map((r) => JSON.stringify(r)).join('\n') + '\n');
  } finally {
    await browser.close();
    await server.close();
  }

  const ms = Date.now() - started;
  return {
    results, resultsFile, total: entries.length, rendered, resumed, failed, ms,
    msPerRendered: rendered ? ms / rendered : 0,
  };
}
