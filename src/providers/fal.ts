/**
 * fal.ai adapter (Phase 4-prep — code only until a key is supplied).
 *
 *   generate   → text-to-image
 *   remove-bg  → transparent PNG
 *   upscale    → scale up
 *
 * Safety rails:
 *   * dry-run by default — a plan (endpoint + payload with a masked key) is
 *     printed and NOTHING is sent; --live is required to make a request
 *   * the key is read from design/.env only (FAL_KEY) and is never printed in
 *     full (maskKey → ***last4)
 *   * https + fal host allowlist (submit) and *.fal.media (result download) —
 *     the same SSRF-guard shape as the radar scripts
 *   * budget guard: at most FAL_MAX_IMAGES_PER_RUN (default 20) requests per run
 */
import { promises as fs } from 'node:fs';

export type FalKind = 'generate' | 'remove-bg' | 'upscale';

export const FAL_ALLOWED_HOSTS = ['queue.fal.run', 'fal.run', 'rest.alpha.fal.ai', 'rest.fal.ai'];
export const FAL_MAX_INPUT_MB = 10;

export function maskKey(key: string | null): string {
  if (!key) return '(not set)';
  return key.length <= 6 ? '***' : `***${key.slice(-4)}`;
}

function isAllowedHost(host: string): boolean {
  return FAL_ALLOWED_HOSTS.includes(host) || host.endsWith('.fal.media') || host === 'fal.media';
}

export function assertAllowedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`not a URL: ${raw}`);
  }
  if (url.protocol !== 'https:') throw new Error(`refusing non-https URL: ${raw}`);
  if (url.username || url.password) throw new Error('refusing URL with embedded credentials');
  if (!isAllowedHost(url.hostname)) {
    throw new Error(`host not allowed: ${url.hostname} (allowed: ${FAL_ALLOWED_HOSTS.join(', ')}, *.fal.media)`);
  }
  return url;
}

export interface FalPlan {
  kind: FalKind;
  model: string;
  url: string;
  payload: Record<string, unknown>;
  note: string;
}

export interface PlanInput {
  prompt?: string;          // generate
  inputPath?: string;       // remove-bg / upscale (local file)
  inputBytes?: number;      // dry-run: real byte count for the message
  scale?: number;           // upscale
}

export function buildPlan(kind: FalKind, models: Record<string, string>, input: PlanInput): FalPlan {
  const model = models[kind];
  if (!model) throw new Error(`no model configured for ${kind} (set FAL_MODEL_*)`);
  const url = `https://queue.fal.run/${model}`;
  if (kind === 'generate') {
    if (!input.prompt) throw new Error('--generate needs a prompt');
    return {
      kind, model, url,
      payload: { prompt: input.prompt, aspect_ratio: '3:4', num_images: 1, output_format: 'png', safety_tolerance: '2' },
      note: '3:4 matches the 1080×1350 portrait ads; 2× render gives 2160×2700',
    };
  }
  // image inputs travel as data URIs; dry-run shows a placeholder, live embeds the bytes
  const placeholder = `<data URI of ${input.inputPath ?? 'the input'} (${input.inputBytes ?? '?'} bytes)>`;
  if (kind === 'remove-bg') {
    return { kind, model, url, payload: { image_url: placeholder, output_format: 'png' },
      note: 'returns a transparent-background PNG (cloud BiRefNet — the hard-case fallback)' };
  }
  return { kind, model, url, payload: { image_url: placeholder, scale: input.scale ?? 2 },
    note: 'alpha-safe scale of cutout-grade art; verify endpoint params on fal when going live' };
}

/* --------------------------------------------------------------- live call -- */

const QUEUE_POLL_MS = 2500;
const QUEUE_TIMEOUT_MS = 15 * 60 * 1000;
const SUBMIT_MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 2000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface FalMetrics {
  submitAttempts: number;   // submissions that the API ACCEPTED (the billable count)
  statusPolls: number;
  ms: number;               // wall time of the whole call
}

export type FalErrorKind = 'locked' | 'rate-limit' | 'server' | 'client' | 'unknown';

/** Classify a fal error response so the caller can react safely:
 *  locked → stop (balance), rate-limit → honour Retry-After, server → retry, client → fix request. */
export function falErrorKind(status: number, body: Record<string, unknown>): FalErrorKind {
  const text = JSON.stringify(body);
  if (status === 403 && /locked|balance|billing/i.test(text)) return 'locked';
  if (status === 429) return 'rate-limit';
  if (status >= 500) return 'server';
  if (status >= 400) return 'client';
  return 'unknown';
}

/** Retry-After in ms (seconds or HTTP-date form), capped at 30 s. */
export function retryAfterMs(headers: Headers): number | null {
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 30_000);
  const date = Date.parse(raw);
  if (!Number.isNaN(date)) return Math.min(Math.max(date - Date.now(), 0), 30_000);
  return null;
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; json: Record<string, unknown>; headers: Headers }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try { json = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { /* keep empty */ }
    return { status: res.status, json, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Submit + poll the fal queue — retry-safe (never risks a double charge):
 *   · submit 429 / 5xx  → retry up to 3 attempts (Retry-After, else exponential backoff)
 *   · submit timeout with NO response → NO auto-retry (the job may have been queued);
 *     the error tells the operator to check the dashboard first
 *   · status polls      → retried on transient errors (same request_id, non-billable)
 *   · result fetch      → idempotent GET, retried 3× with backoff
 * Only called with --live and a key present.
 */
export async function callFal(plan: FalPlan, key: string, log: (line: string) => void): Promise<{ result: Record<string, unknown>; metrics: FalMetrics }> {
  const t0 = Date.now();
  assertAllowedUrl(plan.url);
  const headers = { Authorization: `Key ${key}`, 'Content-Type': 'application/json' };

  let submit: Awaited<ReturnType<typeof fetchJson>> | null = null;
  let attemptsUsed = 0;
  for (let attempt = 1; attempt <= SUBMIT_MAX_ATTEMPTS; attempt++) {
    attemptsUsed = attempt;
    log(`submitting to ${plan.url} …${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
    try {
      submit = await fetchJson(plan.url, { method: 'POST', headers, body: JSON.stringify(plan.payload) }, 120_000);
    } catch (err) {
      throw new Error(
        `submit failed before any response (${(err as Error).message}) — the job may or may not have been queued; ` +
        'check fal.ai/dashboard before re-running (no auto-retry, to avoid a double charge)');
    }
    const kind = falErrorKind(submit.status, submit.json);
    if ((kind === 'rate-limit' || kind === 'server') && attempt < SUBMIT_MAX_ATTEMPTS) {
      const wait = retryAfterMs(submit.headers) ?? RETRY_BASE_MS * 2 ** (attempt - 1);
      log(`HTTP ${submit.status} (${kind}) — backing off ${Math.round(wait / 1000)}s · attempt ${attempt}/${SUBMIT_MAX_ATTEMPTS}`);
      await sleep(wait);
      continue;
    }
    break;
  }
  if (!submit) throw new Error('submit failed');
  if (submit.status !== 200 && submit.status !== 201) {
    const kind = falErrorKind(submit.status, submit.json);
    const label = kind === 'locked' ? 'account locked (balance)' : kind;
    throw new Error(`fal submit failed (HTTP ${submit.status}; ${label}): ${JSON.stringify(submit.json).slice(0, 400)}`);
  }
  const statusUrl = typeof submit.json.status_url === 'string' ? submit.json.status_url : null;
  const responseUrl = typeof submit.json.response_url === 'string' ? submit.json.response_url : null;
  if (!statusUrl || !responseUrl) throw new Error(`fal submit returned no queue URLs: ${JSON.stringify(submit.json).slice(0, 400)}`);

  let statusPolls = 0;
  let pollErrors = 0;
  for (;;) {
    if (Date.now() - t0 > QUEUE_TIMEOUT_MS) {
      throw new Error('fal queue timed out after 15 minutes — the job may still finish; check fal.ai/dashboard');
    }
    assertAllowedUrl(statusUrl);
    let st: Awaited<ReturnType<typeof fetchJson>>;
    try {
      st = await fetchJson(statusUrl, { headers: { Authorization: `Key ${key}` } }, 60_000);
      statusPolls++;
      pollErrors = 0;
    } catch (err) {
      pollErrors++;
      if (pollErrors > 5) throw new Error(`status polling failed 5 times in a row (${(err as Error).message})`);
      log(`  poll error (${(err as Error).message.slice(0, 120)}) — retrying`);
      await sleep(QUEUE_POLL_MS);
      continue;
    }
    const status = String(st.json.status ?? '');
    if (status === 'COMPLETED') break;
    if (status === 'FAILED' || st.status >= 400) {
      throw new Error(`fal request failed: ${JSON.stringify(st.json).slice(0, 400)}`);
    }
    log(`  queue: ${status || `HTTP ${st.status}`} (${Math.round((Date.now() - t0) / 1000)}s)`);
    await sleep(QUEUE_POLL_MS);
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    assertAllowedUrl(responseUrl);
    try {
      const r = await fetchJson(responseUrl, { headers: { Authorization: `Key ${key}` } }, 60_000);
      if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
      return { result: r.json, metrics: { submitAttempts: attemptsUsed, statusPolls, ms: Date.now() - t0 } };
    } catch (err) {
      if (attempt === 3) {
        throw new Error(`result fetch failed after 3 attempts (${(err as Error).message}) — the job COMPLETED; the result is still on fal.ai/dashboard`);
      }
      log(`  result fetch error — retrying ${attempt}/3`);
      await sleep(RETRY_BASE_MS * attempt);
    }
  }
  throw new Error('unreachable');
}

/** First https image URL anywhere in the result object. */
export function firstImageUrl(obj: unknown): string | null {
  const found: string[] = [];
  const walk = (v: unknown): void => {
    if (found.length > 40 || v == null) return;
    if (typeof v === 'string') { if (/^https:\/\//.test(v)) found.push(v); return; }
    if (Array.isArray(v)) { for (const item of v) walk(item); return; }
    if (typeof v === 'object') { for (const item of Object.values(v as Record<string, unknown>)) walk(item); }
  };
  walk(obj);
  return found.find((u) => /\.(png|jpe?g|webp)(\?|$)/i.test(u)) ?? found[0] ?? null;
}

/** Download a result image (with the allowlist guard). */
export async function downloadImage(url: string, out: string, fsMod: typeof fs): Promise<number> {
  assertAllowedUrl(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fsMod.writeFile(out, buf);
    return buf.length;
  } finally {
    clearTimeout(timer);
  }
}

/** data URI for a local file (live mode only). Caps the size. */
export async function dataUri(filePath: string, maxMB = FAL_MAX_INPUT_MB): Promise<string> {
  const buf = await fs.readFile(filePath);
  if (buf.length > maxMB * 1024 * 1024) {
    throw new Error(`input is ${(buf.length / 1024 / 1024).toFixed(1)} MB — over the ${maxMB} MB data-URI cap`);
  }
  const ext = filePath.toLowerCase().endsWith('.png') ? 'png'
    : filePath.toLowerCase().endsWith('.webp') ? 'webp' : 'jpeg';
  return `data:image/${ext};base64,${buf.toString('base64')}`;
}
