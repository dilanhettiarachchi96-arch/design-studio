/**
 * Asset-safety gate — default-deny licence check for client exports.
 *
 * Any local file path referenced by a design's DATA JSON (e.g. `hero.src`,
 * `cast[].src`, album photos) must exist in ASSETS_MANIFEST.json with
 * `commercial_safe: true`. Unknown / unverified / proof-only assets BLOCK the
 * render unless the caller explicitly passes `--allow-proof-only` (internal
 * proof renders only — never client work).
 *
 * Manifest: <studio>/ASSETS_MANIFEST.json (regenerate with
 * ../tools/build_asset_manifest.py after asset moves).
 *
 * v1 limitation (documented): only DATA JSON string paths are scanned; template
 * CSS/HTML-internal references (fonts, brand marks) are not. Fonts are all
 * cleared in the manifest already.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, StudioError } from './util.ts';

interface ManifestEntry {
  path: string;
  commercial_safe: boolean;
  licence?: string;
  flag?: string;
  source?: string;
}
interface Manifest {
  counts?: Record<string, number>;
  entries: ManifestEntry[];
}

let manifest: Map<string, ManifestEntry> | null | undefined;

function loadManifest(): Map<string, ManifestEntry> | null {
  if (manifest !== undefined) return manifest;
  const file = path.join(ROOT, 'ASSETS_MANIFEST.json');
  if (!existsSync(file)) {
    console.warn('⚠ asset gate inactive: ASSETS_MANIFEST.json missing — run tools/build_asset_manifest.py');
    manifest = null;
    return manifest;
  }
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  manifest = new Map((parsed.entries || []).map((e) => [e.path, e]));
  return manifest;
}

function collectPaths(value: unknown, baseDir: string, out: Set<string>): void {
  if (typeof value === 'string') {
    if (!value.includes('/') || /^https?:|^data:/i.test(value)) return;
    const abs = path.isAbsolute(value) ? value : path.resolve(baseDir, value);
    if (existsSync(abs)) out.add(abs);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectPaths(v, baseDir, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) collectPaths(v, baseDir, out);
  }
}

/** Throws StudioError when the data references any non-safe asset. */
export function assertAssetsSafe(data: unknown, baseDir: string, allowProofOnly: boolean): void {
  const map = loadManifest();
  if (!map) return;
  const used = new Set<string>();
  collectPaths(data, baseDir, used);
  const violations: string[] = [];
  for (const abs of used) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    if (rel.startsWith('..')) continue; // outside the studio root — not ours to check
    if (rel.startsWith('examples/')) continue; // internal sample fixtures — never client content
    const entry = map.get(rel);
    if (!entry) {
      violations.push(`${rel} — not in ASSETS_MANIFEST.json (unverified)`);
      continue;
    }
    if (!entry.commercial_safe) {
      violations.push(`${rel} — ${entry.flag || entry.licence || 'not cleared for client use'}`);
    }
  }
  if (!violations.length) return;
  const list = violations.map((v) => `  - ${v}`).join('\n');
  if (allowProofOnly) {
    console.warn(
      `⚠⚠ PROOF-ONLY EXPORT — this render uses non-safe asset(s) and must NOT go to a client:\n${list}\n` +
        '  (continuing because --allow-proof-only was passed)',
    );
    return;
  }
  throw new StudioError(
    `client export blocked — non-safe asset(s) in use:\n${list}`,
    'Replace them with cleared assets, or pass --allow-proof-only for INTERNAL proof renders only (never client work).',
  );
}
