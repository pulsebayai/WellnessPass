// 13 P1 (spec API §2, FR-1, FR-7; Test strategy T2: AC-4 on the script output, AC-13, FR-1): scripts/center-qr.ts
// after the refactor onto the shared builder packages/domain/src/qrPoster.ts.
// (1) The script's poster carries the new credit line "Tea + Shake Combo - 1 Credit" (ASCII hyphen-minus) and no
//     "free" / "Each shake uses 1 credit" (AC-4).
// (2) The script holds no copy of the template, the QR options or the escaping (FR-1): no `<!doctype`, no
//     `escapeHtml`, no `errorCorrectionLevel` literal, no credit-line text; it loads qrPoster.ts through its existing
//     registerHooks + dynamic import path and uses CENTER_QR_PNG_OPTIONS and centerPosterHtml.
// The other script contracts (files, exit codes, decode, no network) stay pinned by center-qr.test.ts (AC-13).
// Red at the test commit: the script still writes "Tea is free. Each shake uses 1 credit." and still holds its own
// template, escapeHtml and options literal.
// Test data: fixture center "E2E Center" / e2e-center only; no phone, member name or key anywhere.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const script = path.join(root, 'scripts', 'center-qr.ts');
const noNetwork = path.join(here, '__fixtures__', 'no-network.mjs');

const SLUG = 'e2e-center';
const NAME = 'E2E Center';
const CREDIT_LINE = 'Tea + Shake Combo - 1 Credit';

let status: number | null = null;
let stderr = '';
let html = '';
let source = '';

before(() => {
  source = fs.readFileSync(script, 'utf8');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-center-qr-poster-out-'));
  const markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-center-qr-poster-net-'));
  try {
    const r = spawnSync('node', ['--import', noNetwork, script, '--slug', SLUG, '--name', NAME, '--out', out], {
      encoding: 'utf8',
      timeout: 30_000,
      cwd: root,
      env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), NO_NETWORK_MARKER: path.join(markerDir, 'network.log') },
    });
    assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.message}`);
    status = r.status;
    stderr = r.stderr;
    const htmlPath = path.join(out, `${SLUG}.html`);
    html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(markerDir, { recursive: true, force: true });
  }
});

/** Visible text of the poster: no tags, no style, no data URL, whitespace collapsed. */
function visibleText(text: string): string {
  return text
    .replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Script source without comments (the header comment may name the credit line and the builder). */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

test('script poster: credit line "Tea + Shake Combo - 1 Credit" (AC-4, FR-7)', () => {
  assert.doesNotMatch(stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/, `script or a module missing:\n${stderr}`);
  assert.equal(status, 0, `exit code (stderr: ${stderr})`);
  assert.ok(html.length > 0, 'poster HTML written');
  const text = visibleText(html);
  assert.ok(text.includes(CREDIT_LINE), `credit line "${CREDIT_LINE}" in the poster text (text: ${text})`);
  assert.match(html, /<p class="credits">Tea \+ Shake Combo - 1 Credit<\/p>/, 'credit line in its .credits paragraph');
  const i = html.indexOf(CREDIT_LINE);
  assert.equal(html.charCodeAt(i + 'Tea + Shake Combo '.length), 0x2d, 'hyphen-minus U+002D, not a dash');
});

test('script poster: no "free", no "Each shake uses 1 credit" (AC-4)', () => {
  assert.equal(status, 0, `exit code (stderr: ${stderr})`);
  assert.ok(html.length > 0, 'poster HTML written');
  assert.doesNotMatch(visibleText(html), /free/i, 'no "free" in the poster text');
  assert.doesNotMatch(html, /free/i, 'no "free" anywhere in the poster');
  assert.ok(!html.includes('Each shake uses 1 credit'), 'old credit line gone');
});

test('script holds no template, options or escaping copy (FR-1)', () => {
  const c = code(source);
  assert.doesNotMatch(c, /<!doctype/i, 'no HTML template in the script');
  assert.doesNotMatch(c, /<html|<body|@page/i, 'no poster markup in the script');
  assert.doesNotMatch(c, /\bescapeHtml\b/, 'no local escapeHtml');
  assert.doesNotMatch(c, /&amp;|&lt;|&#39;/, 'no escaping table in the script');
  assert.doesNotMatch(c, /errorCorrectionLevel/, 'no QR options literal in the script');
  assert.doesNotMatch(c, /width\s*:\s*1024/, 'no QR width literal in the script');
  assert.doesNotMatch(c, /Tea is free|Each shake uses|Tea \+ Shake Combo/, 'no credit-line text in the script');
});

test('script uses the shared builder qrPoster.ts (FR-1, spec API §2)', () => {
  const c = code(source);
  assert.match(c, /import\(\s*['"]\.\.\/packages\/domain\/src\/qrPoster\.ts['"]\s*\)/, 'dynamic import of packages/domain/src/qrPoster.ts');
  assert.match(c, /\bCENTER_QR_PNG_OPTIONS\b/, 'QR options from the builder');
  assert.match(c, /\bcenterPosterHtml\s*\(/, 'poster HTML from the builder');
  assert.match(c, /\bregisterHooks\s*\(/, 'existing registerHooks path kept');
});
