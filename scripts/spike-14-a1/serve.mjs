// SPIKE 14-A1 (never merged): minimal static server for the web export with the exact §4.4 CSP (local variant:
// no upgrade-insecure-requests, no HSTS). Usage: node serve.mjs <dir> <supabaseOrigin> [port]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const [dir, supa, port = '8081'] = process.argv.slice(2);
export const CSP = `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src ${supa} https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; worker-src 'none'`;
const SEC = {
  'Content-Security-Policy': CSP,
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
const TYPES = { '.js': 'application/javascript', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon', '.png': 'image/png', '.ttf': 'font/ttf', '.json': 'application/json' };

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(dir, path);
  try {
    if (!(await stat(file)).isFile()) throw new Error('dir');
  } catch {
    if (path.startsWith('/_expo/')) { res.writeHead(404, SEC); return res.end(); }
    file = join(dir, 'index.html');
  }
  const body = await readFile(file);
  res.writeHead(200, { ...SEC, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(body);
}).listen(Number(port), '127.0.0.1', () => console.log(`spike serve on http://127.0.0.1:${port}`));
