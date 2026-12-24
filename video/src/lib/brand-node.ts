/**
 * Node-side brand loading for the render harness.
 *
 * Kept separate from lib/brand.ts on purpose: compositions are bundled for the
 * browser by webpack, and a `node:` import anywhere in their import graph breaks
 * that bundle ("Webpack supports data: and file: URIs by default"). So the
 * browser half holds types and pure helpers, and this file — imported only by
 * render.mjs — is the one that touches the file system.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Brand } from './brand.ts';

const BRAND_ID = /^[a-z0-9][a-z0-9-]{1,40}$/;

/** Read brands/<id>/brand.json exactly as the CLI does — same fields, same errors. */
export async function loadBrand(id: string, studioRoot: string): Promise<Brand> {
  if (!BRAND_ID.test(id || '')) {
    throw new Error(`"${id}" is not a valid brand id (lowercase letters, digits and dashes)`);
  }
  const dir = path.resolve(studioRoot, 'brands');
  const file = path.resolve(dir, id, 'brand.json');
  // Confine the read to the brands folder: the id pattern already forbids
  // separators, this is the belt-and-braces check.
  if (file !== path.resolve(dir, id) && !file.startsWith(dir + path.sep)) {
    throw new Error(`brand id "${id}" resolves outside the brands folder`);
  }

  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    const available = (await fs.readdir(dir).catch(() => [] as string[]))
      .filter((name) => !name.startsWith('.'));
    throw new Error(`brand kit "${id}" not found — available: ${available.join(', ') || 'none'}`);
  }

  let brand: Brand;
  try {
    brand = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '')) as Brand;
  } catch (err) {
    throw new Error(`brands/${id}/brand.json is not valid JSON: ${(err as Error).message}`);
  }

  brand.id = id;
  if (!brand.colors?.primary) throw new Error(`brands/${id}/brand.json has no colors.primary`);
  if (!brand.fonts?.heading) throw new Error(`brands/${id}/brand.json has no fonts.heading`);

  // A logo the bundle cannot reach would render as a broken image mid-video.
  for (const [key, rel] of [['logo', brand.logo], ['logoLight', brand.logoLight]] as const) {
    if (!rel) continue;
    if (!(await fs.stat(path.resolve(studioRoot, 'brands', id, rel)).catch(() => null))) {
      throw new Error(`brands/${id}/${rel} (brand.${key}) does not exist`);
    }
  }
  return brand;
}
