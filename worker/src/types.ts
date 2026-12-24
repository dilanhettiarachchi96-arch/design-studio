/**
 * Shared types for the share-image worker.
 *
 * The worker is deliberately split into three interfaces — store, storage,
 * renderer — because the real Supabase/Postgres path cannot be exercised until
 * the owner supplies env vars. Everything above the interfaces (retries, backoff,
 * hashing, disk guard, logging) is therefore testable today against a JSON-file
 * store, a local-disk storage adapter and a fake renderer.
 */

/** The share-image columns the migration adds to the articles table. */
export interface ShareImageFields {
  share_image_og_url: string | null;
  share_image_square_url: string | null;
  share_image_story_url: string | null;
  share_image_status: ShareImageStatus;
  share_image_hash: string | null;
  share_image_error: string | null;
  share_image_updated_at: string | null;
}

export type ShareImageStatus = 'pending' | 'ready' | 'failed';

/** One article as the worker sees it: only the fields a share card needs. */
export interface Article extends Partial<ShareImageFields> {
  id: string;
  /** Plain string, or a localised object: { si, en, ta }. */
  title: string | Record<string, string>;
  lang?: 'si' | 'en' | 'ta' | null;
  /** Hero image: absolute URL (http/https) or a local path. Optional. */
  image?: string | null;
  slug?: string | null;
  category?: string | null;
  published_at?: string | null;
}

export interface RenderOutputs {
  og: string;
  square: string;
  story: string;
}

export interface RenderResult {
  files: RenderOutputs;
  warnings: string[];
  ms: number;
}

/** What a renderer must do. Implemented twice: the studio CLI, and a fake. */
export interface Renderer {
  readonly name: string;
  render(article: Article, opts: { brand: string; outDir: string; workDir: string }): Promise<RenderResult>;
}

export interface StoredObject {
  url: string;
  /** Absolute local path for local storage, or the remote key for cloud. */
  location: string;
  bytes: number;
}

/** Where the three finished files are published. */
export interface StorageAdapter {
  readonly name: string;
  /** Publish one rendered file and return its public URL. */
  put(localPath: string, remotePath: string, contentType: string): Promise<StoredObject>;
  /** Whether an object already exists at this path (used for dry runs). */
  exists(remotePath: string): Promise<boolean>;
}

export interface WorkerConfig {
  brand: string;
  /** Site key used in the storage path: share/<brand>/<id>/… */
  storeId?: string;
  outputRoot: string;
  concurrency: number;
  retries: number;
  backoffMs: number[];
  pollSeconds: number;
  diskFloorGB: number;
  logCapMB: number;
  /** Mirror the worker's own state under this folder (locks, logs, temp). */
  workDir: string;
}

export interface PassOptions {
  dryRun: boolean;
  limit?: number;
  since?: string;
  lang?: 'si' | 'en' | 'ta';
  /** Force a re-render even when the hash matches. */
  force?: boolean;
}

export interface ArticleResult {
  id: string;
  status: 'ready' | 'failed' | 'skipped' | 'reused';
  reason?: string;
  urls?: RenderOutputs;
  ms: number;
  attempts: number;
}

export interface PassSummary {
  ranAt: string;
  considered: number;
  ready: number;
  reused: number;
  failed: number;
  skipped: number;
  paused: boolean;
  pauseReason?: string;
  results: ArticleResult[];
  ms: number;
}

/** Read/write access to the articles table. */
export interface ArticleStore {
  readonly name: string;
  listPending(opts: { limit?: number; since?: string; lang?: string }): Promise<Article[]>;
  markReady(id: string, urls: RenderOutputs, hash: string): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
  /** Clear any previous error/hash so a manual retry can pick the row up again. */
  reset(id: string): Promise<void>;
  close?(): Promise<void>;
}
