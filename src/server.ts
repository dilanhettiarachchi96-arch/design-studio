/**
 * Local static server for rendering and preview.
 *
 * Why a server at all: templates fetch their brand kit and data as JSON, and
 * @font-face over file:// is unreliable in Chromium. Serving over 127.0.0.1
 * gives fonts, JSON and SVG logos normal same-origin behaviour, which is also
 * exactly how the optional `studio ui` previews them — the renderer and the
 * human see identical pixels.
 *
 * Safety: binds to 127.0.0.1 only, GET/HEAD only, every resolved path is
 * confined to its allowed root, dotfiles are refused, and there is no directory
 * listing. Design data from anywhere on disk is served through short-lived
 * in-memory tokens instead of file paths, so the CLI never exposes the file
 * system by URL.
 */
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT, loadConfig, newToken, StudioError, humanBytes } from './util.ts';
import { safeJoin, assertBrandId, assertTemplateId, ADS2_TEMPLATE_RE, templateDir } from './brand.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

export interface RenderServer {
  url: string;
  port: number;
  /** Make a JSON document reachable for one render at /_data/<token>. */
  registerData(value: unknown): string;
  /** Make a file on disk (anywhere) reachable for one render at /_data/<token>. */
  registerFile(file: string): string;
  close(): Promise<void>;
}

const TOKEN_RE = /^[a-f0-9]{8,64}$/;

export async function startServer(opts: { quiet?: boolean } = {}): Promise<RenderServer> {
  const config = loadConfig();
  const data = new Map<string, { kind: 'json'; body: string } | { kind: 'file'; file: string }>();
  const server: Server = createServer((req, res) => { void handle(req, res); });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Port 0 = ask the OS for a free port (never collide with another agent).
    server.listen(config.render.serverPort || 0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new StudioError('could not start the render server');
  const port = addr.port;
  const url = `http://127.0.0.1:${port}`;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'method not allowed');
      const host = req.headers.host || '';
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return send(res, 403, 'text/plain', 'forbidden host');

      const parsed = new URL(req.url || '/', url);
      const pathname = decodeURIComponent(parsed.pathname);

      if (pathname === '/__health') return send(res, 200, 'application/json', JSON.stringify({ ok: true, root: ROOT }));

      /* --- design data, by token (never by path) ------------------------- */
      if (pathname.startsWith('/_data/')) {
        const token = pathname.slice('/_data/'.length);
        if (!TOKEN_RE.test(token)) return send(res, 400, 'text/plain', 'bad token');
        const entry = data.get(token);
        if (!entry) return send(res, 404, 'text/plain', 'unknown data token');
        if (entry.kind === 'json') return send(res, 200, 'application/json', entry.body, 'no-store');
        return streamFile(res, entry.file, 'no-store', req.method === 'HEAD');
      }

      /* --- brand kit JSON and brand assets ------------------------------ */
      if (pathname.startsWith('/_brand/')) {
        const id = pathname.slice('/_brand/'.length).replace(/\.json$/, '');
        try { assertBrandId(id); } catch { return send(res, 400, 'text/plain', 'bad brand id'); }
        const file = safeJoin(path.join(ROOT, 'brands'), path.join(id, 'brand.json'), 'brand file');
        if (!existsSync(file)) return send(res, 404, 'text/plain', `unknown brand "${id}"`);
        return streamFile(res, file, 'no-store', req.method === 'HEAD');
      }

      if (pathname.startsWith('/brands/')) {
        const parts = pathname.slice('/brands/'.length).split('/').filter(Boolean);
        if (parts.length !== 2) return send(res, 400, 'text/plain', 'expected /brands/<id>/<file>');
        try { assertBrandId(parts[0]); } catch { return send(res, 400, 'text/plain', 'bad brand id'); }
        const file = safeJoin(path.join(ROOT, 'brands'), path.join(parts[0], parts[1]), 'brand asset');
        if (!existsSync(file)) return send(res, 404, 'text/plain', 'not found');
        return streamFile(res, file, 'max-age=600', req.method === 'HEAD');
      }

      /* --- template metadata (sizes, variants, formats) ------------------ */
      if (pathname.startsWith('/_meta/')) {
        const id = pathname.slice('/_meta/'.length).replace(/\.json$/, '');
        try { assertTemplateId(id); } catch { return send(res, 400, 'text/plain', 'bad template name'); }
        const file = safeJoin(templateDir(id), 'template.json', 'template metadata');
        if (!existsSync(file)) return send(res, 404, 'text/plain', `unknown template "${id}"`);
        return streamFile(res, file, 'no-store', req.method === 'HEAD');
      }

      /* --- templates ---------------------------------------------------- */
      if (pathname.startsWith('/templates/')) {
        const parts = pathname.slice('/templates/'.length).split('/').filter(Boolean);
        if (parts.length < 2) return send(res, 400, 'text/plain', 'expected /templates/<t>/<file>');
        // Ads2 ids ("T01") live one level deeper; everything else is flat.
        const nested = ADS2_TEMPLATE_RE.test(parts[0]);
        if (!nested) {
          try { assertTemplateId(parts[0]); } catch { return send(res, 400, 'text/plain', 'bad template name'); }
        }
        const base = nested ? path.join(ROOT, 'templates', 'ads2') : path.join(ROOT, 'templates');
        const file = safeJoin(base, path.join(parts[0], ...parts.slice(1)), 'template file');
        if (!existsSync(file)) return send(res, 404, 'text/plain', 'not found');
        return streamFile(res, file, 'max-age=60', req.method === 'HEAD');
      }

      /* --- shared studio assets ---------------------------------------- */
      const roots: Array<[string, string]> = [
        ['/assets/', path.join(ROOT, 'assets')],
        ['/examples/', path.join(ROOT, 'examples')],
        ['/schemas/', path.join(ROOT, 'schemas')],
        ['/_studio/', path.join(ROOT, 'assets')],
      ];
      for (const [prefix, root] of roots) {
        if (!pathname.startsWith(prefix)) continue;
        const rel = pathname.slice(prefix.length);
        const file = safeJoin(root, rel, 'asset');
        if (!existsSync(file)) return send(res, 404, 'text/plain', 'not found');
        const cache = prefix === '/_studio/' ? 'no-store' : 'max-age=600';
        return streamFile(res, file, cache, req.method === 'HEAD');
      }

      /* --- extra font folders from config (e.g. the shared studio fonts) - */
      if (pathname.startsWith('/_shared-fonts/')) {
        const name = path.basename(pathname.slice('/_shared-fonts/'.length));
        if (!/\.(ttf|otf|woff2?)$/i.test(name)) return send(res, 400, 'text/plain', 'font files only');
        for (const dir of loadConfig().fonts.extraFontDirs) {
          const file = safeJoin(dir, name, 'shared font');
          if (existsSync(file)) return streamFile(res, file, 'max-age=600', req.method === 'HEAD');
        }
        return send(res, 404, 'text/plain', 'font not found in configured extra font dirs');
      }

      /* --- studio.js is served from assets/ ----------------------------- */
      if (pathname === '/studio.js') {
        return streamFile(res, path.join(ROOT, 'assets/studio.js'), 'no-store', req.method === 'HEAD');
      }

      return send(res, 404, 'text/plain', `no route for ${pathname}`);
    } catch (err) {
      const message = err instanceof StudioError ? `${err.message}${err.hint ? ` — ${err.hint}` : ''}` : 'internal error';
      send(res, 500, 'text/plain', message);
    }
  }

  function send(res: ServerResponse, status: number, type: string, body: string, cache = 'no-store'): void {
    res.writeHead(status, {
      'content-type': type,
      'cache-control': cache,
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
  }

  async function streamFile(res: ServerResponse, file: string, cache: string, headOnly = false): Promise<void> {
    try {
      const buf = await fs.readFile(file);
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, {
        'content-type': type,
        'content-length': String(buf.byteLength),
        'cache-control': cache,
        'x-content-type-options': 'nosniff',
      });
      res.end(headOnly ? undefined : buf);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code === 'EISDIR' ? 404 : 500;
      send(res, code, 'text/plain', code === 404 ? 'not found' : 'read error');
    }
  }

  if (!opts.quiet) {
    process.stderr.write(`studio server on ${url} (127.0.0.1 only)\n`);
  }

  return {
    url,
    port,
    registerData(value: unknown): string {
      const token = newToken();
      data.set(token, { kind: 'json', body: JSON.stringify(value) });
      return token;
    },
    registerFile(file: string): string {
      if (!existsSync(file)) {
        throw new StudioError(`cannot register missing file ${file}`, 'Check the path and try again.');
      }
      const token = newToken();
      data.set(token, { kind: 'file', file });
      return token;
    },
    async close(): Promise<void> {
      data.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** For `studio doctor`: does a plain HTTP GET of /__health come back? */
export async function serverSelfTest(): Promise<{ ok: boolean; detail: string }> {
  const server = await startServer({ quiet: true });
  try {
    const res = await fetch(`${server.url}/__health`);
    const body = (await res.json()) as { ok?: boolean };
    const size = humanBytes(Buffer.byteLength(JSON.stringify(body)));
    return { ok: res.ok && body.ok === true, detail: `HTTP ${res.status}, ${size} body` };
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  } finally {
    await server.close();
  }
}
