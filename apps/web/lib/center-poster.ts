import 'server-only';
import QRCode from 'qrcode';
import { CENTER_QR_PNG_OPTIONS, centerPosterFileBase, centerPosterHtml, centerQrUrl } from '@wp/domain';
import { getConsoleAccess, isAccessError } from '@/lib/access';

// 13 console poster (spec API §3, FR-2..FR-5, FR-8; architect rulings Q-T1/Q-T2). Shared by the two route handlers
// `/console/poster/png` and `/console/poster/print`. The center is named explicitly by id (D-30) and must be one of the
// viewer's admitted centers; the name and slug come from that entry (no extra read, no service key, no write). The
// active center is never used to choose the center. Rows are checked in order; the first match answers.

/** The console's UUID check (case-insensitive), a local copy of `queue/live/route.ts` (route modules export only
 *  `runtime` and `GET`). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PosterRefusal = 400 | 401 | 403 | 503;

/** Fixed refusal copy (ux.md §4 C-25..C-28c). Never a center name, slug or id, never request data. */
const REFUSAL_COPY: Record<PosterRefusal, { h1: string; line: string }> = {
  400: { h1: "This poster link isn't valid.", line: 'Go back to the console and open the poster from the Check-in poster page.' },
  401: { h1: "This account can't open posters.", line: 'Sign in with a center admin account.' },
  403: { h1: "This poster isn't available.", line: 'Go back to the console, reload the Check-in poster page and try again.' },
  503: { h1: "We couldn't make the poster.", line: 'Try again in a minute.' },
};

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

function refusalPage(status: PosterRefusal): string {
  const { h1, line } = REFUSAL_COPY[status];
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Poster not available · Wellness Pass</title>',
    '<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#111;line-height:1.5}h1{font-size:1.5rem}a{color:#14532d}</style>',
    '</head>',
    '<body>',
    '<main>',
    `<h1>${h1.replace(/'/g, '&#39;')}</h1>`,
    `<p>${line}</p>`,
    '<p><a href="/console">Open the console</a></p>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** Refusal response: print = minimal static HTML page; PNG = text/plain, the h1 sentence only (no trailing newline). */
export function posterRefusal(kind: 'png' | 'print', status: PosterRefusal): Response {
  if (kind === 'print') {
    return new Response(refusalPage(status), {
      status,
      headers: { ...NO_STORE, 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  return new Response(REFUSAL_COPY[status].h1, {
    status,
    headers: { ...NO_STORE, 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

export type PosterResult =
  | { ok: true; slug: string; name: string; png: Buffer }
  | { ok: false; status: PosterRefusal };

/** Rows 1–5 of spec API §3; on success the center's entry from `access.centers` and its QR PNG. */
export async function posterCenter(req: Request): Promise<PosterResult> {
  // Row 1: first value only; missing or not a UUID → 400 before admission.
  const id = new URL(req.url).searchParams.get('center');
  if (id === null || !UUID.test(id)) return { ok: false, status: 400 };

  // Rows 2–3: admission.
  const access = await getConsoleAccess();
  if (access === null) return { ok: false, status: 401 };
  if (isAccessError(access)) return { ok: false, status: 503 };

  // Row 4: the named center must be an admitted (active) center; other, unknown and inactive answer alike.
  const wanted = id.toLowerCase();
  const center = access.centers.find((c) => c.id.toLowerCase() === wanted);
  if (!center) return { ok: false, status: 403 };

  // Row 5: PNG generation.
  try {
    const png = await QRCode.toBuffer(centerQrUrl(center.slug), CENTER_QR_PNG_OPTIONS);
    return { ok: true, slug: center.slug, name: center.name, png };
  } catch {
    return { ok: false, status: 503 };
  }
}

/** Row 6, PNG route. */
export function posterPngResponse(r: { slug: string; png: Buffer }): Response {
  return new Response(new Uint8Array(r.png), {
    status: 200,
    headers: {
      ...NO_STORE,
      'Content-Type': 'image/png',
      'Content-Disposition': `attachment; filename="${centerPosterFileBase(r.slug)}.png"`,
    },
  });
}

/** Row 6, print route; a builder error (unreachable for an admitted center) answers 503. */
export function posterPrintResponse(r: { slug: string; name: string; png: Buffer }): Response {
  let html: string;
  try {
    html = centerPosterHtml({ slug: r.slug, name: r.name, pngBase64: r.png.toString('base64') });
  } catch {
    return posterRefusal('print', 503);
  }
  return new Response(html, { status: 200, headers: { ...NO_STORE, 'Content-Type': 'text/html; charset=utf-8' } });
}
