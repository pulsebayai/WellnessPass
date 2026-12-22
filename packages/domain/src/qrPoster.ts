// 13 (spec API §1, FR-1, FR-7; D-47): the center check-in poster, shared by scripts/center-qr.ts and the console
// poster routes. Pure: callers make the PNG themselves with qrcode's toBuffer(centerQrUrl(slug), CENTER_QR_PNG_OPTIONS)
// and pass its base64 here. Not synced to the Edge Functions (scripts/sync-domain.sh).
import { QR_BASE_URL_FINAL } from './qr';
import { isValidCenterSlug } from './slug';

/** Options passed to qrcode's toBuffer by every caller (center-qr.ts and the console routes). */
export const CENTER_QR_PNG_OPTIONS = {
  type: 'png',
  width: 1024,
  margin: 4,
  errorCorrectionLevel: 'M',
  color: { dark: '#000000ff', light: '#ffffffff' },
} as const;

/** Poster credit line (owner 21 Dec, R1.1 item 2; text owned by 09 O-7, verbatim). */
export const POSTER_CREDIT_LINE = 'Tea + Shake Combo - 1 Credit';

function assertSlug(slug: string): void {
  if (!isValidCenterSlug(slug)) throw new RangeError('invalid center slug');
}

/** `<slug>` or `<slug>-DRAFT` while QR_BASE_URL_FINAL is false. Throws RangeError on an invalid slug. */
export function centerPosterFileBase(slug: string): string {
  assertSlug(slug);
  return `${slug}${QR_BASE_URL_FINAL ? '' : '-DRAFT'}`;
}

/** HTML-escapes & < > " ' (& first, so nothing is escaped twice). */
export function escapePosterHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The A5 poster HTML. `name` is trimmed; throws RangeError on an invalid slug or an empty trimmed name.
 *  `pngBase64` is the base64 of the PNG made with CENTER_QR_PNG_OPTIONS from centerQrUrl(slug). */
export function centerPosterHtml(input: { slug: string; name: string; pngBase64: string }): string {
  const { slug, pngBase64 } = input;
  assertSlug(slug);
  const trimmed = input.name.trim();
  if (!trimmed) throw new RangeError('center name is required');
  const name = escapePosterHtml(trimmed);
  const draft = !QR_BASE_URL_FINAL;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${name} – Wellness Pass check-in</title>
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
<h1>${name}</h1>
<img class="qr" src="data:image/png;base64,${pngBase64}" alt="Check-in code for ${name}">
<div class="steps">
  <p>1. Open the Wellness Pass app.</p>
  <p>2. Tap Check in.</p>
  <p>3. Scan this code.</p>
</div>
<p class="credits">${POSTER_CREDIT_LINE}</p>
<p class="code">Center code: ${escapePosterHtml(slug)}</p>
</body>
</html>
`;
}
