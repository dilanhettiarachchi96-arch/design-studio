/**
 * Motion tokens and easing helpers — the single place timing lives.
 *
 * Rule for this file: every animation is deterministic and critically damped.
 * Nothing randomises per frame, nothing uses an under-damped spring, and every
 * helper returns pure values from `frame`, so re-renders are frame-identical and
 * two runs of the same composition produce the same MP4. `studio video` renders
 * with `--concurrency` in mind, so a helper must never touch the DOM or time.
 */
import { Easing, interpolate, spring } from 'remotion';

export const FPS_DEFAULT = 30;
export const FPS_OPTIONS = [24, 25, 30, 60] as const;

/** Durations in seconds — convert with `sec()`. */
export const DUR = {
  inFast: 0.30,
  in: 0.42,
  inSlow: 0.60,
  out: 0.34,
  stagger: 0.12,
  holdShort: 0.65,
  hold: 1.10,
} as const;

export const EASE = {
  /** Decelerating: the default for anything entering the frame. */
  out: Easing.bezier(0.16, 1, 0.3, 1),
  /** Accelerating: exits only. */
  in: Easing.bezier(0.7, 0, 0.84, 0),
  inOut: Easing.bezier(0.65, 0, 0.35, 1),
  /** For wipes and bars: linear reads as mechanical, this reads as designed. */
  sweep: Easing.bezier(0.33, 0.9, 0.2, 1),
} as const;

/**
 * Springs. Damping is set above the critical point for the given stiffness
 * (damping ≈ 2·√(stiffness·mass)) so motion settles without overshoot ring —
 * overshoot in a logo reveal is the main source of "jittery" looking renders.
 */
export const SPRING = {
  settle: { damping: 30, stiffness: 190, mass: 1 },   // slightly soft, no ring
  crisp: { damping: 34, stiffness: 300, mass: 1 },    // snappier, still no ring
} as const;

/** Seconds → frames, rounded. */
export const sec = (seconds: number, fps: number): number => Math.round(seconds * fps);

/** Frame at which an element with `delaySec` starts animating. */
export const at = (delaySec: number, fps: number): number => sec(delaySec, fps);

export interface EnterStyle {
  opacity: number;
  transform: string;
}

/** Fade + rise. The workhorse entrance. */
export function fadeUp(frame: number, fps: number, delaySec = 0, distance = 26, durSec = DUR.in): EnterStyle {
  const start = at(delaySec, fps);
  const progress = interpolate(frame, [start, start + sec(durSec, fps)], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: EASE.out,
  });
  return {
    opacity: progress,
    transform: `translate3d(0, ${(1 - progress) * distance}px, 0)`,
  };
}

/** Fade + scale. For logos, badges and panels. */
export function scaleIn(frame: number, fps: number, delaySec = 0, from = 0.9, durSec = DUR.inSlow): EnterStyle {
  const start = at(delaySec, fps);
  const progress = interpolate(frame, [start, start + sec(durSec, fps)], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: EASE.out,
  });
  return {
    opacity: progress,
    transform: `scale(${from + (1 - from) * progress})`,
  };
}

/** Slides in from a side. `from` is 'left' | 'right' | 'bottom'. */
export function slideIn(frame: number, fps: number, from: 'left' | 'right' | 'bottom',
                        delaySec = 0, distance = 120, durSec = DUR.in): EnterStyle {
  const start = at(delaySec, fps);
  const progress = interpolate(frame, [start, start + sec(durSec, fps)], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: EASE.out,
  });
  const offset = (1 - progress) * distance;
  const axis = from === 'bottom' ? `translate3d(0, ${offset}px, 0)`
    : `translate3d(${from === 'left' ? -offset : offset}px, 0, 0)`;
  return { opacity: progress, transform: axis };
}

/** Non-linear wipe progress for rules, bars and underlines (0→1). */
export function wipe(frame: number, fps: number, delaySec = 0, durSec = 0.5): number {
  const start = at(delaySec, fps);
  return interpolate(frame, [start, start + sec(durSec, fps)], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: EASE.sweep,
  });
}

/** Spring-backed entrance for hero elements (returns 0→1). */
export function pop(frame: number, fps: number, delaySec = 0, config = SPRING.settle): number {
  return spring({ frame: frame - at(delaySec, fps), fps, config, durationInFrames: sec(0.9, fps) });
}

/**
 * Exit opacity for compositions that fade out at the end. Returns 1 until the
 * last `DUR.out` seconds, then falls to 0.
 */
export function tailFade(frame: number, durationInFrames: number, fps: number, durSec = DUR.out): number {
  const start = durationInFrames - sec(durSec, fps);
  return interpolate(frame, [start, durationInFrames - 1], [1, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: EASE.in,
  });
}

/** Linear 0→1 progress across the whole composition (countdown bars). */
export function timeline(frame: number, durationInFrames: number): number {
  return interpolate(frame, [0, Math.max(1, durationInFrames - 1)], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
}

/**
 * How long a title should hold, in seconds, derived from its content: long
 * Sinhala headlines get more time, and a two-line title gets more than one line.
 * A lesson title should never flash past unread.
 */
export function holdForTitle(title: string, lines = 1): number {
  const chars = (title || '').trim().length;
  const perLine = Math.max(2.2, chars / 14);       // ~14 characters per second of reading
  return Math.min(9, perLine + (lines - 1) * 0.9);
}

/** Where item `index` (1-based) sits in a series of `count`, clamped to 0–1. */
export function progressBarOf(index: number, count: number): number {
  if (!count || count <= 0) return 0;
  return Math.max(0, Math.min(1, index / count));
}
