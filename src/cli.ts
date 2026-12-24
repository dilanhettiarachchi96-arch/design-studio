#!/usr/bin/env node
/**
 * studio — Design Studio CLI.
 *
 *   studio render <template> --brand <id> [--data f.json|--example] [--variant N]
 *                              [--size S] [--out dir|file] [--format png|jpg|pdf]
 *   studio batch  <template> --brand <id> --data-folder <dir>
 *   studio ad     --brand <id> --data ad.json
 *   studio album  --brand <id> --photos <dir> --data album.json
 *   studio cutout --in photo.jpg --out photo.png [--model …] [--refine [trim,defringe,feather]]
 *   studio upscale --in photo.png --out big.png [--scale 2]
 *   studio grade  --in photo.jpg --out graded.png --preset warm
 *   studio preview <template> --brand <id>
 *   studio list | studio doctor
 *
 * Design rules:
 *   * every file the operator names is read through readJsonFile()/listDataFiles(),
 *     which reject ".." segments, non-files and names outside the folder given
 *   * every failure is one actionable line plus a hint (a stack trace only --debug)
 *   * every command that writes checks free disk space first
 */
import { promises as fs, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ROOT, StudioError, loadConfig, assertDiskSpace, diskInfo, humanBytes, ensureDir,
  relFromCwd, resolveUserPath, readJsonFile, listDataFiles, timestamp,
} from './util.ts';
import { listShots, composeBrief, writeBrief } from './brief.ts';
import { callFal, firstImageUrl, downloadImage, dataUri, type FalPlan, type FalMetrics } from './providers/fal.ts';
import { loadImageEnv, buildSlotPlan, maskKey, type ImageKind } from './providers/registry.ts';
import { loadBrand, listBrandIds, describeBrand, loadExampleData, assertTemplateId, loadFontManifest } from './brand.ts';
import { startServer, serverSelfTest } from './server.ts';
import {
  loadTemplateMeta, listTemplates, launchBrowser, renderJob, renderMany, findChrome,
  type RenderJob, type Format, type RenderResult,
} from './render.ts';
import { inspectPdf, pdfVerdict } from './pdfinfo.ts';
import { assertAssetsSafe } from './assetgate.ts';

const runFile = promisify(execFile);
const C = process.stdout.isTTY && !process.env.NO_COLOR
  ? { dim: (s: string) => `\x1b[2m${s}\x1b[0m`, bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
      green: (s: string) => `\x1b[32m${s}\x1b[0m`, red: (s: string) => `\x1b[31m${s}\x1b[0m`,
      yellow: (s: string) => `\x1b[33m${s}\x1b[0m`, cyan: (s: string) => `\x1b[36m${s}\x1b[0m` }
  : { dim: (s: string) => s, bold: (s: string) => s, green: (s: string) => s,
      red: (s: string) => s, yellow: (s: string) => s, cyan: (s: string) => s };

/* ------------------------------------------------------------ arg parsing --- */

interface Args { _: string[]; flags: Record<string, string | boolean> }

const SHORT: Record<string, string> = {
  '-b': 'brand', '-d': 'data', '-o': 'out', '-v': 'variant',
  '-f': 'format', '-s': 'size', '-i': 'in', '-p': 'photos',
};

/* Cutout model registry: rembg session name → ONNX file in the model dir.
   Files are pre-seeded by hand; the studio never auto-downloads a model. */
const CUTOUT_MODELS: Record<string, string> = {
  'u2net': 'u2net.onnx',
  'isnet-general-use': 'isnet-general-use.onnx',
  'birefnet-general': 'BiRefNet-general-epoch_244.onnx',
  'birefnet-general-lite': 'BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx',
};

function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('-') || token === '-') { out._.push(token); continue; }
    const long = SHORT[token] || (token.startsWith('--') ? token.slice(2).split('=')[0] : null);
    if (!long) throw new StudioError(`unknown option ${token}`, 'Run "studio help" for the option list.');
    const inline = token.startsWith('--') && token.includes('=') ? token.slice(token.indexOf('=') + 1) : undefined;
    if (inline !== undefined) { out.flags[long] = inline; continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { out.flags[long] = next; i++; }
    else out.flags[long] = true;
  }
  return out;
}

function requireFlag(args: Args, name: string, why: string): string {
  const v = args.flags[name];
  if (typeof v !== 'string' || !v) throw new StudioError(`--${name} is required`, why);
  return v;
}

function numberFlag(args: Args, name: string, fallback: number): number {
  const v = args.flags[name];
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new StudioError(`--${name} must be a number (got "${v}")`);
  return n;
}

function stringFlag(args: Args, name: string): string | undefined {
  const v = args.flags[name];
  return typeof v === 'string' ? v : undefined;
}

/* ------------------------------------------------------------------ data ---- */

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function loadData(args: Args, template: string, variant?: number): Promise<{ data: unknown; source: string; baseDir: string }> {
  const result = await loadDataUngated(args, template, variant);
  // Default-deny licence gate: block exports that use non-safe assets.
  assertAssetsSafe(result.data, result.baseDir, args.flags['allow-proof-only'] === true);
  return result;
}

async function loadDataUngated(args: Args, template: string, variant?: number): Promise<{ data: unknown; source: string; baseDir: string }> {
  const flag = args.flags.data;
  if (flag === true) throw new StudioError('--data needs a file path (or use --example)');
  if (typeof flag === 'string') {
    if (flag === '-') {
      const text = await readStdin();
      try {
        // Data from a pipe has no home directory, so relative image paths resolve
        // against the current working directory.
        return { data: JSON.parse(text), source: 'stdin', baseDir: process.cwd() };
      } catch (err) {
        throw new StudioError(`stdin is not valid JSON: ${(err as Error).message}`);
      }
    }
    const resolved = resolveUserPath(flag, 'data file');
    return {
      data: await readJsonFile(resolved, 'data file'),
      source: relFromCwd(resolved),
      baseDir: path.dirname(resolved),
    };
  }
  if (args.flags.example) {
    return {
      data: await loadExampleData(template, variant),
      source: 'built-in example',
      baseDir: path.join(ROOT, 'examples', template),
    };
  }
  throw new StudioError('no design data given',
    'Pass --data <file.json> for your content, or --example to render the sample data.');
}

async function validateData(template: string, data: unknown, source: string, skip: boolean): Promise<void> {
  if (skip) return;
  const schemaFile = path.join(ROOT, 'templates', template, 'data.schema.json');
  if (!existsSync(schemaFile)) return;
  const { validate, formatIssues } = await import('./validate.ts');
  const schema = (await readJsonFile(schemaFile, 'template schema')) as object;
  const issues = validate(data, schema as never);
  if (issues.length) {
    throw new StudioError(`${source} does not match templates/${template}/data.schema.json:\n${formatIssues(issues)}`,
      `See examples/${template}/ for a working sample.`);
  }
}

/* ------------------------------------------------------------- reporting ---- */

function describeResultLine(r: RenderResult): string {
  const dims = r.format === 'pdf' ? '' : ` ${r.width}×${r.height}px`;
  return `${relFromCwd(r.file)}${dims} ${r.format.toUpperCase()} — ${humanBytes(r.bytes)} in ${r.ms} ms`;
}

function reportResults(results: RenderResult[], template: string, brandName: string, source: string): void {
  console.log(C.bold(`${brandName} → ${template}`) + C.dim(`  (${source})`));
  for (const r of results) {
    console.log(C.green('✓ ') + describeResultLine(r));
    for (const w of r.warnings) console.log(C.yellow(`  ! ${w}`));
  }
}

function printBrandWarnings(warnings: string[]): void {
  for (const w of warnings) console.log(C.yellow(`! brand: ${w}`));
}

/* --------------------------------------------------------------- commands --- */

async function cmdRender(args: Args): Promise<number> {
  const template = assertTemplateId(args._[1] || '');
  const brandId = requireFlag(args, 'brand', 'Every design needs a brand kit — run "studio list" to see them.');
  const meta = await loadTemplateMeta(template);
  const variant = numberFlag(args, 'variant', 1);
  const { data, source, baseDir } = await loadData(args, template, variant);
  await validateData(template, data, source, !!args.flags['no-validate']);
  const { brand, warnings } = await loadBrand(brandId);
  printBrandWarnings(warnings);

  const outFlag = stringFlag(args, 'out');
  const outPath = outFlag ? resolveUserPath(outFlag, '--out') : undefined;
  const looksLikeFile = !!outPath && /\.(png|jpg|jpeg|pdf)$/i.test(outPath);

  const server = await startServer({ quiet: !args.flags.verbose });
  const browser = await launchBrowser();
  try {
    const result = await renderJob(server, browser, {
      template, brandId, data, variant, assetBase: baseDir,
      size: stringFlag(args, 'size'),
      format: stringFlag(args, 'format') as Format | undefined,
      outDir: looksLikeFile ? undefined : outPath,
      outFile: looksLikeFile ? outPath : undefined,
      scale: args.flags.scale !== undefined ? numberFlag(args, 'scale', 2) : undefined,
      force: !!args.flags.force,
    });
    reportResults([result], meta.id, brand.displayName, source);
    if (args.flags.json) console.log(JSON.stringify(result, null, 2));
    return 0;
  } finally {
    await browser.close();
    await server.close();
  }
}

async function cmdBatch(args: Args): Promise<number> {
  const template = assertTemplateId(args._[1] || '');
  const brandId = requireFlag(args, 'brand', 'Every design needs a brand kit.');
  const folder = requireFlag(args, 'data-folder', 'Point --data-folder at a directory of .json design files.');
  const suffix = stringFlag(args, 'pattern') || '.json';
  const limit = numberFlag(args, 'limit', Number.POSITIVE_INFINITY);

  // listDataFiles() resolves the folder, whitelists each name and re-checks that
  // every file still sits directly inside it before we read anything.
  const all = await listDataFiles(folder, suffix);
  const files = all.slice(0, Number.isFinite(limit) ? limit : undefined);
  if (!files.length) {
    throw new StudioError(`no *${suffix} files in ${resolveUserPath(folder, '--data-folder')}`,
      'Each file holds one design\'s data — see examples/news-og/.');
  }

  const meta = await loadTemplateMeta(template);
  const { brand, warnings } = await loadBrand(brandId);
  printBrandWarnings(warnings);

  const outDir = resolveUserPath(stringFlag(args, 'out') || path.join(loadConfig().outputRoot, template), '--out');
  await ensureDir(outDir);
  const disk = assertDiskSpace(outDir, `a batch of ${files.length}`);

  console.log(C.bold(`Batch ${meta.id} × ${files.length} → ${relFromCwd(outDir)}`));
  console.log(C.dim(`  brand ${brand.id} · disk free ${disk.freeGB.toFixed(2)} GB`));

  const jobs: RenderJob[] = [];
  let failed = 0;
  for (const file of files) {
    const label = path.basename(file);
    try {
      const data = await readJsonFile(file, 'batch entry');
      await validateData(template, data, label, !!args.flags['no-validate']);
      jobs.push({
        template, brandId, data,
        variant: numberFlag(args, 'variant', 1),
        size: stringFlag(args, 'size'),
        format: stringFlag(args, 'format') as Format | undefined,
        outDir,
        assetBase: path.dirname(file),
        slugHint: path.basename(file, path.extname(file)),
      });
    } catch (err) {
      failed++;
      console.log(C.red(`  ✗ ${label}: ${(err as Error).message.split('\n')[0]}`));
    }
  }
  if (!jobs.length) return 1;

  const server = await startServer({ quiet: true });
  const browser = await launchBrowser();
  const started = Date.now();
  try {
    await renderMany(server, browser, jobs, (r, i, total) => {
      const flag = r.warnings.length ? C.yellow(' !') : '';
      console.log(`  ${String(i + 1).padStart(3)}/${total} ${path.basename(r.file)} ${C.dim(`${humanBytes(r.bytes)} ${r.ms}ms`)}${flag}`);
      for (const w of r.warnings) console.log(C.yellow(`        ${w}`));
    });
  } finally {
    await browser.close();
    await server.close();
  }

  const elapsed = Date.now() - started;
  console.log(C.green(`✓ ${jobs.length} rendered`) + (failed ? C.red(`, ${failed} skipped`) : '') +
    C.dim(` · ${(elapsed / 1000).toFixed(1)}s total · ${(elapsed / jobs.length / 1000).toFixed(2)}s per design`));
  return 0;
}

/** studio ad — one data file, every ad size, one command. */
async function cmdAd(args: Args): Promise<number> {
  const brandId = requireFlag(args, 'brand', 'Every design needs a brand kit.');
  const meta = await loadTemplateMeta('ad');
  const { data, source, baseDir } = await loadData(args, 'ad');
  await validateData('ad', data, source, !!args.flags['no-validate']);
  const { brand, warnings } = await loadBrand(brandId);
  printBrandWarnings(warnings);

  const sizesFlag = stringFlag(args, 'sizes');
  const requested = sizesFlag ? sizesFlag.split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(meta.sizes);
  for (const key of requested) {
    if (!meta.sizes[key]) {
      throw new StudioError(`size "${key}" is not defined in templates/ad/template.json`,
        `Available: ${Object.keys(meta.sizes).join(', ')}`);
    }
  }

  const outDir = resolveUserPath(stringFlag(args, 'out') || path.join(loadConfig().outputRoot, 'ad'), '--out');
  await ensureDir(outDir);
  assertDiskSpace(outDir, `an ad set of ${requested.length}`);

  const server = await startServer({ quiet: true });
  const browser = await launchBrowser();
  try {
    const jobs: RenderJob[] = requested.map((size) => ({
      template: 'ad', brandId, data, size,
      format: (stringFlag(args, 'format') as Format) || 'png',
      outDir,
      assetBase: baseDir,
      variant: numberFlag(args, 'variant', 1),
    }));
    const results = await renderMany(server, browser, jobs);
    console.log(C.bold(`Ad set for ${brand.displayName}`) + C.dim(`  (${source})`));
    for (const r of results) {
      console.log(C.green('✓ ') + describeResultLine(r));
      for (const w of r.warnings) console.log(C.yellow(`  ! ${w}`));
    }
    return 0;
  } finally {
    await browser.close();
    await server.close();
  }
}

async function cmdAlbum(args: Args): Promise<number> {
  const brandId = requireFlag(args, 'brand', 'Every album needs a brand kit.');
  const { data, source, baseDir } = await loadData(args, 'wedding-album');
  const { brand, warnings } = await loadBrand(brandId);
  printBrandWarnings(warnings);

  const photosFlag = stringFlag(args, 'photos');
  const outFlag = stringFlag(args, 'out');
  const { buildAlbum } = await import('./album.ts');
  const plan = await buildAlbum({
    brand,
    data,
    source,
    baseDir,
    photosDir: photosFlag ? resolveUserPath(photosFlag, '--photos') : undefined,
    outDir: outFlag ? resolveUserPath(outFlag, '--out') : undefined,
    bleedMm: numberFlag(args, 'bleed', 0),
    dpi: numberFlag(args, 'dpi', 300),
    previews: !args.flags['no-previews'],
    quiet: !!args.flags.quiet,
  });

  const server = await startServer({ quiet: true });
  const browser = await launchBrowser();
  try {
    const result = await renderJob(server, browser, {
      template: 'wedding-album', brandId, data: plan.templateData,
      format: 'pdf', outFile: plan.pdfFile, scale: 1, force: !!args.flags.force,
    });
    const summary = inspectPdf(plan.pdfFile, { allowRoots: [path.dirname(plan.pdfFile)] });
    console.log(C.green('✓ album PDF ') + C.dim(pdfVerdict(summary)));

    if (plan.previewFiles.length) {
      const jobs: RenderJob[] = plan.previewFiles.map((file, i) => ({
        template: 'wedding-album', brandId,
        data: { ...plan.templateData, previewOnly: i + 1 },
        format: 'jpg', outFile: file, scale: 1, force: true,
      }));
      await renderMany(server, browser, jobs);
      console.log(C.green(`✓ ${plan.previewFiles.length} page preview(s)`) +
        C.dim(` → ${relFromCwd(path.dirname(plan.previewFiles[0]))}`));
    }
    console.log(C.dim(`  ${plan.spreads.length} spreads · ${plan.photoCount} photos · ` +
      `${plan.cropReport.faces} faces found · ${plan.cropReport.fallbacks} centre-crop fallback(s)`));
    for (const w of result.warnings) console.log(C.yellow(`  ! ${w}`));
    return 0;
  } finally {
    await browser.close();
    await server.close();
  }
}

async function cmdCutout(args: Args): Promise<number> {
  const input = resolveUserPath(requireFlag(args, 'in', 'Point --in at the photo to cut out.'), '--in');
  const output = resolveUserPath(requireFlag(args, 'out', 'Point --out at the transparent PNG to write.'), '--out');
  if (!existsSync(input)) throw new StudioError(`input image not found: ${input}`);
  if (existsSync(output) && !args.flags.force) {
    throw new StudioError(`refusing to overwrite ${relFromCwd(output)}`, 'Pass --force to replace it.');
  }
  const config = loadConfig();
  if (!existsSync(config.python.venv)) {
    throw new StudioError(`the rembg venv is missing: ${config.python.venv}`,
      'It ships with a shared rembg venv. Update config.json → python.venv if it moved.');
  }
  const allowedModels = Object.keys(CUTOUT_MODELS);
  const model = stringFlag(args, 'model') || config.cutout.defaultModel || 'u2net';
  if (!(model in CUTOUT_MODELS)) {
    throw new StudioError(`unknown cutout model "${model}"`,
      `Allowed: ${allowedModels.join(' | ')} (config.json → cutout.defaultModel).`);
  }
  const modelFile = path.join(config.python.rembgModelDir, CUTOUT_MODELS[model]);
  if (!existsSync(modelFile)) {
    throw new StudioError(`the ${model} model is not present: ${CUTOUT_MODELS[model]}`,
      `Place it in ${relFromCwd(config.python.rembgModelDir)} — models are never auto-downloaded.`);
  }
  // --refine bare = the full pipeline; --refine a,b = subset; absent = legacy feather.
  const refine = args.flags['no-feather'] ? ''
    : args.flags.refine === true ? 'trim,isolate,defringe,feather'
      : typeof args.flags.refine === 'string' ? args.flags.refine
        : 'feather';
  assertDiskSpace(path.dirname(output), 'a background removal');
  // Fixed script, configured interpreter, arguments passed as a list (no shell).
  const argv = [path.join(ROOT, 'src/helpers/removebg.py'), '--in', input, '--out', output,
                '--model-dir', config.python.rembgModelDir, '--model', model, '--refine', refine];
  const { stdout } = await runFile(config.python.venv, argv,
    { maxBuffer: 4 * 1024 * 1024, timeout: 20 * 60 * 1000 });
  const report = JSON.parse(stdout) as {
    size: number[]; subject_coverage: number; ms: number; model: string; refine: string[];
  };
  console.log(C.green('✓ cutout ') + `${relFromCwd(output)} ${report.size.join('×')}px · ${report.model}` +
    (report.refine.length ? C.dim(` [${report.refine.join(',')}]`) : '') +
    C.dim(` coverage ${(report.subject_coverage * 100).toFixed(1)}% in ${report.ms} ms`));
  if (report.subject_coverage < 0.02) {
    console.log(C.yellow('! almost nothing was kept — check that the subject is a clear foreground object'));
  }
  return 0;
}

async function cmdUpscale(args: Args): Promise<number> {
  const input = resolveUserPath(requireFlag(args, 'in', 'Point --in at the image to upscale.'), '--in');
  const output = resolveUserPath(requireFlag(args, 'out', 'Point --out at the PNG to write.'), '--out');
  if (!existsSync(input)) throw new StudioError(`input image not found: ${input}`);
  if (existsSync(output) && !args.flags.force) {
    throw new StudioError(`refusing to overwrite ${relFromCwd(output)}`, 'Pass --force to replace it.');
  }
  const config = loadConfig();
  if (!existsSync(config.upscale.bin)) {
    throw new StudioError(`the Real-ESRGAN binary is missing at ${relFromCwd(config.upscale.bin)}`,
      'Unzip realesrgan-ncnn-vulkan into design/vendor/realesrgan/ (PREMIUM-ADS-LOG.md → Phase 1).');
  }
  const scale = numberFlag(args, 'scale', 2);
  const model = stringFlag(args, 'model') || 'realesrgan-x4plus';
  assertDiskSpace(path.dirname(output), 'an upscale');
  const argv = [path.join(ROOT, 'src/helpers/upscale.py'), '--in', input, '--out', output,
                '--bin', config.upscale.bin, '--model-dir', config.upscale.modelDir,
                '--scale', String(scale), '--model', model];
  const { stdout } = await runFile(config.python.venv, argv,
    { maxBuffer: 4 * 1024 * 1024, timeout: 20 * 60 * 1000 });
  const report = JSON.parse(stdout) as {
    in_size: number[]; out_size: number[]; ms: number; alpha: boolean;
  };
  console.log(C.green('✓ upscale ') + `${relFromCwd(output)} ${report.in_size.join('×')} → ${report.out_size.join('×')}px` +
    C.dim(` ×${scale} ${model}${report.alpha ? ' · alpha kept' : ''} in ${report.ms} ms`));
  return 0;
}

async function cmdGrade(args: Args): Promise<number> {
  const input = resolveUserPath(requireFlag(args, 'in', 'Point --in at the photo to grade.'), '--in');
  const output = resolveUserPath(requireFlag(args, 'out', 'Point --out at the graded file.'), '--out');
  if (!existsSync(input)) throw new StudioError(`input image not found: ${input}`);
  if (existsSync(output) && !args.flags.force) {
    throw new StudioError(`refusing to overwrite ${relFromCwd(output)}`, 'Pass --force to replace it.');
  }
  const config = loadConfig();
  if (!existsSync(config.python.venv)) {
    throw new StudioError(`the python venv is missing: ${config.python.venv}`,
      'Update config.json → python.venv if it moved.');
  }
  const presets = ['warm', 'cool', 'cinematic', 'vibrant', 'fade', 'mono', 'premium'];
  const preset = requireFlag(args, 'preset', `Pick a look: ${presets.join(' | ')}`);
  if (!presets.includes(preset)) {
    throw new StudioError(`unknown grade preset "${preset}"`, `Allowed: ${presets.join(' | ')}.`);
  }
  const intensity = numberFlag(args, 'intensity', 1);
  assertDiskSpace(path.dirname(output), 'a grade');
  const argv = [path.join(ROOT, 'src/helpers/grade.py'), '--in', input, '--out', output,
                '--preset', preset, '--intensity', String(intensity)];
  const { stdout } = await runFile(config.python.venv, argv, { maxBuffer: 4 * 1024 * 1024 });
  const report = JSON.parse(stdout) as { size: number[]; intensity: number; ms: number };
  console.log(C.green('✓ grade ') + `${relFromCwd(output)} ${report.size.join('×')}px ` +
    C.dim(`${preset} @${report.intensity} in ${report.ms} ms`));
  return 0;
}

async function cmdList(args: Args): Promise<number> {
  const templates = await listTemplates();
  const brandIds = await listBrandIds();
  if (args.flags.json) {
    const brands = [];
    for (const id of brandIds) brands.push((await loadBrand(id)).brand);
    console.log(JSON.stringify({ templates, brands }, null, 2));
    return 0;
  }
  console.log(C.bold('Templates'));
  for (const t of templates) {
    const sizes = Object.entries(t.sizes)
      .map(([k, v]) => `${k} (${v.unit === 'mm' ? `${v.width}×${v.height}mm` : `${v.width}×${v.height}`})`).join(', ');
    console.log(`  ${C.cyan(t.id.padEnd(16))} ${t.name}`);
    console.log(C.dim(`      sizes: ${sizes}`));
    console.log(C.dim(`      variants: ${t.variants.map((v) => `${v.id}=${v.name}`).join(', ') || '—'} · formats: ${t.formats.join('/')}`));
  }
  console.log(`\n${C.bold('Brands')}`);
  for (const id of brandIds) {
    const { brand, warnings } = await loadBrand(id);
    console.log(`  ${C.cyan(id.padEnd(16))} ${describeBrand(brand)}${warnings.length ? C.yellow(` (${warnings.length} warn)`) : ''}`);
  }
  return 0;
}

/* ----------------------------------------------------------------- doctor --- */

interface Check { name: string; status: 'PASS' | 'WARN' | 'FAIL'; detail: string }

async function cmdDoctor(args: Args): Promise<number> {
  const checks: Check[] = [];
  const add = (name: string, status: Check['status'], detail: string) => checks.push({ name, status, detail });

  let config: ReturnType<typeof loadConfig> | null = null;
  try {
    config = loadConfig();
    add('config.json', 'PASS', `outputRoot ${config.outputRoot}`);
  } catch (err) {
    add('config.json', 'FAIL', (err as Error).message);
  }

  const disk = diskInfo(config?.outputRoot || ROOT);
  const floor = config?.disk.hardFloorGB ?? 2.5;
  add('disk space', disk.freeGB < floor ? 'FAIL' : disk.freeGB < (config?.disk.warnBelowGB ?? 3.5) ? 'WARN' : 'PASS',
    `${disk.freeGB.toFixed(2)} GB free (floor ${floor} GB)`);

  add('node', Number(process.versions.node.split('.')[0]) >= 22 ? 'PASS' : 'FAIL', `v${process.versions.node}`);

  try {
    const target = findChrome();
    const version = target.executablePath
      ? (await runFile(target.executablePath, ['--version']).catch(() => ({ stdout: 'unknown' }))).stdout.trim()
      : `playwright channel "${target.channel}"`;
    add('browser', 'PASS', version || 'available');
  } catch (err) {
    add('browser', 'FAIL', (err as Error).message);
  }

  try {
    const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'node_modules/playwright-core/package.json'), 'utf8'));
    add('playwright-core', 'PASS', `v${pkg.version}`);
  } catch {
    add('playwright-core', 'FAIL', 'not installed — run npm install inside design/');
  }

  try {
    const manifest = await loadFontManifest();
    const missing: string[] = [];
    for (const [family, info] of Object.entries(manifest.families)) {
      const local = path.join(config!.fonts.dir, info.file);
      const shared = config!.fonts.extraFontDirs.some((d) => existsSync(path.join(d, info.file)));
      if (!existsSync(local) && !shared) missing.push(family);
    }
    const missingRequired = ['Noto Sans Sinhala', 'Noto Sans Tamil'].filter((r) => missing.includes(r));
    add('fonts', missingRequired.length ? 'FAIL' : missing.length ? 'WARN' : 'PASS',
      `${Object.keys(manifest.families).length} families · missing: ${missing.join(', ') || 'none'}`);
  } catch (err) {
    add('fonts', 'FAIL', (err as Error).message);
  }

  const py = config?.python.venv || '';
  if (py && existsSync(py)) {
    const cv = await runFile(py, ['-c', 'import cv2, numpy;print(f"cv2 {cv2.__version__} / numpy {numpy.__version__}")'])
      .then((r) => r.stdout.trim()).catch((e) => `import failed: ${String(e).split('\n')[0]}`);
    add('opencv (face crop)', cv.startsWith('cv2') ? 'PASS' : 'FAIL', cv);
    const rb = await runFile(py, ['-c', 'import rembg;print("rembg", rembg.__version__)'])
      .then((r) => r.stdout.trim()).catch((e) => `import failed: ${String(e).split('\n')[0]}`);
    add('rembg (cutout)', rb.startsWith('rembg') ? 'PASS' : 'FAIL', rb);
    add('face model', config && existsSync(config.python.faceModel) ? 'PASS' : 'FAIL',
      config ? relFromCwd(config.python.faceModel) : 'unknown');
    const cutoutModels = Object.entries(CUTOUT_MODELS)
      .filter(([, file]) => config && existsSync(path.join(config.python.rembgModelDir, file)))
      .map(([name]) => name);
    add('cutout models', cutoutModels.length >= 2 ? 'PASS' : cutoutModels.length ? 'WARN' : 'FAIL',
      `${cutoutModels.join(', ') || 'none found'} · ${config ? relFromCwd(config.python.rembgModelDir) : 'unknown'}`);
  } else {
    add('python venv', 'FAIL', `missing ${py || '(not configured)'} — check config.json → python.venv`);
  }

  if (config?.upscale) {
    const binOk = existsSync(config.upscale.bin);
    let toolModels: string[] = [];
    try {
      if (existsSync(config.upscale.modelDir)) {
        toolModels = (await fs.readdir(config.upscale.modelDir))
          .filter((f) => f.endsWith('.param')).map((f) => f.replace(/\.param$/, ''));
      }
    } catch { /* unreadable dir → reported as none */ }
    add('upscale (realesrgan)', binOk && toolModels.length ? 'PASS' : binOk ? 'WARN' : 'FAIL',
      binOk ? `binary ok · models: ${toolModels.join(', ') || 'none'}` : `missing ${relFromCwd(config.upscale.bin)}`);
  }

  const templates = await listTemplates();
  add('templates', templates.length ? 'PASS' : 'FAIL',
    templates.map((t) => `${t.id}(${Object.keys(t.sizes).length} sizes)`).join(' · ') || 'none found');

  let exampleFailures = 0;
  const exampleDetail: string[] = [];
  for (const t of templates) {
    try {
      const data = await loadExampleData(t.id);
      const schemaFile = path.join(ROOT, 'templates', t.id, 'data.schema.json');
      if (existsSync(schemaFile)) {
        const { validate } = await import('./validate.ts');
        const schema = await readJsonFile(schemaFile, 'template schema');
        const issues = validate(data, schema as never);
        if (issues.length) { exampleFailures++; exampleDetail.push(`${t.id}: ${issues[0].path} ${issues[0].message}`); }
      }
    } catch (err) {
      exampleFailures++;
      exampleDetail.push(`${t.id}: ${(err as Error).message.split('\n')[0]}`);
    }
  }
  add('example data vs schemas', exampleFailures ? 'FAIL' : 'PASS',
    exampleFailures ? exampleDetail.join(' · ') : `${templates.length} templates validated`);

  const brandIds = await listBrandIds();
  const brandProblems: string[] = [];
  let brandWarnings = 0;
  for (const id of brandIds) {
    try {
      brandWarnings += (await loadBrand(id)).warnings.length;
    } catch (err) {
      brandProblems.push((err as Error).message.split('\n')[0]);
    }
  }
  add('brand kits', brandProblems.length ? 'FAIL' : brandWarnings ? 'WARN' : 'PASS',
    brandProblems.length ? brandProblems.join(' · ')
      : `${brandIds.length} kits (${brandWarnings} contrast warning${brandWarnings === 1 ? '' : 's'})`);

  try {
    const st = await serverSelfTest();
    add('render server', st.ok ? 'PASS' : 'FAIL', st.detail);
  } catch (err) {
    add('render server', 'FAIL', (err as Error).message);
  }

  for (const [label, bin, arg] of [['ffmpeg', '/opt/homebrew/bin/ffmpeg', '-version'],
                                   ['pdfinfo', '/opt/homebrew/bin/pdfinfo', '-v']] as const) {
    if (!existsSync(bin)) { add(label, 'WARN', `not found at ${bin} (optional)`); continue; }
    const out = await runFile(bin, [arg]).then((r) => r.stdout.split('\n')[0]).catch(() => 'unknown');
    add(label, 'PASS', out);
  }
  const remotion = config ? path.join(config.video.remotionRoot, 'remotion') : '';
  add('remotion (video kit)', remotion && existsSync(remotion) ? 'PASS' : 'WARN',
    remotion && existsSync(remotion) ? relFromCwd(remotion)
      : 'shared vendor copy not found — youtube-kit specs remain usable as JSON');

  /* uv cache: it is the biggest thing on this disk that is not the project, and
     it grows during any Python work. Over 1 GB it is worth pruning. */
  const uvCache = path.join(os.homedir(), '.cache', 'uv');
  if (existsSync(uvCache)) {
    const gb = (await dirSize(uvCache)) / 1024 ** 3;
    add('uv cache', gb > 1 ? 'WARN' : 'PASS',
      gb > 1
        ? `${gb.toFixed(2)} GB at ~/.cache/uv — reclaim with: uv cache prune`
        : `${gb.toFixed(2)} GB at ~/.cache/uv`);
  } else {
    add('uv cache', 'PASS', 'no uv cache on this machine');
  }

  /* Video kit readiness: the harness needs a symlinked Remotion install. */
  const videoHarness = path.join(ROOT, 'video/render.mjs');
  const videoModules = path.join(ROOT, 'video/node_modules/remotion');
  if (existsSync(videoHarness) && existsSync(videoModules)) {
    const manifestFile = path.join(ROOT, 'video/compositions.manifest.json');
    let count = 0;
    try {
      count = (JSON.parse(await fs.readFile(manifestFile, 'utf8')) as { compositions?: unknown[] }).compositions?.length ?? 0;
    } catch { /* reported below by count 0 */ }
    add('video kit', count === 6 ? 'PASS' : 'WARN', `${count} compositions · Remotion ${existsSync(videoModules) ? 'linked' : 'missing'}`);
  } else {
    add('video kit', 'WARN', 'video/render.mjs or its Remotion symlink is missing (see README)');
  }

  if (args.flags.json) {
    console.log(JSON.stringify({ checks, disk, node: process.versions.node }, null, 2));
  } else {
    console.log(C.bold('studio doctor'));
    for (const c of checks) {
      const badge = c.status === 'PASS' ? C.green('PASS') : c.status === 'WARN' ? C.yellow('WARN') : C.red('FAIL');
      console.log(`  ${badge}  ${c.name.padEnd(22)} ${C.dim(c.detail)}`);
    }
    const fails = checks.filter((c) => c.status === 'FAIL').length;
    const warns = checks.filter((c) => c.status === 'WARN').length;
    console.log(`\n${fails ? C.red(`${fails} failing`) : C.green('all checks pass')}` +
      (warns ? C.yellow(`, ${warns} warning${warns === 1 ? '' : 's'}`) : '') +
      C.dim(` · ${disk.freeGB.toFixed(2)} GB free`));
  }
  return checks.some((c) => c.status === 'FAIL') ? 1 : 0;
}

/* ---------------------------------------------------------------- preview --- */

async function cmdPreview(args: Args): Promise<number> {
  const template = assertTemplateId(args._[1] || '');
  const meta = await loadTemplateMeta(template);
  const brandId = stringFlag(args, 'brand') || (await listBrandIds())[0];
  if (!brandId) throw new StudioError('no brand kits exist yet', 'Create brands/<id>/brand.json first.');
  await loadBrand(brandId);

  const dataFlag = stringFlag(args, 'data');
  const data = dataFlag
    ? await readJsonFile(resolveUserPath(dataFlag, '--data'), 'data file')
    : await loadExampleData(template);

  const server = await startServer({ quiet: true });
  const token = server.registerData(data);
  const params = new URLSearchParams({ brand: brandId, _data: token, variant: String(numberFlag(args, 'variant', 1)) });
  const url = `${server.url}/templates/${meta.id}/template.html?${params}`;
  console.log(`${C.bold(meta.name)} ${C.dim(`(${meta.id}, brand ${brandId})`)}\n${url}\n`);
  console.log(C.dim('Ctrl+C stops the preview server.'));
  if (!args.flags['no-open']) {
    await runFile('/usr/bin/open', [url]).catch(() => console.log(C.yellow('! could not open a browser — open the URL above')));
  }
  await new Promise(() => { /* serve until interrupted */ });
  return 0;
}

/* ------------------------------------------------------------------ video --- */

/** `studio video list | preview <comp> | <comp> …` */
async function cmdVideo(args: Args): Promise<number> {
  const {
    loadVideoManifest, findComposition, runVideo, describeVideo, exampleFileFor,
  } = await import('./video.ts');
  const manifest = await loadVideoManifest();
  const sub = args._[1];

  if (!sub || sub === 'list') {
    console.log(C.bold('Video compositions') +
      C.dim(`  Remotion 4.0.545 · ${manifest.defaultFps} fps default · ${manifest.sizes.landscape.width}×${manifest.sizes.landscape.height}`));
    for (const c of manifest.compositions) {
      const flags = [c.supportsVertical ? 'vertical' : null, c.supportsTransparent ? 'alpha' : null]
        .filter(Boolean).join(' + ');
      console.log(`  ${C.cyan(c.id.padEnd(13))} ${c.name} ${C.dim(`— ${c.defaultDurationSec}s${flags ? ` · ${flags}` : ''}`)}`);
      console.log(C.dim(`      ${c.description}`));
      console.log(C.dim(`      studio video ${c.id} --brand coderlanka --example`));
    }
    console.log(C.dim('\nOverlays (LowerThird, Subscribe) render with --transparent to ProRes 4444 with a real alpha channel.'));
    return 0;
  }

  if (sub === 'preview') {
    const id = args._[2];
    if (!id) {
      throw new StudioError('studio video preview needs a composition to preview',
        `Example: studio video preview ChapterCard --brand coderlanka --example`);
    }
    const spec = findComposition(manifest, id);
    const brandId = stringFlag(args, 'brand') || 'coderlanka';
    const at = stringFlag(args, 'at') || stringFlag(args, 'frame') || '0.6';
    const dataFile = stringFlag(args, 'data')
      ? resolveUserPath(stringFlag(args, 'data')!, '--data')
      : (args.flags.example ? exampleFileFor(spec) : undefined);
    const result = await runVideo({
      compositionId: spec.id, brandId, dataFile,
      vertical: !!args.flags.vertical,
      fps: args.flags.fps !== undefined ? numberFlag(args, 'fps', 30) : undefined,
      still: at,
      scale: numberFlag(args, 'scale', 1),
      force: true,
    });
    console.log(C.green('✓ still ') + describeVideo(result));
    console.log(C.dim(`  ${spec.name} at ${at} — open it, or render the video: studio video ${spec.id} --brand ${brandId} --example`));
    if (!args.flags['no-open']) {
      await runFile('/usr/bin/open', [result.out]).catch(() => {});
    }
    return 0;
  }

  /* --- render a composition ------------------------------------------------ */
  const spec = findComposition(manifest, sub);
  const brandId = requireFlag(args, 'brand', 'Every video needs a brand kit — run "studio list" to see them.');
  const dataFile = stringFlag(args, 'data')
    ? resolveUserPath(stringFlag(args, 'data')!, '--data')
    : (args.flags.example ? exampleFileFor(spec) : undefined);
  if (!dataFile) {
    throw new StudioError('no video data given',
      `Pass --data <file.json> with your text, or --example for the built-in sample (${spec.exampleData}).`);
  }

  const result = await runVideo({
    compositionId: spec.id,
    brandId,
    dataFile,
    out: stringFlag(args, 'out'),
    fps: args.flags.fps !== undefined ? numberFlag(args, 'fps', manifest.defaultFps) : undefined,
    durationSec: args.flags.duration !== undefined ? numberFlag(args, 'duration', spec.defaultDurationSec) : undefined,
    vertical: !!args.flags.vertical,
    transparent: !!args.flags.transparent,
    force: !!args.flags.force,
    fast: !!args.flags.fast,
    crf: args.flags.crf !== undefined ? numberFlag(args, 'crf', 17) : undefined,
    still: args.flags.still !== undefined ? stringFlag(args, 'still') ?? '0.6' : undefined,
  });
  console.log(C.green('✓ ') + describeVideo(result));
  console.log(C.dim(`  ${spec.name} · ${result.durationInFrames} frames · disk free ${result.freeGB.toFixed(2)} GB`));
  return 0;
}

/* ------------------------------------------------------------------- news --- */

/**
 * Build one article for `studio news`.
 *
 * `--data <file.json>` supplies a whole article (so a localised title object or a
 * headline full of quotes and ampersands travels as a file rather than argv);
 * individual flags override its fields. One of the two must give a title.
 */
async function newsArticleFromFlags(args: Args): Promise<Record<string, unknown>> {
  const base: Record<string, unknown> = {};
  const dataFlag = stringFlag(args, 'data');
  if (dataFlag) {
    Object.assign(base, await readJsonFile(resolveUserPath(dataFlag, '--data'), 'article data') as Record<string, unknown>);
  }

  const article: Record<string, unknown> = { ...base };
  for (const key of ['id', 'lang', 'category', 'date', 'excerpt', 'credit', 'url', 'site'] as const) {
    const value = stringFlag(args, key);
    if (value) article[key] = value;
  }
  const title = stringFlag(args, 'title');
  if (title) article.title = title;
  const image = stringFlag(args, 'image');
  if (image) article.image = image;

  const finalTitle = article.title;
  const usable = typeof finalTitle === 'string'
    ? finalTitle.trim().length > 0
    : !!finalTitle && typeof finalTitle === 'object' && Object.keys(finalTitle as object).length > 0;
  if (!usable) {
    throw new StudioError('no title given',
      'Pass --title "headline", or --data <file.json> with a "title" field.');
  }
  return article;
}

/** `studio news …` — one article, three sizes, one browser. */
async function cmdNews(args: Args): Promise<number> {
  const brandId = requireFlag(args, 'brand', 'Every design needs a brand kit.');
  const article = await newsArticleFromFlags(args);
  const { renderNewsSet } = await import('./news.ts');
  const { startServer } = await import('./server.ts');
  const { launchBrowser } = await import('./render.ts');
  const { brand, warnings } = await loadBrand(brandId);
  printBrandWarnings(warnings);

  const outFlag = stringFlag(args, 'out-dir') || stringFlag(args, 'out');
  const outDir = resolveUserPath(outFlag || path.join(loadConfig().outputRoot, 'news'), '--out-dir');
  await ensureDir(outDir);
  assertDiskSpace(outDir, 'a news card set');

  const server = await startServer({ quiet: true });
  const browser = await launchBrowser();
  try {
    const result = await renderNewsSet(server, browser, {
      brandId: brand.id,
      article: article as never,
      outDir,
      variant: args.flags.variant !== undefined ? numberFlag(args, 'variant', 1) : undefined,
      keepCache: !!args.flags['keep-cache'],
    });
    console.log(C.bold(`News set — ${brand.displayName}`) + C.dim(`  image: ${result.imageSource}`));
    for (const size of ['og', 'square', 'story'] as const) {
      const file = result.paths?.[size];
      if (!file) continue;
      const bytes = statSync(file).size;
      console.log(C.green('✓ ') + `${relFromCwd(file)} ${C.dim(humanBytes(bytes))}`);
    }
    for (const w of result.warnings) console.log(C.yellow(`  ! ${w}`));
    console.log(C.dim(`  ${result.ms} ms total`));
    if (args.flags.json) console.log(JSON.stringify(result, null, 2));
    return 0;
  } finally {
    await browser.close();
    await server.close();
  }
}

/** `studio news-batch …` — JSONL in, three cards per article out. */
async function cmdNewsBatch(args: Args): Promise<number> {
  const brandId = requireFlag(args, 'brand', 'Every design needs a brand kit.');
  const inputFlag = requireFlag(args, 'input', 'Point --input at a .jsonl file: one article per line.');
  const input = resolveUserPath(inputFlag, '--input');
  const outFlag = stringFlag(args, 'out-dir') || stringFlag(args, 'out');
  const outDir = resolveUserPath(outFlag || path.join(loadConfig().outputRoot, 'news'), '--out-dir');
  await ensureDir(outDir);

  const { runNewsBatch } = await import('./news.ts');
  const concurrency = numberFlag(args, 'concurrency', 2);
  console.log(C.bold('News batch') + C.dim(`  ${relFromCwd(input)} → ${relFromCwd(outDir)} · concurrency ${concurrency}`));

  const summary = await runNewsBatch({
    brandId,
    inputFile: input,
    outDir,
    concurrency,
    limit: args.flags.limit !== undefined ? numberFlag(args, 'limit', 0) : undefined,
    variant: args.flags.variant !== undefined ? numberFlag(args, 'variant', 1) : undefined,
    keepCache: !!args.flags['keep-cache'],
    quiet: !!args.flags.quiet,
    onProgress: (result, index, total) => {
      const label = result.status === 'resumed' ? C.dim('resumed')
        : result.status === 'failed' ? C.red('failed') : C.green('rendered');
      const detail = result.status === 'failed' ? C.red(` ${result.error?.split('\n')[0] || ''}`)
        : C.dim(` ${(result.ms / 1000).toFixed(1)}s${result.warnings.length ? ` · ${result.warnings.length} warning(s)` : ''}`);
      console.log(`  ${String(index).padStart(3)}/${total} ${result.id} ${label}${detail}`);
      for (const w of result.warnings.slice(0, 2)) console.log(C.yellow(`        ${w}`));
    },
  });

  const per = summary.rendered ? summary.ms / summary.rendered : 0;
  console.log(C.green(`✓ ${summary.rendered} rendered`) +
    (summary.resumed ? C.dim(`, ${summary.resumed} resumed`) : '') +
    (summary.failed ? C.red(`, ${summary.failed} failed`) : '') +
    C.dim(` · ${(summary.ms / 1000).toFixed(1)}s total · ${(per / 1000).toFixed(2)}s per rendered article`));
  console.log(C.dim(`  manifest: ${relFromCwd(summary.resultsFile)}`));
  if (args.flags.json) console.log(JSON.stringify(summary, null, 2));
  return summary.rendered || summary.resumed ? 0 : 1;
}

/* ------------------------------------------------------------------ clean --- */

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else {
        try {
          total += statSync(full).size;
        } catch { /* vanished mid-walk */ }
      }
    }
  }
  return total;
}

/** `studio clean` — reclaim the studio's own caches, and say how much. */
async function cmdClean(args: Args): Promise<number> {
  const targets: Array<{ name: string; dir: string; note: string }> = [
    { name: 'video bundle cache', dir: path.join(ROOT, 'work/video-bundles'), note: 'rebuilds on the next video render' },
    { name: 'album crops', dir: path.join(ROOT, 'work/albums'), note: 'rebuilt per album build' },
    { name: 'cutout cache', dir: path.join(ROOT, 'work/cutouts'), note: 'rembg results, rebuilt per photo' },
    { name: 'QR cache', dir: path.join(ROOT, 'work/qr'), note: 'regenerated in milliseconds' },
    { name: 'image download cache', dir: path.join(ROOT, 'work/news-cache'), note: 'downloaded article photos' },
  ];
  const dry = !!args.flags['dry-run'];
  const before = diskInfo(ROOT).freeGB;
  let freed = 0;
  console.log(C.bold(dry ? 'studio clean (dry run)' : 'studio clean'));
  for (const target of targets) {
    if (!existsSync(target.dir)) {
      console.log(`  ${C.dim('—'.padEnd(4))} ${target.name.padEnd(22)} ${C.dim('nothing cached')}`);
      continue;
    }
    const size = await dirSize(target.dir);
    if (!dry) await fs.rm(target.dir, { recursive: true, force: true });
    freed += size;
    console.log(`  ${C.green(dry ? 'size' : 'rm  ')} ${target.name.padEnd(22)} ${humanBytes(size).padStart(9)} ${C.dim(target.note)}`);
  }
  const after = diskInfo(ROOT).freeGB;
  console.log(`\n${dry ? 'would free' : 'freed'} ${C.bold(humanBytes(freed))} · free space ${before.toFixed(2)} GB → ${after.toFixed(2)} GB`);
  console.log(C.dim('  Renders and caches are regenerated on demand; published files in ~/studio-output are never touched.'));
  return 0;
}

/* ------------------------------------------------- Phase 4: brief / imagegen - */

const GRADE_PRESETS = ['warm', 'cool', 'cinematic', 'vibrant', 'fade', 'mono', 'premium'];
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
/* files the intake itself writes (…__u2net.png, …__cmp.png, …__x2.png, …__warm.png)
   are skipped on the next run; a source named …__v1.png is NOT (the brief asks for it) */
const DERIVED_NAME = /__(u2net|isnet-general-use|isnet|birefnet-general|birefnet-general-lite|birefnet|cmp|x[234]|warm|cool|cinematic|vibrant|fade|mono|premium)(\.[a-z0-9]+)?$/i;

async function cmdBrief(args: Args): Promise<number> {
  if (args.flags.list) {
    console.log(`${C.bold('studio brief')} — shot catalog (prompts/shot-types.json)\n`);
    console.log(listShots());
    console.log(C.dim('\nUsage: studio brief --shot <id> [--subject "extra detail"] [--brand <id>]'));
    console.log(C.dim('                     [--size portrait|square|story] [--out briefs/x.md] [--force]'));
    return 0;
  }
  const shot = requireFlag(args, 'shot', 'Pick a shot id — run "studio brief --list" to see them.');
  const opts = {
    subject: stringFlag(args, 'subject'),
    brand: stringFlag(args, 'brand'),
    size: stringFlag(args, 'size') || 'portrait',
  };
  const out = await writeBrief(shot, opts, stringFlag(args, 'out'), Boolean(args.flags.force));
  const { prompt } = composeBrief(shot, opts);
  console.log(C.green('✓ brief ') + relFromCwd(out));
  console.log(C.dim('  prompt: ') + (prompt.length > 140 ? `${prompt.slice(0, 140)}…` : prompt));
  console.log(C.dim('  then drop the generated image into output/incoming/ and run: ') +
    'studio imagegen --intake output/incoming --model both');
  return 0;
}

async function cmdImagegen(args: Args): Promise<number> {
  const intakeFlag = stringFlag(args, 'intake');
  if (!intakeFlag) {
    throw new StudioError('imagegen needs --intake <dir>',
      'Usage: studio imagegen --intake output/incoming [--model both] [--refine trim,isolate,defringe,feather]\n' +
      '       [--upscale 2|3|4] [--grade warm|…] [--out dir] [--force]');
  }
  const intakeDir = resolveUserPath(intakeFlag, '--intake');
  if (!existsSync(intakeDir) || !statSync(intakeDir).isDirectory()) {
    throw new StudioError(`intake folder not found: ${relFromCwd(intakeDir)}`,
      'Create it and drop the images generated from a "studio brief" there first.');
  }
  const config = loadConfig();
  if (!existsSync(config.python.venv)) {
    throw new StudioError(`the python venv is missing: ${config.python.venv}`,
      'Update config.json → python.venv if it moved.');
  }
  const modelFlag = (stringFlag(args, 'model') || 'both').trim();
  const allowed = Object.keys(CUTOUT_MODELS);
  const wantBoth = modelFlag === 'both';
  if (!wantBoth && !allowed.includes(modelFlag)) {
    throw new StudioError(`unknown model "${modelFlag}"`, `Allowed: ${allowed.join(' | ')} | both.`);
  }
  let models = wantBoth ? ['u2net', 'isnet-general-use'] : [modelFlag];
  const present = models.filter((m) => existsSync(path.join(config.python.rembgModelDir, CUTOUT_MODELS[m])));
  for (const m of models) {
    if (!present.includes(m)) console.log(C.yellow(`! ${m} model not present — skipped (see config.json → python.rembgModelDir)`));
  }
  if (!present.length) throw new StudioError('no cutout model available', 'The ONNX files are missing — models are never auto-downloaded.');
  models = present;
  const both = wantBoth && models.length === 2;
  const refine = args.flags.refine === true ? 'trim,isolate,defringe,feather'
    : typeof args.flags.refine === 'string' ? args.flags.refine
      : 'trim,isolate,defringe,feather';
  const scale = numberFlag(args, 'upscale', 0);
  if (scale && ![2, 3, 4].includes(scale)) throw new StudioError(`--upscale must be 2, 3 or 4 (got ${scale})`);
  const grade = (stringFlag(args, 'grade') || 'none').trim();
  if (grade !== 'none' && !GRADE_PRESETS.includes(grade)) {
    throw new StudioError(`unknown grade preset "${grade}"`, `Allowed: none | ${GRADE_PRESETS.join(' | ')}.`);
  }
  const outDir = resolveUserPath(stringFlag(args, 'out') || 'assets/cutouts/incoming', '--out');
  await ensureDir(outDir);
  assertDiskSpace(outDir, 'an imagegen intake');
  const entries = (await fs.readdir(intakeDir, { withFileTypes: true }))
    .filter((e) => e.isFile() && IMAGE_EXT.test(e.name) && !DERIVED_NAME.test(e.name))
    .map((e) => e.name)
    .sort();
  if (!entries.length) {
    throw new StudioError(`nothing to process in ${relFromCwd(intakeDir)}`,
      'Drop the images generated from a studio brief there (e.g. hero-chicken__v1.png) and re-run. ' +
      'Files the intake itself wrote (…__u2net.png / …__cmp.png / …__x2.png) are skipped.');
  }
  console.log(`${C.bold('imagegen intake')} — ${entries.length} file(s) · models: ${models.join(', ')} → ${relFromCwd(outDir)}`);
  let made = 0;
  for (const name of entries) {
    const src = path.join(intakeDir, name);
    const stem = path.parse(name).name;
    const outs: string[] = [];
    for (const model of models) {
      const dst = path.join(outDir, `${stem}__${model}.png`);
      if (existsSync(dst) && !args.flags.force) {
        console.log(C.yellow('!   skip ') + `${relFromCwd(dst)} exists (use --force)`);
        continue;
      }
      const argv = [path.join(ROOT, 'src/helpers/removebg.py'), '--in', src, '--out', dst,
                    '--model-dir', config.python.rembgModelDir, '--model', model, '--refine', refine];
      const { stdout } = await runFile(config.python.venv, argv, { maxBuffer: 4 * 1024 * 1024, timeout: 20 * 60 * 1000 });
      const rep = JSON.parse(stdout) as { subject_coverage: number; ms: number };
      console.log(C.green('✓ cutout ') + `${path.basename(dst)} ${model} ` +
        C.dim(`coverage ${(rep.subject_coverage * 100).toFixed(1)}% in ${rep.ms} ms`));
      if (rep.subject_coverage < 0.02) {
        console.log(C.yellow('!   almost nothing was kept — check the source image (clear foreground subject?)'));
      }
      outs.push(dst);
      made++;
    }
    if (both && outs.length === 2) {
      const cmp = path.join(outDir, `${stem}__cmp.png`);
      if (existsSync(cmp) && !args.flags.force) {
        console.log(C.yellow('!   skip ') + `${relFromCwd(cmp)} exists`);
      } else {
        const argv = [path.join(ROOT, 'src/helpers/sidebyside.py'), '--a', outs[0], '--b', outs[1],
                      '--out', cmp, '--labels', models.join(',')];
        await runFile(config.python.venv, argv, { maxBuffer: 1024 * 1024 });
        console.log(C.green('✓ compare ') + `${path.basename(cmp)} ` + C.dim('pick the better model by eye'));
      }
    }
    if (!both && outs.length === 1) {
      let current = outs[0];
      if (scale) {
        const dst = path.join(outDir, `${stem}__${models[0]}__x${scale}.png`);
        if (existsSync(dst) && !args.flags.force) {
          console.log(C.yellow('!   skip ') + `${relFromCwd(dst)} exists`);
        } else {
          const argv = [path.join(ROOT, 'src/helpers/resize.py'), '--in', current, '--out', dst,
                        '--scale', String(scale)];
          await runFile(config.python.venv, argv, { maxBuffer: 1024 * 1024 });
          console.log(C.green('✓ resize  ') + `${path.basename(dst)} ` + C.dim(`lanczos ×${scale} (matte-safe)`));
          current = dst;
        }
      }
      if (grade !== 'none') {
        const dst = path.join(outDir, `${path.parse(current).name}__${grade}.png`);
        if (existsSync(dst) && !args.flags.force) {
          console.log(C.yellow('!   skip ') + `${relFromCwd(dst)} exists`);
        } else {
          const argv = [path.join(ROOT, 'src/helpers/grade.py'), '--in', current, '--out', dst,
                        '--preset', grade];
          await runFile(config.python.venv, argv, { maxBuffer: 1024 * 1024 });
          console.log(C.green('✓ grade   ') + `${path.basename(dst)} ${grade}`);
        }
      }
    }
  }
  console.log(`\n${C.bold('done')} — ${made} cutout(s) written${both ? ', pick each winner from the __cmp.png sheets' : ''}`);
  if (both) console.log(C.dim('  after picking, upscale/grade the winner (single --model run with --upscale/--grade)'));
  console.log(C.dim(`  free disk ${diskInfo(outDir).freeGB.toFixed(2)} GB`));
  return 0;
}

async function cmdImage(args: Args): Promise<number> {
  const genFlag = stringFlag(args, 'generate');
  const bgFlag = stringFlag(args, 'remove-bg');
  const upFlag = stringFlag(args, 'upscale');
  const chosen: ImageKind[] = [];
  if (genFlag) chosen.push('generate');
  if (bgFlag) chosen.push('remove-bg');
  if (upFlag) chosen.push('upscale');
  if (chosen.length !== 1) {
    throw new StudioError('studio image needs exactly ONE of --generate "…" | --remove-bg f.png | --upscale f.png',
      'Dry-run by default (the request is printed, nothing is sent). Add --live to send it (fal is live today).');
  }
  const kind = chosen[0];
  const env = loadImageEnv(ROOT);
  const providerId = stringFlag(args, 'provider') ||
    (env.defaultProvider === 'manual' ? 'fal' : env.defaultProvider);
  const state = env.providers[providerId];
  if (!state) {
    throw new StudioError(`unknown provider "${providerId}"`,
      `Slots: ${Object.keys(env.providers).join(' | ')} — dry-run plans are always available.`);
  }
  const live = Boolean(args.flags.live);
  const inputPath = kind === 'generate' ? undefined
    : resolveUserPath(kind === 'remove-bg' ? (bgFlag as string) : (upFlag as string), `--${kind}`);
  if (inputPath && !existsSync(inputPath)) throw new StudioError(`input image not found: ${inputPath}`);
  let inputBytes = 0;
  let uri = '';
  if (inputPath) {
    inputBytes = statSync(inputPath).size;
    if (live) uri = await dataUri(inputPath);
  }
  const plan = buildSlotPlan(state, kind, {
    prompt: genFlag ?? undefined, inputPath, inputBytes, scale: numberFlag(args, 'scale', 2),
  });
  if (plan.reserved && live) {
    throw new StudioError(plan.reserved, 'Dry-run only — fal is the live adapter today.');
  }
  if (live && !state.spec.live) {
    throw new StudioError(`${state.spec.label} live adapter is a reserved slot`,
      'The dry-run plan shows exactly what would be sent; live lands when the adapter is implemented with your key (fal is live today).');
  }
  if (live && !state.key) {
    throw new StudioError(`${state.spec.keyVar} is not set`,
      `Add ${state.spec.keyVar}=… to design/.env (never commit it). Until then the adapter stays in dry-run.`);
  }
  if (live && state.spec.id === 'fal' && inputPath && plan.payload) plan.payload.image_url = uri;
  console.log(C.bold(live ? `${state.spec.label} request — LIVE` : `${state.spec.label} plan — dry-run, nothing is sent`));
  console.log(`  provider   ${state.spec.id}${state.spec.live ? '' : C.yellow('  (reserved slot — dry-run only)')}`);
  if (plan.reserved) {
    console.log(C.yellow(`  reserved   ${plan.reserved}`));
  } else {
    console.log(`  kind       ${plan.kind} · model ${plan.model}`);
    console.log(`  POST       ${plan.url}`);
    console.log(`  auth       ${plan.authHeader} ${maskKey(state.key)}   ${C.dim(`(design/.env → ${state.spec.keyVar}; never printed in full)`)}`);
    console.log(`  payload    ${JSON.stringify(plan.payload).slice(0, 320)}`);
  }
  console.log(C.dim(`  note       ${plan.note}`));
  console.log(C.dim(`  budget     1 of max ${state.maxPerRun} image(s) per run (${state.spec.budgetVar})`));
  if (!live) {
    if (plan.reserved) {
      console.log(C.dim('  go live    — this kind is fal-only for now'));
    } else {
      console.log(C.dim(`  go live    add ${state.spec.keyVar} in design/.env${state.spec.live ? ', then re-run with --live' : ' — and the slot adapter, then --live'}`));
      console.log(C.dim(`  curl       curl -s -X POST '${plan.url}' -H '${plan.authHeader}: $${state.spec.keyVar}' \\`));
      console.log(C.dim(`                    -H 'Content-Type: application/json' -d '<payload above>'`));
    }
    return 0;
  }
  if (state.spec.id !== 'fal' || !plan.model || !plan.payload) {
    throw new StudioError('live adapter missing for this provider',
      'fal is the live adapter today (see docs/COMFYUI-CLOUD-PLAN.md for the wider provider plan).');
  }
  const falPlan: FalPlan = { kind, model: plan.model, url: plan.url, payload: plan.payload, note: plan.note };
  const out = resolveUserPath(stringFlag(args, 'out') ||
    path.join(ROOT, 'output/incoming', `${timestamp()}-${kind}.png`), '--out');
  if (existsSync(out)) throw new StudioError(`refusing to overwrite ${relFromCwd(out)}`, 'Pass --out <file>.');
  await ensureDir(path.dirname(out));
  assertDiskSpace(path.dirname(out), 'an image download');
  let result: Record<string, unknown>;
  let metrics: FalMetrics;
  const spendLog = path.join(ROOT, 'output/fal-spend.jsonl');
  const logSpend = async (entry: Record<string, unknown>): Promise<void> => {
    try {
      await ensureDir(path.dirname(spendLog));
      await fs.appendFile(spendLog, `${JSON.stringify({ ts: new Date().toISOString(), provider: 'fal', kind, model: falPlan.model, ...entry })}\n`);
    } catch { /* spend logging must never mask the real result */ }
  };
  try {
    ({ result, metrics } = await callFal(falPlan, state.key as string, (line) => console.log(C.dim(`  ${line}`))));
  } catch (err) {
    const msg = (err as Error).message || '';
    await logSpend({ ok: false, error: msg.slice(0, 200) });
    if (/locked|exhausted balance|billing/i.test(msg)) {
      throw new StudioError(msg,
        'The fal account is locked (balance). Top up at fal.ai/dashboard/billing, then re-run the exact same command.');
    }
    throw err;
  }
  const url = firstImageUrl(result);
  if (!url) throw new StudioError(`${state.spec.id} returned no image URL`, JSON.stringify(result).slice(0, 240));
  const bytes = await downloadImage(url, out, fs);
  await logSpend({ ok: true, submitAttempts: metrics.submitAttempts, statusPolls: metrics.statusPolls, ms: metrics.ms, out: relFromCwd(out) });
  console.log(C.green('✓ image ') + `${relFromCwd(out)} ${humanBytes(bytes)}`);
  console.log(C.dim(`  spend      ${metrics.submitAttempts} billable submit(s) · ${metrics.statusPolls} status poll(s) · ${(metrics.ms / 1000).toFixed(1)}s · log → output/fal-spend.jsonl`));
  console.log(C.dim('  next: drop it into output/incoming/ and run studio imagegen --intake …'));
  return 0;
}

/* ------------------------------------------------------------------- help --- */

function help(): void {
  console.log(`${C.bold('studio')} — local design studio (HTML/CSS + brand kits → PNG/JPG/PDF)

${C.bold('Commands')}
  render <template>   --brand <id> [--data f.json | --example] [--variant N]
                      [--size S] [--out dir|file] [--format png|jpg|pdf] [--scale N] [--force]
  batch  <template>   --brand <id> --data-folder <dir> [--pattern .json] [--limit N] [--out dir]
  ad                  --brand <id> [--data f.json | --example] [--sizes square,story,landscape]
  album               --brand <id> --photos <dir> [--data album.json] [--bleed 3] [--dpi 300]
  video list | <comp> --brand <id> [--data f.json | --example] [--out file.mp4]
                      [--fps 30|60] [--vertical] [--transparent] [--duration S] [--fast] [--still 0.6]
  video preview <comp> --brand <id> [--example] [--at 0.6]      # one still frame, opens it
  news                --brand <id> --title "…" [--image path|url] [--category …] [--date ISO]
                      [--lang si|en|ta] --out-dir <dir>          # og.jpg + square.jpg + story.jpg
  news-batch          --brand <id> --input articles.jsonl --out-dir <dir> [--concurrency 2] [--limit N]
  cutout              --in photo.jpg --out photo.png
                      [--model u2net|isnet-general-use|birefnet-general|birefnet-general-lite]
                      [--refine [trim,defringe,feather]] [--force]
  upscale             --in photo.png --out big.png [--scale 2|3|4]
                      [--model realesrgan-x4plus|realesrgan-x4plus-anime]
  grade               --in photo.jpg --out graded.png --preset warm|cool|cinematic|vibrant|fade|mono|premium
                      [--intensity 0.8]
  brief --shot <id>   write a paste-ready image brief (prompt + negatives + delivery rules)
                      [--subject "extra detail"] [--brand <id>] [--size portrait|square|story]
                      [--out briefs/x.md] [--force]  ·  --list shows every shot id
  imagegen --intake <dir> [--model both|u2net|isnet-general-use|…] [--refine trim,isolate,defringe,feather]
                      [--upscale 2|3|4] [--grade warm|…] [--out dir] [--force]
                      cut out dropped images: both = u2net AND isnet + a __cmp side-by-side
  image --generate "prompt" | --remove-bg f.png | --upscale f.png
                      [--provider fal|gemini|huggingface|ideogram|recraft]
                      [--live] [--scale 2] [--out file]   # DRY-RUN unless --live (fal live today)
                      # design/.env: IMAGE_PROVIDER, *_KEY, *_MODEL_*, *_MAX_IMAGES_PER_RUN
  preview <template>  --brand <id> [--data f.json]
  clean [--dry-run]   drop the studio's own caches and report the space freed
  list [--json]       templates, sizes, variants and brand kits
  doctor [--json]     environment check: disk, fonts, Chrome, python deps, schemas, uv cache

${C.bold('Global')}  --debug, --quiet, --no-validate, --force

${C.bold('Examples')}
  studio render news-og --brand news-default --example --out ~/Desktop
  studio batch  news-square --brand news-default --data-folder ./posts
  studio ad     --brand elms --example --sizes square,story
  studio album  --brand wedding-default --photos ~/Pictures/wedding
  studio video  ChapterCard --brand coderlanka --example --vertical
  studio video  LowerThird --brand elms --data lt.json --transparent
  studio news   --brand news-default --title "ප්‍රධාන පුවත" --image photo.jpg --out-dir ./cards
`);
}

/* ------------------------------------------------------------------- main --- */

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (['render', 'batch', 'ad', 'album', 'video', 'news', 'news-batch', 'cutout', 'upscale', 'grade'].includes(argv[0])) {
    const scope = argv[0] === 'video' ? 'design-video' : argv[0] === 'cutout' ? 'cutout' : argv[0] === 'upscale' ? 'upscale' : 'poster';
    await runFile('python3', ['-I', '-B', path.join(ROOT, '../tools/studio_protection.py'), 'verify', '--component', scope]);
  }
  if (!argv.length || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') { help(); return 0; }
  const args = parseArgs(argv);
  switch (args._[0]) {
    case 'render': return cmdRender(args);
    case 'batch': return cmdBatch(args);
    case 'ad': return cmdAd(args);
    case 'album': return cmdAlbum(args);
    case 'video': return cmdVideo(args);
    case 'news': return cmdNews(args);
    case 'news-batch': return cmdNewsBatch(args);
    case 'clean': return cmdClean(args);
    case 'cutout': return cmdCutout(args);
    case 'upscale': return cmdUpscale(args);
    case 'grade': return cmdGrade(args);
    case 'brief': return cmdBrief(args);
    case 'imagegen': return cmdImagegen(args);
    case 'image': return cmdImage(args);
    case 'preview': return cmdPreview(args);
    case 'list': case 'ls': return cmdList(args);
    case 'doctor': case 'check': return cmdDoctor(args);
    case 'version': console.log('studio 1.0.0'); return 0;
    default:
      throw new StudioError(`unknown command "${args._[0]}"`,
        'Available: render, batch, ad, album, cutout, upscale, grade, brief, imagegen, image, preview, list, doctor (run "studio help")');
  }
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((err) => {
    if (err instanceof StudioError) {
      console.error(`${C.red('✗')} ${err.message}`);
      if (err.hint) console.error(C.dim(`  ${err.hint}`));
    } else if (process.argv.includes('--debug')) {
      console.error(err);
    } else {
      console.error(`${C.red('✗')} ${(err as Error).message}`);
      console.error(C.dim('  Re-run with --debug for the full trace.'));
    }
    process.exitCode = 1;
  });
