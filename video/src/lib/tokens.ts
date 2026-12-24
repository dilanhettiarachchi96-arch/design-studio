/**
 * Video design tokens — the moving-picture counterparts of assets/tokens.css.
 *
 * The still templates express these in CSS custom properties; here they are
 * TypeScript constants. Values are deliberately identical where they overlap
 * (spacing rhythm, radii, light/ink treatment) so a channel's thumbnails,
 * posters and videos read as one system rather than three.
 */

/** Safe margins for a 1920×1080 frame. YouTube's own UI eats ~5% at the edges. */
export const SAFE = { x: 120, y: 72 } as const;

/** Spacing scale, matching the 4px-based scale in tokens.css. */
export const SPACE = {
  xs: 8, sm: 12, md: 16, lg: 24, xl: 32,
  '2xl': 48, '3xl': 64, '4xl': 96, '5xl': 128,
} as const;

/** Type scale in px at 1× for a 1080p frame. */
export const TYPE = {
  hero: 176,
  display: 132,
  h1: 104,
  h2: 76,
  h3: 56,
  lead: 44,
  body: 34,
  small: 26,
  micro: 20,
} as const;

export const RADIUS = { sm: 12, md: 24, lg: 36, xl: 48, pill: 999 } as const;

/**
 * Line heights per script. Sinhala and Tamil stack glyphs above and below the
 * baseline far more than Latin does, so they need materially more leading —
 * using the Latin value is the classic way Sinhala video captions clip.
 */
export const LINE_HEIGHT = { latin: 1.06, si: 1.34, ta: 1.3 } as const;

/** Motion-safe shadow treatment (used sparingly; video compression hates glows). */
export const SHADOW = {
  text: '0 4px 0 rgba(6,8,12,0.22), 0 18px 48px rgba(6,8,12,0.45)',
  panel: '0 24px 64px rgba(6,8,12,0.42)',
} as const;

/** Wordmark sizing rules: the mark is a square tile, the wordmark a text run. */
export const LOGO = { markSize: 96, lockupHeight: 84 } as const;
