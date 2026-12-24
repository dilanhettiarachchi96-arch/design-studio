/**
 * The bridge between the poster world and the video world (browser half).
 *
 * Compositions receive the brand as *props* — a React tree cannot read the file
 * system, and this module must stay free of `node:` imports so webpack can bundle
 * it. `brandStyle()` turns the brand object into the same CSS custom properties
 * the still templates use (--brand-primary, --font-heading…), so a video
 * component can be read next to a poster's style.css without a decoder.
 *
 * The Node-side loader lives in brand-node.ts.
 */
import type { CSSProperties } from 'react';

export interface BrandColors {
  primary: string; secondary: string; bg: string; text: string; accent: string; onPrimary?: string;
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
}

/* ------------------------------------------------------------- browser side */

/**
 * CSS custom properties for a brand — the same names tokens.css exposes, so the
 * video components can be read next to a template's style.css without a decoder.
 * Script faces are appended to every stack: a Latin-only stack would silently
 * fall back to a system Sinhala face, which is exactly the bug Phase 1 fixed.
 */
export function brandStyle(brand: Brand): CSSProperties {
  const c = brand.colors;
  const f = brand.fonts || {} as BrandFonts;
  const stack = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(', ');
  const si = '"Noto Sans Sinhala"';
  const ta = '"Noto Sans Tamil"';

  return {
    '--brand-primary': c.primary,
    '--brand-secondary': c.secondary,
    '--brand-bg': c.bg,
    '--brand-text': c.text,
    '--brand-accent': c.accent,
    '--on-primary': c.onPrimary || '#ffffff',
    '--font-heading': stack(f.heading && `"${f.heading}"`, f.latin && `"${f.latin}"`, si, ta),
    '--font-body': stack(f.body && `"${f.body}"`, f.latin && `"${f.latin}"`, si, ta),
    '--font-latin': stack(f.latin && `"${f.latin}"`, '"Inter"', si, ta),
    '--font-display': stack((f.display || f.heading) && `"${f.display || f.heading}"`, si, ta),
    '--font-si': si,
    '--font-ta': ta,
  } as CSSProperties;
}

/** Which script does this string primarily use? Drives font and leading. */
export function scriptOf(text: string | undefined): 'si' | 'ta' | 'en' {
  const s = String(text || '');
  if (/[\u0D80-\u0DFF]/.test(s)) return 'si';
  if (/[\u0B80-\u0BFF]/.test(s)) return 'ta';
  return 'en';
}

/** The font stack and line height a given string should be set in. */
export function typeFor(text: string | undefined, brand: Brand) {
  const script = scriptOf(text);
  const si = '"Noto Sans Sinhala"';
  const ta = '"Noto Sans Tamil"';
  const heading = brand.fonts?.heading ? `"${brand.fonts.heading}"` : '"Inter"';
  const latin = brand.fonts?.latin ? `"${brand.fonts.latin}"` : '"Inter"';
  return {
    script,
    fontFamily: script === 'si' ? `${si}, ${heading}, sans-serif`
      : script === 'ta' ? `${ta}, ${heading}, sans-serif`
        : `${heading}, ${latin}, sans-serif`,
    lineHeight: script === 'si' ? 1.34 : script === 'ta' ? 1.3 : 1.06,
    /** Letter-spacing that suits the script (Sinhala has no tracking tradition). */
    letterSpacing: script === 'en' ? '-0.02em' : '0',
  };
}

/** Localised field → string, preferring Sinhala, then Tamil, then English. */
export function pick(value: unknown, lang?: string): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    for (const key of [lang, 'si', 'ta', 'en'].filter(Boolean) as string[]) {
      const v = rec[key];
      if (typeof v === 'string' && v.trim()) return v;
    }
  }
  return '';
}

/**
 * Never hand a raw prop to React as a child.
 *
 * Data written by another agent will eventually contain a localised object in a
 * field that expects a string — React's answer to that is a minified error and a
 * dead render (#31: "object with keys {si, en}"). Every text surface goes through
 * this, so a schema-less mistake degrades to the Sinhala string instead of
 * killing the render.
 */
export function safeText(value: unknown, lang?: string): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return pick(value, lang);
}

/** Path inside public/ for a brand's logo, for Remotion's staticFile(). */
export function logoFor(brand: Brand, onDark = false): string {
  const file = onDark && brand.logoLight ? brand.logoLight : brand.logo;
  return `brands/${brand.id}/${file}`;
}

/** A readable foreground for a background colour (used for chips on brand fills). */
export function readableOn(hex: string): string {
  const toLinear = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const rgb = (h: string) => {
    let s = h.replace('#', '');
    if (s.length === 3) s = s.split('').map((ch) => ch + ch).join('');
    const n = parseInt(s, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLinear(v / 255));
  };
  const [r, g, b] = rgb(hex);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const onWhite = 1.05 / (lum + 0.05);
  const onBlack = (lum + 0.05) / 0.05;
  return onBlack > onWhite ? '#0b0d12' : '#ffffff';
}
