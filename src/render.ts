/**
 * The renderer: Playwright (playwright-core) driving the Chrome already on this
 * machine — no browser download, which keeps the studio inside its disk budget.
 *
 * One job:  template + brand + data -> one PNG / JPG / PDF at an exact pixel or
 * paper size, then straight back with what was written and anything suspicious.
 *
 * Quality gates run before the file is kept:
 *   * the page reports layout finished (window.__STUDIO_READY__)
 *   * document.fonts are settled and the *actual* script faces are applied
 *     (a Sinhala headline must not silently fall back to a Latin face)
 *   * nothing overflows the canvas or a [data-fit] box
 *   * JPGs above the template's byte budget are re-encoded at lower quality
 */
import { writeFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
import {
  ROOT, StudioError, loadConfig, assertDiskSpace, uniquePath, ensureDir,
  slugify, timestamp, relFromCwd, humanBytes, fileSize, shortHash,
} from './util.ts';
import { assertTemplateId, ADS2_TEMPLATE_RE, templateDir } from './brand.ts';
import type { RenderServer } from './server.ts';

const promisifyExecFile = promisify(execFile);

export type Format = 'png' | 'jpg' | 'pdf';

export interface TemplateSize { width: number; height: number; unit?: 'px' | 'mm'; print?: string }

export interface TemplateMeta {
  id: string;
  name: string;
  description: string;
  sizes: Record<string, TemplateSize>;
  defaultSize: string;
  variants: Array<{ id: number; name: string; note?: string }>;
  formats: Format[];
  defaultFormat: Format;
  maxBytes?: number;
  /** Extra device pixels for raster output (2 = social-ready). */
  pixelDensity?: number;
  prints?: boolean;
}

export interface RenderJob {
  template: string;
  brandId: string;
  data: unknown;
  size?: string;
  variant?: number;
  format?: Format;
  outDir?: string;
  outFile?: string;
  scale?: number;
  maxBytes?: number;
  transparent?: boolean;
  /** Allow writing over an existing outFile (default: refuse). */
  force?: boolean;
  /** Directory that relative image paths in the data are resolved against. */
  assetBase?: string;
  /** Used for the filename slug; falls back to title/headline fields. */
  slugHint?: string;
}

export interface RenderResult {
  file: string;
  bytes: number;
  ms: number;
  format: Format;
  size: string;
  width: number;
  height: number;
  variant: number;
  warnings: string[];
}

/* --------------------------------------------------------------- templates -- */

export async function loadTemplateMeta(id: string): Promise<TemplateMeta> {
  assertTemplateId(id);
  const dir = templateDir(id);
  const file = path.join(dir, 'template.json');
  if (!existsSync(file)) {
    const available = await listTemplates();
    throw new StudioError(`template "${id}" not found at ${path.relative(ROOT, file)}`,
      available.length ? `Available templates: ${available.map((t) => t.id).join(', ')}` : 'No templates installed.');
  }
  const meta = JSON.parse(await import('node:fs').then((fs) => fs.promises.readFile(file, 'utf8'))) as TemplateMeta;
  if (!meta.sizes?.[meta.defaultSize]) {
    throw new StudioError(`${path.relative(ROOT, file)}: defaultSize "${meta.defaultSize}" is not one of its sizes`,
      `Sizes defined: ${Object.keys(meta.sizes || {}).join(', ') || 'none'}`);
  }
  return meta;
}

export async function listTemplates(): Promise<TemplateMeta[]> {
  const fs = (await import('node:fs')).promises;
  const dir = path.join(ROOT, 'templates');
  if (!existsSync(dir)) return [];
  const out: TemplateMeta[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!existsSync(path.join(dir, entry.name, 'template.json'))) continue;
    try {
      out.push(await loadTemplateMeta(entry.name));
    } catch {
      // A half-written template must not break `studio list`; skip it.
    }
  }
  // Ads2 layouts live one level deeper: templates/ads2/<T-id>/.
  const ads2 = path.join(dir, 'ads2');
  if (existsSync(ads2)) {
    for (const entry of await fs.readdir(ads2, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ADS2_TEMPLATE_RE.test(entry.name)) continue;
      if (!existsSync(path.join(ads2, entry.name, 'template.json'))) continue;
      try {
        out.push(await loadTemplateMeta(entry.name));
      } catch {
        // Same rule: a half-written T-template is skipped, not fatal.
      }
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/* ----------------------------------------------------------------- chrome --- */

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/usr/bin/google-chrome',
];

export function findChrome(): { executablePath?: string; channel?: string } {
  if (process.env.STUDIO_BROWSER && existsSync(process.env.STUDIO_BROWSER)) {
    return { executablePath: process.env.STUDIO_BROWSER };
  }
  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) return { executablePath: candidate };
  }
  // Fall back to the Playwright-managed channel if a browser was installed.
  const channel = loadConfig().render.chromiumChannel;
  if (channel) return { channel };
  throw new StudioError('no Chrome/Chromium found for rendering',
    'Install Chrome, or run: npx playwright install chromium (~150 MB download).');
}

export async function launchBrowser(): Promise<Browser> {
  const config = loadConfig();
  const target = findChrome();
  try {
    return await chromium.launch({
      headless: config.render.headless,
      ...target,
      args: [
        '--force-color-profile=srgb',   // consistent colours across machines
        '--font-render-hinting=none',   // deterministic text rasterisation
        '--disable-lcd-text',
        '--hide-scrollbars',
        '--mute-audio',
      ],
    });
  } catch (err) {
    const message = (err as Error).message || String(err);
    throw new StudioError(`could not start the browser: ${message.split('\n')[0]}`,
      'If Chrome was updated, re-run; otherwise run "studio doctor" to check the browser path.');
  }
}

/* ------------------------------------------------------------------- pages -- */

const READY_TIMEOUT = () => loadConfig().render.timeoutMs;

interface PageAudit {
  ready: boolean;
  error?: string;
  ms?: number;
  overflow: Array<{ selector: string; detail: string }>;
  missingFonts: string[];
  /** Present when STUDIO_TRACE=1: what the template decided, for debugging. */
  trace?: Record<string, unknown>;
}

/**
 * Wait for the template to settle, then audit the result. The audit is what
 * turns "it rendered" into "it rendered correctly".
 */
async function auditPage(page: import('playwright-core').Page): Promise<PageAudit> {
  try {
    await page.waitForFunction(() => (window as unknown as { __STUDIO_READY__?: boolean }).__STUDIO_READY__ === true,
      undefined, { timeout: READY_TIMEOUT() });
  } catch {
    return {
      ready: false,
      error: `the template did not finish laying out within ${READY_TIMEOUT()} ms`,
      overflow: [], missingFonts: [],
    };
  }

  return await page.evaluate((trace: boolean) => {
    const w = window as unknown as { __STUDIO_ERROR__?: string; __STUDIO_MS__?: number };
    const overflow: Array<{ selector: string; detail: string }> = [];
    const canvas = document.getElementById('canvas');
    const describe = (el: Element) => (el.id ? `#${el.id}` : el.className ? `.${String(el.className).split(' ')[0]}` : el.tagName.toLowerCase());

    if (canvas) {
      // Only *text* escaping the canvas is a defect worth reporting. Decorative
      // layers (rays, pedestals, oversized washes) are clipped by #canvas on
      // purpose, so their geometry is not a layout error.
      const cRect = canvas.getBoundingClientRect();
      const escapes = (el: Element) => {
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && (
          r.left < cRect.left - 2 || r.top < cRect.top - 2 ||
          r.right > cRect.right + 2 || r.bottom > cRect.bottom + 2);
      };
      const hasOwnText = (el: Element) =>
        [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent || '').trim().length > 0);
      const offenders: string[] = [];
      for (const el of canvas.querySelectorAll('*')) {
        if (!hasOwnText(el)) continue;
        if (el.closest('[data-allow-overflow]')) continue;
        if (escapes(el)) offenders.push(describe(el));
      }
      if (offenders.length) {
        overflow.push({
          selector: '#canvas',
          detail: `text is clipped by the canvas edge: ${[...new Set(offenders)].slice(0, 4).join(', ')}`,
        });
      }
    } else {
      overflow.push({ selector: '#canvas', detail: 'no #canvas element found' });
    }
    document.querySelectorAll('[data-fit]').forEach((el) => {
      // Line-clamped text is truncated on purpose — the template already decided
      // that the full string will not fit, so it is not a defect.
      const clamp = getComputedStyle(el).webkitLineClamp;
      const clamped = clamp && clamp !== 'none' && clamp !== '';
      if (clamped) return;
      /*
       * Measure against the budget the template declared (data-fit-height), not
       * against the element's own box. A text element is content-sized, so its
       * scrollHeight legitimately exceeds its clientHeight by a few pixels at any
       * size due to line-box rounding — comparing those two produced false
       * "overflows its box" warnings for cards that were perfectly fine, and
       * noise like that trains everyone to ignore the audit.
       */
      const declared = parseFloat((el as HTMLElement).dataset.fitHeight || '');
      const limit = Number.isFinite(declared) ? declared : el.clientHeight;
      if (el.scrollHeight > limit + 2 || el.scrollWidth > el.clientWidth + 2) {
        overflow.push({
          selector: describe(el),
          detail: `text overflows its box: ${el.scrollWidth}×${el.scrollHeight} > ${el.clientWidth}×${el.clientHeight}`,
        });
      }
    });

    // Font probe: if a script face never loaded, the width of a sample string
    // equals the width in a deliberately different fallback (monospace) family.
    const probe = (family: string, sample: string) => {
      const el = document.createElement('span');
      el.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-size:48px;';
      el.textContent = sample;
      document.body.appendChild(el);
      el.style.fontFamily = `"${family}"`;
      const withFamily = el.getBoundingClientRect().width;
      el.style.fontFamily = 'monospace';
      const withMono = el.getBoundingClientRect().width;
      el.remove();
      return withFamily !== withMono;
    };
    const missingFonts: string[] = [];
    const brandFonts = (document.body.dataset as Record<string, string>);
    void brandFonts;
    const checks: Array<[string, string]> = [
      ['Noto Sans Sinhala', 'සිංහල පරීක්ෂණය'],
      ['Noto Sans Tamil', 'தமிழ் சோதனை'],
      ['Noto Serif Sinhala', 'ශ්‍රී ලංකා'],
    ];
    for (const [family, sample] of checks) {
      // Only demand a face that the page actually asks for.
      const used = getComputedStyle(document.documentElement).getPropertyValue('--font-si').includes(family)
        || getComputedStyle(document.documentElement).getPropertyValue('--font-ta').includes(family)
        || getComputedStyle(document.documentElement).getPropertyValue('--font-heading').includes(family)
        || getComputedStyle(document.documentElement).getPropertyValue('--font-body').includes(family);
      const latinUsed = family.includes('Sinhala')
        ? /[\u0D80-\u0DFF]/.test(document.body.innerText)
        : family.includes('Tamil')
          ? /[\u0B80-\u0BFF]/.test(document.body.innerText)
          : true;
      if (used && latinUsed && !probe(family, sample)) missingFonts.push(family);
    }

    return { ready: true, error: w.__STUDIO_ERROR__, ms: w.__STUDIO_MS__, overflow, missingFonts,
             trace: trace ? {
               canvas: Object.fromEntries(Object.entries(canvas?.dataset || {})),
               headlineSize: (document.querySelector('[data-fit]') as HTMLElement | null)?.dataset.fittedSize,
               headlineBox: (document.querySelector('[data-fit]') as HTMLElement | null)?.dataset.fitBox,
               dropped: canvas?.dataset.dropped,
               overlayAlpha: getComputedStyle(document.querySelector('.overlay, .wash') || document.body)
                 .getPropertyValue('--wash-alpha').trim()
                 || getComputedStyle(document.querySelector('.overlay') || document.body)
                   .getPropertyValue('--ov-alpha').trim(),
               canvasBox: canvas ? `${Math.round(canvas.getBoundingClientRect().width)}×${Math.round(canvas.getBoundingClientRect().height)}` : 'none',
             } : undefined };
  }, process.env.STUDIO_TRACE === '1');
}

/* ---------------------------------------------------------------- assets --- */

const IMAGE_EXT = /\.(png|jpe?g|webp|avif|gif|svg)$/i;
const ASSET_KEY = /(image|photo|logo|picture|cover|background|bg|avatar|cutout|subject|map|pattern)/i;

export interface Hydrated {
  data: unknown;
  /** Served URLs created for local files. */
  assets: number;
  warnings: string[];
}

/**
 * Make local files referenced by the design data reachable from the page.
 *
 * Data comes from anywhere on disk, but the renderer only ever exposes files
 * through one-shot tokens, so nothing about the file system leaks by URL. Any
 * string that names an existing image file is swapped for its served URL; a
 * string that looks like an image but is missing becomes a warning (the
 * template shows its own placeholder rather than a broken-image icon).
 *
 * `qr: { text: "..." }` is special-cased: the QR image is generated on the fly
 * with the studio's python helper and then served like any other asset.
 */
async function hydrateAssets(server: RenderServer, data: unknown, baseDir?: string, quiet = false): Promise<Hydrated> {
  const warnings: string[] = [];
  let assets = 0;

  const serve = (file: string): string | null => {
    try {
      assets++;
      return `${server.url}/_data/${server.registerFile(file)}`;
    } catch {
      return null;
    }
  };

  const visit = async (value: unknown, key: string): Promise<unknown> => {
    if (Array.isArray(value)) return Promise.all(value.map((v) => visit(v, key)));
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      /*
       * Two convenience specs that agents use directly in design JSON:
       *   "qr":      { "text": "https://wa.me/94761935808" }   -> generated PNG
       *   "subject": { "cutout": "photos/me.jpg" }             -> background removed
       * Both are produced once and cached under design/work/.
       */
      const wantsQr = (key === 'qr' || record.__qr === true) && typeof record.text === 'string';
      if (wantsQr) {
        const file = await generateQr(record, baseDir, quiet);
        if (file) return (serve(file) ?? '') + '';
        warnings.push(`could not generate a QR code for "${String(record.text).slice(0, 40)}"`);
        return '';
      }
      const cutoutFrom = typeof record.cutout === 'string' ? record.cutout
        : (record.__cutout === true && typeof record.from === 'string' ? record.from : null);
      if (cutoutFrom) {
        const file = await generateCutout(cutoutFrom, baseDir, quiet);
        if (file) return (serve(file) ?? '') + '';
        warnings.push(`could not cut out "${cutoutFrom}" — using the original photo instead`);
        const fallback = path.isAbsolute(cutoutFrom) ? cutoutFrom : path.resolve(baseDir || process.cwd(), cutoutFrom);
        return existsSync(fallback) ? (serve(fallback) ?? '') : '';
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(record)) out[k] = await visit(v, k);
      return out;
    }
    if (typeof value !== 'string' || !value.trim()) return value;
    if (/^(https?:|data:|blob:|\/\/)/i.test(value)) return value;   // already reachable
    if (value.startsWith('/_data/') || value.startsWith('/brands/')) return value;

    const looksLikeImage = IMAGE_EXT.test(value);
    if (!looksLikeImage && !ASSET_KEY.test(key)) return value;

    const candidate = path.isAbsolute(value) ? value : path.resolve(baseDir || process.cwd(), value);
    if (existsSync(candidate)) return serve(candidate) ?? value;
    if (looksLikeImage) {
      warnings.push(`image not found: ${value}${baseDir && !path.isAbsolute(value) ? ` (looked in ${baseDir})` : ''}`);
    }
    return value;
  };

  const hydrated = await visit(data, '');
  return { data: hydrated, assets, warnings };
}

/** Marks a QR spec so hydration recognises it in any field name. */
export function qr(text: string, opts: Record<string, unknown> = {}): Record<string, unknown> {
  return { __qr: true, text, ...opts };
}

async function generateQr(spec: Record<string, unknown>, baseDir?: string, quiet = false): Promise<string | null> {
  const config = loadConfig();
  if (!existsSync(config.python.venv)) return null;
  const dir = path.join(ROOT, 'work/qr');
  await ensureDir(dir);
  const file = path.join(dir, `qr-${shortHash(JSON.stringify(spec))}.png`);
  if (existsSync(file)) return file;
  const argv = [
    path.join(ROOT, 'src/helpers/qr.py'),
    '--text', String(spec.text),
    '--out', file,
  ];
  if (spec.size) argv.push('--size', String(spec.size));
  if (spec.dark) argv.push('--dark', String(spec.dark));
  if (spec.light) argv.push('--light', String(spec.light));
  if (spec.ecc) argv.push('--ecc', String(spec.ecc));
  try {
    await promisifyExecFile(config.python.venv, argv, { maxBuffer: 1024 * 1024 });
    return existsSync(file) ? file : null;
  } catch {
    if (!quiet) process.emitWarning('QR generation failed — is the python helper available?');
    return null;
  }
}

async function generateCutout(source: string, baseDir?: string, quiet = false): Promise<string | null> {
  const config = loadConfig();
  if (!existsSync(config.python.venv)) return null;
  const resolved = path.isAbsolute(source) ? source : path.resolve(baseDir || process.cwd(), source);
  if (!existsSync(resolved)) return null;
  const dir = path.join(ROOT, 'work/cutouts');
  await ensureDir(dir);
  const file = path.join(dir, `${path.basename(resolved, path.extname(resolved))}-cutout-${shortHash(resolved)}.png`);
  if (existsSync(file)) return file;                 // cheap cache across renders
  const argv = [
    path.join(ROOT, 'src/helpers/removebg.py'),
    '--in', resolved,
    '--out', file,
    '--model-dir', config.python.rembgModelDir,
  ];
  try {
    await promisifyExecFile(config.python.venv, argv, { maxBuffer: 1024 * 1024, timeout: 180000 });
    return existsSync(file) ? file : null;
  } catch (err) {
    const detail = (err as { stderr?: string; message?: string }).stderr?.trim().split('\n').pop()
      || (err as Error).message;
    if (!quiet) process.emitWarning(`background removal failed for ${source}: ${detail}`);
    return null;
  }
}

/* ------------------------------------------------------------------ render --- */

function formatOf(meta: TemplateMeta, requested?: Format): Format {
  const format = requested || meta.defaultFormat;
  if (!meta.formats.includes(format)) {
    throw new StudioError(`template "${meta.id}" cannot render ${format.toUpperCase()}`,
      `Supported formats: ${meta.formats.join(', ')}`);
  }
  return format;
}

/** Pick a slug for the filename from the data, then the caller's hint. */
function slugFor(job: RenderJob): string {
  const d = (job.data || {}) as Record<string, unknown>;
  const candidates = [
    job.slugHint,
    d.title, d.headline, d.subject, d.name, d.couple, d.product, d.topic,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return slugify(c);
    if (c && typeof c === 'object') {
      const nested = (c as Record<string, unknown>).si ?? (c as Record<string, unknown>).en;
      if (typeof nested === 'string' && nested.trim()) return slugify(nested);
    }
  }
  return job.template;
}

export async function renderJob(server: RenderServer, browser: Browser, job: RenderJob): Promise<RenderResult> {
  const config = loadConfig();
  const started = Date.now();
  const meta = await loadTemplateMeta(job.template);
  // Spec-only kits (the motion specs) have no HTML to rasterise.
  const templateHtml = path.join(templateDir(job.template), 'template.html');
  if (!existsSync(templateHtml)) {
    const spec = path.join(templateDir(job.template), 'compositions.json');
    throw new StudioError(`template "${job.template}" is a motion spec, not a renderable template`,
      existsSync(spec)
        ? `Its compositions live in templates/${job.template}/compositions.json and are consumed by Remotion (see templates/${job.template}/README.md).`
        : `Add templates/${job.template}/template.html to make it renderable.`);
  }
  const format = formatOf(meta, job.format);
  const sizeKey = job.size && meta.sizes[job.size] ? job.size : meta.defaultSize;
  if (job.size && !meta.sizes[job.size]) {
    throw new StudioError(`template "${meta.id}" has no size "${job.size}"`,
      `Available sizes: ${Object.keys(meta.sizes).join(', ')}`);
  }
  const size = meta.sizes[sizeKey];
  // A design file may name its own variant (so a batch can mix layouts); it wins
  // over the CLI flag, and it is resolved here so the filename matches the render.
  const dataVariant = Number((job.data as Record<string, unknown> | null)?.variant);
  const variant = Number.isFinite(dataVariant) && dataVariant > 0
    ? dataVariant
    : (job.variant && job.variant > 0 ? job.variant : 1);
  if (meta.variants?.length && !meta.variants.some((v) => v.id === variant)) {
    throw new StudioError(`template "${meta.id}" has no variant ${variant}`,
      `Available variants: ${meta.variants.map((v) => `${v.id} (${v.name})`).join(', ')}`);
  }

  /* --- where the file goes ------------------------------------------------ */
  const outRoot = job.outDir ? path.resolve(job.outDir) : path.join(config.outputRoot, meta.id);
  await ensureDir(outRoot);
  assertDiskSpace(outRoot, `rendering ${meta.id}`);

  const density = format === 'pdf' ? 1 : (job.scale ?? meta.pixelDensity ?? config.render.deviceScaleFactor);
  const extension = format === 'jpg' ? 'jpg' : format;
  const autoName = `${slugFor(job)}-${sizeKey}-v${variant}-${timestamp()}.${extension}`;
  let outFile = job.outFile
    ? (path.isAbsolute(job.outFile) ? job.outFile : path.resolve(job.outFile))
    : path.join(outRoot, autoName);
  if (job.outFile) {
    // An explicit target is never clobbered silently — fail fast, before rendering.
    if (existsSync(outFile) && !job.force) {
      throw new StudioError(`refusing to overwrite ${relFromCwd(outFile)}`,
        'Pass --force to replace it, or choose a different --out.');
    }
  } else {
    outFile = uniquePath(outFile);
  }
  await ensureDir(path.dirname(outFile));

  /* --- render ------------------------------------------------------------- */
  const warnings: string[] = [];
  const hydrated = await hydrateAssets(server, job.data, job.assetBase);
  warnings.push(...hydrated.warnings);

  const dataToken = server.registerData(hydrated.data);
  const params = new URLSearchParams({
    brand: job.brandId,
    _data: dataToken,
    variant: String(variant),
    // The page sizes its canvas from template.json; passing the key is what makes
    // `--size` (A4 vs A3 vs social) actually take effect.
    size: sizeKey,
  });
  const url = `${server.url}/templates/${meta.id}/template.html?${params.toString()}`;

  let context: BrowserContext | undefined;
  let width = size.width;
  let height = size.height;

  try {
    context = await browser.newContext({
      deviceScaleFactor: density,
      viewport: { width: Math.max(size.width, 1200), height: Math.max(size.height, 800) },
      colorScheme: 'light',
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // A missing sub-resource is worth naming precisely; CSS/font paths are
        // exactly the sort of thing that breaks silently otherwise.
        if (!/Failed to load resource/i.test(text)) warnings.push(`console: ${text}`);
      }
    });
    page.on('pageerror', (err) => warnings.push(`page error: ${err.message}`));
    page.on('response', (res) => {
      if (res.status() >= 400) warnings.push(`HTTP ${res.status()} ${res.url().replace(server.url, '')}`);
    });
    page.on('requestfailed', (req) => {
      warnings.push(`request failed: ${req.url().replace(server.url, '')} (${req.failure()?.errorText || 'unknown'})`);
    });

    await page.goto(url, { waitUntil: 'load', timeout: READY_TIMEOUT() });

    // PDFs must be laid out with the print stylesheet (@page size, no shadows).
    if (format === 'pdf') await page.emulateMedia({ media: 'print' });

    const audit = await auditPage(page);
    if (!audit.ready) throw new StudioError(`render failed for ${meta.id}: ${audit.error}`);
    if (audit.error) {
      throw new StudioError(`template reported a problem: ${audit.error}`,
        'Usually a data field the template needs is missing or has the wrong shape — check the example JSON for this template.');
    }
    if (audit.trace) {
      for (const [key, value] of Object.entries(audit.trace)) {
        warnings.push(`trace ${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`);
      }
    }
    if (audit.overflow?.length) {
      for (const o of audit.overflow) warnings.push(`layout: ${o.selector} — ${o.detail}`);
    }
    if (audit.missingFonts?.length) {
      throw new StudioError(`script font(s) did not load: ${audit.missingFonts.join(', ')}`,
        'This would render broken Sinhala/Tamil. Check assets/fonts and the brand kit font names.');
    }

    /* --- write ------------------------------------------------------------ */
    if (format === 'pdf') {
      const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, scale: 1 });
      await atomicWrite(outFile, pdf);
    } else {
      const canvas = page.locator('#canvas');
      const box = await canvas.boundingBox();
      if (box) { width = Math.round(box.width); height = Math.round(box.height); }

      const shot = async (quality: number) => canvas.screenshot({
        type: format === 'jpg' ? 'jpeg' : 'png',
        ...(format === 'jpg' ? { quality } : {}),
        omitBackground: !!job.transparent,
        animations: 'disabled',
        // 'device' honours deviceScaleFactor, so a 1200px canvas exports at 2400px.
        scale: 'device',
      });

      const maxBytes = job.maxBytes ?? meta.maxBytes;
      let quality = config.render.jpgQuality;
      let buffer = await shot(quality);
      if (format === 'jpg' && maxBytes) {
        while (buffer.byteLength > maxBytes && quality > 55) {
          quality -= 6;
          buffer = await shot(quality);
        }
        if (buffer.byteLength > maxBytes) {
          warnings.push(`could not get under ${humanBytes(maxBytes)} — final size ${humanBytes(buffer.byteLength)} at quality ${quality}`);
        } else if (quality < config.render.jpgQuality) {
          warnings.push(`re-encoded at quality ${quality} to stay under ${humanBytes(maxBytes)}`);
        }
      }
      await atomicWrite(outFile, buffer);
    }
  } finally {
    await context?.close().catch(() => {});
  }

  const bytes = fileSize(outFile);

  return {
    file: outFile,
    bytes,
    ms: Date.now() - started,
    format,
    size: sizeKey,
    width: Math.round(width * (format === 'pdf' ? 1 : density)),
    height: Math.round(height * (format === 'pdf' ? 1 : density)),
    variant,
    warnings,
  };
}

async function atomicWrite(file: string, data: Buffer): Promise<void> {
  const tmp = `${file}.part`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

/** Human line for the CLI: what was written, where, and how big. */
export function describeResult(r: RenderResult): string {
  const dims = r.format === 'pdf' ? '' : ` ${r.width}×${r.height}px`;
  return `${relFromCwd(r.file)}${dims} — ${humanBytes(r.bytes)} in ${r.ms} ms`;
}

/**
 * Batch helper: renders sequentially on one browser (a fresh context per job, so
 * a layout bug in one item cannot leak into the next) and reports each result
 * as it lands. `onResult` lets the CLI print progress without buffering.
 */
export async function renderMany(
  server: RenderServer,
  browser: Browser,
  jobs: RenderJob[],
  onResult?: (result: RenderResult, index: number, total: number, job: RenderJob) => void,
): Promise<RenderResult[]> {
  const results: RenderResult[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const result = await renderJob(server, browser, jobs[i]);
    results.push(result);
    onResult?.(result, i, jobs.length, jobs[i]);
  }
  return results;
}
