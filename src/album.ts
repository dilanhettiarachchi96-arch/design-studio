/**
 * Wedding album builder.
 *
 * Takes a folder of photos plus album.json and produces:
 *   1. a print-ready multi-page PDF (one spread per page),
 *   2. per-spread JPG previews,
 *   3. a crop report: how many photos had faces, and which fell back to a
 *      centre crop because no face was found.
 *
 * Face-aware cropping runs in Python (OpenCV YuNet) through facecrop.py — one
 * interpreter start for the whole album, not one per photo. Every crop is
 * requested at the pixel size the slot needs at the target DPI, so the PDF
 * carries real print resolution rather than upscaled previews.
 */
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ROOT, StudioError, loadConfig, assertDiskSpace, ensureDir, slugify, timestamp, humanBytes, shortHash,
} from './util.ts';
import type { Brand } from './brand.ts';

const runFile = promisify(execFile);

export interface AlbumSpread {
  kind: 'cover' | 'dedication' | 'photos' | 'thanks';
  photos: string[];                    // served paths (or generated crop paths)
  faces: number[];                     // face count per photo, in the same order
  layout: 'single' | 'pair' | 'trio' | 'quad' | 'collage';
  captions?: string[];
}

export interface AlbumPlan {
  templateData: Record<string, unknown>;
  spreads: AlbumSpread[];
  pdfFile: string;
  previewFiles: string[];
  photoCount: number;
  cropReport: { faces: number; fallbacks: number; files: number; ms: number };
}

export interface BuildAlbumInput {
  brand: Brand;
  data: unknown;
  source: string;
  /** Directory that relative photo paths in album.json resolve against. */
  baseDir?: string;
  photosDir?: string;
  outDir?: string;
  bleedMm: number;
  dpi: number;
  previews: boolean;
  quiet?: boolean;
}

/** Page geometry in millimetres for the supported album formats. */
const PAGE_FORMATS: Record<string, { width: number; height: number; label: string }> = {
  'a4-landscape': { width: 297, height: 210, label: 'A4 landscape' },
  'a4-portrait': { width: 210, height: 297, label: 'A4 portrait' },
  square30: { width: 300, height: 300, label: '30×30 cm square' },
  square20: { width: 200, height: 200, label: '20×20 cm square' },
  'us-letter': { width: 279.4, height: 215.9, label: 'US Letter landscape' },
};

/** How many photos each layout places, and their relative widths. */
const LAYOUTS: Record<string, { count: number; weights: number[] }> = {
  single: { count: 1, weights: [1] },
  pair: { count: 2, weights: [1, 1] },
  trio: { count: 3, weights: [1.35, 1, 1] },
  quad: { count: 4, weights: [1, 1, 1, 1] },
  collage: { count: 5, weights: [1.4, 1, 1, 1, 1] },
};

/**
 * Plan the album: read album.json, resolve the photo list, choose a layout per
 * spread, crop every photo to its slot, and return the data the template needs.
 */
export async function buildAlbum(input: BuildAlbumInput): Promise<AlbumPlan> {
  const config = loadConfig();
  const started = Date.now();
  const album = (input.data || {}) as Record<string, unknown>;

  /* --- photo list ------------------------------------------------------- */
  const photosFromData = Array.isArray(album.photos) ? album.photos.filter((p): p is string => typeof p === 'string') : [];
  const folder = input.photosDir;
  let sources: string[] = [];

  if (photosFromData.length) {
    const base = input.baseDir || (input.source === 'stdin' ? process.cwd() : path.dirname(path.resolve(input.source)));
    sources = photosFromData.map((p) => (path.isAbsolute(p) ? p : path.resolve(base, p)));
  } else if (folder) {
    const entries = (await fs.readdir(folder))
      .filter((f) => /\.(jpe?g|png|webp|tif?f|heic)$/i.test(f) && !f.startsWith('.'))
      .sort();
    sources = entries.map((f) => path.join(folder, f));
  }

  if (!sources.length) {
    throw new StudioError('no photos found for the album',
      'Pass --photos <folder> (JPEG/PNG/WebP/TIFF) or list paths in album.json.');
  }
  const missing = sources.filter((f) => !existsSync(f));
  if (missing.length === sources.length) {
    throw new StudioError(`none of the ${sources.length} photo paths exist`, `First missing: ${missing[0]}`);
  }
  sources = sources.filter((f) => existsSync(f));

  /* --- page geometry ---------------------------------------------------- */
  const formatKey = String(album.page || album.format || 'a4-landscape');
  const format = PAGE_FORMATS[formatKey];
  if (!format) {
    throw new StudioError(`unknown album page format "${formatKey}"`,
      `Available: ${Object.keys(PAGE_FORMATS).join(', ')}`);
  }
  const bleed = Math.max(0, Math.min(10, input.bleedMm || 0));
  const dpi = Math.max(150, Math.min(600, input.dpi || 300));
  const mmToPx = (mm: number) => Math.round((mm / 25.4) * dpi);

  /* --- output location -------------------------------------------------- */
  const outDir = input.outDir
    || path.join(config.outputRoot, 'wedding-album',
      `${slugify(String(album.title || album.couple || 'album'))}-${timestamp()}`);
  await ensureDir(outDir);
  assertDiskSpace(outDir, 'an album build');

  const workDir = path.join(ROOT, 'work/albums', shortHash(outDir + sources.join(',')));
  await ensureDir(workDir);

  /* --- layout plan ------------------------------------------------------ */
  const photoLayout = String(album.photoLayout || album.layout || 'auto');
  const spreads: Array<{ kind: AlbumSpread['kind']; layout: AlbumSpread['layout']; files: string[] }> = [];

  spreads.push({ kind: 'cover', layout: 'single', files: [sources[0]] });

  const rest = sources.slice(1);
  const hasDedication = album.dedication !== false;
  const dedicationText = typeof album.dedication === 'string' ? album.dedication : '';
  if (hasDedication || dedicationText) {
    spreads.push({ kind: 'dedication', layout: 'single', files: rest.length ? [rest.shift() as string] : [] });
  }

  const bodyPhotos = [...rest];
  let closingPhoto: string | null = null;
  if (album.finalPhoto !== false && bodyPhotos.length > 10) {
    // Keep the last photo for the closing page.
    closingPhoto = bodyPhotos.pop() as string;
  }

  let i = 0;
  while (i < bodyPhotos.length) {
    const remaining = bodyPhotos.length - i;
    let layout: AlbumSpread['layout'];
    if (photoLayout !== 'auto' && LAYOUTS[photoLayout]) {
      layout = photoLayout as AlbumSpread['layout'];
    } else if (remaining >= 5) layout = 'collage';
    else if (remaining === 4) layout = 'quad';
    else if (remaining === 3) layout = 'trio';
    else if (remaining === 2) layout = 'pair';
    else layout = 'single';
    const count = LAYOUTS[layout].count;
    spreads.push({ kind: 'photos', layout, files: bodyPhotos.slice(i, i + count) });
    i += count;
  }

  spreads.push({ kind: 'thanks', layout: 'single', files: closingPhoto ? [closingPhoto] : [] });

  /* --- crop every photo to its slot (face-aware) ------------------------ */
  const cropJobs: Array<{ in: string; out: string; width: number; height: number; headroom: number }> = [];
  const slotGeometry: Array<{ spread: number; index: number; layout: AlbumSpread['layout'] }> = [];

  const contentWidthMm = format.width - 2 * bleed - 2 * Number(album.marginMm ?? 14);
  const contentHeightMm = format.height - 2 * bleed - 2 * Number(album.marginMm ?? 14);

  spreads.forEach((spread, spreadIndex) => {
    if (!spread.files.length) return;
    if (spread.kind === 'cover' || spread.kind === 'thanks' || spread.kind === 'dedication') {
      spread.files.forEach((file, index) => {
        // Covers and closing pages use the full page (bleed included).
        cropJobs.push({
          in: file,
          out: path.join(workDir, `s${String(spreadIndex).padStart(2, '0')}-${index}.jpg`),
          width: mmToPx(format.width), height: mmToPx(format.height), headroom: 0.5,
        });
        slotGeometry.push({ spread: spreadIndex, index, layout: spread.layout });
      });
      return;
    }
    const weights = LAYOUTS[spread.layout].weights;
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const gapMm = 4;
    spread.files.forEach((file, index) => {
      const weight = weights[index] ?? 1;
      const slotWidthMm = (contentWidthMm - gapMm * (spread.files.length - 1)) * (weight / totalWeight);
      const slotHeightMm = spread.layout === 'pair' || spread.layout === 'trio'
        ? (contentHeightMm - gapMm) / 2
        : contentHeightMm;
      cropJobs.push({
        in: file,
        out: path.join(workDir, `s${String(spreadIndex).padStart(2, '0')}-${index}.jpg`),
        width: mmToPx(slotWidthMm), height: mmToPx(slotHeightMm), headroom: 0.45,
      });
      slotGeometry.push({ spread: spreadIndex, index, layout: spread.layout });
    });
  });

  const cropReport = await runCrops(cropJobs, input.quiet);

  /* --- template data ---------------------------------------------------- */
  const pageData = spreads.map((spread, spreadIndex) => {
    const geometry = slotGeometry.filter((g) => g.spread === spreadIndex);
    return {
      kind: spread.kind,
      layout: spread.layout,
      photos: geometry.map((g) => cropJobs.find((j) => j.out === path.join(workDir, `s${String(spreadIndex).padStart(2, '0')}-${g.index}.jpg`))?.out),
    };
  });

  const templateData = {
    title: album.title ?? album.couple ?? 'Wedding Album',
    couple: album.couple ?? '',
    subtitle: album.subtitle ?? '',
    date: album.date ?? '',
    venue: album.venue ?? '',
    dedicationText: typeof album.dedication === 'string' ? album.dedication : (album.dedicationText ?? ''),
    thanksText: album.thanksText ?? '',
    page: { format: formatKey, label: format.label, widthMm: format.width, heightMm: format.height, bleedMm: bleed, marginMm: Number(album.marginMm ?? 14) },
    dpi,
    pages: pageData,
    brandFooter: album.footer ?? '',
    variant: 1,
  };

  const previewFiles = input.previews
    ? pageData.map((_, i) => path.join(outDir, `page-${String(i + 1).padStart(2, '0')}.jpg`))
    : [];

  return {
    templateData,
    spreads: spreads.map((s, index) => ({
      kind: s.kind, photos: pageData[index].photos.filter(Boolean) as string[],
      faces: [], layout: s.layout,
    })),
    pdfFile: path.join(outDir, `${slugify(String(album.title || album.couple || 'album'))}.pdf`),
    previewFiles,
    photoCount: sources.length,
    cropReport: { ...cropReport, ms: Date.now() - started },
  };
}

/** Run every crop in one Python process and summarise the result. */
async function runCrops(jobs: Array<{ in: string; out: string; width: number; height: number; headroom: number }>, quiet = false):
  Promise<{ faces: number; fallbacks: number; files: number }> {
  if (!jobs.length) return { faces: 0, fallbacks: 0, files: 0 };
  const config = loadConfig();
  if (!existsSync(config.python.venv)) {
    throw new StudioError(`the face-crop helper needs the studio venv: ${config.python.venv}`,
      'Update config.json → python.venv if the studio moved.');
  }
  const workDir = path.dirname(jobs[0].out);
  const manifest = path.join(workDir, 'crop-jobs.json');
  const reportFile = path.join(workDir, 'crop-report.json');
  await fs.writeFile(manifest, JSON.stringify(jobs.map((j) => ({ ...j, force: true })), null, 2));

  const argv = [
    path.join(ROOT, 'src/helpers/facecrop.py'),
    'batch',
    '--manifest', manifest,
    '--report', reportFile,
  ];
  try {
    // One interpreter start for the whole album (cv2 import is ~1 s).
    await runFile(config.python.venv, argv, { maxBuffer: 16 * 1024 * 1024, timeout: 600000 });
  } catch (err) {
    const detail = (err as { stderr?: string }).stderr?.trim().split('\n').slice(-3).join(' ') || (err as Error).message;
    throw new StudioError(`face-aware cropping failed: ${detail}`,
      'Check that opencv-python-headless and the YuNet model are present (studio doctor).');
  }

  let reports: Array<{ faces?: number; mode?: string; error?: string }> = [];
  try {
    reports = JSON.parse(await fs.readFile(reportFile, 'utf8'));
  } catch { /* fall through to zeroes */ }

  const faces = reports.reduce((sum, r) => sum + (r.faces || 0), 0);
  const fallbacks = reports.filter((r) => r.mode === 'fallback-center-top').length;
  const errors = reports.filter((r) => r.error);
  if (errors.length && !quiet) {
    process.emitWarning(`${errors.length} photo(s) could not be cropped: ${errors[0].error}`);
  }
  return { faces, fallbacks, files: jobs.length };
}

/** Human summary for the CLI. */
export function describePlan(plan: AlbumPlan): string {
  return `${plan.spreads.length} spreads · ${plan.photoCount} photos · ` +
    `${plan.cropReport.faces} faces found · ${plan.cropReport.fallbacks} centre-crop fallback(s)`;
}

export { PAGE_FORMATS, LAYOUTS };
