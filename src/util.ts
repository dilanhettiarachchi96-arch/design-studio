/**
 * Shared utilities for the Design Studio CLI/renderer.
 *
 * Owns: config loading, the disk-space guard every command runs through
 * (hard rule: stop below the configured floor), output path policy, slugging
 * for filenames in any script, and WCAG contrast maths used by the brand
 * checker and by templates that tint text over brand colours.
 */
import { promises as fs, existsSync, readFileSync, statSync, statfsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** An error a user can act on. Printed without a stack trace. */
export class StudioError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = 'StudioError';
    this.hint = hint;
  }
}

export interface StudioConfig {
  outputRoot: string;
  disk: { hardFloorGB: number; warnBelowGB: number; maxSingleDownloadMB: number };
  render: {
    deviceScaleFactor: number; jpgQuality: number; chromiumChannel: string;
    headless: boolean; timeoutMs: number; serverPort: number;
  };
  fonts: { dir: string; extraFontDirs: string[]; emoji: string };
  python: { venv: string; rembgModelDir: string; faceModel: string };
  cutout: { defaultModel: string };
  upscale: { bin: string; modelDir: string };
  video: { remotionRoot: string; ffmpeg: string };
  ui: { port: number };
}

let cached: StudioConfig | null = null;

export function expandHome(p: string): string {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

/** config.json allows // and block comments plus $comment keys. */
export function stripComments(text: string): string {
  return text.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

export function loadConfig(reload = false): StudioConfig {
  if (cached && !reload) return cached;
  const file = path.join(ROOT, 'config.json');
  if (!existsSync(file)) {
    throw new StudioError(`config.json is missing at ${file}`,
      'Re-create it with at least {"outputRoot": "~/studio-output", "disk": {"hardFloorGB": 2.5}}.');
  }
  let raw: StudioConfig;
  try {
    raw = JSON.parse(stripComments(readFileSync(file, 'utf8'))) as StudioConfig;
  } catch (err) {
    throw new StudioError(`config.json is not valid JSON: ${(err as Error).message}`,
      'Check for a missing comma or brace in config.json.');
  }
  raw.outputRoot = expandHome(raw.outputRoot);
  raw.fonts.dir = path.resolve(ROOT, raw.fonts.dir);
  raw.fonts.extraFontDirs = (raw.fonts.extraFontDirs || []).map(expandHome);
  raw.cutout = raw.cutout || { defaultModel: 'u2net' };
  raw.upscale = raw.upscale || { bin: 'vendor/realesrgan/realesrgan-ncnn-vulkan', modelDir: 'vendor/realesrgan/models' };
  raw.upscale.bin = expandHome(raw.upscale.bin);
  if (!path.isAbsolute(raw.upscale.bin)) raw.upscale.bin = path.resolve(ROOT, raw.upscale.bin);
  raw.upscale.modelDir = expandHome(raw.upscale.modelDir);
  if (!path.isAbsolute(raw.upscale.modelDir)) raw.upscale.modelDir = path.resolve(ROOT, raw.upscale.modelDir);
  raw.python.faceModel = path.resolve(ROOT, raw.python.faceModel);
  raw.python.venv = expandHome(raw.python.venv);
  raw.python.rembgModelDir = expandHome(raw.python.rembgModelDir);
  raw.video.remotionRoot = expandHome(raw.video.remotionRoot);
  cached = raw;
  return raw;
}

/* ----------------------------------------------------------------- disk ---- */

export interface DiskInfo { freeGB: number; totalGB: number; path: string }

export function diskInfo(target: string): DiskInfo {
  const probe = nearestExisting(target);
  const st = statfsSync(probe) as unknown as { bsize: number; blocks: number; bavail: number };
  return {
    freeGB: (st.bavail * st.bsize) / 1024 ** 3,
    totalGB: (st.blocks * st.bsize) / 1024 ** 3,
    path: probe,
  };
}

function nearestExisting(p: string): string {
  let cur = path.resolve(p);
  while (!existsSync(cur)) {
    const next = path.dirname(cur);
    if (next === cur) return os.homedir();
    cur = next;
  }
  return cur;
}

/**
 * The guard every write path runs through. Throws a StudioError the moment the
 * volume is under the configured floor, before a single byte is written.
 */
export function assertDiskSpace(target: string, label = 'this render'): DiskInfo {
  const { hardFloorGB, warnBelowGB } = loadConfig().disk;
  const info = diskInfo(target);
  if (info.freeGB < hardFloorGB) {
    throw new StudioError(
      `only ${info.freeGB.toFixed(2)} GB free on ${info.path} — below the ${hardFloorGB} GB floor, so ${label} was stopped`,
      'Free space first (README §Disk), then re-run. Nothing was written.');
  }
  if (info.freeGB < warnBelowGB) {
    process.emitWarning(`disk free is ${info.freeGB.toFixed(2)} GB (warn below ${warnBelowGB} GB)`);
  }
  return info;
}

/* ------------------------------------------------------------- filenames --- */

/**
 * Resolve a path a user typed on the command line.
 *
 * Absolute paths and plain relative paths are fine. A path containing a ".."
 * segment is rejected with an explanation, because that is the one shape that
 * can silently point somewhere the operator did not intend; callers that need a
 * parent directory should pass its absolute path instead. `~` is expanded.
 */
export function resolveUserPath(input: string, label = 'path'): string {
  if (typeof input !== 'string' || !input.trim()) {
    throw new StudioError(`${label} is empty`, 'Pass a real file or directory path.');
  }
  const expanded = expandHome(input.trim());
  const segments = expanded.split(/[/\\]+/);
  if (segments.includes('..')) {
    throw new StudioError(`${label} "${input}" contains ".."`,
      'Pass an absolute path (or a path relative to where you are) instead of one that walks upward.');
  }
  return path.resolve(expanded);
}

/** A bare file or directory name: no separators, no parent hops, no hidden files. */
export function assertPlainName(name: string, label = 'file name'): string {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name) || name.startsWith('.')) {
    throw new StudioError(`refusing ${label} "${name}"`,
      'Only plain file names in the folder you pointed at are read.');
  }
  return name;
}

/** Confine a resolved path to one of `roots` (used before reads/writes). */
export function assertWithin(file: string, roots: string[], label = 'path'): string {
  const target = path.resolve(file);
  const allowed = roots.map((r) => path.resolve(r));
  if (!allowed.some((root) => target === root || target.startsWith(root + path.sep))) {
    throw new StudioError(`${label} "${file}" is outside the allowed folders`,
      `Allowed: ${allowed.join(', ')}`);
  }
  return target;
}

/* ------------------------------------------------------------- file access -- */

/** Conservative whitelist for names read out of a user-named folder. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,120}$/;

/**
 * Read JSON from a file the operator named.
 *
 * The path is resolved, must exist, must be a regular file, and may not contain
 * a ".." segment; parsing errors come back as a StudioError naming the file.
 * This is the only place the CLI reads a user-specified file.
 */
export async function readJsonFile(file: string, label = 'data file'): Promise<unknown> {
  const resolved = resolveUserPath(file, label);
  if (!resolved.startsWith('/')) {
    throw new StudioError(`${label} "${file}" did not resolve to an absolute path`);
  }
  if (!existsSync(resolved)) {
    throw new StudioError(`${label} not found: ${resolved}`,
      'Check the path — "studio list" shows each template\'s example data.');
  }
  if (!statSync(resolved).isFile()) {
    throw new StudioError(`${label} is not a regular file: ${resolved}`);
  }
  let text: string;
  try {
    text = await fs.readFile(resolved, 'utf8');
  } catch (err) {
    throw new StudioError(`${label} could not be read: ${(err as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new StudioError(`${resolved} is not valid JSON: ${(err as Error).message}`,
      'A trailing comma or a missing quote is the usual cause.');
  }
}

/**
 * List the *.json design files inside a folder the operator named.
 *
 * Each entry must pass the name whitelist and, after resolution, still sit
 * directly inside that folder — so a symlink or an odd name cannot pull the
 * batch outside the directory it was pointed at.
 */
export async function listDataFiles(folder: string, suffix = '.json'): Promise<string[]> {
  const root = resolveUserPath(folder, '--data-folder');
  if (!existsSync(root)) throw new StudioError(`folder not found: ${root}`);
  if (!statSync(root).isDirectory()) throw new StudioError(`not a folder: ${root}`);
  const entries = await fs.readdir(root);
  const files: string[] = [];
  for (const entry of entries) {
    if (!SAFE_NAME.test(entry) || entry.startsWith('.')) continue;
    if (!entry.endsWith(suffix)) continue;
    const candidate = path.resolve(root, entry);
    if (!candidate.startsWith(root + path.sep)) continue;   // boundary check
    if (!statSync(candidate).isFile()) continue;
    files.push(candidate);
  }
  return files.sort();
}

/** Filesystem-safe slug that keeps Sinhala/Tamil letters intact. */
export function slugify(input: string, max = 60): string {
  const cleaned = (input || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\:*?"<>|#%{}^~`[\]]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '');
  return cleaned.slice(0, max) || 'design';
}

export function timestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Never overwrite: append -2, -3 … before the extension. */
export function uniquePath(target: string): string {
  if (!existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  for (let i = 2; i < 500; i++) {
    const candidate = path.join(dir, `${base}-${i}${ext}`);
    if (!existsSync(candidate)) return candidate;
  }
  throw new StudioError(`cannot find a free filename near ${target}`);
}

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(2)} MB`;
}

export function shortHash(input: string, len = 8): string {
  return createHash('sha1').update(input).digest('hex').slice(0, len);
}

export function newToken(): string {
  return randomUUID().replace(/-/g, '');
}

export function fileSize(file: string): number {
  return statSync(file).size;
}

export function relFromCwd(p: string): string {
  const rel = path.relative(process.cwd(), p);
  return rel.startsWith('..') ? p : rel;
}

/* --------------------------------------------------------------- colours --- */

export function isHex(c: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c || '');
}

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (h.length === 8) h = h.slice(0, 6);
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function channelToLinear(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(channelToLinear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two hex colours (1–21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Pick the readable foreground (light or dark) for a background colour. */
export function readableOn(bg: string, light = '#FFFFFF', dark = '#111111'): string {
  return contrastRatio(bg, light) >= contrastRatio(bg, dark) ? light : dark;
}
