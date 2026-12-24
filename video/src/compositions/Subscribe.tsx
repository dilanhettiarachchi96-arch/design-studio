/**
 * Subscribe / bell — a small overlay that can sit on any video.
 *
 * Drawn with SVG rather than an icon font or emoji: an emoji would fall back to
 * a colour font that varies per machine, and this has to look identical in every
 * render. The bell rings by rotating around its crown with a damped spring (no
 * overshoot, no jitter).
 */
import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { ScriptText } from '../components/core';
import { typeFor, readableOn, type Brand } from '../lib/brand';
import { RADIUS, SPACE, TYPE } from '../lib/tokens';
import { EASE, fadeUp, scaleIn, sec, tailFade } from '../lib/motion';

export interface SubscribeProps {
  brand: Brand;
  label?: string | { si?: string; en?: string; ta?: string };
  handle?: string;
  lang?: 'si' | 'en' | 'ta';
  transparent?: boolean;
  durationSec?: number;
  vertical?: boolean;
}

const Bell: React.FC<{ size: number; color: string; ring: number }> = ({ size, color, ring }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    style={{ transformOrigin: '50% 18%', transform: `rotate(${ring}deg)`, display: 'block' }}
  >
    <path
      d="M12 3.2c-3.1 0-5.6 2.5-5.6 5.6v3.4l-1.5 2.6c-.3.5 0 1.2.6 1.2h13c.6 0 .9-.7.6-1.2l-1.5-2.6V8.8c0-3.1-2.5-5.6-5.6-5.6Z"
      fill={color}
    />
    <path d="M9.9 18.2a2.2 2.2 0 0 0 4.2 0" fill={color} />
  </svg>
);

export const Subscribe: React.FC<SubscribeProps> = ({ brand, label, handle, lang, transparent = false, vertical }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const portrait = vertical || height > width;

  const text = typeof label === 'string' ? label
    : (label && (label.si || label.en || label.ta)) ? (label.si || label.en || label.ta)!
      : 'Subscribe';
  const type = typeFor(text, brand);

  const pillSize = portrait ? TYPE.lead : TYPE.h3;
  const bg = brand.colors.primary;
  const fg = brand.colors.onPrimary || readableOn(bg);

  // Bell rings in two damped swings then rests — enough to catch the eye.
  const ringStart = sec(0.35, fps);
  const ring = interpolate(
    frame,
    [ringStart, ringStart + sec(0.18, fps), ringStart + sec(0.42, fps), ringStart + sec(0.62, fps)],
    [0, -14, 9, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: EASE.inOut },
  );

  const pulse = 1 + Math.sin(Math.max(0, frame - sec(0.6, fps)) / fps * Math.PI * 1.1) * 0.015;

  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: tailFade(frame, durationInFrames, fps) }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: SPACE.lg, transform: `scale(${pulse})` }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: Math.round(pillSize * 0.42),
            background: bg,
            color: fg,
            padding: `${Math.round(pillSize * 0.42)}px ${Math.round(pillSize * 0.78)}px`,
            borderRadius: RADIUS.pill,
            boxShadow: transparent ? '0 20px 52px rgba(6,8,12,0.35)' : 'none',
            ...scaleIn(frame, fps, 0, 0.9, 0.45),
          }}
        >
          <Bell size={Math.round(pillSize * 0.86)} color={fg} ring={ring} />
          <ScriptText
            text={text}
            brand={brand}
            size={pillSize}
            weight={800}
            color={fg}
            style={{ lineHeight: type.script === 'en' ? 1.06 : type.lineHeight }}
          />
        </div>

        {handle && (
          <ScriptText
            text={handle}
            brand={brand}
            size={TYPE.body}
            weight={700}
            color={transparent ? '#ffffff' : brand.colors.text}
            style={{
              ...fadeUp(frame, fps, 0.5, 14),
              textShadow: transparent ? '0 3px 14px rgba(6,8,12,0.6)' : 'none',
            }}
          />
        )}
      </div>
    </AbsoluteFill>
  );
};
