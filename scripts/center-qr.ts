// 04 A13 (AC-18, UX-AC-25; spec UX §10): writes one center's QR code and its printable A5 poster.
//   node scripts/center-qr.ts --slug <slug> --name <center name> [--out <dir>]
// Output (in --out, default the current directory): <slug>[-DRAFT].png (1024 px, ECC M, 4-module quiet zone) and
// <slug>[-DRAFT].html (A5 poster with that PNG as a data URL). The QR encodes exactly centerQrUrl(slug) from
// packages/domain/src/qr.ts (the base URL lives only there). While QR_BASE_URL_FINAL is false both names end in -DRAFT
// and the poster says "DRAFT – do not print" (O-6). No network, no keys, no member data.
// Exit codes: 0 written · 2 bad arguments (invalid slug, missing name), nothing written.
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import QRCode from 'qrcode';

// The domain sources use extensionless relative imports ('./slug'), which Node's type stripping cannot resolve on its
// own. Retry such specifiers inside packages/domain/src with '.ts', so the script reads the domain itself (no copy).
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      const fromDomain = context.parentURL?.includes('/packages/domain/src/') ?? false;
      if (fromDomain && specifier.startsWith('.') && path.extname(specifier) === '') {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

const { centerQrUrl, QR_BASE_URL_FINAL } = await import('../packages/domain/src/qr.ts');
const { isValidCenterSlug } = await import('../packages/domain/src/slug.ts');

function fail(message: string): never {
  process.stderr.write(`center-qr: ${message}\n`);
  process.exit(2);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const slug = arg('slug') ?? '';
const name = (arg('name') ?? '').trim();
const out = arg('out') ?? process.cwd();

if (!isValidCenterSlug(slug)) fail('invalid --slug (3–40 lowercase letters/digits in hyphen-separated runs, not reserved)');
if (!name) fail('--name is required');

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const draft = !QR_BASE_URL_FINAL;
const base = `${slug}${draft ? '-DRAFT' : ''}`;

const png: Buffer = await QRCode.toBuffer(centerQrUrl(slug), {
  type: 'png',
  width: 1024,
  margin: 4,
  errorCorrectionLevel: 'M',
  color: { dark: '#000000ff', light: '#ffffffff' },
});

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(name)} – Wellness Pass check-in</title>
<style>
  @page { size: A5 portrait; margin: 10mm; }
  html, body { margin: 0; padding: 0; background: #ffffff; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #173b32; text-align: center; }
  .draft { font-size: 14pt; font-weight: 700; border: 2px solid #173b32; padding: 2mm; margin: 0 0 3mm; }
  .brand { color: #245c48; font-size: 11pt; font-weight: 700; letter-spacing: 0.3em; margin: 0 0 3mm; }
  h1 { font-size: 28pt; line-height: 1.15; margin: 0 0 5mm; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .qr { width: 80mm; height: 80mm; display: block; margin: 0 auto 5mm; image-rendering: pixelated; }
  .steps { font-size: 14pt; text-align: left; display: inline-block; margin: 0 0 4mm; }
  .steps p { margin: 0 0 1.5mm; }
  .credits { font-size: 10pt; margin: 0 0 3mm; }
  .code { font-size: 9pt; color: #5c6e65; margin: 0; }
</style>
</head>
<body>
${draft ? '<p class="draft">DRAFT – do not print</p>\n' : ''}<p class="brand">WELLNESS PASS</p>
<h1>${escapeHtml(name)}</h1>
<img class="qr" src="data:image/png;base64,${png.toString('base64')}" alt="Check-in code for ${escapeHtml(name)}">
<div class="steps">
  <p>1. Open the Wellness Pass app.</p>
  <p>2. Tap Check in.</p>
  <p>3. Scan this code.</p>
</div>
<p class="credits">Tea is free. Each shake uses 1 credit.</p>
<p class="code">Center code: ${escapeHtml(slug)}</p>
</body>
</html>
`;

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, `${base}.png`), png);
fs.writeFileSync(path.join(out, `${base}.html`), html);
process.stdout.write(`center-qr: wrote ${base}.png and ${base}.html to ${out}\n`);
