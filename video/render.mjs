/**
 * Remotion render harness for `studio video`.
 *
 * Disk note: the webpack bundle is ~250 MB. On a machine this tight it is
 * deleted after a successful render unless --keep-bundle is passed; bundling
 * again costs ~20 s, which is the right trade against a 2.5 GB disk floor.
 *
 * Called by the CLI as a child process so the heavy bundler lives and dies with
 * one render, and so the CLI itself stays free of React/Remotion imports.
 *
 * Everything is reused from the host machine: Remotion 4.0.545 (symlinked from
 * the vendored remotion copy, including its own ffmpeg compositor) and
 * the installed Google Chrome via `browserExecutable`. Nothing is downloaded —
 * Remotion's browser and ffmpeg downloads never trigger because both are given.
 *
 * Usage (normally via `./bin/studio video …`):
 *   node render.mjs --composition ChapterCard --brand coderlanka --data examples/video-chapter.json \
 *        [--out file.mp4] [--fps 30] [--vertical] [--transparent] [--png-sequence] \
 *        [--still 0.5] [--scale 0.5] [--duration 4] [--concurrency 4]
 *   node render.mjs --list
 *
 * Prints one JSON object on stdout describing what was written; progress goes to
 * stderr so stdout stays machine-readable.
 */
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));          // design/video
const STUDIO = path.resolve(HERE, '..');                             // design

/* ------------------------------------------------------------------- args --- */

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { out._.push(t); continue; }
    const key = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out.flags[key] = true;
    else { out.flags[key] = next; i++; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const flag = (name) => args.flags[name];

function die(message, hint) {
  process.stderr.write(`✗ ${message}\n${hint ? `  ${hint}\n` : ''}`);
  process.exit(1);
}

/* ------------------------------------------------------- environment checks -- */

const CHROME_CANDIDATES = [
  process.env.STUDIO_BROWSER,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean);

function findChrome() {
  for (const candidate of CHROME_CANDIDATES) if (existsSync(candidate)) return candidate;
  die('no Chrome found for video rendering',
    'Install Chrome, or set STUDIO_BROWSER=/path/to/chrome.');
}

async function loadStudioConfig() {
  try {
    const raw = await fs.readFile(path.join(STUDIO, 'config.json'), 'utf8');
    return JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  } catch {
    return { outputRoot: path.join(process.env.HOME || '', 'studio-output'), disk: { hardFloorGB: 2.5 } };
  }
}

/** The same disk floor the CLI enforces — video writes are the biggest ones. */
async function assertDiskSpace(targetDir, label) {
  const config = await loadStudioConfig();
  const floor = config.disk?.hardFloorGB ?? 2.5;
  let probe = targetDir;
  while (!existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const { statfsSync } = await import('node:fs');
  const stats = statfsSync(probe);
  const freeGB = (stats.bavail * stats.bsize) / 1024 ** 3;
  if (freeGB < floor) {
    die(`only ${freeGB.toFixed(2)} GB free on ${probe} — below the ${floor} GB floor, so ${label} was stopped`,
      'Free space first (see README §Disk). Nothing was written.');
  }
  return freeGB;
}

/* ------------------------------------------------------------- bundle cache -- */

/**
 * Bundling is the slow part of a short render (~2–4 s). Remotion has no
 * mtime-aware cache, so this one keys a bundle directory on the size+mtime of
 * every source file: edit a composition and the key changes; render again and the
 * previous bundle is reused. It makes the self-test sweep (10 renders) fast
 * without ever serving a stale bundle.
 */
async function sourceKey() {
  const files = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (/\.(tsx?|css|json|woff2?|ttf)$/.test(entry.name)) {
        const st = await fs.stat(full);
        files.push(`${path.relative(HERE, full)}:${st.size}:${Math.round(st.mtimeMs)}`);
      }
    }
  }
  await walk(path.join(HERE, 'src'));
  const pkg = await fs.stat(path.join(HERE, 'package.json')).catch(() => null);
  if (pkg) files.push(`package.json:${pkg.size}:${Math.round(pkg.mtimeMs)}`);
  return createHash('sha1').update(files.sort().join('|')).digest('hex').slice(0, 12);
}

async function serveUrlFor() {
  const key = await sourceKey();
  const cacheRoot = path.join(STUDIO, 'work/video-bundles');
  const cached = path.join(cacheRoot, key);
  if (existsSync(path.join(cached, 'index.html'))) {
    process.stderr.write(`· bundle reused (${key})\n`);
    return cached;
  }
  process.stderr.write('· bundling compositions…\n');
  const started = Date.now();
  const bundled = await bundle({
    entryPoint: path.join(HERE, 'src/index.tsx'),
    publicDir: path.join(HERE, 'public'),
    outDir: cached,
    onProgress: (p) => { if (p % 25 === 0) process.stderr.write(`  ${p}%\n`); },
  });
  process.stderr.write(`· bundled in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
  return bundled;
}

/* --------------------------------------------------------------- one render -- */

async function main() {
  const compositions = JSON.parse(await fs.readFile(path.join(HERE, 'compositions.manifest.json'), 'utf8'));

  if (flag('list')) {
    process.stdout.write(JSON.stringify({ compositions: compositions.compositions }, null, 2) + '\n');
    return;
  }

  const compositionId = flag('composition');
  if (!compositionId || typeof compositionId !== 'string') die('--composition is required');
  const spec = compositions.compositions.find((c) => c.id === compositionId);
  if (!spec) {
    die(`unknown composition "${compositionId}"`,
      `Available: ${compositions.compositions.map((c) => c.id).join(', ')}`);
  }

  const brandId = typeof flag('brand') === 'string' ? flag('brand') : 'coderlanka';
  const transparent = !!flag('transparent');
  // --fast: JPEG frames (faster to encode than PNG at 1080p) and an optional
  // scale factor — used for previews and the test sweep, not for finals.
  const fast = !!flag('fast');
  const vertical = !!flag('vertical');
  if (transparent && !spec.supportsTransparent) {
    die(`composition "${spec.id}" does not support --transparent`,
      'LowerThird and Subscribe are the overlay compositions.');
  }

  /* --- props: brand kit + design data + render switches ------------------- */
  const { loadBrand } = await import('./src/lib/brand-node.ts');
  let brand;
  try {
    brand = await loadBrand(brandId, STUDIO);
  } catch (err) {
    die((err).message);
  }

  let data = {};
  const dataFlag = flag('data');
  if (typeof dataFlag === 'string') {
    try {
      data = JSON.parse(await fs.readFile(path.resolve(dataFlag), 'utf8'));
    } catch (err) {
      die(`${dataFlag} is not valid JSON: ${(err).message}`);
    }
  }

  const fps = Number(flag('fps')) || undefined;
  const durationSec = Number(flag('duration')) || undefined;
  const inputProps = {
    ...(spec.defaultPropsForData ? {} : {}),
    ...data,
    brand,
    fps,
    vertical,
    transparent,
    durationSec,
  };

  /* --- output path ------------------------------------------------------- */
  const config = await loadStudioConfig();
  const outputRoot = String(config.outputRoot || '~/studio-output').replace(/^~/, process.env.HOME || '');
  const ext = transparent ? 'mov' : 'mp4';
  const outDir = path.join(outputRoot, 'video');
  const outFile = typeof flag('out') === 'string'
    ? path.resolve(String(flag('out')))
    : path.join(outDir, `${spec.id.toLowerCase()}${vertical ? '-vertical' : ''}${
        transparent ? '-alpha' : ''}.${ext}`);

  await fs.mkdir(path.dirname(outFile), { recursive: true });
  if (existsSync(outFile) && !flag('force')) {
    die(`refusing to overwrite ${outFile}`, 'Pass --force to replace it.');
  }
  const freeGB = await assertDiskSpace(path.dirname(outFile), 'a video render');

  /* --- render ------------------------------------------------------------ */
  const started = Date.now();
  const serveUrl = await serveUrlFor();
  const chrome = findChrome();

  const composition = await selectComposition({
    serveUrl,
    id: spec.id,
    inputProps,
    browserExecutable: chrome,
    chromiumOptions: { gl: 'angle' },
  });

  // --fps: re-derive the frame count at the new rate so the *duration* stays
  // whatever calculateMetadata decided from the title, and only the sampling changes.
  if (fps && fps !== composition.fps) {
    const seconds = composition.durationInFrames / composition.fps;
    composition.fps = fps;
    composition.durationInFrames = Math.max(2, Math.round(seconds * fps));
    process.stderr.write(`· fps ${fps} (${composition.durationInFrames} frames for ${seconds.toFixed(2)}s)\n`);
  }

  if (flag('still') !== undefined) {
    const value = flag('still');
    const frame = typeof value === 'string' && value.includes('%')
      ? Math.round((parseFloat(value) / 100) * (composition.durationInFrames - 1))
      : typeof value === 'string' && value.includes('.')
        ? Math.round(parseFloat(value) * composition.durationInFrames)     // 0.5 = halfway
        : Number(value) || 0;
    const stillPath = outFile.replace(/\.(mp4|mov|dir)$/, '') + `.frame${frame}.png`;
    await fs.mkdir(path.dirname(stillPath), { recursive: true });
    await renderStill({
      composition,
      serveUrl,
      output: stillPath,
      frame,
      inputProps,
      imageFormat: 'png',
      browserExecutable: chrome,
      scale: Number(flag('scale')) || 1,
      overwrite: true,
    });
    const bytes = (await fs.stat(stillPath)).size;
    process.stdout.write(JSON.stringify({
      kind: 'still', out: stillPath, bytes, frame, width: composition.width, height: composition.height,
      durationInFrames: composition.durationInFrames, fps: composition.fps, ms: Date.now() - started, freeGB,
    }) + '\n');
    return;
  }

  const onProgress = ({ progress, renderedFrames, encodedFrames }) => {
    const pct = Math.round((progress || 0) * 100);
    if (pct % 20 === 0) process.stderr.write(`  ${pct}% (${renderedFrames ?? '?'} frames)\n`);
    void encodedFrames;
  };

  await renderMedia({
    composition,
    serveUrl,
    codec: transparent ? 'prores' : 'h264',
    ...(transparent ? { proResProfile: '4444' } : {}),
    outputLocation: outFile,
    // PNG frames keep UI text edges crisp; JPEG would smear 1px rules and thin
    // Sinhala strokes, which is exactly what these cards are made of.
    imageFormat: transparent ? 'png' : fast ? 'jpeg' : 'png',
    jpegQuality: fast ? 96 : undefined,
    inputProps,
    browserExecutable: chrome,
    chromiumOptions: { gl: 'angle' },
    concurrency: Number(flag('concurrency')) || null,
    crf: transparent ? undefined : (Number(flag('crf')) || 17),
    pixelFormat: transparent ? 'yuva444p10le' : 'yuv420p',
    overwrite: !!flag('force'),
    onProgress,
  });

  const bytes = (await fs.stat(outFile)).size;

  process.stdout.write(JSON.stringify({
    kind: 'video',
    out: outFile,
    bytes,
    durationSec: composition.durationInFrames / composition.fps,
    durationInFrames: composition.durationInFrames,
    fps: composition.fps,
    width: composition.width,
    height: composition.height,
    codec: transparent ? 'prores4444' : 'h264',
    transparent,
    vertical,
    ms: Date.now() - started,
    freeGB,
  }) + '\n');
}

main()
  .then(async () => {
    if (!flag('keep-bundle')) {
      // Free the ~250 MB bundle; the next render rebuilds it in ~20 s.
      const cacheRoot = path.join(STUDIO, 'work/video-bundles');
      await fs.rm(cacheRoot, { recursive: true, force: true }).catch(() => {});
    }
  })
  .catch((err) => die(err?.message || String(err), err?.stack?.split('\n').slice(1, 3).join('\n')));
