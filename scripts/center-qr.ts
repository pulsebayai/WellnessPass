// 04 A13 (AC-18, UX-AC-25; spec UX §10): writes one center's QR code and its printable A5 poster.
//   node scripts/center-qr.ts --slug <slug> --name <center name> [--out <dir>]
// Output (in --out, default the current directory): <slug>[-DRAFT].png (1024 px, ECC M, 4-module quiet zone) and
// <slug>[-DRAFT].html (A5 poster with that PNG as a data URL). The QR encodes exactly centerQrUrl(slug) from
// packages/domain/src/qr.ts (the base URL lives only there). While QR_BASE_URL_FINAL is false both names end in -DRAFT
// and the poster says "DRAFT – do not print" (O-6). No network, no keys, no member data.
// 13 (FR-1, FR-7): the QR options, file base name, poster template (credit line "Tea + Shake Combo - 1 Credit") and
// HTML escaping live once in packages/domain/src/qrPoster.ts, shared with the console poster routes; this script only
// parses arguments, makes the PNG and writes the files.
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

const { centerQrUrl } = await import('../packages/domain/src/qr.ts');
const { isValidCenterSlug } = await import('../packages/domain/src/slug.ts');
const { CENTER_QR_PNG_OPTIONS, centerPosterFileBase, centerPosterHtml } = await import(
  '../packages/domain/src/qrPoster.ts'
);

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

const base = centerPosterFileBase(slug);
const png: Buffer = await QRCode.toBuffer(centerQrUrl(slug), CENTER_QR_PNG_OPTIONS);
const html = centerPosterHtml({ slug, name, pngBase64: png.toString('base64') });

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, `${base}.png`), png);
fs.writeFileSync(path.join(out, `${base}.html`), html);
process.stdout.write(`center-qr: wrote ${base}.png and ${base}.html to ${out}\n`);
