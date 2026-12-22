// 13 P1 (spec API §1, FR-1, FR-7; Test strategy T1: AC-4, AC-5, AC-12 unit half): the shared pure poster builder
// `packages/domain/src/qrPoster.ts`, used by scripts/center-qr.ts and the console routes.
// Contract pinned here: CENTER_QR_PNG_OPTIONS (exact literal), POSTER_CREDIT_LINE (owner 21 Dec, 09 O-7 verbatim,
// ASCII hyphen-minus), centerPosterFileBase (no -DRAFT while QR_BASE_URL_FINAL is true; RangeError on a bad slug),
// escapePosterHtml (& first, then < > " '), centerPosterHtml = the 04 template of center-qr.ts l.63–96 byte for byte
// with only the credit line changed (expected text typed below from that template, never imported), name trimmed,
// RangeError on an invalid slug or an empty name; the module imports only ./qr and ./slug (no qrcode, Buffer, fs, DOM)
// and is re-exported from index.ts.
// Red at the test commit: the module does not exist (dynamic import of './qrPoster' fails), so every case fails.
// Non-literal specifier: `pnpm typecheck` stays green before the module exists (08-B convention).
// Test data: fixture center "E2E Center" / e2e-center only; hostile name is made up; no phone or member name.
import { describe, expect, it } from 'vitest';
import * as domainIndex from './index';

type PngOptions = {
  type: string;
  width: number;
  margin: number;
  errorCorrectionLevel: string;
  color: { dark: string; light: string };
};
type QrPoster = {
  CENTER_QR_PNG_OPTIONS: PngOptions;
  POSTER_CREDIT_LINE: string;
  centerPosterFileBase(slug: string): string;
  escapePosterHtml(s: string): string;
  centerPosterHtml(input: { slug: string; name: string; pngBase64: string }): string;
};

const MODULE: string = './qrPoster';
async function poster(): Promise<QrPoster> {
  return (await import(/* @vite-ignore */ MODULE)) as QrPoster;
}

/** Source text of qrPoster.ts (dynamic node:fs specifier: this package has no @types/node). */
async function posterSource(): Promise<string> {
  const fs = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as {
    readFileSync(p: URL, enc: 'utf8'): string;
  };
  return fs.readFileSync(new URL('./qrPoster.ts', import.meta.url), 'utf8');
}

const SLUG = 'e2e-center';
const NAME = 'E2E Center';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==';
const CREDIT_LINE = 'Tea + Shake Combo - 1 Credit';

/** The 04 poster template (scripts/center-qr.ts l.63–96 at BASE_13 c49a129), final (no DRAFT line), with the one
 *  owner-approved change: the credit line. `n` and `s` are already escaped. */
function expectedHtml(n: string, s: string, b64: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${n} – Wellness Pass check-in</title>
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
<p class="brand">WELLNESS PASS</p>
<h1>${n}</h1>
<img class="qr" src="data:image/png;base64,${b64}" alt="Check-in code for ${n}">
<div class="steps">
  <p>1. Open the Wellness Pass app.</p>
  <p>2. Tap Check in.</p>
  <p>3. Scan this code.</p>
</div>
<p class="credits">Tea + Shake Combo - 1 Credit</p>
<p class="code">Center code: ${s}</p>
</body>
</html>
`;
}

/** Visible text: no tags, no style, no data URL, whitespace collapsed. */
function visibleText(html: string): string {
  return html
    .replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('qrPoster constants (spec API §1)', () => {
  it('CENTER_QR_PNG_OPTIONS is exactly the 04 script options', async () => {
    const { CENTER_QR_PNG_OPTIONS } = await poster();
    expect(CENTER_QR_PNG_OPTIONS).toEqual({
      type: 'png',
      width: 1024,
      margin: 4,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000ff', light: '#ffffffff' },
    });
  });

  it('POSTER_CREDIT_LINE is "Tea + Shake Combo - 1 Credit" (ASCII only, hyphen-minus U+002D)', async () => {
    const { POSTER_CREDIT_LINE } = await poster();
    expect(POSTER_CREDIT_LINE).toBe(CREDIT_LINE);
    expect([...POSTER_CREDIT_LINE].every((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) < 0x7f), 'ASCII only').toBe(true);
    expect(POSTER_CREDIT_LINE.charCodeAt(POSTER_CREDIT_LINE.indexOf(' - ') + 1), 'hyphen-minus').toBe(0x2d);
    expect(POSTER_CREDIT_LINE).not.toMatch(/free/i);
  });
});

describe('centerPosterFileBase', () => {
  it('final domain (QR_BASE_URL_FINAL true): <slug>, no -DRAFT', async () => {
    const { centerPosterFileBase } = await poster();
    expect(centerPosterFileBase(SLUG)).toBe('e2e-center');
    expect(centerPosterFileBase('e2e-center-b')).toBe('e2e-center-b');
  });

  it.each(['BAD_slug', 'E2E-Center', '../x', 'a', '-e2e', 'e2e-', 'e2e--center', 'console', '', 'a'.repeat(41)])(
    'invalid slug %j → RangeError',
    async (slug) => {
      const { centerPosterFileBase } = await poster();
      expect(() => centerPosterFileBase(slug)).toThrow(RangeError);
    },
  );
});

describe('escapePosterHtml (AC-12 unit half)', () => {
  it('maps & < > " \' to &amp; &lt; &gt; &quot; &#39;', async () => {
    const { escapePosterHtml } = await poster();
    expect(escapePosterHtml('&')).toBe('&amp;');
    expect(escapePosterHtml('<')).toBe('&lt;');
    expect(escapePosterHtml('>')).toBe('&gt;');
    expect(escapePosterHtml('"')).toBe('&quot;');
    expect(escapePosterHtml("'")).toBe('&#39;');
    expect(escapePosterHtml(`E2E Tmp <b>&"' x`)).toBe('E2E Tmp &lt;b&gt;&amp;&quot;&#39; x');
  });

  it('escapes & first (no double escape) and leaves other text unchanged', async () => {
    const { escapePosterHtml } = await poster();
    expect(escapePosterHtml('&lt;')).toBe('&amp;lt;');
    expect(escapePosterHtml('<&>')).toBe('&lt;&amp;&gt;');
    expect(escapePosterHtml('E2E Center – Lawspet 2')).toBe('E2E Center – Lawspet 2');
    expect(escapePosterHtml('')).toBe('');
  });
});

describe('centerPosterHtml (AC-4, AC-5, FR-7)', () => {
  it('equals the 04 template byte for byte with only the credit line changed', async () => {
    const { centerPosterHtml } = await poster();
    expect(centerPosterHtml({ slug: SLUG, name: NAME, pngBase64: PNG_B64 })).toBe(expectedHtml(NAME, SLUG, PNG_B64));
  });

  it('trims the name', async () => {
    const { centerPosterHtml } = await poster();
    expect(centerPosterHtml({ slug: SLUG, name: `  ${NAME}\n `, pngBase64: PNG_B64 })).toBe(
      expectedHtml(NAME, SLUG, PNG_B64),
    );
  });

  it('AC-4: credit line present; no "free", no "Each shake uses 1 credit"', async () => {
    const { centerPosterHtml } = await poster();
    const html = centerPosterHtml({ slug: SLUG, name: NAME, pngBase64: PNG_B64 });
    const text = visibleText(html);
    expect(text).toContain(CREDIT_LINE);
    expect(text).not.toMatch(/free/i);
    expect(html).not.toMatch(/free/i);
    expect(html).not.toContain('Each shake uses 1 credit');
  });

  it('AC-5: brand, one h1 = name, three steps in order, center code, A5, one data URL, lang, title, no DRAFT/script', async () => {
    const { centerPosterHtml } = await poster();
    const html = centerPosterHtml({ slug: SLUG, name: NAME, pngBase64: PNG_B64 });
    const text = visibleText(html);
    expect(text).toContain('WELLNESS PASS');
    expect(html.match(/<h1[\s>]/g) ?? []).toHaveLength(1);
    expect(html).toContain(`<h1>${NAME}</h1>`);
    let from = 0;
    for (const step of ['1. Open the Wellness Pass app.', '2. Tap Check in.', '3. Scan this code.']) {
      const at = text.indexOf(step, from);
      expect(at, `step "${step}" in order`).toBeGreaterThanOrEqual(0);
      from = at + step.length;
    }
    expect(text).toContain(`Center code: ${SLUG}`);
    expect(html).toMatch(/@page\s*\{\s*size:\s*A5 portrait/);
    expect(html.match(/data:image\/png;base64,/g) ?? []).toHaveLength(1);
    expect(html).toContain(`src="data:image/png;base64,${PNG_B64}"`);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain(`<title>${NAME} – Wellness Pass check-in</title>`);
    expect(html).toContain(`alt="Check-in code for ${NAME}"`);
    expect(html).not.toMatch(/DRAFT/);
    expect(html).not.toMatch(/<script/i);
  });

  it('AC-5: no phone, person name, balance or date', async () => {
    const { centerPosterHtml } = await poster();
    const html = centerPosterHtml({ slug: SLUG, name: NAME, pngBase64: PNG_B64 });
    const text = visibleText(html);
    const markup = html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, '');
    for (const s of [text, markup]) {
      expect(s).not.toMatch(/90000|\+91/);
      expect(s).not.toMatch(/E2E (Tmp )?Member|E2E Admin|E2E Staff/);
      expect(s).not.toMatch(/balance|credits left|shakes left/i);
    }
    expect(text).not.toMatch(/\b20\d{2}\b|\b\d{4}-\d{2}-\d{2}\b/);
  });

  it('AC-12: a hostile name is escaped in <title>, h1 and alt; raw <b> nowhere', async () => {
    const { centerPosterHtml } = await poster();
    const raw = `E2E Tmp <b>&"' x`;
    const esc = 'E2E Tmp &lt;b&gt;&amp;&quot;&#39; x';
    const html = centerPosterHtml({ slug: SLUG, name: raw, pngBase64: PNG_B64 });
    expect(html).toBe(expectedHtml(esc, SLUG, PNG_B64));
    expect(html).toContain(`<title>${esc} – Wellness Pass check-in</title>`);
    expect(html).toContain(`<h1>${esc}</h1>`);
    expect(html).toContain(`alt="Check-in code for ${esc}"`);
    expect(html.split(esc)).toHaveLength(4);
    expect(html).not.toContain('<b>');
    expect(html).not.toContain(raw);
  });

  it.each(['', '   ', '\n\t '])('empty name %j → RangeError', async (name) => {
    const { centerPosterHtml } = await poster();
    expect(() => centerPosterHtml({ slug: SLUG, name, pngBase64: PNG_B64 })).toThrow(RangeError);
  });

  it.each(['BAD_slug', '../x', 'console', '', 'e2e-center"><script>'])('invalid slug %j → RangeError', async (slug) => {
    const { centerPosterHtml } = await poster();
    expect(() => centerPosterHtml({ slug, name: NAME, pngBase64: PNG_B64 })).toThrow(RangeError);
  });
});

describe('qrPoster module shape (FR-1, spec API §1)', () => {
  it('imports only ./qr and ./slug; no qrcode, Buffer, fs, node: or DOM', async () => {
    const src = await posterSource();
    const specs = [...src.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(specs.length, 'imports something from ./qr and ./slug').toBeGreaterThan(0);
    for (const s of specs) expect(['./qr', './slug'], `import "${s}"`).toContain(s);
    expect(src).not.toMatch(/\bimport\s*\(|\brequire\s*\(/);
    expect(src).not.toMatch(/['"]qrcode['"]|\bBuffer\b|['"](node:)?fs['"]|\bdocument\.|\bwindow\./);
  });

  it('is re-exported from index.ts (@wp/domain)', async () => {
    const mod = await poster();
    const idx = domainIndex as unknown as Partial<QrPoster>;
    expect(idx.CENTER_QR_PNG_OPTIONS).toBe(mod.CENTER_QR_PNG_OPTIONS);
    expect(idx.POSTER_CREDIT_LINE).toBe(CREDIT_LINE);
    expect(idx.centerPosterFileBase).toBe(mod.centerPosterFileBase);
    expect(idx.escapePosterHtml).toBe(mod.escapePosterHtml);
    expect(idx.centerPosterHtml).toBe(mod.centerPosterHtml);
  });
});
