// 14 pw-web AC-1 / AC-11 / R2 / R4 / R5 (spec T5, §4.2a; plan S8): the real web export as built by the job's
// `pnpm build:web-app` step (.vercel/output/static; override WP_WEB_APP_OUTPUT_DIR). Reads files and the served
// index.html; writes nothing. Runs once, in web-app-chromium (the config ignores it elsewhere).
// No sb_secret_ scan here (R6): the build step's checkExport refuses a key-shaped token before any output exists.
// Stand-in before the job exists (T11): scripts/tests/web-app-build.test.ts (checkExport: e2e-scan, getUserMedia in any
// .js, one <noscript> with the ux text, no inline <script>) pins the same strings on fixture outputs.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { test, expect } from './test-utils/guard';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const STATIC = process.env.WP_WEB_APP_OUTPUT_DIR ?? path.join(REPO_ROOT, '.vercel', 'output', 'static');
const JS_DIR = path.join(STATIC, '_expo', 'static', 'js', 'web');
const BUDGET_GZ = 921_600; // R5: 900 KB = 921,600 B gzip (zlib default level), entry + common
const NOSCRIPT_TEXT = 'Turn on JavaScript to use Wellness Pass.'; // ux §3
const WATCHDOG_TAG = '<script src="/wp-watchdog.js"></script>';

function requireOutput(): void {
  if (!fs.existsSync(path.join(STATIC, 'index.html'))) {
    throw new Error(`build-output: no web export at ${path.relative(REPO_ROOT, STATIC)} (run \`pnpm build:web-app\` first, or set WP_WEB_APP_OUTPUT_DIR)`);
  }
}
function indexHtml(): string {
  return fs.readFileSync(path.join(STATIC, 'index.html'), 'utf8');
}
/** The `<script src>` bundle tags of index.html (entry + common), as paths under the static root. */
function initialBundles(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"[^>]*>/gi)]
    .map((m) => m[1] ?? '')
    .filter((src) => src.startsWith('/_expo/static/js/web/'));
}
function read(src: string): Buffer {
  return fs.readFileSync(path.join(STATIC, src.replace(/^\//, '')));
}
function allWebJs(): string[] {
  return fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js'));
}

test.describe('web app build output', () => {
  test.beforeAll(() => requireOutput());

  test('the served index.html is the built one', async ({ request }) => {
    const served = await (await request.get('/')).text();
    expect(served).toBe(indexHtml());
  });

  test('initial JS (entry + common) is at most 921,600 B gzip; the size is printed (R5)', () => {
    const testInfo = test.info();
    const bundles = initialBundles(indexHtml());
    expect(bundles.length, 'index.html loads the entry and common bundles').toBeGreaterThanOrEqual(2);
    expect(bundles.some((b) => /entry/.test(b)), 'one bundle is the entry').toBe(true);
    let total = 0;
    for (const b of bundles) total += zlib.gzipSync(read(b)).length;
    console.log(`web-app initial JS gz: ${total} B`);
    testInfo.annotations.push({ type: 'web-app initial JS gz', description: `${total} B` });
    expect(total).toBeLessThanOrEqual(BUDGET_GZ);
  });

  test('no scan hook: no e2e-scan in any emitted file or name; the router holds ./index.tsx (non-vacuity)', () => {
    const initial = initialBundles(indexHtml()).map((b) => read(b).toString('utf8')).join('\n');
    expect(initial, 'the route context key ./index.tsx is in the initial JS').toContain('./index.tsx');
    const files = allWebJs();
    for (const f of files) {
      expect(f, 'no e2e-scan chunk name').not.toContain('e2e-scan');
      expect(fs.readFileSync(path.join(JS_DIR, f), 'utf8').includes('e2e-scan'), `${f}: no e2e-scan text`).toBe(false);
    }
  });

  test('no camera: getUserMedia in no emitted _expo/static/js/web/*.js file, at least 2 files scanned (R2)', () => {
    const files = allWebJs();
    expect(files.length, 'non-vacuity: entry, common and lazy route chunks are scanned').toBeGreaterThanOrEqual(2);
    const hits = files.filter((f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8').includes('getUserMedia'));
    expect(hits, 'files containing getUserMedia').toEqual([]);
  });

  test('index.html: exactly one <noscript> with the ux text, first in <body>; watchdog first in <head> (R4, §4.2a)', () => {
    const html = indexHtml();
    expect((html.match(/<noscript[\s>]/gi) ?? []).length, '<noscript> count').toBe(1);
    expect(html).toMatch(new RegExp(`<body[^>]*>\\s*<noscript>\\s*${NOSCRIPT_TEXT.replace(/\./g, '\\.')}\\s*</noscript>`));
    expect(html).toMatch(new RegExp(`<head[^>]*>\\s*${WATCHDOG_TAG.replace(/[/.]/g, '\\$&')}`));
  });

  test('index.html: no inline script (every <script> has src)', () => {
    const tags = [...indexHtml().matchAll(/<script\b([^>]*)>/gi)];
    expect(tags.length, 'non-vacuity: index.html has script tags').toBeGreaterThanOrEqual(2);
    for (const m of tags) expect(m[1], `<script${m[1]}>`).toMatch(/\ssrc\s*=/i);
  });
});
