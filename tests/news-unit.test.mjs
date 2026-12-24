/**
 * Unit tests for the parts of the news pipeline that must be right regardless of
 * whether a render can run: the SSRF guard, image sniffing, JSONL parsing and the
 * deterministic fallback picker.
 *
 * Run:  node --test tests/
 *
 * These exist because the end-to-end news-batch render needs free disk above the
 * studio floor, and a security guard that is only exercised by an end-to-end test
 * is a guard nobody runs on a full disk.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { isBlockedAddress, assertPublicUrl, sniffImage, fallbackStyleFor, readJsonl } =
  await import('../src/news.ts');

/* ------------------------------------------------------------------- SSRF --- */

test('private, loopback, link-local and reserved IPv4 addresses are blocked', () => {
  const blocked = [
    '127.0.0.1', '127.1.2.3', '10.0.0.5', '10.255.255.255',
    '172.16.0.1', '172.31.255.254', '192.168.1.1',
    '169.254.169.254',        // cloud metadata service — the classic SSRF target
    '0.0.0.0', '100.64.0.1',  // CGNAT
    '224.0.0.1', '255.255.255.255',
    '198.18.0.1', '203.0.113.9',
  ];
  for (const address of blocked) {
    assert.equal(isBlockedAddress(address), true, `${address} must be blocked`);
  }
});

test('public IPv4 addresses are allowed', () => {
  for (const address of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '104.16.0.1']) {
    assert.equal(isBlockedAddress(address), false, `${address} must be allowed`);
  }
});

test('IPv6 loopback, unique-local, link-local and IPv4-mapped forms are blocked', () => {
  for (const address of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) {
    assert.equal(isBlockedAddress(address), true, `${address} must be blocked`);
  }
  assert.equal(isBlockedAddress('2606:4700::1111'), false);
});

test('assertPublicUrl refuses non-http schemes, credentials and local names', async () => {
  const cases = [
    ['file:///etc/passwd', /scheme/],
    ['ftp://example.com/x.jpg', /scheme/],
    ['https://user:pw@example.com/x.jpg', /credentials/],
    ['http://localhost/x.jpg', /routable/],
    ['http://foo.local/x.jpg', /routable/],
    ['http://169.254.169.254/latest/meta-data/', /private or reserved/],
    ['http://127.0.0.1:8080/x.jpg', /private or reserved/],
    ['http://[::1]/x.jpg', /private or reserved/],
    ['not a url', /not a valid URL/],
  ];
  for (const [url, pattern] of cases) {
    const result = await assertPublicUrl(url);
    assert.equal(result.ok, false, `${url} must be refused`);
    assert.match(result.reason, pattern, `reason for ${url} should mention ${pattern}`);
  }
});

test('assertPublicUrl accepts a public host and reports its addresses', async () => {
  const result = await assertPublicUrl('https://example.com/photo.jpg');
  assert.equal(result.ok, true);
  assert.ok(Array.isArray(result.addresses) && result.addresses.length > 0);
});

/* ------------------------------------------------------------- image sniff --- */

test('sniffImage recognises the formats a CMS actually serves', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(8)]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)]);
  const html = Buffer.from('<!DOCTYPE html><html><body>404 Not Found</body></html>');

  assert.equal(sniffImage(jpeg)?.kind, 'jpeg');
  assert.equal(sniffImage(png)?.kind, 'png');
  assert.equal(sniffImage(gif)?.kind, 'gif');
  assert.equal(sniffImage(webp)?.kind, 'webp');
  assert.equal(sniffImage(html), null, 'an HTML error page must not pass as an image');
});

/* --------------------------------------------------------------- fallbacks --- */

test('fallbackStyleFor is deterministic and uses all three styles', () => {
  const ids = ['edu-2026-11-24', 'markets-close', 'port-city-phase-two', 'a', 'b', 'c', 'd', 'e', 'f'];
  for (const id of ids) {
    assert.equal(fallbackStyleFor(id), fallbackStyleFor(id), `${id} must be stable across calls`);
  }
  const used = new Set(ids.map(fallbackStyleFor));
  assert.deepEqual([...used].sort(), [1, 2, 3], 'all three styles should be reachable');
  for (const id of ids) {
    const style = fallbackStyleFor(id);
    assert.ok(style >= 1 && style <= 3, 'style must stay in range');
  }
});

/* -------------------------------------------------------------------- JSONL --- */

test('readJsonl parses articles, skips blanks and comments, and reports bad lines', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-design-test-'));
  const good = path.join(dir, 'articles.jsonl');
  await fs.writeFile(good, [
    '{"id":"one","title":"පළමු පුවත","lang":"si"}',
    '',
    '// a comment line',
    '{"id":"two","title":"Second story","lang":"en","image":"https://example.com/a.jpg"}',
    '{"id":"three","title":"மூன்றாவது","lang":"ta"}',
    '',
  ].join('\n'));

  const parsed = await readJsonl(good);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.map((entry) => entry.value.id), ['one', 'two', 'three']);
  assert.equal(parsed[1].line, 4, 'line numbers must point at the file, not the parsed index');

  const bad = path.join(dir, 'bad.jsonl');
  await fs.writeFile(bad, '{"id":"ok","title":"fine"}\n{"id":"broken", oops\n');
  await assert.rejects(() => readJsonl(bad), (err) => {
    assert.match(err.message, /line 2/, 'the error must name the offending line');
    return true;
  });

  const missingTitle = path.join(dir, 'missing.jsonl');
  await fs.writeFile(missingTitle, '{"id":"no-title"}\n');
  await assert.rejects(() => readJsonl(missingTitle), /missing "title"/);

  await fs.rm(dir, { recursive: true, force: true });
});
