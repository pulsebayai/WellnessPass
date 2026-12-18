// 04 step A13 (AC-18, UX-AC-25; spec UX §10, Test strategy §1 rows 18 + 25; plan batch W1): scripts/center-qr.ts.
// `node scripts/center-qr.ts --slug <slug> --name <center name> --out <dir>` writes exactly <slug>[-DRAFT].png (1024 px,
// ECC M, 4-module quiet zone) and <slug>[-DRAFT].html (one A5 poster with that PNG as a data URL), encoding exactly
// centerQrUrl(slug) = `${QR_BASE_URL}/c/<slug>`. While QR_BASE_URL_FINAL is false both names end in -DRAFT and the
// poster says "DRAFT – do not print". Invalid slug → exit 2, nothing written. No network, no keys.
// Owner 18 Dec (maint prod-qr-domain, D-47 final): QR_BASE_URL = https://wellness-pass-india.vercel.app and
// QR_BASE_URL_FINAL = true, so the expected outputs are <slug>.png/.html with no DRAFT line.
// Every run uses a fresh temp --out dir and the no-network.mjs preload (records every fetch / socket connect in a
// marker file). H-6: refusal cases assert the exact exit code and that the script exists, so a missing script never
// satisfies them; "no network" is asserted on the valid run that wrote both files.
// QR decoding needs the root devDependencies `jsqr` + `pngjs` (exact versions, added by the builder; required, no
// fallback). Expected value: QR_BASE_URL / QR_BASE_URL_FINAL are read from packages/domain/src/qr.ts source text (that
// module cannot be imported by plain node: its './slug' import has no extension), so the test follows the domain.
// Red at the test commit: `Cannot find module …/scripts/center-qr.ts` (every case) and `jsqr`/`pngjs` not installed.
// Test data: fixture center "E2E Center" / e2e-center only (public slug); no phone, member name or key anywhere.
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
const qrSource = fs.readFileSync(path.join(root, 'packages', 'domain', 'src', 'qr.ts'), 'utf8');

const SLUG = 'e2e-center';
const NAME = 'E2E Center';

function domainConst(name: string): string {
  const m = new RegExp(`export const ${name}\\s*=\\s*([^;]+);`).exec(qrSource);
  assert.ok(m, `packages/domain/src/qr.ts has no "export const ${name} = …;"`);
  return m[1].trim();
}
const QR_BASE_URL = JSON.parse(domainConst('QR_BASE_URL').replace(/^'(.*)'$/, '"$1"')) as string;
const QR_BASE_URL_FINAL = domainConst('QR_BASE_URL_FINAL') === 'true';
// Owner decision 18 Dec (maint prod-qr-domain, D-47 final): the QR encodes the prod domain and posters are final.
const EXPECTED_QR_BASE_URL = 'https://wellness-pass-india.vercel.app';
/** Mirror of `centerQrUrl(slug)` in packages/domain/src/qr.ts (the expected payload). */
const centerQrUrl = (slug: string) => `${EXPECTED_QR_BASE_URL}/c/${slug}`;
const SUFFIX = '';
const DRAFT_LINE = 'DRAFT – do not print';

type Run = { status: number | null; stdout: string; stderr: string; network: string; out: string; files: string[] };

function run(args: string[]): Run {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-center-qr-out-'));
  const markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-center-qr-net-'));
  const marker = path.join(markerDir, 'network.log');
  try {
    const r = spawnSync('node', ['--import', noNetwork, script, ...args, '--out', out], {
      encoding: 'utf8',
      timeout: 30_000,
      cwd: root,
      // No keys of any kind: the script needs none (AC-18).
      env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), NO_NETWORK_MARKER: marker },
    });
    assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.message}`);
    const network = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, network, out, files: fs.readdirSync(out).sort() };
  } finally {
    fs.rmSync(markerDir, { recursive: true, force: true });
  }
}

function assertScriptRan(r: Run, label: string) {
  assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/, `${label}: script or a module missing:\n${r.stderr}`);
}

let valid: Run;
let png: Buffer;
let html: string;

before(() => {
  valid = run(['--slug', SLUG, '--name', NAME]);
  const pngPath = path.join(valid.out, `${SLUG}${SUFFIX}.png`);
  const htmlPath = path.join(valid.out, `${SLUG}${SUFFIX}.html`);
  png = fs.existsSync(pngPath) ? fs.readFileSync(pngPath) : Buffer.alloc(0);
  html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';
});

function assertValidRun() {
  assertScriptRan(valid, 'valid run');
  assert.equal(valid.status, 0, `valid run exit code (stderr: ${valid.stderr})`);
}

// ---------- decoders (root devDependencies jsqr + pngjs; builder adds them, exact versions) ----------

type Decoded = { data: string; version: number };
type JsQr = (data: Uint8ClampedArray, width: number, height: number) => Decoded | null;
type PngImage = { width: number; height: number; data: Buffer };
type PngLib = { sync: { read(buf: Buffer): PngImage } };

async function loadJsQr(): Promise<JsQr> {
  const m = (await import('jsqr')) as unknown as { default: JsQr | { default: JsQr } };
  return typeof m.default === 'function' ? m.default : m.default.default;
}
async function loadPng(): Promise<PngLib> {
  const m = (await import('pngjs')) as unknown as { PNG?: PngLib; default?: { PNG: PngLib } };
  const lib = m.PNG ?? m.default?.PNG;
  assert.ok(lib, 'pngjs exports no PNG');
  return lib;
}

async function decode(buf: Buffer): Promise<{ img: PngImage; qr: Decoded | null }> {
  const PNG = await loadPng();
  const jsQR = await loadJsQr();
  const img = PNG.sync.read(buf);
  const qr = jsQR(new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length), img.width, img.height);
  return { img, qr };
}

/** true = dark pixel (luminance below mid-grey). */
function dark(img: PngImage, x: number, y: number): boolean {
  const i = (y * img.width + x) * 4;
  const lum = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
  return lum < 128;
}

/** Base64 payload of every `data:image/png;base64,` URL in the HTML. */
function dataUrls(text: string): string[] {
  return [...text.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)].map((m) => m[1]);
}

/** Visible text of the poster: no tags, no data URLs, entities for dash/apostrophe resolved, whitespace collapsed. */
function visibleText(text: string): string {
  return text
    .replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&ndash;|&#8211;|&#x2013;/gi, '–')
    .replace(/&rsquo;|&#8217;|&#x2019;/gi, '’')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- cases (names as in plan step A13) ----------

test('writes exactly <slug>.png + .html (final, no -DRAFT), no svg', () => {
  assertValidRun();
  assert.equal(QR_BASE_URL_FINAL, true, 'QR_BASE_URL_FINAL is true (owner 18 Dec, D-47 final): outputs are final');
  assert.equal(QR_BASE_URL, EXPECTED_QR_BASE_URL, 'QR_BASE_URL is the prod domain (owner 18 Dec)');
  assert.deepEqual(valid.files, [`${SLUG}.html`, `${SLUG}.png`], 'exactly two files, final names (no -DRAFT)');
  assert.ok(!valid.files.some((f) => /\.(svg|pdf)$/i.test(f)), 'no SVG or PDF output (R-4)');
  assert.ok(png.length > 0 && html.length > 0, 'both files are non-empty');
});

test('PNG 1024 px decodes to centerQrUrl(slug)', async () => {
  assertValidRun();
  const { img, qr } = await decode(png);
  assert.equal(img.width, 1024, 'PNG width');
  assert.equal(img.height, 1024, 'PNG height');
  assert.ok(qr, 'PNG holds a decodable QR code');
  assert.equal(qr.data, centerQrUrl(SLUG), 'QR payload = centerQrUrl(slug), exactly');

  // Geometry: N = 17 + 4·version modules, 4-module quiet zone, so one module = 1024 / (N + 8) px.
  const modules = 17 + 4 * qr.version;
  const scale = 1024 / (modules + 8);
  const margin = Math.floor(4 * scale);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const inQuiet = x < margin || y < margin || x >= img.width - margin || y >= img.height - margin;
      if (inQuiet && dark(img, x, y)) assert.fail(`quiet zone (4 modules) not white at ${x},${y}`);
    }
  }
  const at = (col: number, row: number) => dark(img, Math.floor((col + 4 + 0.5) * scale), Math.floor((row + 4 + 0.5) * scale));
  assert.equal(at(0, 0), true, 'finder pattern starts right after a 4-module quiet zone');

  // Error correction level M: format information next to the top-left finder (ISO 18004 §7.9; read order as jsQR).
  let bits = 0;
  for (let x = 0; x <= 8; x++) if (x !== 6) bits = (bits << 1) | (at(x, 8) ? 1 : 0);
  for (let y = 7; y >= 0; y--) if (y !== 6) bits = (bits << 1) | (at(8, y) ? 1 : 0);
  const ecc = ((bits ^ 0x5412) >> 13) & 0b11; // L=01, M=00, Q=11, H=10
  assert.equal(ecc, 0b00, `error correction level M (format bits ${bits.toString(2).padStart(15, '0')})`);
});

test('HTML data-URL bytes = PNG bytes', async () => {
  assertValidRun();
  const urls = dataUrls(html);
  assert.equal(urls.length, 1, 'exactly one embedded data:image/png;base64 image (the QR)');
  const embedded = Buffer.from(urls[0], 'base64');
  assert.ok(embedded.equals(png), 'embedded PNG bytes equal the written PNG');
  const { qr } = await decode(embedded);
  assert.equal(qr?.data, centerQrUrl(SLUG), 'embedded QR decodes to centerQrUrl(slug)');
});

test('HTML text: center name, 3-step instruction, "Center code: e2e-center", no DRAFT line', () => {
  assertValidRun();
  const text = visibleText(html);
  assert.ok(text.includes(NAME), `center name "${NAME}" in the poster text`);
  const steps = ['Open the Wellness Pass app.', 'Tap Check in.', 'Scan this code.'];
  let from = 0;
  for (const [i, s] of steps.entries()) {
    const at = text.indexOf(s, from);
    assert.ok(at >= 0, `instruction step ${i + 1} "${s}" in order (text: ${text})`);
    from = at + s.length;
  }
  assert.ok(text.includes('Tea is free. Each shake uses 1 credit.'), 'credit line (UX §10)');
  assert.ok(text.includes(`Center code: ${SLUG}`), '"Center code: e2e-center" footer');
  assert.ok(!text.includes(DRAFT_LINE), `no "${DRAFT_LINE}" once QR_BASE_URL_FINAL is true (owner 18 Dec)`);
  assert.doesNotMatch(html, /DRAFT/, 'no DRAFT anywhere in the final poster');
  assert.match(html, /size\s*:\s*A5(\s+portrait)?/i, 'printable A5 page (@page size: A5)');
});

test('no 90000, member name, balance or date', () => {
  assertValidRun();
  const months = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec';
  const text = visibleText(html);
  const markup = html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, '');
  for (const [label, s] of [['poster text', text], ['poster markup', markup]] as const) {
    assert.doesNotMatch(s, /90000|\+91/, `${label}: phone-like digits`);
    assert.doesNotMatch(s, /E2E (Tmp )?Member|E2E Admin|E2E Staff/, `${label}: member or staff name`);
    assert.doesNotMatch(s, /balance|credits left|shakes left/i, `${label}: balance`);
  }
  // Dates on the visible text only (CSS numbers in the markup are not dates).
  const DATE = new RegExp(`\\b20\\d{2}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}[ /.-](\\d{1,2}|(?:${months})[a-z]*)([ /.-]\\d{2,4})?\\b`, 'i');
  assert.doesNotMatch(text, DATE, 'poster text: date');
  assert.doesNotMatch(markup, /\b20\d{2}-\d{2}-\d{2}/, 'poster markup: ISO date');
  // PNG: no time chunk, and no text chunk carrying a date, phone or name.
  let off = 8;
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('latin1', off + 4, off + 8);
    if (type === 'tIME') assert.fail('PNG has a tIME (date) chunk');
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      const body = png.toString('latin1', off + 8, off + 8 + len);
      assert.doesNotMatch(body, /90000|\+91|E2E|\b20\d{2}\b/, `PNG ${type} chunk holds a phone, name or date`);
    }
    off += 12 + len;
  }
  assert.ok(png.length > 8, 'PNG written');
});

test('invalid slug → exit 2, 0 files', () => {
  for (const slug of ['BAD_slug', 'E2E-Center', '../x', 'a', '-e2e', 'e2e-', 'e2e--center', 'console', 'a'.repeat(41)]) {
    const r = run(['--slug', slug, '--name', NAME]);
    try {
      assertScriptRan(r, `slug "${slug}"`);
      assert.equal(r.status, 2, `slug "${slug}": exit code (stderr: ${r.stderr})`);
      assert.deepEqual(r.files, [], `slug "${slug}": nothing written`);
      assert.equal(r.network, '', `slug "${slug}": made a network call`);
    } finally {
      fs.rmSync(r.out, { recursive: true, force: true });
    }
  }
});

test('no network', () => {
  assertValidRun();
  assert.equal(valid.files.length, 2, 'the valid run wrote both files (so the script really ran)');
  assert.equal(valid.network, '', `valid run made a network call:\n${valid.network}`);
});
