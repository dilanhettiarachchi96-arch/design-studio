/**
 * `studio video` — the CLI face of the Remotion kit in design/video.
 *
 * The heavy lifting happens in video/render.mjs (bundler + renderer), which this
 * module calls as a child process so the CLI process stays free of React and
 * 200 MB of node_modules. What lives here:
 *   * argument validation against video/compositions.manifest.json
 *   * the disk guard (video files are the largest things this studio writes)
 *   * brand resolution, so `--brand` is checked before a child process starts
 *   * `preview`, which renders one full-quality frame and opens it — honest and
 *     instant, unlike pretending to run the Remotion Studio UI we do not have
 */
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs, existsSync } from 'node:fs';
import {
  ROOT, StudioError, loadConfig, assertDiskSpace, humanBytes, relFromCwd, resolveUserPath, readJsonFile,
} from './util.ts';
import { loadBrand, listBrandIds } from './brand.ts';

const run = promisify(execFile);

export interface CompositionSpec {
  id: string;
  name: string;
  description: string;
  defaultDurationSec: number;
  durationRangeSec: [number, number];
  supportsVertical: boolean;
  supportsTransparent: boolean;
  exampleData: string;
  notes?: string;
  beats?: string[];
  durationRule?: string;
}

export interface VideoManifest {
  fpsOptions: number[];
  defaultFps: number;
  sizes: Record<string, { width: number; height: number }>;
  compositions: CompositionSpec[];
}

const VIDEO_DIR = () => path.join(ROOT, 'video');
const HARNESS = () => path.join(VIDEO_DIR(), 'render.mjs');

export async function loadVideoManifest(): Promise<VideoManifest> {
  const file = path.join(VIDEO_DIR(), 'compositions.manifest.json');
  if (!existsSync(file)) {
    throw new StudioError('the video kit is missing video/compositions.manifest.json',
      'Restore design/video/ (see TEMPLATES.md → youtube-kit).');
  }
  return JSON.parse(await fs.readFile(file, 'utf8')) as VideoManifest;
}

export function findComposition(manifest: VideoManifest, id: string): CompositionSpec {
  const wanted = id.toLowerCase();
  const spec = manifest.compositions.find((c) => c.id.toLowerCase() === wanted);
  if (!spec) {
    throw new StudioError(`unknown composition "${id}"`,
      `Available: ${manifest.compositions.map((c) => c.id).join(', ')} (see "studio video list")`);
  }
  return spec;
}

function assertHarnessReady(): void {
  if (!existsSync(HARNESS())) {
    throw new StudioError('video/render.mjs is missing', 'The video kit looks incomplete — restore design/video/.');
  }
  if (!existsSync(path.join(VIDEO_DIR(), 'node_modules', 'remotion'))) {
    throw new StudioError('the video kit has no usable Remotion install',
      'design/video/node_modules should symlink to the vendored remotion/node_modules (see README).');
  }
}

/** Where a render will land, so the disk guard can check that volume. */
function defaultOut(spec: CompositionSpec, opts: { vertical: boolean; transparent: boolean }): string {
  const config = loadConfig();
  const ext = opts.transparent ? 'mov' : 'mp4';
  const suffix = `${opts.vertical ? '-vertical' : ''}${opts.transparent ? '-alpha' : ''}`;
  return path.join(config.outputRoot, 'video', `${spec.id.toLowerCase()}${suffix}.${ext}`);
}

export interface VideoRunOptions {
  compositionId: string;
  brandId?: string;
  dataFile?: string;
  out?: string;
  fps?: number;
  durationSec?: number;
  vertical?: boolean;
  transparent?: boolean;
  force?: boolean;
  fast?: boolean;
  crf?: number;
  /** Render one frame instead of the video (0–1 fraction or a frame number). */
  still?: string | number;
  scale?: number;
  quiet?: boolean;
}

export interface VideoRunResult {
  kind: 'video' | 'still';
  out: string;
  bytes: number;
  fps: number;
  width: number;
  height: number;
  durationSec?: number;
  durationInFrames: number;
  codec: string;
  transparent: boolean;
  vertical: boolean;
  ms: number;
  freeGB: number;
}

/**
 * Render one composition. `--still` is handled by the same harness so a preview
 * and a video go through identical composition resolution (sizes, fps, duration).
 */
export async function runVideo(opts: VideoRunOptions): Promise<VideoRunResult> {
  assertHarnessReady();
  const manifest = await loadVideoManifest();
  const spec = findComposition(manifest, opts.compositionId);

  const brandId = opts.brandId ?? 'coderlanka';
  const { brand, warnings } = await loadBrand(brandId);   // validates before spawning
  void brand;

  if (opts.transparent && !spec.supportsTransparent) {
    throw new StudioError(`"${spec.id}" has no transparent version`,
      `Overlay compositions are: ${manifest.compositions.filter((c) => c.supportsTransparent).map((c) => c.id).join(', ')}`);
  }
  if (opts.vertical && !spec.supportsVertical) {
    throw new StudioError(`"${spec.id}" is landscape-only`, 'The end screen is designed for 16:9.');
  }
  if (opts.fps && !manifest.fpsOptions.includes(opts.fps)) {
    throw new StudioError(`--fps ${opts.fps} is not supported`,
      `Allowed: ${manifest.fpsOptions.join(', ')}`);
  }
  if (opts.durationSec !== undefined) {
    const [min, max] = spec.durationRangeSec;
    if (opts.durationSec < min || opts.durationSec > max) {
      throw new StudioError(`--duration ${opts.durationSec}s is outside the ${min}–${max}s range for "${spec.id}"`,
        'Shorten or lengthen the script, or render at the default duration.');
    }
  }

  const outFile = opts.out ? resolveUserPath(opts.out, '--out') : defaultOut(spec, {
    vertical: !!opts.vertical, transparent: !!opts.transparent,
  });
  // Video output is the biggest thing this studio writes: check before spawning.
  assertDiskSpace(path.dirname(outFile), 'a video render');

  const dataFile = opts.dataFile ? resolveUserPath(opts.dataFile, '--data') : undefined;
  if (dataFile) await readJsonFile(dataFile, 'video data');   // fail fast on bad JSON

  const argv = [
    HARNESS(),
    '--composition', spec.id,
    '--brand', brandId,
    ...(dataFile ? ['--data', dataFile] : []),
    '--out', outFile,
    ...(opts.fps ? ['--fps', String(opts.fps)] : []),
    ...(opts.durationSec ? ['--duration', String(opts.durationSec)] : []),
    ...(opts.vertical ? ['--vertical'] : []),
    ...(opts.transparent ? ['--transparent'] : []),
    ...(opts.force ? ['--force'] : []),
    ...(opts.fast ? ['--fast'] : []),
    ...(opts.crf ? ['--crf', String(opts.crf)] : []),
    ...(opts.scale ? ['--scale', String(opts.scale)] : []),
    ...(opts.still !== undefined ? ['--still', String(opts.still)] : []),
  ];

  for (const w of warnings) process.stdout.write(`! brand: ${w}\n`);

  let stdout: string;
  try {
    ({ stdout } = await run(process.execPath, argv, {
      maxBuffer: 32 * 1024 * 1024,
      // Remotion's own progress goes to stderr, which we forward live-ish by
      // inheriting it when the caller is not in quiet mode.
    }));
  } catch (err) {
    const stderr = ((err as { stderr?: string }).stderr || '').trim();
    const last = stderr.split('\n').filter(Boolean).slice(-1)[0] || (err as Error).message;
    throw new StudioError(`video render failed: ${last}`,
      'Run the same command with --debug, or check "studio doctor".');
  }

  const line = stdout.trim().split('\n').filter(Boolean).pop() || '{}';
  let parsed: VideoRunResult;
  try {
    parsed = JSON.parse(line) as VideoRunResult;
  } catch {
    throw new StudioError('the render harness returned something unreadable',
      `Raw output: ${line.slice(0, 200)}`);
  }
  return parsed;
}

/** Human line for the CLI. */
export function describeVideo(result: VideoRunResult): string {
  if (result.kind === 'still') {
    return `${relFromCwd(result.out)} ${result.width}×${result.height}px frame ${'frame' in result ? '' : ''}— ${humanBytes(result.bytes)} in ${result.ms} ms`;
  }
  return `${relFromCwd(result.out)} ${result.width}×${result.height} ${result.fps}fps ` +
    `${result.durationSec?.toFixed(2)}s ${result.codec}${result.transparent ? ' (alpha)' : ''} — ` +
    `${humanBytes(result.bytes)} in ${(result.ms / 1000).toFixed(1)}s`;
}

/** Data file shipped for a composition, used by `--example`. */
export function exampleFileFor(spec: CompositionSpec): string {
  return path.join(ROOT, spec.exampleData);
}

export async function videoBrands(): Promise<string[]> {
  return listBrandIds();
}
