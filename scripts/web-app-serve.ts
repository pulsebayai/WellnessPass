// 14 web app local/CI server (spec §4.2, §4.3, §4.4, C-3; plan S7).
//   node scripts/web-app-serve.ts [--dir <Build Output dir>] [--port <n>]
// Serves <dir>/static on host 127.0.0.1 (fixed; defaults: dir .vercel/output, port 8081) and applies the routes of
// <dir>/config.json in order, as Vercel does for the same config: headers of matching `continue` routes accumulate
// (later wins), `handle: filesystem` serves an existing file, a `status` route answers with it, a `dest` route serves
// that file. Paths are decoded and confined to static/. CI and local only; reads no secret.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

type Route = { src?: string; headers?: Record<string, string>; continue?: boolean; handle?: string; status?: number; dest?: string };

const HOST = '127.0.0.1';
const DEFAULT_PORT = 8081;
const DEFAULT_DIR = '.vercel/output';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const dir = path.resolve(arg('--dir') ?? DEFAULT_DIR);
const port = Number(arg('--port') ?? DEFAULT_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('web-app-serve: --port must be 1-65535');
  process.exit(2);
}
const staticDir = path.join(dir, 'static');
const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as { routes: Route[] };
const routes = config.routes.map((r) => ({ ...r, re: r.src ? new RegExp(r.src) : null }));

/** A regular file under static/ for a decoded URL path, else null. */
function staticFile(decoded: string | null): string | null {
  if (decoded === null || decoded.includes('\0')) return null;
  const rel = decoded.endsWith('/') ? `${decoded}index.html` : decoded;
  const full = path.resolve(staticDir, `.${rel}`);
  if (!full.startsWith(staticDir + path.sep)) return null;
  try {
    return fs.statSync(full).isFile() ? full : null;
  } catch {
    return null;
  }
}

function send(req: http.IncomingMessage, res: http.ServerResponse, status: number, headers: Map<string, [string, string]>, file: string | null) {
  for (const [name, value] of headers.values()) res.setHeader(name, value);
  if (file) {
    const body = fs.readFileSync(file);
    res.setHeader('Content-Type', TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
    res.setHeader('Content-Length', body.length);
    res.writeHead(status);
    res.end(req.method === 'HEAD' ? undefined : body);
  } else {
    const body = status === 404 ? 'Not found\n' : '';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.writeHead(status);
    res.end(req.method === 'HEAD' ? undefined : body);
  }
}

const server = http.createServer((req, res) => {
  const pathname = (req.url ?? '/').split('?')[0] || '/';
  let decoded: string | null;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = null;
  }
  const headers = new Map<string, [string, string]>();
  for (const r of routes) {
    if (r.handle === 'filesystem') {
      const file = staticFile(decoded);
      if (file) return send(req, res, 200, headers, file);
      continue;
    }
    if (!r.re || !r.re.test(pathname)) continue;
    for (const [k, v] of Object.entries(r.headers ?? {})) headers.set(k.toLowerCase(), [k, v]);
    if (r.continue) continue;
    if (r.status !== undefined) return send(req, res, r.status, headers, null);
    if (r.dest !== undefined) {
      const file = staticFile(r.dest);
      return send(req, res, file ? 200 : 404, headers, file);
    }
  }
  return send(req, res, 404, headers, null);
});

server.listen(port, HOST, () => {
  console.log(`web-app-serve: http://${HOST}:${port} (${path.relative(process.cwd(), dir) || '.'})`);
});
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
});
