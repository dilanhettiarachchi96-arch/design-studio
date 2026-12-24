/**
 * Remotion root — registers the six compositions.
 *
 * One deliberate decision per composition: `calculateMetadata` resolves the real
 * width, height, fps and duration from the props before a single frame renders.
 * That is what makes `--fps 60`, `--vertical` and "long titles hold longer" work
 * without duplicating compositions: the CLI just passes different props.
 */
import React from 'react';
import { Composition, registerRoot } from 'remotion';
import { ChapterCard, durationFor as chapterDuration } from './compositions/ChapterCard';
import { EndScreen } from './compositions/EndScreen';
import { Intro } from './compositions/Intro';
import { LowerThird } from './compositions/LowerThird';
import { Outro } from './compositions/Outro';
import { Subscribe } from './compositions/Subscribe';
import { FPS_DEFAULT, holdForTitle } from './lib/motion';
import { pick, type Brand } from './lib/brand';

/** Fallback kit so the Studio/preview opens even without a brand prop. */
const fallbackBrand: Brand = {
  id: 'coderlanka',
  displayName: 'CoderLanka',
  tagline: 'Code · Teach · Ship',
  logo: 'logo.svg',
  logoLight: 'logo-light.svg',
  logoMode: 'mark+text',
  colors: { primary: '#22D3EE', secondary: '#A78BFA', bg: '#0B1020', text: '#EAF2FF', accent: '#34D399', onPrimary: '#04121A' },
  fonts: { heading: 'Lexend', body: 'Lexend', latin: 'Inter' },
  languages: ['si', 'en'],
};

export interface BaseProps {
  brand?: Brand;
  fps?: number;
  vertical?: boolean;
  durationSec?: number;
}

interface MetaInput {
  props: Record<string, unknown>;
}

/** Shared metadata resolver: 1920×1080 (or 1080×1920), fps and duration from props. */
function metaFor(defaultSec: number, durationFromProps?: (props: Record<string, unknown>) => number) {
  return ({ props }: MetaInput) => {
    const p = props as BaseProps & Record<string, unknown>;
    const vertical = !!p.vertical;
    const fps = Number(p.fps) || FPS_DEFAULT;
    const requested = Number(p.durationSec);
    const computed = durationFromProps ? durationFromProps(props) : defaultSec;
    const seconds = Number.isFinite(requested) && requested > 0.4 ? requested : computed;
    return {
      durationInFrames: Math.max(Math.round(fps * 0.6), Math.round(fps * seconds)),
      fps,
      width: vertical ? 1080 : 1920,
      height: vertical ? 1920 : 1080,
    };
  };
}

const RemotionRoot: React.FC = () => (
  <>
    <Composition
      id="Intro"
      component={Intro as unknown as React.ComponentType<Record<string, unknown>>}
      defaultProps={{ brand: fallbackBrand, channel: 'CoderLanka', tagline: 'Code · Teach · Ship', durationSec: 4 } as never}
      durationInFrames={120}
      fps={FPS_DEFAULT}
      width={1920}
      height={1080}
      calculateMetadata={metaFor(4)}
    />

    <Composition
      id="Outro"
      component={Outro as unknown as React.ComponentType<Record<string, unknown>>}
      defaultProps={{ brand: fallbackBrand, handle: '@coderlanka', schedule: 'every Friday', durationSec: 7 } as never}
      durationInFrames={210}
      fps={FPS_DEFAULT}
      width={1920}
      height={1080}
      calculateMetadata={metaFor(7, ({ title, lang }) => holdForTitle(pick(title, lang as string), 2) + 1.5)}
    />

    <Composition
      id="LowerThird"
      component={LowerThird as unknown as React.ComponentType<Record<string, unknown>>}
      defaultProps={{ brand: fallbackBrand, name: 'Name Surname', role: 'Role', durationSec: 6 } as never}
      durationInFrames={180}
      fps={FPS_DEFAULT}
      width={1920}
      height={1080}
      calculateMetadata={metaFor(6, ({ name, lang }) => holdForTitle(pick(name, lang as string)) + 1.2)}
    />

    <Composition
      id="Subscribe"
      component={Subscribe as unknown as React.ComponentType<Record<string, unknown>>}
      defaultProps={{ brand: fallbackBrand, label: 'Subscribe', handle: '@coderlanka', durationSec: 3 } as never}
      durationInFrames={90}
      fps={FPS_DEFAULT}
      width={1920}
      height={1080}
      calculateMetadata={metaFor(3)}
    />

    <Composition
      id="EndScreen"
      component={EndScreen as unknown as React.ComponentType<Record<string, unknown>>}
      defaultProps={{ brand: fallbackBrand, thanks: 'Thanks for watching', durationSec: 20 } as never}
      durationInFrames={600}
      fps={FPS_DEFAULT}
      width={1920}
      height={1080}
      calculateMetadata={metaFor(20)}
    />

    <Composition
      id="ChapterCard"
      component={ChapterCard as unknown as React.ComponentType<Record<string, unknown>>}
      defaultProps={{ brand: fallbackBrand, title: 'Introduction', number: '01', index: 1, count: 8 } as never}
      durationInFrames={120}
      fps={FPS_DEFAULT}
      width={1920}
      height={1080}
      calculateMetadata={metaFor(3.4, (props) => chapterDuration(props as never) + 0.4)}
    />
  </>
);

registerRoot(RemotionRoot);
