/**
 * Chapter / lesson title card — the most important element for lesson videos.
 *
 * Two hard requirements drive the design:
 *   1. A long Sinhala lesson title must never overflow. The size is computed from
 *      the string before the first frame (fitSize), the block is clamped to two
 *      or three lines measured in the same units, and the composition *duration*
 *      grows with the title so a longer title also holds longer (see
 *      `durationFor` below, used by index.ts via calculateMetadata).
 *   2. The subject must be readable at a glance when scrubbing a playlist, so the
 *      lesson number and a subject-coloured chip carry the identity.
 */
import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { Chip, ProgressBar, Rule, ScriptText, Stage, advanceFor, fitSize } from '../components/core';
import { pick, typeFor, type Brand } from '../lib/brand';
import { RADIUS, SAFE, SPACE, TYPE } from '../lib/tokens';
import { fadeUp, holdForTitle, pop, progressBarOf, scaleIn, tailFade, wipe } from '../lib/motion';

export interface ChapterCardProps {
  brand: Brand;
  /** Localised lesson/chapter title. */
  title?: string | { si?: string; en?: string; ta?: string };
  /** Lesson or chapter number, printed large and faint behind/above the title. */
  number?: string | number;
  subject?: string | { si?: string; en?: string; ta?: string };
  /** Progress through the series, e.g. 3 of 8 — drives the bottom bar. */
  index?: number;
  count?: number;
  lang?: 'si' | 'en' | 'ta';
  /** Explicit duration override (seconds). Default comes from durationFor(). */
  durationSec?: number;
  vertical?: boolean;
}

/** Duration rule shared with index.ts: longer titles hold longer, within bounds. */
export function durationFor(props: Pick<ChapterCardProps, 'title' | 'lang'>): number {
  const title = pick(props.title, props.lang);
  return Math.max(2.4, Math.min(7.5, holdForTitle(title)));
}

export const ChapterCard: React.FC<ChapterCardProps> = ({
  brand, title, number, subject, index, count, lang, vertical,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const portrait = vertical || height > width;

  const text = pick(title, lang) || 'Lesson';
  const subjectText = pick(subject, lang);
  const numText = number === undefined || number === null || number === '' ? '' : String(number);
  const type = typeFor(text, brand);

  const boxWidth = width - SAFE.x * 2 - (portrait ? 0 : 220);
  // Long titles get one more line rather than an ellipsis: a lesson title that
  // ends in "…" is worse than one set two sizes smaller. Short titles keep the
  // tighter 2-line shape so the card still reads as a title, not a paragraph.
  const isLong = text.length > 56;
  const lineClamp = portrait ? (isLong ? 4 : 3) : (isLong ? 3 : 2);
  const titleSize = fitSize(text, {
    max: portrait ? TYPE.h1 : TYPE.display,
    min: portrait ? TYPE.lead : Math.round(TYPE.lead * 0.86),
    maxCharsPerLine: portrait ? 16 : 26,
    boxWidth,
    lines: lineClamp,
    boxHeight: portrait ? Math.round(height * 0.46) : Math.round(height * 0.52),
    avgAdvance: advanceFor(text),
  });

  const accent = brand.colors.primary;

  return (
    <Stage brand={brand} variant="wash" padding={0}>
      {/* Oversized lesson number: a graphic texture, not information — the title
          is still readable if it is cropped by the viewport. */}
      {numText && (
        <AbsoluteFill
          style={{
            alignItems: portrait ? 'center' : 'flex-start',
            justifyContent: 'center',
            paddingLeft: portrait ? 0 : SAFE.x * 0.5,
            pointerEvents: 'none',
          }}
        >
          <span
            style={{
              fontFamily: `"${brand.fonts.latin}", sans-serif`,
              fontWeight: 900,
              fontSize: portrait ? TYPE.hero * 1.5 : TYPE.hero * 1.9,
              letterSpacing: '-0.04em',
              color: accent,
              opacity: 0.12 * scaleIn(frame, fps, 0, 0.95, 0.7).opacity,
              lineHeight: 1,
              whiteSpace: 'nowrap',
            }}
          >
            {numText}
          </span>
        </AbsoluteFill>
      )}

      <AbsoluteFill
        style={{
          padding: `${SAFE.y * 2}px ${SAFE.x}px`,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: portrait ? 'center' : 'flex-start',
          gap: SPACE.xl,
          opacity: tailFade(frame, durationInFrames, fps),
        }}
      >
        {subjectText && (
          <Chip brand={brand} text={subjectText} size={TYPE.small} frame={frame} fps={fps} delay={0.1} />
        )}

        <ScriptText
          text={text}
          brand={brand}
          size={titleSize}
          weight={800}
          align={portrait ? 'center' : 'left'}
          style={{
            ...fadeUp(frame, fps, 0.25, 30),
            maxWidth: boxWidth,
            lineHeight: type.script === 'en' ? 1.03 : type.lineHeight,
            textShadow: '0 3px 0 rgba(6,8,12,0.16)',
            // Two/three-line clamp: the fitter already sized the text to fit, this
            // is the belt-and-braces guarantee against a pathological string.
            display: '-webkit-box',
            WebkitLineClamp: lineClamp,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        />

        <Rule brand={brand} width={portrait ? 240 : 300} frame={frame} fps={fps} delay={0.55} thickness={8} />
      </AbsoluteFill>

      {/* Series progress: where this lesson sits, e.g. 3 of 8. */}
      {typeof count === 'number' && count > 0 && (
        <AbsoluteFill style={{ justifyContent: 'flex-end', padding: `${SAFE.y}px ${SAFE.x}px` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.lg, ...fadeUp(frame, fps, 0.7, 14) }}>
            <ProgressBar
              brand={brand}
              progress={progressBarOf(index ?? 1, count)}
              width={portrait ? width - SAFE.x * 2 - 140 : 420}
              height={10}
            />
            <span
              style={{
                fontFamily: `"${brand.fonts.latin}", sans-serif`,
                fontWeight: 800,
                fontSize: TYPE.micro,
                letterSpacing: '0.14em',
                color: `${brand.colors.text}99`,
              }}
            >
              {String(index ?? 1).padStart(2, '0')} / {String(count).padStart(2, '0')}
            </span>
          </div>
        </AbsoluteFill>
      )}

      {/* Subject-coloured corner tab: gives each subject its own silhouette. */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          [portrait ? 'left' : 'right']: 0,
          width: portrait ? '100%' : 180,
          height: portrait ? 18 : '100%',
          background: `linear-gradient(${portrait ? '90deg' : '180deg'}, ${accent} 0%, ${brand.colors.secondary} 100%)`,
          opacity: 0.9,
          transform: portrait ? `scaleX(${wipe(frame, fps, 0.1, 0.7)})` : `scaleY(${wipe(frame, fps, 0.1, 0.7)})`,
          transformOrigin: portrait ? 'left center' : 'center top',
        }}
      />
    </Stage>
  );
};
