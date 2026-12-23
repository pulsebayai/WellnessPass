// 14 web-app S7 (spec AC-7, §4.2, §4.3, §4.4, T5; plan S7; C-3). Tester-owned contract of
// `scripts/web-app-serve.ts` (`node scripts/web-app-serve.ts [--dir <Build Output dir>] [--port <n>]`, host fixed
// 127.0.0.1, defaults `.vercel/output` and 8081): it reads `<dir>/config.json` and serves `<dir>/static` applying the
// routes in order (headers of matching `continue` routes accumulate, later ones win; `handle: filesystem`; `/_expo`
// 404; SPA fallback to index.html), exactly as Vercel would for the same config.
// The server runs on __fixtures__/web-app-output/build (its config.json = routesFor(local), pinned by
// web-app-build.test.ts) on a free port. Checks: `/`, `/index.html`, `/checkin/e2e-center` and any unknown path → 200
// index.html + `no-cache`; `/_expo/static/...` present → immutable, JS content type; missing `/_expo/...` → 404, not
// the app; `/wp-watchdog.js` → `no-cache`; `/favicon.ico` → `public, max-age=3600`; every response (404 included)
// carries every §4.4 header exactly (local: no HSTS); the headers come from config.json (an edited copy changes them);
// no path escapes `static/`; 127.0.0.1 only.
// Red at the test commit: the script does not exist (the server never starts: ERR_MODULE_NOT_FOUND).
// Test data: fixture files only; no key, phone, name or PIN.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { LOCAL_URL, expectedSecurityHeaders } from './__fixtures__/web-app-output/contract.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const SERVE = path.join(root, 'scripts', 'web-app-serve.ts');
const FIX_BUILD = path.join(here, '__fixtures__', 'web-app-output', 'build');
const FIX_STATIC = path.join(FIX_BUILD, 'static');
const ENTRY = '/_expo/static/js/web/entry-6a7b8c9d0e1f.js';
const SECURITY = expectedSecurityHeaders(LOCAL_URL);
const INDEX = fs.readFileSync(path.join(FIX_STATIC, 'index.html'));

type Res = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const port = typeof a === 'object' && a ? a.port : 0;
      s.close(() => resolve(port));
    });
  });
}

type Server = { port: number; child: ChildProcess; stop: () => Promise<void> };

async function startServer(dir: string): Promise<Server> {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVE, '--dir', dir, '--port', String(port)], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir() },
  });
  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
  child.stdout?.on('data', () => undefined);
  let exited: number | null | undefined;
  child.on('exit', (code) => { exited = code; });
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (exited !== undefined) throw new Error(`serve exited (${exited}) before listening: ${stderr.slice(0, 600)}`);
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.connect({ host: '127.0.0.1', port }, () => { sock.destroy(); resolve(true); });
      sock.on('error', () => resolve(false));
    });
    if (ok) break;
    if (Date.now() > deadline) { child.kill('SIGKILL'); throw new Error(`serve did not listen on 127.0.0.1:${port} within 15 s: ${stderr.slice(0, 600)}`); }
    await new Promise((r) => setTimeout(r, 100));
  }
  const stop = () => new Promise<void>((resolve) => {
    if (exited !== undefined) { resolve(); return; }
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
    setTimeout(() => { child.kill('SIGKILL'); }, 3_000).unref();
  });
  return { port, child, stop };
}

/** GET with the raw path as given (no client-side normalisation). */
function get(port: number, rawPath: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET', agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`GET ${rawPath} timed out`)));
    req.end();
  });
}

function assertSecurityHeaders(r: Res, label: string, expected: Record<string, string> = SECURITY) {
  for (const [k, v] of Object.entries(expected)) {
    assert.equal(r.headers[k.toLowerCase()], v, `${label}: ${k}`);
  }
  assert.equal(r.headers['strict-transport-security'], undefined, `${label}: no HSTS for a local (http) Supabase URL`);
}

const isAppHtml = (b: Buffer) => b.includes('<div id="root">');

describe('serve on the fixture Build Output (AC-7, §4.3, §4.4)', () => {
  let server: Server;
  before(async () => {
    assert.ok(fs.existsSync(SERVE), 'scripts/web-app-serve.ts missing');
    server = await startServer(FIX_BUILD);
  });
  after(async () => {
    if (server) await server.stop();
  });

  for (const p of ['/', '/index.html', '/checkin/e2e-center', '/visit?notice=x&placed=12', '/nope/deeper', '/_sitemap', '/scan']) {
    test(`${p} → 200 index.html, no-cache, every §4.4 header`, async () => {
      const r = await get(server.port, p);
      assert.equal(r.status, 200, `${p} status`);
      assert.ok(r.body.equals(INDEX), `${p}: body is not the fixture index.html`);
      assert.match(String(r.headers['content-type']), /^text\/html/, `${p}: content-type`);
      assert.equal(r.headers['cache-control'], 'no-cache', `${p}: cache-control`);
      assertSecurityHeaders(r, p);
    });
  }

  test('a present /_expo/static file → 200, immutable, JavaScript content type, every §4.4 header', async () => {
    const r = await get(server.port, ENTRY);
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(fs.readFileSync(path.join(FIX_STATIC, ENTRY))), 'body is not the file');
    assert.equal(r.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.match(String(r.headers['content-type']), /javascript/, 'nosniff needs a JavaScript MIME type');
    assertSecurityHeaders(r, ENTRY);
  });

  for (const p of ['/_expo/static/js/web/missing.js', '/_expo/static/js/web/does-not-exist.js', '/_expo/other/thing']) {
    test(`${p} → 404, never the app's index.html, every §4.4 header`, async () => {
      const r = await get(server.port, p);
      assert.equal(r.status, 404, `${p} status`);
      assert.ok(!isAppHtml(r.body), `${p}: a missing hashed file must never become the app HTML`);
      assertSecurityHeaders(r, p);
    });
  }

  test('/wp-watchdog.js → 200, no-cache, JavaScript content type (C-2: not hashed)', async () => {
    const r = await get(server.port, '/wp-watchdog.js');
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(fs.readFileSync(path.join(FIX_STATIC, 'wp-watchdog.js'))));
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.match(String(r.headers['content-type']), /javascript/);
    assertSecurityHeaders(r, '/wp-watchdog.js');
  });

  test('/favicon.ico → 200, public, max-age=3600', async () => {
    const r = await get(server.port, '/favicon.ico');
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(fs.readFileSync(path.join(FIX_STATIC, 'favicon.ico'))));
    assert.equal(r.headers['cache-control'], 'public, max-age=3600');
    assertSecurityHeaders(r, '/favicon.ico');
  });

  for (const p of ['/../config.json', '/%2e%2e/config.json', '/..%2fconfig.json', '/_expo/../../config.json', '/static/../config.json', '/config.json']) {
    test(`no path escapes static/: ${p}`, async () => {
      const r = await get(server.port, p);
      assert.ok(!r.body.includes('"routes"'), `${p} served config.json`);
      assert.notEqual(r.status, 500, `${p}: server error`);
    });
  }
});

describe('serve applies config.json, not built-in values', () => {
  test('an edited copy of config.json changes the served headers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-web-app-serve-'));
    let server: Server | undefined;
    try {
      fs.cpSync(FIX_BUILD, dir, { recursive: true });
      const cfgPath = path.join(dir, 'config.json');
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { routes: Array<{ src?: string; headers?: Record<string, string> }> };
      const sec = cfg.routes[1];
      assert.equal(sec.src, '^/(.*)$', 'fixture route 2 = security headers');
      sec.headers = { ...sec.headers, 'Referrer-Policy': 'same-origin', 'X-Fixture-Header': 'from-config' };
      const fav = cfg.routes.find((r) => r.src === '^/favicon\\.ico$');
      assert.ok(fav?.headers, 'fixture has the favicon route');
      fav.headers = { 'Cache-Control': 'public, max-age=60' };
      fs.writeFileSync(cfgPath, JSON.stringify(cfg));
      server = await startServer(dir);
      const r = await get(server.port, '/');
      assert.equal(r.headers['referrer-policy'], 'same-origin');
      assert.equal(r.headers['x-fixture-header'], 'from-config');
      assert.equal(r.headers['cache-control'], 'no-cache');
      const f = await get(server.port, '/favicon.ico');
      assert.equal(f.headers['cache-control'], 'public, max-age=60');
    } finally {
      if (server) await server.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('serve source (C-3: one host)', () => {
  test('binds 127.0.0.1 only; defaults --dir .vercel/output and --port 8081; no other host', () => {
    assert.ok(fs.existsSync(SERVE), 'scripts/web-app-serve.ts missing');
    const src = fs.readFileSync(SERVE, 'utf8');
    assert.match(src, /['"]127\.0\.0\.1['"]/, 'host literal 127.0.0.1');
    assert.match(src, /\b8081\b/, 'default port 8081');
    assert.match(src, /['"]\.vercel\/output['"]|\.vercel['"]\s*,\s*['"]output['"]/, 'default dir .vercel/output');
    for (const bad of [/0\.0\.0\.0/, /['"]::['"]/, /['"]localhost['"]/, /--host\b/]) assert.doesNotMatch(src, bad);
    assert.doesNotMatch(src, /\bWP_WEB\b/, 'WP_WEB belongs only in app.config.ts and web-app-build.ts (R-6)');
  });
});
