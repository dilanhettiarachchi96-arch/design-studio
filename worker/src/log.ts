/**
 * Worker logging: one human line per event plus a JSONL record, capped by size.
 *
 * Two requirements drive this:
 *   * logs must never contain secrets — so every value passes through redact(),
 *     and the known secret environment values are masked by name and by shape
 *   * logs must not grow without bound on an 8 GB machine with a tight disk — so
 *     the file rotates once at the cap and keeps one previous generation
 */
import { existsSync, renameSync, statSync, appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export type Level = 'info' | 'warn' | 'error';

/** Environment variable names whose values must never be logged. */
const SECRET_ENV = [
  'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'SUPABASE_KEY', 'SUPABASE_DB_URL',
  'DATABASE_URL', 'POSTGRES_URL', 'B2_APPLICATION_KEY', 'B2_KEY_ID', 'B2_APPLICATION_KEY_ID',
  'AWS_SECRET_ACCESS_KEY', 'AWS_ACCESS_KEY_ID', 'S3_SECRET_KEY', 'STUDIO_SUPABASE_SERVICE_KEY',
];

/** Shapes that look like credentials even when they appear out of context. */
const SECRET_SHAPES: Array<[RegExp, string]> = [
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g, '«jwt»'],       // JWT
  [/\b[A-Za-z0-9_-]{40,}\b/g, '«key»'],                                             // long opaque token
  [/\bpostgres(?:ql)?:\/\/[^\s"']+/gi, 'postgres://«redacted»'],                    // connection string
  [/\bhttps?:\/\/[^\s"']*?(?:key|token|secret)=[^\s"'&]+/gi, 'url-with-credential'],
];

export function redact(value: unknown): unknown {
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = /key|token|secret|password|credential/i.test(key) ? '«redacted»' : redact(val);
    }
    return out;
  }
  return value;
}

export function redactString(text: string): string {
  let out = text;
  for (const name of SECRET_ENV) {
    const value = process.env[name];
    if (value && value.length >= 6) out = out.split(value).join('«redacted»');
  }
  for (const [pattern, replacement] of SECRET_SHAPES) out = out.replace(pattern, replacement);
  return out;
}

export interface Logger {
  info(event: string, data?: Record<string, unknown>): void;
  warn(event: string, data?: Record<string, unknown>): void;
  error(event: string, data?: Record<string, unknown>): void;
  readonly file: string;
  close(): void;
}

export interface LoggerOptions {
  dir: string;
  /** Rotate when the current file passes this many megabytes. */
  capMB?: number;
  /** Also echo to stderr (off in tests). */
  echo?: boolean;
}

export function createLogger(opts: LoggerOptions): Logger {
  const capBytes = (opts.capMB ?? 5) * 1024 * 1024;
  mkdirSync(opts.dir, { recursive: true });
  const file = path.join(opts.dir, 'worker.log');

  const rotateIfNeeded = () => {
    try {
      if (existsSync(file) && statSync(file).size > capBytes) {
        const previous = `${file}.1`;
        if (existsSync(previous)) renameSync(previous, `${file}.2`);   // keep one generation
        renameSync(file, previous);
      }
    } catch {
      // Logging must never take the worker down.
    }
  };

  const write = (level: Level, event: string, data?: Record<string, unknown>) => {
    rotateIfNeeded();
    const record = {
      ts: new Date().toISOString(),
      level,
      event: redactString(event),
      ...(data ? { data: redact(data) as Record<string, unknown> } : {}),
    };
    try {
      appendFileSync(file, JSON.stringify(record) + '\n');
    } catch {
      // ignore
    }
    if (opts.echo !== false) {
      const extra = data ? ' ' + JSON.stringify(redact(data)) : '';
      process.stderr.write(`${record.ts} ${level.toUpperCase()} ${event}${extra}\n`);
    }
  };

  return {
    info: (event, data) => write('info', event, data),
    warn: (event, data) => write('warn', event, data),
    error: (event, data) => write('error', event, data),
    file,
    close: () => {},
  };
}
