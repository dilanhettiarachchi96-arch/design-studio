/**
 * Worker tests — the orchestration, without Chrome and without real renders.
 *
 * Everything asserted here is logic that would otherwise only be exercised once a
 * database and a working disk were available: queue selection, retries with
 * backoff, per-article failure isolation, idempotent re-runs, the disk-floor pause,
 * dry runs, and the promise that no secret reaches the log.
 *
 * Run:  node --test design/worker/tests/worker.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fs = promises;

const { JsonArticleStore, LocalStorage, contentHash, assertSafeRemotePath } = await import('../src/adapters.ts');
const { FakeRenderer } = await import('../src/renderer.ts');
const { runPass, remotePathFor } = await import('../src/worker.ts');
const { createLogger, redactString, redact } = await import('../src/log.ts');

/* ------------------------------------------------------------- fixtures --- */

/** Five articles,'s self-test asks: 2 si, 2 en, 1 ta, one broken
 *  image URL, one with no image at all. */
function fixtures() {
  return {
    articles: [
      { id: 'si-one', title: { si: 'පළමු පුවත' }, lang: 'si', image: 'https://cdn.example.lk/a.jpg', published_at: '2026-11-01T08:00:00Z' },
      { id: 'si-two', title: { si: 'දෙවන පුවත' }, lang: 'si', image: '/tmp/does-not-exist.jpg', published_at: '2026-11-02T08:00:00Z' },
      { id: 'en-one', title: { en: 'First English story' }, lang: 'en', image: 'https://cdn.example.lk/b.jpg', published_at: '2026-11-03T08:00:00Z' },
      { id: 'en-two', title: { en: 'Second English story' }, lang: 'en', published_at: '2026-11-04T08:00:00Z' },
      { id: 'ta-one', title: { ta: 'முதல் செய்தி' }, lang: 'ta', image: 'https://cdn.example.lk/c.jpg', published_at: '2026-11-05T08:00:00Z' },
    ],
  };
}

async function harness(opts = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-worker-test-'));
  const fixtureFile = path.join(dir, 'articles.json');
  await fs.writeFile(fixtureFile, JSON.stringify(fixtures(), null, 2));

  const store = new JsonArticleStore(fixtureFile);
  const storage = new LocalStorage(path.join(dir, 'publish'), 'https://cdn.test');
  const renderer = new FakeRenderer({ failFirst: opts.failFirst, alwaysFail: opts.alwaysFail, latencyMs: 0 });
  const logDir = path.join(dir, 'logs');
  const logger = createLogger({ dir: logDir, capMB: 5, echo: false });

  const config = {
    brand: 'serendib-journal',
    outputRoot: path.join(dir, 'out'),
    concurrency: 1,
    retries: 3,
    backoffMs: [1, 1, 1],
    pollSeconds: 1,
    diskFloorGB: opts.floor ?? 2.5,
    logCapMB: 5,
    workDir: path.join(dir, 'work'),
  };

  let free = opts.free ?? 50;
  const sleeps = [];
  const deps = {
    store, storage, renderer, logger, config,
    diskFreeGB: () => free,
    sleep: async (ms) => { sleeps.push(ms); },
  };

  return {
    dir, deps, renderer, storage, store, fixtureFile,
    logFile: path.join(logDir, 'worker.log'),
    sleeps,
    setFree: (gb) => { free = gb; },
    read: async () => JSON.parse(await fs.readFile(fixtureFile, 'utf8')),
  };
}

/* ----------------------------------------------------------------- tests --- */

test('a pass renders every pending article and records three URLs plus a hash', async () => {
  const h = await harness();
  const summary = await runPass(h.deps, { dryRun: false });

  assert.equal(summary.considered, 5);
  assert.equal(summary.ready, 5, 'all five articles should be ready');
  assert.equal(summary.failed, 0);
  assert.equal(summary.paused, false);
  assert.equal(h.renderer.calls, 5);
  assert.equal(h.storage.uploadCount, 15, 'three files per article');

  const rows = (await h.read()).articles;
  for (const row of rows) {
    assert.equal(row.share_image_status, 'ready');
    assert.match(String(row.share_image_og_url), /^https:\/\/cdn\.test\/share\/serendib-journal\//);
    assert.match(String(row.share_image_square_url), /square\.jpg$/);
    assert.match(String(row.share_image_story_url), /story\.jpg$/);
    assert.equal(typeof row.share_image_hash, 'string');
    assert.equal(row.share_image_error, null);
    assert.ok(String(row.share_image_updated_at).startsWith('20'));
  }

  // The three sizes really exist on the "remote" side.
  for (const id of ['si-one', 'en-two', 'ta-one']) {
    for (const size of ['og', 'square', 'story']) {
      assert.ok(existsSync(path.join(h.dir, 'publish', 'share', 'serendib-journal', id, `${size}.jpg`)));
    }
  }
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('an article with a broken or missing image still becomes ready (the studio supplies a fallback card)', async () => {
  const h = await harness();
  const seen = [];
  const originalRender = h.renderer.render.bind(h.renderer);
  h.renderer.render = async (article, ctx) => {
    seen.push({ id: article.id, image: article.image ?? null });
    return originalRender(article, ctx);
  };

  await runPass(h.deps, { dryRun: false });
  const broken = seen.find((entry) => entry.id === 'si-two');
  const none = seen.find((entry) => entry.id === 'en-two');
  assert.equal(broken?.image, '/tmp/does-not-exist.jpg', 'the broken path is handed to the studio, which falls back to a typographic card');
  assert.equal(none?.image, null, 'an article with no image is rendered with no image field');

  const row = (await h.read()).articles.find((r) => r.id === 'si-two');
  assert.equal(row?.share_image_status, 'ready');
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('a flaky render is retried with backoff and then succeeds', async () => {
  const h = await harness({ failFirst: { 'en-one': 2 } });
  const summary = await runPass(h.deps, { dryRun: false });

  assert.equal(summary.ready, 5);
  assert.equal(summary.failed, 0);
  const item = summary.results.find((r) => r.id === 'en-one');
  assert.equal(item?.attempts, 3, 'two failures then a success');
  assert.deepEqual(h.sleeps, [1, 1], 'one backoff between each pair of attempts');
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('a permanently failing article is marked failed and does not stop the others', async () => {
  const h = await harness({ alwaysFail: ['en-one'] });
  const summary = await runPass(h.deps, { dryRun: false });

  assert.equal(summary.ready, 4, 'the other four still render');
  assert.equal(summary.failed, 1);
  const failed = summary.results.find((r) => r.id === 'en-one');
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.attempts, 3, 'retries are bounded');
  assert.match(String(failed?.reason), /always fails/);

  const row = (await h.read()).articles.find((r) => r.id === 'en-one');
  assert.equal(row?.share_image_status, 'failed');
  assert.match(String(row?.share_image_error), /always fails/);
  assert.equal(row?.share_image_og_url, undefined, 'no URL is recorded for a failed render');
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('a second pass renders nothing and uploads nothing (idempotent)', async () => {
  const h = await harness();
  await runPass(h.deps, { dryRun: false });
  const callsAfterFirst = h.renderer.calls;
  const uploadsAfterFirst = h.storage.uploadCount;

  const second = await runPass(h.deps, { dryRun: false });
  assert.equal(second.considered, 0, 'nothing is pending any more');
  assert.equal(h.renderer.calls, callsAfterFirst, 'no re-render');
  assert.equal(h.storage.uploadCount, uploadsAfterFirst, 'no re-upload');
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('an unchanged article whose row was reset is reused instead of re-rendered, and a changed title re-renders', async () => {
  const h = await harness();
  await runPass(h.deps, { dryRun: false });
  const callsAfterFirst = h.renderer.calls;

  // Simulate a CMS that resets the status without changing the content.
  await h.store.reset('si-one');
  const pass1 = await runPass(h.deps, { dryRun: false });
  assert.equal(pass1.reused, 1, 'same content hash → reused');
  assert.equal(h.renderer.calls, callsAfterFirst, 'no render for an unchanged article');
  const repaired = (await h.read()).articles.find((r) => r.id === 'si-one');
  assert.equal(repaired.share_image_status, 'ready',
    'a reused row is repaired back to ready, otherwise the site stays on its fallback image');

  // Now actually change the title.
  const rows = await h.read();
  const row = rows.articles.find((r) => r.id === 'si-one');
  row.title = { si: 'වෙනස් වූ මාතෘකාව' };
  await fs.writeFile(h.fixtureFile, JSON.stringify(rows, null, 2));
  await h.store.reset('si-one');

  const pass2 = await runPass(h.deps, { dryRun: false });
  assert.equal(pass2.ready, 1, 'changed content is re-rendered');
  assert.equal(h.renderer.calls, callsAfterFirst + 1);
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('below the disk floor the pass pauses and touches nothing', async () => {
  const h = await harness({ free: 1.1 });
  const before = await h.read();

  const summary = await runPass(h.deps, { dryRun: false });
  assert.equal(summary.paused, true);
  assert.match(String(summary.pauseReason), /below the 2\.5 GB floor/);
  assert.equal(summary.considered, 0);
  assert.equal(h.renderer.calls, 0, 'no render when paused');
  assert.equal(h.storage.uploadCount, 0, 'no upload when paused');
  assert.deepEqual(await h.read(), before, 'no status changed, no article marked failed');

  // And it resumes
  h.setFree(40);
  const resumed = await runPass(h.deps, { dryRun: false });
  assert.equal(resumed.paused, false);
  assert.equal(resumed.ready, 5);
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('--dry-run renders nothing, uploads nothing and changes no row', async () => {
  const h = await harness();
  const before = await h.read();
  const summary = await runPass(h.deps, { dryRun: true });

  assert.equal(summary.skipped, 5);
  assert.equal(summary.ready, 0);
  assert.equal(h.renderer.calls, 0);
  assert.equal(h.storage.uploadCount, 0);
  assert.deepEqual(await h.read(), before);
  assert.match(String(summary.results[0].reason), /dry run/);

  // Dry run still works below the floor: it is a read-only operation.
  h.setFree(1.0);
  const low = await runPass(h.deps, { dryRun: true });
  assert.equal(low.paused, false, 'a dry run is allowed to report while disk is short');
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('filters reach the store: --limit, --lang and --since', async () => {
  const h = await harness();
  const limited = await runPass(h.deps, { dryRun: true, limit: 2 });
  assert.equal(limited.considered, 2);

  const tamil = await runPass(h.deps, { dryRun: true, lang: 'ta' });
  assert.equal(tamil.considered, 1);
  assert.equal(tamil.results[0].id, 'ta-one');

  const since = await runPass(h.deps, { dryRun: true, since: '2026-11-04' });
  assert.equal(since.considered, 2, 'en-two and ta-one publish on/after 4 Nov');
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('no secret reaches the log, whichever shape it takes', async () => {
  const secret = 'sk_live_TEST-FIXTURE-0000000000000000000000000001';
  process.env.SUPABASE_SERVICE_ROLE_KEY = secret;
  const h = await harness();

  const logger = h.deps.logger;
  logger.info('storage.configured', { bucket: 'media', serviceKey: secret, nested: { apiKey: secret } });
  logger.info('raw', { note: `leaked ${secret} in a sentence` });
  logger.info('jwt', { token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZSJ9.abcdefghijk' });
  logger.info('dsn', { url: 'postgres://user:pw@db.example.supabase.co:5432/postgres' });

  const text = readFileSync(h.logFile, 'utf8');
  assert.equal(text.includes(secret), false, 'the literal secret must never appear');
  assert.equal(/'sk_live/.test(text), false);
  assert.match(text, /«redacted»/);
  assert.equal(/eyJhbGciOi/.test(text), false, 'JWTs are masked');
  assert.equal(/postgres:\/\/user:pw@/.test(text), false, 'connection strings are masked');

  // And the helpers behave on their own.
  assert.equal(redactString(`prefix ${secret} suffix`).includes(secret), false);
  assert.deepEqual(redact({ serviceKey: 'anything', bucket: 'media' }), { serviceKey: '«redacted»', bucket: 'media' });
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('storage paths cannot escape the publish root or the brand folder', async () => {
  assert.throws(() => remotePathFor('../evil', 'id', 'og'), /unsafe brand id/);
  assert.throws(() => remotePathFor('serendib-journal', '../../etc/passwd', 'og'), /unsafe article id/);
  assert.throws(() => assertSafeRemotePath('share/brand/../other/og.jpg'), /unsafe storage path/);

  const h = await harness();
  await assert.rejects(
    () => h.storage.put(h.fixtureFile, '../../escaped.jpg', 'image/jpeg'),
    /unsafe storage path/,
  );
  assert.equal(existsSync(path.join(h.dir, 'escaped.jpg')), false);
  await fs.rm(h.dir, { recursive: true, force: true });
});

test('contentHash is stable for equal content and changes with title, image, language or brand', async () => {
  const base = { id: 'a', title: 'Hello', lang: 'en', image: 'https://x/1.jpg' };
  assert.equal(contentHash(base, 'serendib-journal'), contentHash({ ...base }, 'serendib-journal'));
  assert.notEqual(contentHash(base, 'serendib-journal'), contentHash({ ...base, title: 'Hello!' }, 'serendib-journal'));
  assert.notEqual(contentHash(base, 'serendib-journal'), contentHash({ ...base, image: 'https://x/2.jpg' }, 'serendib-journal'));
  assert.notEqual(contentHash(base, 'serendib-journal'), contentHash({ ...base, lang: 'si' }, 'serendib-journal'));
  assert.notEqual(contentHash(base, 'serendib-journal'), contentHash(base, 'worldview'));
  // Localised objects hash on their whole content, in a stable key order.
  const localised = { id: 'b', title: { si: 'මාතෘකාව', en: 'Title' } };
  assert.equal(contentHash(localised, 'x-brand-id'), contentHash({ id: 'b', title: { en: 'Title', si: 'මාතෘකාව' } }, 'x-brand-id'));
});
