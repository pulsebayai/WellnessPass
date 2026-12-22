// 13 P2 — T7 Playwright helpers for the check-in poster (spec Test strategy §1 T7; plan P2, extended in P4).
// New file, tester-owned; changes no existing helper. Used by poster.spec.ts (and from P4 poster-a11y.spec.ts).
// - Copy typed from ux.md §4 and spec API §3 (refusals), never imported from the source.
// - Decoders: jsqr + pngjs (root devDependencies, exact versions; loaded through non-literal specifiers because they
//   ship no types), geometry/ECC check copied from scripts/tests/center-qr.test.ts l.162–180, PNG chunk scan
//   (l.226–237).
// - runScript(slug, name): spawns `node scripts/center-qr.ts --slug --name --out <tmp>` from the repo root with no keys
//   and no network need (the script takes none); returns the PNG bytes and HTML text it wrote.
// - stripDataUrl / dataUrls / visibleText: compare poster HTML with the data-URL payload replaced (hosted runs, R-1).
// Test data: fixture center "E2E Center" / e2e-center (public slug) and throwaway e2e-tmp-* centers; no phone,
// member name or key is printed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PNG_PATH = '/console/poster/png';
export const PRINT_PATH = '/console/poster/print';
export const POSTER_PAGE = '/console/poster';
export const pngUrl = (id: string) => `${PNG_PATH}?center=${id}`;
export const printUrl = (id: string) => `${PRINT_PATH}?center=${id}`;

/** Literal (AC-1): never computed from the source. */
export const QR_BASE = 'https://wellness-pass-india.vercel.app';
export const centerLink = (slug: string) => `${QR_BASE}/c/${slug}`;

/** Strict print-path CSP (spec NFR Security, API §4); asserted from P3. */
export const STRICT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// ---------------------------------------------------------------------------------------------------------------
// Copy (ux.md §4, spec API §3)
// ---------------------------------------------------------------------------------------------------------------
export const PCOPY = {
  creditLine: 'Tea + Shake Combo - 1 Credit',
  oldCreditLine: 'Each shake uses 1 credit',
  brand: 'WELLNESS PASS',
  steps: ['1. Open the Wellness Pass app.', '2. Tap Check in.', '3. Scan this code.'],
  centerCode: (slug: string) => `Center code: ${slug}`,
  posterTitle: (name: string) => `${name} – Wellness Pass check-in`,
  alt: (name: string) => `Check-in code for ${name}`,
  refusalTitle: 'Poster not available · Wellness Pass',
  refusalLink: 'Open the console',
  refusal: {
    403: { h1: "This poster isn't available.", line: 'Go back to the console, reload the Check-in poster page and try again.' },
    400: { h1: "This poster link isn't valid.", line: 'Go back to the console and open the poster from the Check-in poster page.' },
    401: { h1: "This account can't open posters.", line: 'Sign in with a center admin account.' },
    503: { h1: "We couldn't make the poster.", line: 'Try again in a minute.' },
  },
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Decoders
// ---------------------------------------------------------------------------------------------------------------
export type Decoded = { data: string; version: number };
type JsQr = (data: Uint8ClampedArray, width: number, height: number) => Decoded | null;
export type PngImage = { width: number; height: number; data: Buffer };
type PngLib = { sync: { read(buf: Buffer): PngImage } };

const JSQR: string = 'jsqr';
const PNGJS: string = 'pngjs';

async function loadJsQr(): Promise<JsQr> {
  const m = (await import(JSQR)) as { default: JsQr | { default: JsQr } };
  return typeof m.default === 'function' ? m.default : m.default.default;
}
async function loadPng(): Promise<PngLib> {
  const m = (await import(PNGJS)) as { PNG?: PngLib; default?: { PNG: PngLib } };
  const lib = m.PNG ?? m.default?.PNG;
  if (!lib) throw new Error('poster helper: pngjs exports no PNG');
  return lib;
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const isPng = (buf: Buffer) => buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE);

export async function decodePng(buf: Buffer): Promise<{ img: PngImage; qr: Decoded | null }> {
  const PNG = await loadPng();
  const jsQR = await loadJsQr();
  const img = PNG.sync.read(buf);
  const qr = jsQR(new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length), img.width, img.height);
  return { img, qr };
}

/** true = dark pixel (luminance below mid-grey). */
function dark(img: PngImage, x: number, y: number): boolean {
  const i = (y * img.width + x) * 4;
  const lum = 0.299 * img.data[i]! + 0.587 * img.data[i + 1]! + 0.114 * img.data[i + 2]!;
  return lum < 128;
}

export type QrCheck = { width: number; height: number; payload: string | null; problems: string[] };

/**
 * AC-1 checks on a QR PNG: size, payload, 4-module white quiet zone, finder right after it, ECC level M from the format
 * bits (ISO 18004 §7.9, read order as jsQR), no tIME chunk and no text chunk with a phone, name or date.
 * Returns the problems found (empty = all good), so the caller asserts once with a readable message.
 */
export async function checkQrPng(buf: Buffer): Promise<QrCheck> {
  const problems: string[] = [];
  if (!isPng(buf)) return { width: 0, height: 0, payload: null, problems: ['not a PNG'] };
  const { img, qr } = await decodePng(buf);
  if (img.width !== 1024 || img.height !== 1024) problems.push(`size ${img.width}×${img.height}, want 1024×1024`);
  if (!qr) {
    problems.push('no decodable QR code');
    return { width: img.width, height: img.height, payload: null, problems };
  }
  const modules = 17 + 4 * qr.version;
  const scale = img.width / (modules + 8);
  const margin = Math.floor(4 * scale);
  outer: for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const inQuiet = x < margin || y < margin || x >= img.width - margin || y >= img.height - margin;
      if (inQuiet && dark(img, x, y)) {
        problems.push(`quiet zone (4 modules) not white at ${x},${y}`);
        break outer;
      }
    }
  }
  const at = (col: number, row: number) => dark(img, Math.floor((col + 4 + 0.5) * scale), Math.floor((row + 4 + 0.5) * scale));
  if (!at(0, 0)) problems.push('finder pattern does not start right after a 4-module quiet zone');
  let bits = 0;
  for (let x = 0; x <= 8; x++) if (x !== 6) bits = (bits << 1) | (at(x, 8) ? 1 : 0);
  for (let y = 7; y >= 0; y--) if (y !== 6) bits = (bits << 1) | (at(8, y) ? 1 : 0);
  const ecc = ((bits ^ 0x5412) >> 13) & 0b11; // L=01, M=00, Q=11, H=10
  if (ecc !== 0b00) problems.push(`error correction level is not M (format bits ${bits.toString(2).padStart(15, '0')})`);
  problems.push(...pngChunkProblems(buf));
  return { width: img.width, height: img.height, payload: qr.data, problems };
}

/** PNG chunk scan: no tIME chunk; no tEXt/iTXt/zTXt chunk holding a phone, name or date. */
export function pngChunkProblems(png: Buffer): string[] {
  const out: string[] = [];
  let off = 8;
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('latin1', off + 4, off + 8);
    if (type === 'tIME') out.push('PNG has a tIME (date) chunk');
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      const body = png.toString('latin1', off + 8, off + 8 + len);
      if (/90000|\+91|E2E|\b20\d{2}\b/.test(body)) out.push(`PNG ${type} chunk holds a phone, name or date`);
    }
    off += 12 + len;
  }
  return out;
}

/** Decoded RGBA pixels of a PNG (hosted AC-2 branch: same image even if zlib bytes differ). */
export async function pngPixels(buf: Buffer): Promise<{ width: number; height: number; data: Buffer }> {
  const { img } = await decodePng(buf);
  return { width: img.width, height: img.height, data: Buffer.from(img.data) };
}

// ---------------------------------------------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------------------------------------------
const DATA_URL = /data:image\/png;base64,([A-Za-z0-9+/=]+)/g;

/** Base64 payload of every `data:image/png;base64,` URL. */
export function dataUrls(html: string): string[] {
  return [...html.matchAll(DATA_URL)].map((m) => m[1]!);
}

/** The HTML with every data-URL payload replaced by a fixed placeholder (hosted AC-3 comparison). */
export function stripDataUrl(html: string): string {
  return html.replace(DATA_URL, 'data:image/png;base64,PNG');
}

/** Visible text: no tags, styles, scripts or data URLs; the entities our builder/refusals may use resolved. */
export function visibleText(html: string): string {
  return html
    .replace(DATA_URL, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<title>[\s\S]*?<\/title>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&ndash;|&#8211;|&#x2013;/gi, '–')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&middot;|&#183;|&#xb7;/gi, '·')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Text of each match of `<tag>…</tag>` (entities resolved as visibleText). */
export function tagTexts(html: string, tag: string): string[] {
  return [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi'))].map((m) => visibleText(m[1]!));
}

// ---------------------------------------------------------------------------------------------------------------
// The script (AC-2 / AC-3 parity)
// ---------------------------------------------------------------------------------------------------------------
/** Repo root: walks up from the cwd until scripts/center-qr.ts is found. */
export function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'scripts', 'center-qr.ts'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error('poster helper: repo root with scripts/center-qr.ts not found');
}

/** Runs `node scripts/center-qr.ts --slug <slug> --name <name> --out <tmp>` (no keys) and reads its two files. */
export function runScript(slug: string, name: string): { png: Buffer; html: string } {
  const root = repoRoot();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-poster-script-'));
  try {
    const r = spawnSync('node', [path.join(root, 'scripts', 'center-qr.ts'), '--slug', slug, '--name', name, '--out', out], {
      encoding: 'utf8',
      timeout: 60_000,
      cwd: root,
      env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), NODE_ENV: 'test' },
    });
    if (r.error || r.status !== 0) throw new Error(`poster helper: center-qr.ts exited ${r.status ?? 'none'} (${r.error?.message ?? r.stderr.slice(0, 300)})`);
    return { png: fs.readFileSync(path.join(out, `${slug}.png`)), html: fs.readFileSync(path.join(out, `${slug}.html`), 'utf8') };
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}
