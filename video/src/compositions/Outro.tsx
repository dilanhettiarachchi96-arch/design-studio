/**
 * Outro — thank-you, handles, and a placeholder area for "next video".
 *
 * The next-video area is drawn as a labelled dashed frame rather than filled
 * with a fake thumbnail: the editor drops their own clip there, and an empty
 * slot that reads as intentional is better than a placeholder photo that ships
 * by accident.
 */
import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { Chip, Logo, ProgressBar, ScriptText, Stage, advanceFor, fitSize } from '../components/core';
import { pick, typeFor, type Brand } from '../lib/brand';
import { RADIUS, SPACE, TYPE } from '../lib/tokens';
import { fadeUp, slideIn, tailFade, timeline, wipe } from '../lib/motion';

export interface OutroProps {
  brand: Brand;
  title?: string | { si?: string; en?: string; ta?: string };
  handle?: string;
  nextTitle?: string | { si?: string; en?: string; ta?: string };
  schedule?: string;
  lang?: 'si' | 'en' | 'ta';
  durationSec?: number;
  showNextSlot?: boolean;
  vertical?: boolean;
}

export const Outro: React.FC<OutroProps> = ({
  brand, title, handle, nextTitle, schedule, lang, showNextSlot = true, vertical,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const portrait = vertical || height > width;

  const thanks = pick(title, lang) || 'Thank you for watching';
  const next = pick(nextTitle, lang);
  const scheduleText = pick(schedule, lang);
  const thanksType = typeFor(thanks, brand);
  const thanksSize = fitSize(thanks, {
    max: portrait ? TYPE.h1 : TYPE.display,
    min: TYPE.h3,
    maxCharsPerLine: 18,
    boxWidth: portrait ? width - 200 : (showNextSlot ? width * 0.52 : width - 240),
    lines: 2,
    avgAdvance: advanceFor(thanks),
  });

  const slotWidth = portrait ? width - 200 : Math.round(width * 0.4);
  const slotHeight = portrait ? 420 : Math.round(slotWidth * 0.5625);

  return (
    <Stage brand={brand} variant="grid" padding={0}>
      <AbsoluteFill
        style={{
          padding: `${SPACE['4xl']}px ${SPACE['5xl']}px`,
          display: 'flex',
          flexDirection: portrait ? 'column' : 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: SPACE['3xl'],
          opacity: tailFade(frame, durationInFrames, fps),
        }}
      >
        {/* left / top: the message */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.xl, maxWidth: portrait ? '100%' : '54%' }}>
          <div style={fadeUp(frame, fps, 0, 24)}>
            <Logo brand={brand} size={72} nameSize={38} />
          </div>

          <ScriptText
            text={thanks}
            brand={brand}
            size={thanksSize}
            weight={800}
            style={{ ...fadeUp(frame, fps, 0.25, 26), lineHeight: thanksType.script === 'en' ? 1.04 : thanksType.lineHeight }}
          />

          <div style={{ width: 220 * wipe(frame, fps, 0.6, 0.5), height: 8, borderRadius: 4, background: brand.colors.secondary }} />

          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.md, ...fadeUp(frame, fps, 0.7, 18) }}>
            {handle && (
              <ScriptText text={handle} brand={brand} size={TYPE.lead} weight={700} color={brand.colors.primary} />
            )}
            {scheduleText && (
              <ScriptText text={scheduleText} brand={brand} size={TYPE.body} weight={600} color={`${brand.colors.text}b0`} />
            )}
          </div>

          <Chip brand={brand} text={brand.shortName ? `@${brand.shortName}` : brand.displayName} frame={frame} fps={fps} delay={0.95} />
        </div>

        {/* right / bottom: the next-video slot */}
        {showNextSlot && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.md, ...slideIn(frame, fps, 'right', 0.5, 90) }}>
            <div
              style={{
                width: slotWidth,
                height: slotHeight,
                borderRadius: RADIUS.lg,
                border: `3px dashed ${brand.colors.text}44`,
                background: `${brand.colors.primary}0e`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                padding: SPACE.xl,
              }}
            >
              <ScriptText
                text={next || 'Next video'}
                brand={brand}
                size={next ? TYPE.h3 : TYPE.lead}
                weight={next ? 700 : 600}
                align="center"
                color={`${brand.colors.text}${next ? 'dd' : '77'}`}
              />
            </div>
            <ProgressBar brand={brand} progress={timeline(frame, durationInFrames)} width={slotWidth} height={10} />
          </div>
        )}
      </AbsoluteFill>
    </Stage>
  );
};
