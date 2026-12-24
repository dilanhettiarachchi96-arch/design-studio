/**
 * Brand kits: loading, schema validation, and the checks that catch the mistakes
 * people actually make (a colour that isn't hex, a font family that isn't
 * bundled, a logo file that doesn't exist, unreadable text on the brand colour).
 *
 * Adding a brand = create brands/<id>/ with brand.json + logo files. Nothing here
 * needs editing, and templates never hardcode a brand.
 *
 * Path safety: every path that comes from user input (a brand id, a file name
 * inside a brand folder, a template name) goes through safeJoin(), which refuses
 * anything that would resolve outside its root.
 */
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT, StudioError, contrastRatio } from './util.ts';
import { validate, formatIssues, type Schema } from './validate.ts';

/** Brand ids are folder names: lowercase, digits, dashes. No separators, no dots. */
export const BRAND_ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
/** Template ids follow the same shape so they can never escape templates/. */
export const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
/** Ads2 template ids ("T01".."T24") live under templates/ads2/<id>/. */
export const ADS2_TEMPLATE_RE = /^T\d{2}$/;

/** The directory that holds a template's files (flat templates/ or nested templates/ads2/). */
export function templateDir(id: string): string {
  return ADS2_TEMPLATE_RE.test(id)
    ? path.join(ROOT, 'templates', 'ads2', id)
    : path.join(ROOT, 'templates', id);
}

/** The URL path a template is served under (mirrors the directory layout). */
export function templateUrlPath(id: string): string {
  return ADS2_TEMPLATE_RE.test(id) ? `ads2/${id}` : id;
}

/**
 * Join `unsafe` onto `root` and refuse the result if it leaves `root`.
 * This is the single choke point for user-supplied path fragments.
 */
export function safeJoin(root: string, unsafe: string, label = 'path'): string {
  const base = path.resolve(root);
  const target = path.resolve(base, unsafe);
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new StudioError(`${label} "${unsafe}" points outside ${base}`,
      'Only files inside the studio folder are readable — remove any ".." or absolute path.');
  }
  return target;
}

/** Brand ids never contain a separator, so this is belt-and-braces. */
export function assertBrandId(id: string): string {
  if (!BRAND_ID_RE.test(id || '')) {
    throw new StudioError(`"${id}" is not a valid brand id`,
      'Brand ids are lowercase letters, digits and dashes (2–41 chars), e.g. "elms" — they match the folder name under design/brands.');
  }
  return id;
}

export function assertTemplateId(id: string): string {
  if (!(TEMPLATE_ID_RE.test(id || '') || ADS2_TEMPLATE_RE.test(id || ''))) {
    throw new StudioError(`"${id}" is not a valid template name`,
      'Template names are lowercase letters, digits and dashes, e.g. "news-og" — or an ads2 id like "T01".');
  }
  return id;
}

/** A file name inside a kit folder: a plain basename, no directories. */
function assertPlainFileName(name: string, label: string): string {
  if (!name || name.includes('/') || name.includes('\\') || name === '..' || name.startsWith('.')) {
    throw new StudioError(`${label} must be a plain file name inside the brand folder (got "${name}")`,
      'Point it at a file such as logo.svg that sits directly in brands/<id>/.');
  }
  return name;
}

export interface BrandColors {
  primary: string; secondary: string; bg: string; text: string; accent: string;
  onPrimary?: string;
}

export interface BrandFonts {
  heading: string; body: string; latin: string; display?: string; mono?: string; serif?: string;
}

export interface Brand {
  id: string;
  displayName: string;
  shortName?: string;
  tagline?: string;
  logo: string;
  logoLight?: string;
  logoMode?: 'mark+text' | 'lockup';
  colors: BrandColors;
  fonts: BrandFonts;
  languages: string[];
  contact?: Record<string, string>;
  style?: { radius?: number; shadow?: string; overlay?: string };
  /** Absolute directory this kit was loaded from. */
  dir: string;
}

export interface FontManifest {
  families: Record<string, {
    file: string; weights: [number, number]; variable: boolean;
    scripts: string[]; license: string; source: string;
  }>;
}

let fontCache: FontManifest | null = null;

export async function loadFontManifest(): Promise<FontManifest> {
  if (fontCache) return fontCache;
  const file = path.join(ROOT, 'assets/fonts/manifest.json');
  fontCache = JSON.parse(await fs.readFile(file, 'utf8')) as FontManifest;
  return fontCache;
}

export async function fontFamilyNames(): Promise<string[]> {
  return Object.keys((await loadFontManifest()).families);
}

export function brandsDir(): string {
  return path.join(ROOT, 'brands');
}

/** Brand ids = folder names that actually contain a brand.json. */
export async function listBrandIds(): Promise<string[]> {
  const dir = brandsDir();
  if (!existsSync(dir)) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const ids: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || !BRAND_ID_RE.test(e.name)) continue;
    if (existsSync(path.join(dir, e.name, 'brand.json'))) ids.push(e.name);
  }
  return ids.sort();
}

/**
 * Load and fully validate one brand kit.
 * Errors are StudioError with a hint — never a raw ENOENT or SyntaxError.
 */
export async function loadBrand(id: string): Promise<{ brand: Brand; warnings: string[] }> {
  assertBrandId(id);
  const dir = safeJoin(brandsDir(), id, 'brand id');
  const file = path.join(dir, 'brand.json');
  if (!existsSync(file)) {
    const available = await listBrandIds();
    throw new StudioError(`brand kit "${id}" not found at brands/${id}/brand.json`,
      available.length ? `Available brands: ${available.join(', ')}` : 'No brand kits exist yet.');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    throw new StudioError(`brands/${id}/brand.json is not valid JSON: ${(err as Error).message}`,
      'A trailing comma or a missing quote is the usual cause.');
  }

  const schema = await loadBrandSchema();
  const issues = validate(raw, schema);
  if (issues.length) {
    throw new StudioError(`brands/${id}/brand.json failed validation:\n${formatIssues(issues)}`,
      'See design/BRANDS.md for the full field list.');
  }
  const brand = raw as Brand;
  const warnings: string[] = [];

  if (brand.id !== id) {
    warnings.push(`brand.json says id "${brand.id}" but the folder is "${id}" — using the folder name`);
    brand.id = id;
  }

  /* Logo files must exist and must stay inside the kit folder. */
  for (const [key, rel] of [['logo', brand.logo], ['logoLight', brand.logoLight]] as const) {
    if (!rel) continue;
    const name = assertPlainFileName(rel, `${key}`);
    const target = safeJoin(dir, name, `${key} file`);
    if (!existsSync(target)) {
      throw new StudioError(`brands/${id}/${name} (brand.${key}) does not exist`,
        `Put the file in brands/${id}/ or fix the "${key}" field.`);
    }
  }
  brand.logo = assertPlainFileName(brand.logo, 'logo');
  if (brand.logoLight) brand.logoLight = assertPlainFileName(brand.logoLight, 'logoLight');

  /* Every font family must be bundled, or Sinhala/Tamil could silently fall back. */
  const manifest = await loadFontManifest();
  const missing = Object.entries(brand.fonts)
    .filter(([, family]) => family && !manifest.families[family])
    .map(([slot, family]) => `${slot}: "${family}"`);
  if (missing.length) {
    throw new StudioError(`brands/${id}/brand.json references fonts that are not bundled:\n` +
      missing.map((m) => `   • ${m}`).join('\n'),
      `Available families: ${Object.keys(manifest.families).join(', ')} (see assets/fonts/manifest.json)`);
  }

  /*
   * Readability checks that reflect how brand colours are actually used:
   * body text on the background, and text placed on a primary-coloured fill.
   * Secondary/accent colours are fills and rules, not text, so they are not
   * checked here — templates pair them with an explicit readable foreground.
   */
  const c = brand.colors;
  const textRatio = contrastRatio(c.text, c.bg);
  if (textRatio < 4.5) {
    warnings.push(`body text ${c.text} on ${c.bg} has contrast ${textRatio.toFixed(2)}:1 (want 4.5:1)`);
  }
  const onPrimary = c.onPrimary || '#FFFFFF';
  const onPrimaryRatio = contrastRatio(onPrimary, c.primary);
  if (onPrimaryRatio < 4.5) {
    warnings.push(`text on primary ${onPrimary} on ${c.primary} has contrast ${onPrimaryRatio.toFixed(2)}:1 (want 4.5:1)`);
  }
  // A very light secondary on a light background is normal for accents, but flag
  // it when the kit also declares it as a heading colour in a way that will be used as text.
  if (contrastRatio(c.secondary, c.bg) < 1.6 && contrastRatio(c.secondary, c.text) < 1.6) {
    warnings.push(`secondary ${c.secondary} is close to both bg and text — it will only work as a shape fill`);
  }

  brand.dir = dir;
  return { brand, warnings };
}

/** Served URL for the brand logo. Templates decide mark-vs-lockup from logoMode. */
export function logoUrl(brand: Brand, opts: { onDark?: boolean } = {}): string {
  const file = opts.onDark && brand.logoLight ? brand.logoLight : brand.logo;
  return `/brands/${brand.id}/${file}`;
}

let brandSchemaCache: Schema | null = null;
async function loadBrandSchema(): Promise<Schema> {
  if (brandSchemaCache) return brandSchemaCache;
  brandSchemaCache = JSON.parse(await fs.readFile(path.join(ROOT, 'schemas/brand.schema.json'), 'utf8')) as Schema;
  return brandSchemaCache;
}

/** Human summary used by `studio list` and `studio doctor`. */
export function describeBrand(brand: Brand): string {
  const langs = (brand.languages || []).join('/');
  return `${brand.displayName} [${brand.id}] ${brand.colors.primary} · ${langs} · ${brand.fonts.heading}`;
}

/**
 * Example data for a template (used by `--example` and by the self-tests).
 * `template` is validated as an id and the resolved path must stay inside examples/.
 */
export async function loadExampleData(template: string, variant?: number): Promise<unknown> {
  assertTemplateId(template);
  const dir = path.join(ROOT, 'examples', template);
  const names = [variant ? `${template}.variant${variant}.json` : null, `${template}.example.json`]
    .filter(Boolean) as string[];
  for (const name of names) {
    const file = safeJoin(dir, name, 'example file');
    if (existsSync(file)) return JSON.parse(await fs.readFile(file, 'utf8'));
  }
  const all = existsSync(dir) ? (await fs.readdir(dir)).filter((f) => f.endsWith('.json')) : [];
  throw new StudioError(`no example data for template "${template}"`,
    all.length ? `Found: ${all.join(', ')}` : `Add examples/${template}/${template}.example.json`);
}
