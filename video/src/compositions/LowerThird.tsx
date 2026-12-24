/**
 * Lower-third — name + role, designed to overlay someone else's footage.
 *
 * Transparency is the point: `--transparent` renders ProRes 4444 (or a PNG
 * sequence) with a real alpha channel, so this drops onto any video in any
 * editor. Because it sits over unknown footage, the panel carries its own
 * contrast: a solid brand bar with a soft shadow instead of relying on the
 * video behind it.
 */
import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { ScriptText, advanceFor, fitSize } from '../components/core';
import { pick, typeFor, type Brand, readableOn } from '../lib/brand';
import { RADIUS, SAFE, SPACE, TYPE } from '../lib/tokens';
import { DUR, fadeUp, sec, slideIn, wipe } from '../lib/motion';
import { interpolate } from 'remotion';

export interface LowerThirdProps {
  brand: Brand;
  name?: string | { si?: string; en?: string; ta?: string };
  role?: string | { si?: string; en?: string; ta?: string };
  lang?: 'si' | 'en' | 'ta';
  transparent?: boolean;
  durationSec?: number;
  /** 'bottom-left' (default) or 'bottom-right'. */
  corner?: 'bottom-left' | 'bottom-right';
  vertical?: boolean;
}

export const LowerThird: React.FC<LowerThirdProps> = ({
  brand, name, role, lang, transparent = false, corner = 'bottom-left', vertical,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const portrait = vertical || height > width;

  const who = pick(name, lang) || 'Name Surname';
  const what = pick(role, lang);
  const type = typeFor(who, brand);

  const panelWidth = portrait ? width - SAFE.x * 2 : Math.round(width * 0.42);
  const whoSize = fitSize(who, {
    max: TYPE.h3, min: TYPE.lead, maxCharsPerLine: 22, boxWidth: panelWidth - SPACE['3xl'],
    avgAdvance: advanceFor(who),
  });

  // In/out: slides in over DUR.in, holds, eases out in the last DUR.out seconds.
  const outStart = durationInFrames - sec(DUR.out, fps);
  const outProgress = interpolate(frame, [outStart, durationInFrames - 1], [1, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  const entrance = slideIn(frame, fps, corner === 'bottom-left' ? 'left' : 'right', 0.15, 90);
  const wipeProgress = wipe(frame, fps, 0.15, 0.5);

  return (
    // No Stage: a lower third is an overlay, so the frame stays transparent.
    <AbsoluteFill style={{ opacity: entrance.opacity * outProgress }}>
      <div
        style={{
          position: 'absolute',
          [corner === 'bottom-left' ? 'left' : 'right']: SAFE.x,
          bottom: portrait ? SAFE.y * 3 : SAFE.y * 1.5,
          width: panelWidth,
          transform: entrance.transform,
          display: 'flex',
          flexDirection: 'column',
          alignItems: corner === 'bottom-left' ? 'flex-start' : 'flex-end',
        }}
      >
        {/* accent rule that wipes in ahead of the panel */}
        <div style={{
          width: `${wipeProgress * 100}%`,
          height: 8,
          borderRadius: 4,
          background: brand.colors.secondary,
          marginBottom: SPACE.md,
        }} />

        <div
          style={{
            background: brand.colors.primary,
            color: brand.colors.onPrimary || readableOn(brand.colors.primary),
            padding: `${SPACE.lg}px ${SPACE['2xl']}px`,
            borderRadius: RADIUS.md,
            boxShadow: '0 24px 64px rgba(6,8,12,0.42)',
            display: 'flex',
            flexDirection: 'column',
            gap: SPACE.xs,
            width: '100%',
            boxSizing: 'border-box',
          }}
        >
          <ScriptText
            text={who}
            brand={brand}
            size={whoSize}
            weight={800}
            color={brand.colors.onPrimary || '#fff'}
            style={{ lineHeight: type.script === 'en' ? 1.08 : type.lineHeight }}
          />
          {what && (
            <ScriptText
              text={what}
              brand={brand}
              size={TYPE.small}
              weight={600}
              color={`${brand.colors.onPrimary || '#ffffff'}cc`}
              style={fadeUp(frame, fps, 0.35, 12)}
            />
          )}
        </div>

        {/* Brand wordmark, so a shared clip still carries the channel. Over
            unknown footage it has to be readable on its own, so on a transparent
            render it goes white with a shadow instead of the brand ink colour. */}
        <div style={{ marginTop: SPACE.md, opacity: 0.92, ...fadeUp(frame, fps, 0.5, 10) }}>
          <span
            style={{
              fontFamily: `"${brand.fonts.latin}", sans-serif`,
              fontWeight: 800,
              fontSize: TYPE.micro,
              letterSpacing: '0.1em',
              color: transparent ? '#ffffff' : brand.colors.text,
              textShadow: transparent ? '0 2px 10px rgba(6,8,12,0.75)' : 'none',
              textTransform: 'uppercase',
            }}
          >
            {brand.displayName}
          </span>
        </div>
      </div>
    </AbsoluteFill>
  );
};
