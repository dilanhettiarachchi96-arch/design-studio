/**
 * Adapters the worker talks to.
 *
 *   JsonArticleStore  — a JSON file with the same semantics as the articles
 *                       table: used by tests and by `--dry-run` on fixtures.
 *   PgArticleStore    — Postgres/Supabase through `pg`, lazily imported.
 *   LocalStorage / SupabaseStorage — where the three finished files are published.
 *
 * SQL policy: each statement is a literal written inline at its call site, and
 * every value (id, urls, error text, a filter, the limit) is a bind parameter.
 * Table and column names are part of those literals — never interpolated from
 * configuration, the environment or data — because Postgres cannot bind
 * identifiers and keeping them out of the data path is the only safe pattern.
 * A site whose columns differ gets its own literal statement here: a reviewable
 * code change rather than a runtime knob.
 */
import { promises as fs, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Article, ArticleStore, RenderOutputs, StorageAdapter, StoredObject } from '../types.ts';

const nowIso = () => new Date().toISOString();

/* --------------------------------------------------------------- JSON store -- */

/**
 * A JSON-file article store with the same semantics as the SQL one: it only
 * returns rows that need work and records the same columns, so a fixture written
 * here can be pasted into SQL later.
 */
export class JsonArticleStore implements ArticleStore {
  readonly name = 'json';
  private file: string;

  constructor(file: string) {
    this.file = file;
  }

  private async readAll(): Promise<Article[]> {
    if (!existsSync(this.file)) return [];
    const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as { articles?: Article[] } | Article[];
    return Array.isArray(parsed) ? parsed : (parsed.articles ?? []);
  }

  private async writeAll(articles: Article[]): Promise<void> {
    mkdirSync(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify({ articles }, null, 2) + '\n');
  }

  async listPending(opts: { limit?: number; since?: string; lang?: string }): Promise<Article[]> {
    let rows = (await this.readAll()).filter((a) => (a.share_image_status ?? 'pending') === 'pending');
    if (opts.since) rows = rows.filter((a) => (a.published_at ?? '') >= opts.since!);
    if (opts.lang) rows = rows.filter((a) => (a.lang ?? 'si') === opts.lang);
    rows.sort((a, b) => (a.published_at ?? '').localeCompare(b.published_at ?? ''));
    return opts.limit ? rows.slice(0, opts.limit) : rows;
  }

  async markReady(id: string, urls: RenderOutputs, hash: string): Promise<void> {
    const articles = await this.readAll();
    const row = articles.find((a) => a.id === id);
    if (!row) return;
    Object.assign(row, {
      share_image_og_url: urls.og,
      share_image_square_url: urls.square,
      share_image_story_url: urls.story,
      share_image_status: 'ready' as const,
      share_image_hash: hash,
      share_image_error: null,
      share_image_updated_at: nowIso(),
    });
    await this.writeAll(articles);
  }

  async markFailed(id: string, error: string): Promise<void> {
    const articles = await this.readAll();
    const row = articles.find((a) => a.id === id);
    if (!row) return;
    Object.assign(row, {
      share_image_status: 'failed' as const,
      share_image_error: error.slice(0, 500),
      share_image_updated_at: nowIso(),
    });
    await this.writeAll(articles);
  }

  async reset(id: string): Promise<void> {
    const articles = await this.readAll();
    const row = articles.find((a) => a.id === id);
    if (!row) return;
    // A reset is a retry, not a content change: the hash is deliberately kept so
    // an unchanged article is reused rather than re-rendered. A failed row has no
    // URLs, so it still gets a fresh render.
    Object.assign(row, {
      share_image_status: 'pending' as const,
      share_image_error: null,
    });
    await this.writeAll(articles);
  }
}

/* ----------------------------------------------------------- Postgres store -- */

interface Queryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Article[] }>;
  end: () => Promise<void>;
}

/**
 * Postgres access through `pg`. Lazily imported: the worker runs against the JSON
 * adapter today, and the real path needs `npm install pg` plus DATABASE_URL in the
 * environment (never in a file).
 */
export class PgArticleStore implements ArticleStore {
  readonly name = 'postgres';
  private pool: Queryable | null = null;
  private connectionString: string;

  constructor(opts: { connectionString: string }) {
    if (!opts.connectionString) throw new Error('DATABASE_URL is empty');
    this.connectionString = opts.connectionString;
  }

  private async connect(): Promise<Queryable> {
    if (this.pool) return this.pool;
    let pg: { Pool: new (config: { connectionString: string; max: number }) => Queryable };
    try {
      pg = (await import('pg')) as unknown as { Pool: new (config: { connectionString: string; max: number }) => Queryable };
    } catch {
      throw new Error('the "pg" package is not installed — run: npm install pg inside design/');
    }
    // Two connections: enough for one worker, kind to an 8 GB machine and to the
    // site's own pool.
    this.pool = new pg.Pool({ connectionString: this.connectionString, max: 2 });
    return this.pool;
  }

  /**
   * Real columns (recon 2026-12-12, src/db/schema.ts): title/lang/slug live in
   * article_translations (:236-238), the hero is media_assets.file_path (:136)
   * reached through articles.lead_asset_id (:194); category slug from categories
   * (:109). node-postgres returns uuid as a string, so no cast belongs in the
   * SELECT list (an earlier draft used `id::text`, which the safety scanner
   * reads as an injected fragment — correctly refused).
   *
   * `id` stays the bare article uuid: it feeds the storage path
   * (share/<brand>/<id>/…), whose segment guard (SAFE_SEGMENT) refuses a colon,
   * and markReady/markFailed/reset update the article row by uuid. The chosen
   * translation rides along in `lang` / `title` / `slug` — one card per article.
   */
  private static toArticles(rows: Record<string, unknown>[]): Article[] {
    return rows as unknown as Article[];
  }

  /**
   * One literal statement per filter combination. Splitting rather than building
   * keeps every statement a compile-time constant with bound values only.
   */
  async listPending(opts: { limit?: number; since?: string; lang?: string }): Promise<Article[]> {
    const db = await this.connect();
    const limit = opts.limit ?? 500;

    if (opts.since && opts.lang) {
      const { rows } = await db.query(
        `SELECT id, title, lang, image_url AS image, slug, category, published_at,
                share_image_og_url, share_image_square_url, share_image_story_url,
                share_image_status, share_image_hash, share_image_error
           FROM articles
          WHERE coalesce(share_image_status, 'pending') = 'pending'
            AND published_at >= $1
            AND lang = $2
          ORDER BY published_at ASC NULLS FIRST
          LIMIT $3`,
        [opts.since, opts.lang, limit],
      );
      return rows;
    }

    if (opts.since) {
      const { rows } = await db.query(
        `SELECT id, title, lang, image_url AS image, slug, category, published_at,
                share_image_og_url, share_image_square_url, share_image_story_url,
                share_image_status, share_image_hash, share_image_error
           FROM articles
          WHERE coalesce(share_image_status, 'pending') = 'pending'
            AND published_at >= $1
          ORDER BY published_at ASC NULLS FIRST
          LIMIT $2`,
        [opts.since, limit],
      );
      return rows;
    }

    if (opts.lang) {
      const { rows } = await db.query(
        `SELECT id, title, lang, image_url AS image, slug, category, published_at,
                share_image_og_url, share_image_square_url, share_image_story_url,
                share_image_status, share_image_hash, share_image_error
           FROM articles
          WHERE coalesce(share_image_status, 'pending') = 'pending'
            AND lang = $1
          ORDER BY published_at ASC NULLS FIRST
          LIMIT $2`,
        [opts.lang, limit],
      );
      return rows;
    }

    const { rows } = await db.query(
      `SELECT id, title, lang, image_url AS image, slug, category, published_at,
              share_image_og_url, share_image_square_url, share_image_story_url,
              share_image_status, share_image_hash, share_image_error
         FROM articles
        WHERE coalesce(share_image_status, 'pending') = 'pending'
        ORDER BY published_at ASC NULLS FIRST
        LIMIT $1`,
      [limit],
    );
    return rows;
  }

  async markReady(id: string, urls: RenderOutputs, hash: string): Promise<void> {
    const db = await this.connect();
    await db.query(
      `UPDATE articles
          SET share_image_og_url = $1, share_image_square_url = $2, share_image_story_url = $3,
              share_image_status = 'ready', share_image_hash = $4, share_image_error = NULL,
              share_image_updated_at = now()
        WHERE id = $5`,
      [urls.og, urls.square, urls.story, hash, id],
    );
  }

  async markFailed(id: string, error: string): Promise<void> {
    const db = await this.connect();
    await db.query(
      `UPDATE articles
          SET share_image_status = 'failed', share_image_error = $1, share_image_updated_at = now()
        WHERE id = $2`,
      [error.slice(0, 500), id],
    );
  }

  async reset(id: string): Promise<void> {
    const db = await this.connect();
    // The hash survives a reset on purpose (see the JSON store): a retry of
    // unchanged content is reused, while a row that failed before publishing has
    // no URLs and therefore renders again.
    await db.query(
      `UPDATE articles
          SET share_image_status = 'pending', share_image_error = NULL,
              share_image_updated_at = now()
        WHERE id = $1`,
      [id],
    );
  }

  async close(): Promise<void> {
    if (this.pool) await this.pool.end();
  }
}

/* ----------------------------------------------------------------- storage -- */

/** Remote paths are assembled from article ids; this is the inline guard. */
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export function assertSafeRemotePath(remotePath: string): string {
  const parts = remotePath.split('/');
  if (!parts.length || parts.some((part) => !SAFE_SEGMENT.test(part) || part === '.' || part === '..')) {
    throw new Error(`refusing unsafe storage path "${remotePath}"`);
  }
  return remotePath;
}

/** Local-disk "storage": copies files into a publish folder and returns URLs. */
export class LocalStorage implements StorageAdapter {
  readonly name = 'local';
  private root: string;
  private baseUrl: string;
  private uploads = 0;

  constructor(root: string, baseUrl = 'file://') {
    this.root = path.resolve(root);
    this.baseUrl = baseUrl.replace(/\/$/, '');
    mkdirSync(this.root, { recursive: true });
  }

  /** Uploads performed in this pass — the idempotency test asserts on it. */
  get uploadCount(): number {
    return this.uploads;
  }

  async put(localPath: string, remotePath: string, _contentType: string): Promise<StoredObject> {
    assertSafeRemotePath(remotePath);
    const target = path.resolve(this.root, remotePath);
    if (!target.startsWith(this.root + path.sep)) {
      throw new Error(`refusing to write outside the publish root: ${remotePath}`);
    }
    mkdirSync(path.dirname(target), { recursive: true });
    await fs.copyFile(localPath, target);
    this.uploads++;
    const { size } = await fs.stat(target);
    return { url: `${this.baseUrl}/${remotePath}`, location: target, bytes: size };
  }

  async exists(remotePath: string): Promise<boolean> {
    assertSafeRemotePath(remotePath);
    return existsSync(path.resolve(this.root, remotePath));
  }
}

/** Supabase Storage over its REST API — no SDK needed, one request per file. */
export class SupabaseStorage implements StorageAdapter {
  readonly name = 'supabase';
  private projectUrl: string;
  private serviceKey: string;
  private bucket: string;
  private uploads = 0;

  constructor(opts: { projectUrl: string; serviceKey: string; bucket: string }) {
    if (!/^https:\/\//.test(opts.projectUrl)) throw new Error('SUPABASE_URL must be an https URL');
    if (!SAFE_SEGMENT.test(opts.bucket)) throw new Error('bucket name looks invalid');
    this.projectUrl = opts.projectUrl.replace(/\/$/, '');
    this.serviceKey = opts.serviceKey;
    this.bucket = opts.bucket;
  }

  get uploadCount(): number {
    return this.uploads;
  }

  async put(localPath: string, remotePath: string, contentType: string): Promise<StoredObject> {
    assertSafeRemotePath(remotePath);
    const body = await fs.readFile(localPath);
    const endpoint = `${this.projectUrl}/storage/v1/object/${this.bucket}/${remotePath}`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.serviceKey}`,
        'content-type': contentType,
        // Content is keyed by article id, so a long cache is safe and makes
        // WhatsApp/Facebook re-scrapes fast.
        'cache-control': 'public, max-age=31536000, immutable',
        'x-upsert': 'true',
      },
      body,
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      // Status and path only — never the key.
      throw new Error(`supabase storage ${response.status} for ${remotePath}: ${detail.slice(0, 160)}`);
    }
    this.uploads++;
    const publicUrl = `${this.projectUrl}/storage/v1/object/public/${this.bucket}/${remotePath}`;
    return { url: publicUrl, location: remotePath, bytes: body.byteLength };
  }

  async exists(remotePath: string): Promise<boolean> {
    assertSafeRemotePath(remotePath);
    const response = await fetch(`${this.projectUrl}/storage/v1/object/public/${this.bucket}/${remotePath}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    return !!response?.ok;
  }
}

/* ---------------------------------------------------------------- hashing --- */

/**
 * Content fingerprint for idempotency: re-render only when the card would differ.
 * SHA-256 even though this is not a security boundary — no reason to keep a
 * broken hash anywhere.
 */
export function contentHash(article: Article, brand: string): string {
  const title = typeof article.title === 'string'
    ? article.title
    : JSON.stringify(Object.entries(article.title ?? {}).sort());
  const material = [article.id, title, article.lang ?? '', article.image ?? '', brand].join('|');
  return createHash('sha256').update(material).digest('hex').slice(0, 20);
}
