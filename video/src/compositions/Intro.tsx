/**
 * Intro — logo reveal + channel name (default 4 s, 3–5 s recommended).
 *
 * Beat sheet: mark pops (0.35 s) → wordmark rises (0.5 s) → rule wipes (0.8 s) →
 * tagline fades (1.0 s) → everything holds → tail fade.
 * The motion is spring-settled rather than cut, so a 4-second intro never feels
 * abrupt, and nothing overshoots (see lib/motion.ts).
 */
import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { Logo, Rule, ScriptText, Stage, advanceFor, fitSize } from '../components/core';
import { typeFor, pick, type Brand } from '../lib/brand';
import { SPACE, TYPE } from '../lib/tokens';
import { DUR, fadeUp, pop, scaleIn, tailFade, wipe } from '../lib/motion';

export interface IntroProps {
  brand: Brand;
  /** Channel name; falls back to the brand display name. */
  channel?: string | { si?: string; en?: string; ta?: string };
  tagline?: string | { si?: string; en?: string; ta?: string };
  lang?: 'si' | 'en' | 'ta';
  /** Seconds; also settable per render via --duration. */
  durationSec?: number;
  vertical?: boolean;
}

export const Intro: React.FC<IntroProps> = ({ brand, channel, tagline, lang, vertical }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const name = pick(channel, lang) || brand.displayName;
  const sub = pick(tagline, lang) || brand.tagline || '';
  const type = typeFor(name, brand);
  const portrait = vertical || height > width;

  const nameSize = fitSize(name, {
    max: portrait ? TYPE.h1 : TYPE.display,
    min: TYPE.h3,
    maxCharsPerLine: 16,
    boxWidth: width - (portrait ? 160 : 2 * 120) - 140,
    avgAdvance: advanceFor(name),
  });

  const logoSize = portrait ? 132 : 148;

  return (
    <Stage brand={brand} variant="wash" padding={0}>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: tailFade(frame, durationInFrames, fps) }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: SPACE['2xl'] }}>
          <div style={scaleIn(frame, fps, 0, 0.86)}>
            <Logo brand={brand} size={logoSize} withName={false} />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: SPACE.lg }}>
            <ScriptText
              text={name}
              brand={brand}
              size={nameSize}
              weight={800}
              align="center"
              style={{ lineHeight: type.script === 'en' ? 1.02 : type.lineHeight, textAlign: 'center' }}
            />
            <Rule brand={brand} width={portrait ? 260 : 320} frame={frame} fps={fps} delay={0.8} thickness={8} />
            {sub && (
              <ScriptText
                text={sub}
                brand={brand}
                size={portrait ? TYPE.lead : TYPE.h3}
                weight={600}
                align="center"
                color={`${brand.colors.text}cc`}
                style={{ ...fadeUp(frame, fps, 1.0, 20), textAlign: 'center' }}
              />
            )}
          </div>
        </div>
      </AbsoluteFill>

      {/* A quiet brand wash corner that breathes once — no loop, no distraction. */}
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          background: `radial-gradient(48% 60% at 8% 110%, ${brand.colors.secondary}${Math.round(pop(frame, fps, 0.6) * 22).toString(16).padStart(2, '0')} 0%, transparent 70%)`,
        }}
      />
    </Stage>
  );
};
