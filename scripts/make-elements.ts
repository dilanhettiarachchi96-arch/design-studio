/**
 * make-elements.ts — procedural SVG element + texture library (AD2 Phase 3).
 *
 *   node scripts/make-elements.ts          # writes assets/elements/
 *
 * Every element is drawn with currentColor so templates can recolour it per
 * brand (CSS `color:` / SVG `fill: currentColor`). No downloads, no fonts,
 * fully deterministic output (a fixed LCG provides any hand-drawn jitter).
 *
 * Output: assets/elements/<category>/<id>.svg + assets/elements/manifest.json
 *         assets/elements/preview.html (contact sheet, render externally)
 *
 * Safety: every write target is resolved inside OUT and checked with a
 * path-boundary guard; category/id are slug-validated before use.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'assets', 'elements');

const SLUG = /^[a-z][a-z0-9-]*$/;

/** Resolve a write target and refuse anything outside OUT (path-traversal guard). */
function safeTarget(...parts: string[]): string {
  const target = path.resolve(OUT, ...parts);
  if (target !== OUT && !target.startsWith(OUT + path.sep)) {
    throw new Error(`refusing to write outside the elements dir: ${target}`);
  }
  return target;
}

interface Item { id: string; category: string; file: string; tags: string[]; uses: string }
const items: Item[] = [];

/** Deterministic LCG (fixed seed) for "hand-drawn" jitter — never Math.random. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function put(category: string, id: string, body: string, tags: string[], uses: string,
             viewBox = '0 0 100 100'): void {
  if (!SLUG.test(category) || !SLUG.test(id)) {
    throw new Error(`invalid category/id (slug rule): ${category}/${id}`);
  }
  const dir = safeTarget(category);
  mkdirSync(dir, { recursive: true });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">` +
    `<title>${id}</title>${body}</svg>\n`;
  writeFileSync(safeTarget(category, `${id}.svg`), svg);
  items.push({ id, category, file: `${category}/${id}.svg`, tags, uses });
}

const f = (n: number) => Number(n.toFixed(1));

/* ------------------------------------------------------------- badges (12) */
const burst = (n: number, out = 48, inn = 32) => {
  const p: string[] = [];
  for (let i = 0; i < 2 * n; i++) {
    const a = (Math.PI * i) / n - Math.PI / 2;
    const r = i % 2 ? inn : out;
    p.push(`${f(50 + r * Math.cos(a))},${f(50 + r * Math.sin(a))}`);
  }
  return `<polygon points="${p.join(' ')}" fill="currentColor"/>`;
};
const scallop = (n: number, r = 38, bump = 7) => {
  let d = '';
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * 2 * Math.PI, a1 = ((i + 1) / n) * 2 * Math.PI;
    const x0 = f(50 + r * Math.cos(a0)), y0 = f(50 + r * Math.sin(a0));
    const x1 = f(50 + r * Math.cos(a1)), y1 = f(50 + r * Math.sin(a1));
    d += `M${x0} ${y0}A${bump} ${bump} 0 0 1 ${x1} ${y1}`;
  }
  return `<path d="${d}Z" fill="currentColor"/>`;
};
put('badges', 'burst-8', burst(8), ['starburst', 'seal'], 'sale badge');
put('badges', 'burst-12', burst(12), ['starburst', 'seal'], 'sale badge');
put('badges', 'burst-16', burst(16, 48, 36), ['starburst', 'seal'], 'offer seal');
put('badges', 'seal-scallop', scallop(12), ['seal', 'circle'], 'guarantee seal');
put('badges', 'seal-scallop-16', scallop(16, 40, 5), ['seal', 'circle'], 'stamp');
put('badges', 'rosette',
  `<circle cx="50" cy="50" r="30" fill="currentColor"/>` + scallop(9, 44, 6),
  ['award', 'ribbon'], 'premium award');
put('badges', 'circle-star',
  `<circle cx="50" cy="50" r="40" fill="currentColor"/>` +
  `<polygon points="50,22 57,42 78,42 61,55 67,76 50,63 33,76 39,55 22,42 43,42" fill="#fff"/>`,
  ['award', 'star'], 'rating / award');
put('badges', 'award-ribbon',
  `<circle cx="50" cy="40" r="28" fill="currentColor"/>` +
  `<polygon points="32,60 42,60 30,92 50,80 70,92 58,60 68,60 50,72" fill="currentColor"/>`,
  ['award', 'ribbon'], 'award badge');
put('badges', 'price-tag',
  `<path d="M52 8h34a6 6 0 0 1 6 6v34L48 92a8 8 0 0 1-11 0L8 63a8 8 0 0 1 0-11z" fill="currentColor"/>` +
  `<circle cx="72" cy="28" r="6" fill="#fff"/>`,
  ['price', 'tag'], 'price point');
put('badges', 'sale-burst',
  burst(14, 48, 34) + `<circle cx="50" cy="50" r="26" fill="#fff"/>`,
  ['sale', 'starburst'], 'SALE sticker');
put('badges', 'guarantee-shield',
  `<path d="M50 6l34 12v30c0 24-16 38-34 46C32 86 16 72 16 48V18z" fill="currentColor"/>` +
  `<path d="M36 48l10 10 20-22" stroke="#fff" stroke-width="7" fill="none" stroke-linecap="round"/>`,
  ['shield', 'trust'], 'guarantee');
put('badges', 'premium-crown',
  `<path d="M16 66h68M20 58l-6-30 20 14L50 16l16 26 20-14-6 30z" fill="currentColor" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/>`,
  ['crown', 'premium'], 'premium tier');
put('badges', 'coupon-tag',
  `<path d="M14 24h72v20a8 8 0 0 0 0 12v20H14V56a8 8 0 0 0 0-12z" fill="currentColor"/>` +
  `<circle cx="30" cy="50" r="4" fill="#fff"/><circle cx="70" cy="50" r="4" fill="#fff"/>`,
  ['coupon', 'ticket'], 'coupon');

/* ------------------------------------------------------------ ribbons (12) */
put('ribbons', 'straight',
  `<rect x="8" y="34" width="84" height="32" rx="3" fill="currentColor"/>`,
  ['banner'], 'headline ribbon');
put('ribbons', 'wavy',
  `<path d="M6 40c10-10 22-10 32 0s22 10 32 0 18-10 24-4v28c-6-6-14-6-24 4s-22 10-32 0-22-10-32 0z" fill="currentColor"/>`,
  ['banner', 'wave'], 'soft banner');
put('ribbons', 'folded',
  `<polygon points="6,34 94,34 94,66 6,66 20,50" fill="currentColor"/>` +
  `<polygon points="6,34 20,50 6,66" fill="#000" opacity="0.25"/>`,
  ['banner'], 'folded banner');
put('ribbons', 'flag',
  `<path d="M10 26h80v34l-40-9-40 9z" fill="currentColor"/>`,
  ['flag'], 'flag banner');
put('ribbons', 'bookmark',
  `<path d="M34 14h32v72L50 72 34 86z" fill="currentColor"/>`,
  ['tag', 'vertical'], 'bookmark');
put('ribbons', 'corner',
  `<path d="M94 6v48L46 6z" fill="currentColor"/>`,
  ['corner'], 'corner flag');
put('ribbons', 'arc',
  `<path d="M8 70a44 30 0 0 1 84 0l-14 0a30 22 0 0 0-56 0z" fill="currentColor"/>`,
  ['banner', 'arc'], 'arc ribbon');
put('ribbons', 'double-tail',
  `<path d="M14 34h72v30H64l12-9-12-9H14z" fill="currentColor" transform="translate(-8,3)"/>`,
  ['banner'], 'cta banner');
put('ribbons', 'pennant',
  `<path d="M12 28h64l14 22-14 22H12z" fill="currentColor"/>`,
  ['arrow', 'banner'], 'pointer banner');
put('ribbons', 'scroll',
  `<path d="M20 30h60a10 10 0 0 1 0 20h-8v20H20a10 10 0 0 1 0-20h8V30z" fill="currentColor"/>`,
  ['scroll'], 'scroll banner');
put('ribbons', 'layered',
  `<rect x="14" y="30" width="72" height="16" rx="3" fill="currentColor" transform="rotate(-3 50 38)"/>` +
  `<rect x="10" y="50" width="80" height="20" rx="3" fill="currentColor"/>`,
  ['banner', 'stack'], 'stacked ribbons');
put('ribbons', 'underline-ribbon',
  `<path d="M10 48h80v10H10z" fill="currentColor"/><path d="M10 48h80l-12 10H22z" fill="#000" opacity="0.2"/>`,
  ['underline'], 'underline ribbon');

/* ------------------------------------------------------------ bubbles (10) */
put('bubbles', 'round',
  `<path d="M50 12c24 0 42 14 42 30S74 72 50 72c-4 0-8 0-12-1L18 88l4-18C14 65 8 55 8 42 8 26 26 12 50 12z" fill="currentColor"/>`,
  ['speech'], 'speech bubble');
put('bubbles', 'rounded-square',
  `<path d="M14 16h72a8 8 0 0 1 8 8v28a8 8 0 0 1-8 8H48L28 84l2-24H14a8 8 0 0 1-8-8V24a8 8 0 0 1 8-8z" fill="currentColor"/>`,
  ['speech'], 'caption bubble');
put('bubbles', 'thought',
  `<circle cx="30" cy="74" r="6" fill="currentColor"/><circle cx="44" cy="82" r="4" fill="currentColor"/>` +
  `<ellipse cx="52" cy="40" rx="40" ry="26" fill="currentColor"/>`,
  ['thought'], 'thinking');
put('bubbles', 'shout',
  `<path d="M50 8l10 14 14-12 2 18 18-6-6 18 18 2-12 14 12 14-18 2 6 18-18-6-2 18-14-12-10 14-10-14-14 12-2-18-18 6 6-18-18-2 12-14-12-14 18-2-6-18 18 6 2-18 14 12z" fill="currentColor"/>`,
  ['shout'], 'shout callout');
put('bubbles', 'jagged',
  `<path d="M10 14h80v44H52l-10 16-4-16H10z" fill="currentColor"/>`,
  ['speech'], 'action bubble');
put('bubbles', 'caption-bar',
  `<rect x="6" y="30" width="88" height="40" rx="6" fill="currentColor"/>`,
  ['caption'], 'lower third');
put('bubbles', 'tag-bubble',
  `<path d="M8 22h84v42H44L28 82V64H8z" fill="currentColor"/>`,
  ['tag', 'speech'], 'price tag bubble');
put('bubbles', 'double',
  `<ellipse cx="38" cy="40" rx="30" ry="22" fill="currentColor"/><ellipse cx="70" cy="62" rx="24" ry="18" fill="currentColor" opacity="0.85"/>`,
  ['speech', 'double'], 'two speakers');
put('bubbles', 'dotted-thought',
  `<ellipse cx="52" cy="42" rx="38" ry="24" fill="none" stroke="currentColor" stroke-width="4" stroke-dasharray="2 8" stroke-linecap="round"/>` +
  `<circle cx="30" cy="74" r="6" fill="currentColor"/><circle cx="44" cy="82" r="4" fill="currentColor"/>`,
  ['thought', 'dashed'], 'whisper');
put('bubbles', 'banner-tails',
  `<rect x="6" y="26" width="88" height="40" fill="currentColor"/>` +
  `<path d="M6 66l18 16 6-16zM94 66l-18 16-6-16z" fill="currentColor"/>`,
  ['banner'], 'retail callout');

/* ------------------------------------------------------------- frames (12) */
put('frames', 'rounded', `<rect x="6" y="6" width="88" height="88" rx="12" fill="none" stroke="currentColor" stroke-width="6"/>`, ['border'], 'photo frame');
put('frames', 'dashed', `<rect x="6" y="6" width="88" height="88" rx="6" fill="none" stroke="currentColor" stroke-width="5" stroke-dasharray="10 7"/>`, ['border'], 'drop zone');
put('frames', 'double-line', `<rect x="6" y="6" width="88" height="88" fill="none" stroke="currentColor" stroke-width="4"/><rect x="14" y="14" width="72" height="72" fill="none" stroke="currentColor" stroke-width="2"/>`, ['border', 'classic'], 'editorial');
put('frames', 'corners-flourish',
  `<path d="M8 34V12a4 4 0 0 1 4-4h22M66 8h22a4 4 0 0 1 4 4v22M92 66v22a4 4 0 0 1-4 4H66M34 92H12a4 4 0 0 1-4-4V66" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>`,
  ['corners'], 'luxury frame');
put('frames', 'polaroid',
  `<rect x="12" y="8" width="76" height="84" rx="4" fill="currentColor"/>` +
  `<rect x="20" y="16" width="60" height="52" fill="#fff" opacity="0.9"/>`,
  ['photo'], 'photo card');
put('frames', 'ticket',
  `<path d="M8 20h84v18a8 8 0 0 0 0 24v18H8V62a8 8 0 0 0 0-24z" fill="none" stroke="currentColor" stroke-width="5" stroke-dasharray="14 6"/>`,
  ['ticket', 'dashed'], 'voucher');
put('frames', 'stamp-perforated',
  `<rect x="10" y="10" width="80" height="80" fill="none" stroke="currentColor" stroke-width="5" stroke-dasharray="1 8" stroke-linecap="round"/>`,
  ['stamp'], 'stamp edge');
put('frames', 'coupon-scallop',
  `<path d="M10 16h80v16a9 9 0 0 0 0 18v16a9 9 0 0 0 0 18H10V66a9 9 0 0 0 0-18V30a9 9 0 0 0 0-18z" fill="none" stroke="currentColor" stroke-width="5"/>`,
  ['coupon'], 'promo card');
put('frames', 'thin-border', `<rect x="7" y="7" width="86" height="86" fill="none" stroke="currentColor" stroke-width="2"/>`, ['border', 'minimal'], 'minimal card');
put('frames', 'thick-thin',
  `<rect x="6" y="6" width="88" height="88" fill="none" stroke="currentColor" stroke-width="8"/>` +
  `<rect x="18" y="18" width="64" height="64" fill="none" stroke="currentColor" stroke-width="2"/>`,
  ['border', 'editorial'], 'magazine');
put('frames', 'photo-corners',
  `<path d="M10 40V10h30M60 10h30v30M90 60v30H60M40 90H10V60" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>`,
  ['corners'], 'photo corners');
put('frames', 'arch',
  `<path d="M14 92V50a36 36 0 0 1 72 0v42" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>`,
  ['arch', 'door'], 'arch frame');

/* ------------------------------------------------------------- arrows (12) */
put('arrows', 'chevron', `<path d="M30 10L70 50 30 90h16l40-40L46 10z" fill="currentColor"/>`, ['direction'], 'cta arrow');
put('arrows', 'double-chevron', `<path d="M14 10L44 50 14 90h14l30-40L28 10zM52 10L82 50 52 90h14l30-40L66 10z" fill="currentColor"/>`, ['direction', 'fast'], 'fast forward');
put('arrows', 'curved', `<path d="M10 84C12 40 44 18 84 20" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round"/><path d="M70 8l22 12-16 18z" fill="currentColor"/>`, ['curve'], 'flow arrow');
put('arrows', 'long-tail', `<path d="M6 44h62V24l28 27-28 27V58H6z" fill="currentColor"/>`, ['block'], 'block arrow');
put('arrows', 'sketch', (() => {
  const r = lcg(7);
  let d = 'M10 78';
  for (let x = 20; x <= 72; x += 10) d += `L${x} ${f(76 + (r() - 0.5) * 8)}`;
  return `<path d="${d}" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/><path d="M66 64l22 13-24 12z" fill="currentColor"/>`;
})(), ['hand', 'doodle'], 'hand arrow');
put('arrows', 'circular',
  `<path d="M82 50a32 32 0 1 1-12-25" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round"/>` +
  `<path d="M78 8l14 22-26 4z" fill="currentColor"/>`,
  ['cycle', 'refresh'], 'refresh');
put('arrows', 'u-turn', `<path d="M64 88V44a22 22 0 0 0-44 0v30" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round"/><path d="M8 62l12 20 12-20z" fill="currentColor"/>`, ['turn'], 'back arrow');
put('arrows', 'zigzag', `<path d="M8 70l22-30 18 24 20-34 18 26" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M74 62l18 6-10 14z" fill="currentColor"/>`, ['zigzag'], 'growth');
put('arrows', 'split', `<path d="M14 50h30M44 50l30-26M44 50l30 26" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round"/><path d="M66 12l22 8-14 18zM66 88l22-8-14-18z" fill="currentColor"/>`, ['branch'], 'options');
put('arrows', 'point-down', `<path d="M8 30l42 34 42-34" fill="none" stroke="currentColor" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`, ['down'], 'point down');
put('arrows', 'impact', `<path d="M60 10L20 56h30l-10 34 40-46H50z" fill="currentColor"/>`, ['lightning', 'impact'], 'impact arrow');
put('arrows', 'hand-pointer',
  `<path d="M36 12c4-6 12-4 12 3v20c0-7 10-7 10 0v4c0-6 10-6 10 1v4c0-5 10-5 10 2v14c0 16-10 26-26 26H38C24 86 16 74 16 60V44c0-7 10-7 12-1V28c0-7 8-9 10-2z" fill="currentColor"/>`,
  ['hand', 'click'], 'tap here');

/* ----------------------------------------------------------- sparkles (12) */
put('sparkles', 'star-4', burst(4, 48, 10), ['star'], 'sparkle');
put('sparkles', 'star-5', burst(5, 48, 20), ['star', 'rating'], 'rating star');
put('sparkles', 'star-6', burst(6, 48, 24), ['star'], 'sparkle');
put('sparkles', 'star-8', burst(8, 48, 22), ['star'], 'sparkle');
put('sparkles', 'sparkle-small', `<path d="M50 10c4 22 18 36 40 40-22 4-36 18-40 40-4-22-18-36-40-40 22-4 36-18 40-40z" fill="currentColor"/>`, ['sparkle'], 'shine');
put('sparkles', 'twinkle', `<path d="M30 12l6 20 20 6-20 6-6 20-6-20-20-6 20-6z" fill="currentColor"/><circle cx="74" cy="70" r="10" fill="currentColor"/>`, ['sparkle'], 'twinkle');
put('sparkles', 'glow-star', `<circle cx="50" cy="50" r="30" fill="currentColor" opacity="0.25"/><path d="M50 16c3 18 13 28 31 34-18 3-28 13-31 34-3-21-13-31-31-34 18-6 28-16 31-34z" fill="currentColor"/>`, ['glow'], 'glow');
put('sparkles', 'doodle-star', (() => {
  const r = lcg(21);
  const pts = [0, 1, 2, 3, 4].map(i => {
    const a = (i / 5) * 2 * Math.PI - Math.PI / 2;
    return `${f(50 + 44 * Math.cos(a) + (r() - 0.5) * 6)},${f(50 + 44 * Math.sin(a) + (r() - 0.5) * 6)}`;
  });
  return `<polygon points="${pts.join(' ')}" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/>`;
})(), ['hand', 'doodle'], 'sketch star');
put('sparkles', 'cross-sparkle', `<path d="M50 6C54 34 66 46 94 50 66 54 54 66 50 94 46 66 34 54 6 50 34 46 46 34 50 6z" fill="currentColor"/>`, ['sparkle'], 'four-point shine');
put('sparkles', 'moon', `<path d="M60 8a38 38 0 1 0 26 66A44 44 0 0 1 60 8z" fill="currentColor"/>`, ['moon'], 'night');
put('sparkles', 'shooting-star', `<path d="M6 78L54 30" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><path d="M78 6c2 14 10 22 24 24-14 2-22 10-24 24-2-14-10-22-24-24 14-2 22-10 24-24z" fill="currentColor"/>`, ['comet'], 'shooting star');
put('sparkles', 'confetti-star', `<circle cx="20" cy="24" r="5" fill="currentColor"/><circle cx="52" cy="14" r="4" fill="currentColor"/><circle cx="80" cy="30" r="6" fill="currentColor"/><circle cx="34" cy="58" r="4" fill="currentColor"/><circle cx="70" cy="66" r="5" fill="currentColor"/><path d="M50 34c2 12 8 18 20 20-12 2-18 8-20 20-2-12-8-18-20-20 12-2 18-8 20-20z" fill="currentColor"/>`, ['party'], 'party sparkle');

/* -------------------------------------------------------------- marks (10) */
put('marks', 'brush-underline', `<path d="M6 62c30-10 62-12 88-4M10 76c26-8 54-10 80-4" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round"/>`, ['underline'], 'brush underline');
put('marks', 'marker-highlight', `<rect x="6" y="30" width="88" height="34" fill="currentColor" opacity="0.5" transform="skewX(-6)"/>`, ['highlight'], 'highlighter');
put('marks', 'swoosh', `<path d="M8 70C30 30 70 22 92 34" fill="none" stroke="currentColor" stroke-width="12" stroke-linecap="round"/>`, ['swoosh'], 'accent swipe');
put('marks', 'double-underline', `<path d="M12 58h76M20 72h60" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>`, ['underline'], 'double underline');
put('marks', 'squiggle', `<path d="M8 56c8-16 16-16 24 0s16 16 24 0 16-16 24 0" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>`, ['wave'], 'squiggle');
put('marks', 'zigzag-underline', `<path d="M8 68l14-20 14 20 14-20 14 20 14-20 14 20" fill="none" stroke="currentColor" stroke-width="7" stroke-linejoin="round"/>`, ['zigzag'], 'zigzag');
put('marks', 'cross-out', `<path d="M12 20l76 60M88 20L12 80" stroke="currentColor" stroke-width="10" stroke-linecap="round"/>`, ['x', 'no'], 'strike');
put('marks', 'circle-handdrawn', (() => {
  const r = lcg(33);
  let d = 'M50 12';
  const pts = 11;
  for (let i = 1; i <= pts; i++) {
    const a = (i / pts) * 2 * Math.PI;
    const rad = 38 + (r() - 0.5) * 7;
    d += `L${f(50 + rad * Math.cos(a))} ${f(50 + rad * Math.sin(a))}`;
  }
  return `<path d="${d}Z" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/>`;
})(), ['circle', 'hand'], 'circle accent');
put('marks', 'brackets', `<path d="M26 16H14v68h12M74 16h12v68H74" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>`, ['brackets'], 'focus brackets');
put('marks', 'arrow-underline', `<path d="M10 64h66" stroke="currentColor" stroke-width="8" stroke-linecap="round"/><path d="M62 50l24 14-24 14z" fill="currentColor"/>`, ['underline', 'arrow'], 'point underline');

/* ------------------------------------------------------------ dividers (12) */
put('dividers', 'wave', `<path d="M4 58c12-14 24-14 32 0s20 14 32 0 20-14 28 0" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>`, ['wave'], 'section divider');
put('dividers', 'dots', `<circle cx="14" cy="50" r="5" fill="currentColor"/><circle cx="34" cy="50" r="5" fill="currentColor"/><circle cx="50" cy="50" r="5" fill="currentColor"/><circle cx="66" cy="50" r="5" fill="currentColor"/><circle cx="86" cy="50" r="5" fill="currentColor"/>`, ['dots'], 'dot divider');
put('dividers', 'dashes', `<path d="M8 50h18M34 50h18M60 50h18M86 50h6" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>`, ['dashes'], 'dash divider');
put('dividers', 'diamond', `<path d="M8 50h30M62 50h30" stroke="currentColor" stroke-width="5"/><path d="M50 36l12 14-12 14-12-14z" fill="currentColor"/>`, ['diamond'], 'diamond divider');
put('dividers', 'scallop-edge', (() => {
  let d = 'M6 50';
  for (let x = 6; x < 94; x += 14) d += `Q${x + 7} 28 ${x + 14} 50`;
  return `<path d="${d}" fill="none" stroke="currentColor" stroke-width="5"/>`;
})(), ['scallop'], 'scallop edge');
put('dividers', 'flourish-thin', `<path d="M6 50h30c8 0 8-12 16-12s8 12 16 12h26" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>`, ['flourish'], 'elegant divider');
put('dividers', 'flourish-thick', `<path d="M10 50c18-22 34 22 40 0 6-22 22 22 40 0" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>`, ['flourish'], 'ornament');
put('dividers', 'chevron-line', `<path d="M10 60l20-20 20 20 20-20 20 20" fill="none" stroke="currentColor" stroke-width="6" stroke-linejoin="round"/>`, ['chevron'], 'chevron divider');
put('dividers', 'leaf-line', `<path d="M8 50h24M68 50h24" stroke="currentColor" stroke-width="5"/><path d="M50 30c8 8 8 32 0 40-8-8-8-32 0-40z" fill="currentColor"/><path d="M38 50h24" stroke="currentColor" stroke-width="4"/>`, ['leaf'], 'leaf divider');
put('dividers', 'double-wave', `<path d="M6 46c12-12 24-12 34 0s22 12 34 0 18-10 20-8M6 62c12-12 24-12 34 0s22 12 34 0 18-10 20-8" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/>`, ['wave'], 'double wave');
put('dividers', 'tick-line', `<path d="M6 50h20" stroke="currentColor" stroke-width="5"/><path d="M28 56l8 8 14-20" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path d="M56 50h38" stroke="currentColor" stroke-width="5"/>`, ['check'], 'check divider');
put('dividers', 'star-line', `<path d="M8 50h30M62 50h30" stroke="currentColor" stroke-width="5"/><path d="M50 30c3 12 9 18 20 20-11 2-17 8-20 20-3-12-9-18-20-20 11-2 17-8 20-20z" fill="currentColor"/>`, ['star'], 'star divider');

/* --------------------------------------------------------------- icons (16) */
put('icons', 'phone', `<path d="M24 12c4-4 10-3 13 1l7 10c3 4 2 9-2 12l-6 5c4 8 10 14 18 18l5-6c3-4 8-5 12-2l10 7c4 3 5 9 1 13l-6 6c-5 5-13 6-20 2C40 68 26 54 16 38 12 31 12 22 18 18z" fill="currentColor"/>`, ['call'], 'call button');
put('icons', 'phone-ring', `<path d="M20 14c3-3 9-2 11 1l6 9c2 3 1 8-2 10l-5 4c3 7 9 12 16 15l4-5c2-3 7-4 10-2l9 5c3 2 4 8 1 11l-5 5c-4 4-11 5-17 2C35 62 24 51 18 38c-3-6-3-14 2-24z" fill="currentColor"/><path d="M66 10c10 2 18 10 20 20" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/>`, ['call'], 'ringing');
put('icons', 'chat', `<path d="M14 18h72a8 8 0 0 1 8 8v30a8 8 0 0 1-8 8H50L30 90l2-26H14a8 8 0 0 1-8-8V26a8 8 0 0 1 8-8z" fill="currentColor"/><circle cx="34" cy="41" r="5" fill="#fff"/><circle cx="50" cy="41" r="5" fill="#fff"/><circle cx="66" cy="41" r="5" fill="#fff"/>`, ['message'], 'chat CTA');
put('icons', 'location-pin', `<path d="M50 6c18 0 32 14 32 32 0 22-32 56-32 56S18 60 18 38C18 20 32 6 50 6z" fill="currentColor"/><circle cx="50" cy="38" r="12" fill="#fff"/>`, ['map'], 'location');
put('icons', 'van', `<path d="M6 30h44v40H6zM50 40h22l16 16v14H50z" fill="currentColor"/><circle cx="24" cy="76" r="8" fill="currentColor"/><circle cx="72" cy="76" r="8" fill="currentColor"/><circle cx="24" cy="76" r="3" fill="#fff"/><circle cx="72" cy="76" r="3" fill="#fff"/>`, ['delivery'], 'delivery', '0 0 100 100');
put('icons', 'clock', `<circle cx="50" cy="50" r="38" fill="none" stroke="currentColor" stroke-width="8"/><path d="M50 26v26l18 10" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`, ['time'], 'opening hours');
put('icons', 'check-circle', `<circle cx="50" cy="50" r="40" fill="currentColor"/><path d="M30 52l14 14 28-32" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`, ['check'], 'included');
put('icons', 'percent-badge', `<circle cx="50" cy="50" r="40" fill="currentColor"/><path d="M34 66L66 34" stroke="#fff" stroke-width="8" stroke-linecap="round"/><circle cx="38" cy="38" r="7" fill="none" stroke="#fff" stroke-width="6"/><circle cx="62" cy="62" r="7" fill="none" stroke="#fff" stroke-width="6"/>`, ['discount'], 'discount');
put('icons', 'tag-discount', `<path d="M52 6h34a8 8 0 0 1 8 8v34L48 94a8 8 0 0 1-11 0L6 63a8 8 0 0 1 0-11z" fill="currentColor"/><circle cx="72" cy="28" r="6" fill="#fff"/><path d="M52 46L68 62M52 62l16-16" stroke="#fff" stroke-width="5" stroke-linecap="round"/>`, ['price'], 'offer tag');
put('icons', 'star-rating', `<path d="M50 8l12 26 28 3-21 19 6 28-25-14-25 14 6-28L10 37l28-3z" fill="currentColor"/>`, ['rating'], 'rating star');
put('icons', 'heart', `<path d="M50 86C22 66 8 50 8 32 8 18 18 8 32 8c8 0 14 4 18 10 4-6 10-10 18-10 14 0 24 10 24 24 0 18-14 34-42 54z" fill="currentColor"/>`, ['love'], 'loyalty');
put('icons', 'lightning', `<path d="M58 4L14 58h28L42 96l44-54H58z" fill="currentColor"/>`, ['energy'], 'fast delivery');
put('icons', 'sun-rays', `<circle cx="50" cy="50" r="20" fill="currentColor"/>${Array.from({ length: 12 }, (_, i) => {
  const a = (i / 12) * 2 * Math.PI;
  return `<path d="M${f(50 + 30 * Math.cos(a))} ${f(50 + 30 * Math.sin(a))}L${f(50 + 44 * Math.cos(a))} ${f(50 + 44 * Math.sin(a))}" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>`;
}).join('')}`, ['sun'], 'summer');
put('icons', 'cloud', `<path d="M28 72a18 18 0 0 1 0-36 22 22 0 0 1 42-6 16 16 0 0 1 6 42z" fill="currentColor"/>`, ['weather'], 'cloud');
put('icons', 'badge-check', `<path d="M50 6l10 8 13-2 4 12 12 5-2 13 8 10-8 10 2 13-12 5-4 12-13-2-10 8-10-8-13 2-4-12-12-5 2-13-8-10 8-10-2-13 12-5 4-12 13 2z" fill="currentColor"/><path d="M36 52l10 10 20-22" stroke="#fff" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`, ['verified'], 'verified badge');
put('icons', 'shop-bag', `<path d="M22 34h56l6 56H16z" fill="currentColor"/><path d="M34 34v-8a16 16 0 0 1 32 0v8" fill="none" stroke="currentColor" stroke-width="7"/>`, ['shop'], 'order now');

/* ------------------------------------------------------------ textures (12) */
function putTex(id: string, defs: string, body: string, vb: string, tags: string[], uses: string): void {
  put('textures', id, `<defs>${defs}</defs>${body}`, tags, uses, vb);
}
putTex('tex-halftone-dots',
  '<pattern id="p" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="2.4" fill="currentColor"/><circle cx="9" cy="9" r="1.6" fill="currentColor"/></pattern>',
  '<rect width="100" height="100" fill="url(#p)"/>', '0 0 100 100', ['halftone', 'dots'], 'dot texture overlay');
putTex('tex-halftone-fade',
  '<pattern id="p" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r="3" fill="currentColor"/></pattern><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient><mask id="m"><rect width="100" height="100" fill="url(#g)"/></mask>',
  '<rect width="100" height="100" fill="url(#p)" mask="url(#m)"/>', '0 0 100 100', ['halftone', 'fade'], 'gradient dots');
putTex('tex-grain',
  '<filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"/></filter>',
  '<rect width="100" height="100" filter="url(#n)" opacity="0.5"/>', '0 0 100 100', ['grain', 'noise'], 'film grain overlay');
putTex('tex-stripes-diagonal',
  '<pattern id="p" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="14" fill="currentColor"/></pattern>',
  '<rect width="100" height="100" fill="url(#p)"/>', '0 0 100 100', ['stripes'], 'diagonal stripes');
putTex('tex-stripes-horizontal',
  '<pattern id="p" width="100" height="10" patternUnits="userSpaceOnUse"><rect width="100" height="5" fill="currentColor"/></pattern>',
  '<rect width="100" height="100" fill="url(#p)"/>', '0 0 100 100', ['stripes'], 'stripes');
putTex('tex-checker',
  '<pattern id="p" width="16" height="16" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="currentColor"/><rect x="8" y="8" width="8" height="8" fill="currentColor"/></pattern>',
  '<rect width="100" height="100" fill="url(#p)"/>', '0 0 100 100', ['checker'], 'checkerboard');
putTex('tex-grid',
  '<pattern id="p" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M10 0H0v10" fill="none" stroke="currentColor" stroke-width="1"/></pattern>',
  '<rect width="100" height="100" fill="url(#p)"/>', '0 0 100 100', ['grid'], 'grid paper');
putTex('tex-waves',
  '<pattern id="p" width="20" height="10" patternUnits="userSpaceOnUse"><path d="M0 5c5-6 10-6 10 0s10 6 10 0" fill="none" stroke="currentColor" stroke-width="2"/></pattern>',
  '<rect width="100" height="100" fill="url(#p)"/>', '0 0 100 100', ['waves'], 'wave pattern');
putTex('tex-crosshatch',
  '<pattern id="p" width="12" height="12" patternUnits="userSpaceOnUse"><path d="M0 0l12 12M12 0L0 12" stroke="currentColor" stroke-width="1.4"/></pattern>',
  '<rect width="100" height="100" fill="url(#p)"/>', '0 0 100 100', ['hatch'], 'crosshatch');
putTex('tex-triangles',
  '<pattern id="p" width="16" height="14" patternUnits="userSpaceOnUse"><path d="M8 0l8 14H0z" fill="none" stroke="currentColor" stroke-width="1.4"/></pattern>',
  '<rect width="100" height="100" fill="url(#p)"/>', '0 0 100 100', ['triangle'], 'triangle pattern');
putTex('tex-confetti',
  '',
  (() => {
    const r = lcg(99); const parts: string[] = [];
    for (let i = 0; i < 26; i++) {
      const x = f(r() * 100), y = f(r() * 100), s = f(2 + r() * 3);
      parts.push(`<rect x="${x}" y="${y}" width="${f(s * 2)}" height="${s}" rx="${f(s / 3)}" fill="currentColor" transform="rotate(${f(r() * 360)} ${x} ${y})"/>`);
    }
    return parts.join('');
  })(), '0 0 100 100', ['party', 'sprinkle'], 'confetti sprinkle');
putTex('tex-paper-fibre',
  '<filter id="n"><feTurbulence type="turbulence" baseFrequency="0.04 0.08" numOctaves="3" seed="7"/><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.35 0"/></filter>',
  '<rect width="100" height="100" filter="url(#n)" opacity="0.6"/>', '0 0 100 100', ['paper'], 'paper texture');

/* -------------------------------------------------------------- shapes (8) */
put('shapes', 'blob-organic-a', `<path d="M62 6c20 6 34 24 30 44-4 22-24 40-44 42C28 94 10 80 6 60 2 38 18 14 38 8c8-2 16-4 24-2z" fill="currentColor"/>`, ['blob'], 'organic shape');
put('shapes', 'blob-organic-b', `<path d="M50 4c24 2 44 16 46 38 2 20-12 42-32 50S18 96 10 78C2 60 8 36 22 20 30 11 40 4 50 4z" fill="currentColor"/>`, ['blob'], 'organic shape');
put('shapes', 'squircle', `<path d="M50 6c30 0 44 14 44 44s-14 44-44 44S6 80 6 50 20 6 50 6z" fill="currentColor"/>`, ['rounded'], 'soft box');
put('shapes', 'arch-solid', `<path d="M14 94V50a36 36 0 0 1 72 0v44z" fill="currentColor"/>`, ['arch'], 'arch shape');
put('shapes', 'semicircle', `<path d="M4 80a46 46 0 0 1 92 0z" fill="currentColor"/>`, ['half'], 'half circle');
put('shapes', 'wave-edge-top', `<path d="M0 40c10-16 20-16 30 0s20 16 30 0 20-16 40 0v60H0z" fill="currentColor"/>`, ['edge'], 'wave edge');
put('shapes', 'wave-edge-bottom', `<path d="M0 60c10-16 20-16 30 0s20 16 30 0 20-16 40 0V0H0z" fill="currentColor"/>`, ['edge'], 'wave edge');
put('shapes', 'corner-cut', `<path d="M0 0h72l28 28v72H0z" fill="currentColor"/>`, ['corner'], 'cut corner');

/* --------------------------------------------------------------- manifest */
const manifest = {
  $comment: 'Procedural SVG elements (AD2 Ph3). currentColor = recolourable per brand. Count target >= 120.',
  generated: '2026-12-08',
  count: items.length,
  items,
};
writeFileSync(safeTarget('manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

/* ---------------------------------------------------------------- preview */
const cats = [...new Set(items.map((i) => i.category))];
const cell = (i: Item) =>
  `<figure><div class="cell"><img src="./${i.file}" alt="${i.id}"></div><figcaption>${i.id}</figcaption></figure>`;
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Elements proof — ${items.length} items</title>
<style>
  body{margin:0;padding:40px 44px;background:#fff;color:#111;font:13px/1.4 -apple-system,Inter,sans-serif;width:1600px}
  h1{font-size:26px;margin:0 0 6px;letter-spacing:-.3px}
  .meta{color:#667;font-size:13px;margin-bottom:26px}
  h2{font-size:16px;margin:26px 0 10px;text-transform:uppercase;letter-spacing:1.4px;color:#334}
  .grid{display:grid;grid-template-columns:repeat(8,1fr);gap:10px}
  figure{margin:0}
  .cell{height:96px;border:1px solid #e6e8ec;border-radius:8px;display:flex;align-items:center;justify-content:center;color:#15181d}
  .cell img{width:64px;height:64px}
  figcaption{font-size:10px;color:#8a8f98;margin-top:4px;text-align:center;font-family:ui-monospace,monospace}
</style></head><body>
<h1>Design Studio — element &amp; texture library</h1>
<div class="meta">${items.length} procedural SVGs · all currentColor · generated ${manifest.generated} · AD2 Ph3</div>
${cats.map((c) => `<h2>${c} (${items.filter((i) => i.category === c).length})</h2><div class="grid">${items.filter((i) => i.category === c).map(cell).join('')}</div>`).join('\n')}
</body></html>`;
writeFileSync(safeTarget('preview.html'), html);

console.log(`✓ ${items.length} elements in ${cats.length} categories → ${OUT}`);
for (const c of cats) console.log(`   ${c.padEnd(12)} ${items.filter((i) => i.category === c).length}`);
if (items.length < 120) { console.error('✗ below the 120 target'); process.exitCode = 1; }
