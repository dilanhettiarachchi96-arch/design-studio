/**
 * End screen — 20 s layout with the safe areas YouTube's own end-screen elements
 * occupy, plus a countdown bar so the viewer can see how long is left.
 *
 * The two video slots are drawn as dashed, labelled frames matching YouTube's
 * element rectangles (1.78:1 and 1:1 areas inside the 1920×1080 safe zone), so
 * when the editor places the real elements in the Studio they land exactly on
 * the design instead of on top of the text.
 */
import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { Logo, ScriptText, Stage, advanceFor, fitSize } from '../components/core';
import { pick, typeFor, type Brand } from '../lib/brand';
import { RADIUS, SAFE, SPACE, TYPE } from '../lib/tokens';
import { fadeUp, scaleIn, sec, tailFade, timeline, wipe } from '../lib/motion';

export interface EndScreenProps {
  brand: Brand;
  thanks?: string | { si?: string; en?: string; ta?: string };
  nextVideoLabel?: string | { si?: string; en?: string; ta?: string };
  bestVideoLabel?: string | { si?: string; en?: string; ta?: string };
  subscribeLabel?: string;
  handle?: string;
  lang?: 'si' | 'en' | 'ta';
  /** Show the countdown bar (default true). */
  countdown?: boolean;
  durationSec?: number;
  vertical?: boolean;
}

/** YouTube's end-screen element geometry inside a 1920×1080 frame (safe zone). */
const SLOTS = {
  wide: { x: 720, y: 260, w: 640, h: 360 },     // 16:9 "video" element
  square: { x: 1420, y: 260, w: 340, h: 340 },  // 1:1 "video" element
  subscribe: { x: 1420, y: 640, w: 340, h: 120 },
} as const;

export const EndScreen: React.FC<EndScreenProps> = ({
  brand, thanks, nextVideoLabel, bestVideoLabel, subscribeLabel, handle, lang, countdown = true, vertical,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const portrait = vertical || height > width;

  const thanksText = pick(thanks, lang) || 'Thanks for watching';
  const nextLabel = pick(nextVideoLabel, lang) || 'Watch next';
  const bestLabel = pick(bestVideoLabel, lang) || 'Popular video';
  const type = typeFor(thanksText, brand);
  const thanksSize = fitSize(thanksText, {
    max: TYPE.h2, min: TYPE.lead, maxCharsPerLine: 18, boxWidth: portrait ? width - 200 : 600, lines: 2,
    avgAdvance: advanceFor(thanksText),
  });

  const secondsLeft = Math.max(0, Math.ceil((durationInFrames - frame) / fps));

  return (
    <Stage brand={brand} variant="grid" padding={0}>
      <AbsoluteFill style={{ opacity: tailFade(frame, durationInFrames, fps) }}>
        {/* masthead */}
        <div style={{ position: 'absolute', left: SAFE.x, top: SAFE.y, ...fadeUp(frame, fps, 0, 18) }}>
          <Logo brand={brand} size={70} nameSize={36} />
        </div>

        {/* the message, left of the element grid */}
        <div
          style={{
            position: 'absolute',
            left: SAFE.x,
            top: portrait ? 300 : 460,
            width: portrait ? width - SAFE.x * 2 : 520,
            display: 'flex',
            flexDirection: 'column',
            gap: SPACE.lg,
          }}
        >
          <ScriptText
            text={thanksText}
            brand={brand}
            size={thanksSize}
            weight={800}
            style={{ ...fadeUp(frame, fps, 0.2, 22), lineHeight: type.script === 'en' ? 1.04 : type.lineHeight }}
          />
          <div style={{ width: 200 * wipe(frame, fps, 0.5, 0.5), height: 8, borderRadius: 4, background: brand.colors.secondary }} />
          {handle && (
            <ScriptText
              text={handle}
              brand={brand}
              size={TYPE.lead}
              weight={700}
              color={brand.colors.primary}
              style={fadeUp(frame, fps, 0.6, 14)}
            />
          )}
        </div>

        {/* element slots (hidden in the vertical cut, where YouTube uses its own) */}
        {!portrait && (
          <>
            <Slot brand={brand} rect={SLOTS.wide} label={nextLabel} frame={frame} fps={fps} delay={0.35} />
            <Slot brand={brand} rect={SLOTS.square} label={bestLabel} frame={frame} fps={fps} delay={0.45} />
            <Slot
              brand={brand}
              rect={SLOTS.subscribe}
              label={subscribeLabel || 'Subscribe'}
              frame={frame}
              fps={fps}
              delay={0.55}
              filled
            />
          </>
        )}

        {/* countdown */}
        {countdown && (
          <div style={{ position: 'absolute', left: SAFE.x, right: SAFE.x, bottom: SAFE.y }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: SPACE.sm }}>
              <span style={{
                fontFamily: `"${brand.fonts.latin}", sans-serif`, fontWeight: 800,
                fontSize: TYPE.micro, letterSpacing: '0.14em', textTransform: 'uppercase',
                color: `${brand.colors.text}88`,
              }}>
                {brand.displayName}
              </span>
              <span style={{
                fontFamily: `"${brand.fonts.latin}", sans-serif`, fontWeight: 800,
                fontSize: TYPE.micro, color: `${brand.colors.text}88`,
              }}>
                {secondsLeft}s
              </span>
            </div>
            <div style={{ height: 12, borderRadius: 6, background: `${brand.colors.text}1f`, overflow: 'hidden' }}>
              <div style={{
                width: `${timeline(frame, durationInFrames) * 100}%`,
                height: '100%',
                background: `linear-gradient(90deg, ${brand.colors.primary}, ${brand.colors.secondary})`,
              }} />
            </div>
          </div>
        )}
      </AbsoluteFill>
    </Stage>
  );
};

const Slot: React.FC<{
  brand: Brand; rect: { x: number; y: number; w: number; h: number }; label: string;
  frame: number; fps: number; delay: number; filled?: boolean;
}> = ({ brand, rect, label, frame, fps, delay, filled }) => (
  <div
    style={{
      position: 'absolute',
      left: rect.x,
      top: rect.y,
      width: rect.w,
      height: rect.h,
      borderRadius: RADIUS.md,
      border: `3px dashed ${brand.colors.text}44`,
      background: filled ? brand.colors.primary : `${brand.colors.primary}0d`,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: SPACE.md,
      boxSizing: 'border-box',
      ...scaleIn(frame, fps, delay, 0.94, 0.4),
    }}
  >
    <ScriptText
      text={label}
      brand={brand}
      size={filled ? TYPE.small : TYPE.micro}
      weight={800}
      align="center"
      color={filled ? (brand.colors.onPrimary || '#fff') : `${brand.colors.text}66`}
    />
  </div>
);
