/**
 * PDF ground truth, parsed in Node — no subprocess, no external binary.
 *
 * The self-tests and `studio doctor` need to *prove* things about a rendered
 * PDF rather than assert them: the real page size in millimetres, the real page
 * count, and whether the Sinhala/Tamil faces are genuinely embedded (not merely
 * referenced — a print shop cannot work with a non-embedded script font).
 *
 * The inspector reads the PDF's object structure directly:
 *   /MediaBox            -> page size in points -> mm
 *   /Type /Page          -> page count
 *   /Type /Font objects  -> /BaseFont name, resolved /FontDescriptor,
 *                           /FontFile|FontFile2|FontFile3 => embedded
 *   /Subtype /Image      -> image count (photos really made it into the file)
 *
 * Reading is confined to the studio's own output/work roots: this module
 * inspects files the studio produced, it is not a general file reader.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ROOT, loadConfig } from './util.ts';

export interface PdfFontInfo {
  name: string;
  subtype: string;
  embedded: boolean;
  /** True when the font carries a /ToUnicode map (text is copy/searchable). */
  unicode: boolean;
}

export interface PdfSummary {
  available: boolean;
  file: string;
  bytes?: number;
  pages?: number;
  pageSize?: string;
  pageSizeMm?: { width: number; height: number };
  fonts?: PdfFontInfo[];
  embeddedFonts?: string[];
  nonEmbeddedFonts?: string[];
  images?: number;
  method: 'parser';
  error?: string;
}

const PT_TO_MM = 25.4 / 72;

/* --------------------------------------------------------------- regexes --- */
const RE_OBJECT = /(\d+)\s+(\d+)\s+obj\b([\s\S]*?)\bendobj\b/g;
const RE_PAGE = /\/Type\s*\/Page(?![a-zA-Z])/g;
const RE_MEDIABOX = /\/MediaBox\s*\[\s*([\d.\-]+)\s+([\d.\-]+)\s+([\d.\-]+)\s+([\d.\-]+)\s*\]/;
const RE_IS_FONT = /\/Type\s*\/Font\b/;
const RE_BASEFONT = /\/BaseFont\s*\/([^\s/<>[\]()]+)/;
const RE_SUBTYPE = /\/Subtype\s*\/([A-Za-z0-9]+)/;
const RE_TOUNICODE = /\/ToUnicode\b/;
const RE_FONTPROGRAM = /\/FontFile[23]?\b/;
const RE_DESCRIPTOR = /\/FontDescriptor\s+(\d+)\s+\d+\s+R/;
const RE_DESCENDANTS = /\/DescendantFonts\s*\[\s*(\d+)\s+\d+\s+R/;
const RE_IMAGE = /\/Subtype\s*\/Image\b/g;

/** Roots the inspector may read from. Overridable for tests, never from data. */
export function allowedRoots(extra: string[] = []): string[] {
  return [
    loadConfig().outputRoot,
    path.join(ROOT, 'work'),
    path.join(ROOT, 'tests'),
    path.join(os.tmpdir(), 'studio-design'),
    ...extra,
  ].map((r) => path.resolve(r));
}

function withinAnyRoot(file: string, roots: string[]): boolean {
  return roots.some((root) => file === root || file.startsWith(root + path.sep));
}

/** PDF name objects may be escaped; make a display-safe name. */
function cleanName(raw: string): string {
  return raw.replace(/^\/+/, '')
    .replace(/#([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .trim();
}

export function inspectPdf(file: string, opts: { allowRoots?: string[] } = {}): PdfSummary {
  const roots = opts.allowRoots?.map((r) => path.resolve(r)) ?? allowedRoots();
  const resolved = path.resolve(file);
  if (!withinAnyRoot(resolved, roots)) {
    return {
      available: false, file: resolved, method: 'parser',
      error: `refusing to read ${resolved}: outside the studio output/work roots`,
    };
  }

  let buffer: Buffer;
  try {
    const st = statSync(resolved);
    if (!st.isFile()) return { available: false, file: resolved, method: 'parser', error: 'not a file' };
    buffer = readFileSync(resolved);
  } catch (err) {
    return { available: false, file: resolved, method: 'parser', error: (err as Error).message };
  }

  // latin1 keeps a 1:1 byte->char mapping, so PDF structural ASCII survives intact.
  const text = buffer.toString('latin1');
  if (!text.startsWith('%PDF-')) {
    return { available: false, file: resolved, bytes: buffer.byteLength, method: 'parser',
             error: 'not a PDF (no %PDF header)' };
  }

  /* --- object table: <num> <gen> obj ... endobj ------------------------------ */
  const objects = new Map<number, string>();
  for (const match of text.matchAll(RE_OBJECT)) objects.set(Number(match[1]), match[3]);

  /* --- pages and media box --------------------------------------------------- */
  const pageMatches = text.match(RE_PAGE);
  const pages = pageMatches ? pageMatches.length : undefined;

  const mb = text.match(RE_MEDIABOX);
  let pageSizeMm: PdfSummary['pageSizeMm'];
  let pageSize: string | undefined;
  if (mb) {
    const w = parseFloat(mb[3]) - parseFloat(mb[1]);
    const h = parseFloat(mb[4]) - parseFloat(mb[2]);
    pageSizeMm = {
      width: Math.round(w * PT_TO_MM * 10) / 10,
      height: Math.round(h * PT_TO_MM * 10) / 10,
    };
    pageSize = `${w} x ${h} pts`;
  }

  /* --- fonts, with descriptor resolution ------------------------------------ */
  const fonts: PdfFontInfo[] = [];
  const seen = new Set<string>();

  const descriptorCarriesProgram = (ref: RegExpMatchArray | null): boolean => {
    if (!ref) return false;
    const desc = objects.get(Number(ref[1]));
    return !!desc && RE_FONTPROGRAM.test(desc);
  };

  for (const body of objects.values()) {
    if (!RE_IS_FONT.test(body)) continue;
    const base = body.match(RE_BASEFONT);
    if (!base) continue;
    const subtype = body.match(RE_SUBTYPE)?.[1] || 'unknown';

    let embedded = RE_FONTPROGRAM.test(body) || descriptorCarriesProgram(body.match(RE_DESCRIPTOR));
    if (!embedded) {
      const descendants = body.match(RE_DESCENDANTS);
      const cid = descendants ? objects.get(Number(descendants[1])) : undefined;
      if (cid) {
        embedded = RE_FONTPROGRAM.test(cid) || descriptorCarriesProgram(cid.match(RE_DESCRIPTOR));
      }
    }

    const name = cleanName(base[1]);
    const key = `${name}|${subtype}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fonts.push({
      name, subtype, embedded,
      unicode: RE_TOUNICODE.test(body) || subtype === 'Type0',
    });
  }

  /* --- images ---------------------------------------------------------------- */
  const imageMatches = text.match(RE_IMAGE);

  return {
    available: true,
    file: resolved,
    bytes: buffer.byteLength,
    pages,
    pageSize,
    pageSizeMm,
    fonts,
    embeddedFonts: fonts.filter((f) => f.embedded).map((f) => f.name),
    nonEmbeddedFonts: fonts.filter((f) => !f.embedded).map((f) => f.name),
    images: imageMatches ? imageMatches.length : 0,
    method: 'parser',
  };
}

/** One-line verdict used in CLI and test output. */
export function pdfVerdict(s: PdfSummary): string {
  if (!s.available) return `PDF not readable (${s.error})`;
  const size = s.pageSizeMm ? `${s.pageSizeMm.width}×${s.pageSizeMm.height} mm` : s.pageSize || 'unknown size';
  const emb = s.embeddedFonts?.length || 0;
  const non = s.nonEmbeddedFonts?.length || 0;
  return `${s.pages ?? '?'} page(s), ${size}, ${emb} embedded font${emb === 1 ? '' : 's'}` +
         (non ? `, ${non} NOT embedded` : '') +
         (s.images !== undefined ? `, ${s.images} image${s.images === 1 ? '' : 's'}` : '');
}

/** True when every face used is embedded and the expected families are present. */
export function pdfPassesForPrint(s: PdfSummary, expectFamilies: string[] = []): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (!s.available) return { ok: false, problems: [s.error || 'unreadable'] };
  if (!s.pages) problems.push('no pages found');
  if (s.nonEmbeddedFonts?.length) problems.push(`fonts not embedded: ${s.nonEmbeddedFonts.join(', ')}`);
  for (const fam of expectFamilies) {
    const hit = (s.fonts || []).some((f) =>
      f.name.replace(/^[A-Z]{6}\+/, '').toLowerCase().includes(fam.toLowerCase()));
    if (!hit) problems.push(`expected font family "${fam}" not present in the PDF`);
  }
  return { ok: problems.length === 0, problems };
}
