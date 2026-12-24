/**
 * Shared video components. Everything here is presentational and deterministic:
 * a component receives `frame`-derived styles from its composition, never its own
 * clock, so Remotion can render frames out of order without tearing.
 */
import React from 'react';
import { AbsoluteFill, Img, staticFile, useVideoConfig } from 'remotion';
import { LOGO, RADIUS, SAFE, SPACE, TYPE } from '../lib/tokens';
import { safeText, typeFor, logoFor, readableOn, type Brand } from '../lib/brand';
import { fadeUp, wipe } from '../lib/motion';

/* ------------------------------------------------------------------- stage -- */

export interface StageProps {
  brand: Brand;
  children?: React.ReactNode;
  /** Transparent renders skip the background entirely (ProRes 4444 / PNG seq). */
  transparent?: boolean;
  /** Background treatment inside the brand palette. */
  variant?: 'wash' | 'solid' | 'ink' | 'grid';
  padding?: number;
}

/**
 * The frame. `wash` is the default identity background: a diagonal brand gradient
 * with a soft radial highlight, which keeps a 1080p frame from looking flat
 * without introducing a colour the brand does not own.
 */
export const Stage: React.FC<StageProps> = ({ brand, children, transparent, variant = 'wash', padding = SPACE['3xl'] }) => {
  const { width, height } = useVideoConfig();
  const portrait = height > width;

  if (transparent) {
    return <AbsoluteFill style={{ display: 'flex', flexDirection: 'column', padding }}>{children}</AbsoluteFill>;
  }

  const backgrounds: Record<string, string> = {
    wash: `radial-gradient(120% 120% at 12% -10%, ${brand.colors.primary} 0%, ${brand.colors.bg} 62%), ${brand.colors.bg}`,
    solid: brand.colors.primary,
    ink: brand.colors.text,
    grid: `linear-gradient(${brand.colors.bg}, ${brand.colors.bg})`,
  };

  return (
    <AbsoluteFill
      style={{
        background: backgrounds[variant],
        padding,
        color: variant === 'solid' ? (brand.colors.onPrimary || '#fff')
          : variant === 'ink' ? '#fff' : brand.colors.text,
      }}
    >
      {variant === 'grid' && <GridPattern brand={brand} />}
      {variant === 'wash' && (
        <AbsoluteFill
          style={{
            background: `radial-gradient(${portrait ? '90% 60%' : '60% 90%'} at 88% 108%, ${brand.colors.secondary}33 0%, transparent 60%)`,
            pointerEvents: 'none',
          }}
        />
      )}
      <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%' }}>{children}</div>
    </AbsoluteFill>
  );
};

const GridPattern: React.FC<{ brand: Brand }> = ({ brand }) => (
  <AbsoluteFill
    style={{
      opacity: 0.14,
      backgroundImage: `linear-gradient(${brand.colors.primary} 1.5px, transparent 1.5px),
                        linear-gradient(90deg, ${brand.colors.primary} 1.5px, transparent 1.5px)`,
      backgroundSize: '96px 96px',
      pointerEvents: 'none',
    }}
  />
);

/* -------------------------------------------------------------------- logo -- */

export interface LogoProps {
  brand: Brand;
  onDark?: boolean;
  size?: number;
  style?: React.CSSProperties;
  /** Show the wordmark beside the mark (mark+text kits). */
  withName?: boolean;
  nameSize?: number;
}

/**
 * Brand logo. `mark+text` kits render the mark and set the wordmark as real text
 * (so a Sinhala or Tamil channel name is shaped by the bundled font); `lockup`
 * kits show the supplied wordmark file as-is.
 */
export const Logo: React.FC<LogoProps> = ({ brand, onDark, size = LOGO.markSize, style, withName = true, nameSize }) => {
  const file = logoFor(brand, onDark);
  const isLockup = brand.logoMode === 'lockup';
  const wordmark = brand.displayName || '';
  const type = typeFor(wordmark, brand);
  const showWordmark = withName && !isLockup && wordmark;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: Math.round(size * 0.28), ...style }}>
      {isLockup ? (
        <Img src={staticFile(file)} style={{ height: size, width: 'auto', display: 'block' }} />
      ) : (
        <Img
          src={staticFile(file)}
          style={{
            width: size, height: size, display: 'block',
            borderRadius: Math.round(size * 0.24),
          }}
        />
      )}
      {showWordmark && (
        <span
          style={{
            fontFamily: type.fontFamily,
            fontWeight: 800,
            fontSize: nameSize ?? Math.round(size * 0.5),
            lineHeight: 1.1,
            letterSpacing: '-0.01em',
          }}
        >
          {wordmark}
        </span>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------- text -- */

export interface ScriptTextProps {
  /** A string, or a localised object (coerced by safeText) — never crash the render. */
  text: string | Record<string, unknown> | number;
  brand: Brand;
  size?: number;
  weight?: number;
  color?: string;
  align?: 'left' | 'center' | 'right';
  maxWidth?: number | string;
  style?: React.CSSProperties;
}

/** A single line or paragraph set in the right script face and leading. */
export const ScriptText: React.FC<ScriptTextProps> = ({
  text, brand, size = TYPE.body, weight = 600, color, align = 'left', maxWidth, style,
}) => {
  const value = safeText(text);
  const type = typeFor(value, brand);
  return (
    <div
      style={{
        fontFamily: type.fontFamily,
        fontWeight: weight,
        fontSize: size,
        lineHeight: type.lineHeight,
        letterSpacing: type.letterSpacing,
        color: color ?? 'currentColor',
        textAlign: align,
        maxWidth,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'break-word',
        ...style,
      }}
    >
      {value}
    </div>
  );
};

/**
 * Fitting strategy for video headlines.
 *
 * Chosen *before* the first frame — a text element that reflows mid-render is the
 * classic cause of jitter in Remotion, so nothing here measures the DOM per frame.
 *
 * The maths has to agree with the line clamp, or the clamp silently truncates with
 * an ellipsis (which is how a long Sinhala lesson title first shipped as "…").
 * Given N lines and a box width W, a string of C characters needs roughly
 * C·advance·size/W lines, so:
 *
 *     size ≤ N·W / (advance·C)         (width constraint)
 *     size ≤ boxHeight / (N·leading)   (height constraint)
 *
 * `advance` is the average glyph advance as a fraction of font size: ~0.52 em for
 * Sinhala/Tamil, ~0.5 em for Latin. Deliberately an over-estimate of average
 * width — landing one size too small beats clipping a headline.
 */
export function fitSize(text: string, opts: {
  max: number; min: number; maxCharsPerLine: number; lines?: number;
  boxWidth: number; boxHeight?: number; avgAdvance?: number; leading?: number;
}): number {
  const chars = Math.max(1, (text || '').length);
  const lines = Math.max(1, opts.lines ?? 1);
  const advance = opts.avgAdvance ?? 0.52;
  const leading = opts.leading ?? 1.36;

  const charsPerLine = Math.ceil(chars / lines);
  const byWidth = Math.floor(opts.boxWidth / Math.max(1, advance * charsPerLine));
  const byHeight = opts.boxHeight ? Math.floor(opts.boxHeight / (lines * leading)) : Number.POSITIVE_INFINITY;

  return Math.max(opts.min, Math.round(Math.min(opts.max, byWidth, byHeight)));
}

/**
 * Average glyph advance per script, as a fraction of font size.
 *
 * Measured from the bundled faces: Latin landssetissa ~0.50 em, Sinhala ~0.56 em
 * (conjuncts are wide clusters), Tamil ~0.62 em (longer vowel signs and wider
 * base glyphs). Using the Latin number for Tamil is what truncated a Tamil
 * lesson title with an ellipsis.
 */
export function advanceFor(text: string): number {
  if (/[\u0B80-\u0BFF]/.test(text)) return 0.62;   // Tamil
  if (/[\u0D80-\u0DFF]/.test(text)) return 0.56;   // Sinhala
  return 0.50;                                     // Latin
}

/* ------------------------------------------------------------------- bits --- */

export const Rule: React.FC<{ brand: Brand; width: number; frame: number; fps: number; delay?: number; thickness?: number }>
  = ({ brand, width, frame, fps, delay = 0, thickness = 8 }) => (
  <div style={{
    width: width * wipe(frame, fps, delay, 0.5),
    height: thickness,
    borderRadius: thickness / 2,
    background: brand.colors.secondary,
  }} />
);

export const Chip: React.FC<{ brand: Brand; text: string | Record<string, unknown>; size?: number; frame: number; fps: number; delay?: number }>
  = ({ brand, text, size = TYPE.small, frame, fps, delay = 0 }) => {
  const label = safeText(text);
  return (
  <div
    style={{
      alignSelf: 'flex-start',
      background: brand.colors.secondary,
      color: readableOn(brand.colors.secondary),
      fontFamily: typeFor(label, brand).fontFamily,
      fontWeight: 800,
      fontSize: size,
      letterSpacing: '0.02em',
      padding: `${size * 0.34}px ${size * 0.8}px`,
      borderRadius: RADIUS.pill,
      ...fadeUp(frame, fps, delay, 14),
    }}
  >
    {label}
  </div>
  );
};

/** Countdown / progress bar used by end screens and chapter cards. */
export const ProgressBar: React.FC<{
  brand: Brand; progress: number; width: number | string; height?: number; color?: string; track?: string;
}> = ({ brand, progress, width, height = 10, color, track }) => (
  <div style={{ width, height, borderRadius: height / 2, background: track ?? `${brand.colors.text}22`, overflow: 'hidden' }}>
    <div style={{
      width: `${Math.max(0, Math.min(1, progress)) * 100}%`,
      height: '100%',
      borderRadius: height / 2,
      background: color ?? brand.colors.primary,
    }} />
  </div>
);
