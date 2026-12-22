// 13 P2 — T3 (spec API §3 route matrix, FR-2/FR-3/FR-4/FR-5/FR-8, AC-1 (unit half), AC-7, AC-11, AC-15 (unit);
// architect rulings Q-T1/Q-T2; plan P2 + Architect review I-1/I-2/I-3).
// `apps/web/app/console/poster/png/route.ts` and `apps/web/app/console/poster/print/route.ts`, both
// `GET ?center=<uuid>`, rows checked in order, first match answers:
//   1 `center` (first value) missing / not a UUID (case-insensitive) → 400, before admission
//   2 getConsoleAccess() = null → 401
//   3 getConsoleAccess() = access error (A-30) → 503
//   4 id ∉ access.centers (other / unknown / inactive) → 403, byte-identical body for all three
//   5 qrcode toBuffer throws → 503
//   6 → 200 (PNG: image/png + attachment "<slug>.png"; print: text/html; charset=utf-8 = centerPosterHtml(...))
// Refusals (Q-T1): print = minimal static HTML page (title "Poster not available · Wellness Pass", one h1, one line,
// link "Open the console" → /console, no script, no image); PNG = text/plain; charset=utf-8, the h1 sentence only.
// Never JSON, never a center name, slug or id, no request data echoed. Every answer `Cache-Control: no-store`.
// The center comes from the query id checked against access.centers (D-30); the active-center cookie never chooses it
// (FR-4): a platform admin whose active center is B gets A's poster for A's id; `cookies()` is never called by the
// routes. No Supabase client, no console-admin call (FR-5, FR-8).
// Harness (queue-live-route.test.ts): getConsoleAccess mocked; supabaseServer/consoleAdmin throw if called;
// `server-only` mocked (the package throws outside the react-server condition; Architect review I-1); qrcode's
// toBuffer wrapped (real by default, rejects for row 5). Expected outputs are built here from @wp/domain's shared
// builder (P1, verified) with the real qrcode, never from the route's own code. Copy typed from ux.md §4 / spec §3.
// Fixture-style ids and names only; no personal data.
// Red at the test commit: the two route modules do not exist ("Cannot find module" from load()).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CENTER_QR_PNG_OPTIONS, centerPosterHtml } from '@wp/domain';

const h = vi.hoisted(() => ({
  realToBuffer: null as null | ((text: string, options: unknown) => Promise<Buffer>),
  toBuffer: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock('server-only', () => ({}));

vi.mock('qrcode', async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown> & { default?: Record<string, unknown> };
  const lib = (real.default ?? real) as { toBuffer: (text: string, options: unknown) => Promise<Buffer> };
  h.realToBuffer = lib.toBuffer.bind(lib);
  h.toBuffer = vi.fn((text: string, options: unknown) => h.realToBuffer!(text, options));
  const wrapped = { ...lib, toBuffer: h.toBuffer };
  return { ...wrapped, default: wrapped };
});

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(async () => {
    throw new Error('poster-routes test: the routes must not open their own Supabase client');
  }),
  supabaseWithToken: vi.fn(() => {
    throw new Error('poster-routes test: the routes must not open their own Supabase client');
  }),
  consoleAdmin: vi.fn(async () => {
    throw new Error('poster-routes test: the routes must not call console-admin (read-only, FR-8)');
  }),
  pinLogin: vi.fn(),
}));

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConsoleAccess: vi.fn(),
}));

import { cookies } from 'next/headers';
import { getConsoleAccess } from '@/lib/access';
import { consoleAdmin, supabaseServer, supabaseWithToken } from '@/lib/supabase-server';

// ---- route modules (non-literal specifiers: typecheck/build stay green before they exist; 08-B convention) ----
type RouteModule = { runtime?: unknown; GET(req: Request): Promise<Response> };
const PNG_MODULE: string = '@/app/console/poster/png/route';
const PRINT_MODULE: string = '@/app/console/poster/print/route';
const QRCODE: string = 'qrcode';
const ROUTES = [
  { name: 'png', path: '/console/poster/png', module: PNG_MODULE },
  { name: 'print', path: '/console/poster/print', module: PRINT_MODULE },
] as const;
type RouteName = (typeof ROUTES)[number]['name'];
const load = async (module: string) => (await import(/* @vite-ignore */ module)) as RouteModule;

// ---- fixtures ----
const ORIGIN = 'http://localhost:3000';
const A = { id: '10000000-0000-4000-8000-0000000000a1', name: 'E2E Center', slug: 'e2e-center' };
const B = { id: '10000000-0000-4000-8000-0000000000b2', name: 'E2E Center B', slug: 'e2e-center-b' };
// Not in any viewer's access.centers: stands for an inactive center (my_role_assignments / the PA list drop it).
const INACTIVE = { id: '10000000-0000-4000-8000-0000000000c3', name: 'E2E Tmp Inactive', slug: 'e2e-tmp-inactive' };
const UNKNOWN_ID = '7f3c2a10-5b4e-4d6f-9a8b-0c1d2e3f4a5b';
type Center = { id: string; name: string; slug: string };
const ALL_CENTERS: Center[] = [A, B, INACTIVE];

/** Literal, never computed from source (AC-1). */
const LINK_A = 'https://wellness-pass-india.vercel.app/c/e2e-center';

function admitted(o: { role?: 'center_admin' | 'platform_admin'; centers?: Center[]; active?: Center | null } = {}) {
  const centers = o.centers ?? [A];
  return {
    userId: '00000000-0000-4000-8000-000000000003',
    displayName: 'E2E Admin',
    role: o.role ?? 'center_admin',
    centers,
    activeCenter: o.active === undefined ? (centers[0] ?? null) : o.active,
    staleCenter: false,
  };
}

const req = (path: string, search: string) => new Request(new URL(`${path}${search}`, ORIGIN));

// ---- refusal copy (spec API §3, ux.md §4 C-25..C-28c; typed, never imported) ----
type Refusal = 400 | 401 | 403 | 503;
const REFUSAL: Record<Refusal, { h1: string; line: string }> = {
  403: { h1: "This poster isn't available.", line: 'Go back to the console, reload the Check-in poster page and try again.' },
  400: { h1: "This poster link isn't valid.", line: 'Go back to the console and open the poster from the Check-in poster page.' },
  401: { h1: "This account can't open posters.", line: 'Sign in with a center admin account.' },
  503: { h1: "We couldn't make the poster.", line: 'Try again in a minute.' },
};
const REFUSAL_TITLE = 'Poster not available · Wellness Pass';

/** Entity-decoded, tag-free, whitespace-collapsed text (only the entities an escaper may use for this copy). */
function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&middot;|&#183;|&#xb7;/gi, '·')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function expectNoStore(res: Response, what: string) {
  expect(res.headers.get('cache-control'), `${what}: Cache-Control`).toBe('no-store');
}

/** No center name, slug or id (of any center, nor the id that was asked for) in the body or any header. */
function expectNoCenterData(body: string, res: Response, what: string, asked?: string) {
  const headerText = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');
  const needles = ALL_CENTERS.flatMap((c) => [c.id, c.name, c.slug]);
  if (asked) needles.push(asked, asked.toLowerCase(), asked.toUpperCase());
  for (const n of needles) {
    expect(body.includes(n), `${what}: body must not contain "${n}"`).toBe(false);
    expect(headerText.includes(n), `${what}: headers must not contain "${n}"`).toBe(false);
  }
  expect(body.includes('E2E'), `${what}: no center name fragment`).toBe(false);
}

/** Asserts the refusal shape of the route for `status` and returns the body text. */
async function expectRefusal(route: RouteName, res: Response, status: Refusal, what: string, asked?: string): Promise<string> {
  expect(res.status, `${what}: status`).toBe(status);
  expectNoStore(res, what);
  expect(res.headers.get('content-disposition'), `${what}: no attachment on a refusal`).toBeNull();
  const body = await res.text();
  expect(body.trimStart().startsWith('{'), `${what}: never JSON`).toBe(false);
  expect(body.includes('\u0089PNG') || body.includes('PNG\r\n'), `${what}: no PNG bytes`).toBe(false);
  expect(body.includes('WELLNESS PASS'), `${what}: no poster`).toBe(false);
  expect(body.includes('data:image'), `${what}: no image data`).toBe(false);
  expectNoCenterData(body, res, what, asked);
  const copy = REFUSAL[status];
  if (route === 'png') {
    expect(res.headers.get('content-type'), `${what}: content-type`).toBe('text/plain; charset=utf-8');
    expect(body, `${what}: the h1 sentence only`).toBe(copy.h1);
  } else {
    expect(res.headers.get('content-type'), `${what}: content-type`).toBe('text/html; charset=utf-8');
    expect(body.trimStart().toLowerCase().startsWith('<!doctype html>'), `${what}: starts with <!doctype html>`).toBe(true);
    expect(body, `${what}: <html lang="en">`).toMatch(/<html[^>]*\blang="en"/i);
    expect(body, `${what}: <meta charset="utf-8">`).toMatch(/<meta\s+charset="utf-8"\s*\/?>/i);
    const titles = [...body.matchAll(/<title>([\s\S]*?)<\/title>/gi)].map((m) => text(m[1]!));
    expect(titles, `${what}: one <title>`).toEqual([REFUSAL_TITLE]);
    const h1s = [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => text(m[1]!));
    expect(h1s, `${what}: exactly one h1`).toEqual([copy.h1]);
    expect(text(body), `${what}: the line`).toContain(copy.line);
    const links = [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
    expect(links.length, `${what}: one link`).toBe(1);
    expect(links[0]![1], `${what}: link → /console`).toMatch(/\bhref="\/console"/);
    expect(text(links[0]![2]!), `${what}: link text`).toBe('Open the console');
    expect(body, `${what}: no script`).not.toMatch(/<script/i);
    expect(body, `${what}: no image`).not.toMatch(/<img/i);
    expect(body, `${what}: no iframe/object/embed`).not.toMatch(/<(iframe|object|embed)\b/i);
  }
  return body;
}

async function expectedPng(): Promise<Buffer> {
  await import(/* @vite-ignore */ QRCODE); // runs the qrcode mock factory, which captures the real toBuffer
  expect(h.realToBuffer, 'real qrcode toBuffer captured').toBeTypeOf('function');
  return h.realToBuffer!(LINK_A, CENTER_QR_PNG_OPTIONS);
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(getConsoleAccess).mockResolvedValue(admitted() as never);
  await import(/* @vite-ignore */ QRCODE);
  h.toBuffer.mockImplementation((text: string, options: unknown) => h.realToBuffer!(text, options));
});

describe('poster routes — module shape', () => {
  for (const r of ROUTES) {
    it(`${r.path}: exports exactly runtime = 'nodejs' and GET`, async () => {
      const mod = await load(r.module);
      expect(Object.keys(mod).sort(), 'exports').toEqual(['GET', 'runtime']);
      expect(mod.runtime).toBe('nodejs');
      expect(typeof mod.GET).toBe('function');
    });
  }
});

for (const r of ROUTES) {
  describe(`GET ${r.path} — row 1: center missing or not a UUID → 400 before admission (AC-11)`, () => {
    const BAD: Array<[string, string]> = [
      ['no query', ''],
      ['center missing', `?centre=${A.id}`],
      ['center empty', '?center='],
      ['not a UUID', '?center=abc'],
      ['a slug', '?center=e2e-center'],
      ['UUID minus one character', `?center=${A.id.slice(0, -1)}`],
      ['UUID with a trailing character', `?center=${A.id}x`],
      ['UUID without dashes', `?center=${A.id.replace(/-/g, '')}`],
      ['UUID with a leading space', `?center=%20${A.id}`],
      ['two ids in one value', `?center=${A.id},${B.id}`],
      ['repeated, first value invalid', `?center=abc&center=${A.id}`],
      ['non-hex characters in UUID shape', '?center=1000000g-0000-4000-8000-0000000000a1'],
    ];
    for (const [what, search] of BAD) {
      it(`${what} → 400, getConsoleAccess and qrcode not called`, async () => {
        const { GET } = await load(r.module);
        const res = await GET(req(r.path, search));
        await expectRefusal(r.name, res, 400, `${r.name} ${what}`);
        expect(getConsoleAccess).not.toHaveBeenCalled();
        expect(h.toBuffer).not.toHaveBeenCalled();
      });
    }

    it('row 1 precedes admission: a bad id answers 400 even when admission would answer 401 or 503', async () => {
      const { GET } = await load(r.module);
      vi.mocked(getConsoleAccess).mockResolvedValue(null);
      await expectRefusal(r.name, await GET(req(r.path, '?center=nope')), 400, `${r.name} not admitted + bad id`);
      vi.mocked(getConsoleAccess).mockResolvedValue({ error: 'unavailable' } as never);
      await expectRefusal(r.name, await GET(req(r.path, '')), 400, `${r.name} access error + missing id`);
      expect(getConsoleAccess).not.toHaveBeenCalled();
    });

    it('first value only: a valid first value followed by an invalid one passes row 1 (→ 200)', async () => {
      const { GET } = await load(r.module);
      const res = await GET(req(r.path, `?center=${A.id}&center=abc`));
      expect(res.status).toBe(200);
      expectNoStore(res, `${r.name} first value valid`);
    });
  });

  describe(`GET ${r.path} — rows 2–3: admission`, () => {
    it('row 2: getConsoleAccess() = null → 401, qrcode not called', async () => {
      const { GET } = await load(r.module);
      vi.mocked(getConsoleAccess).mockResolvedValue(null);
      await expectRefusal(r.name, await GET(req(r.path, `?center=${A.id}`)), 401, `${r.name} 401`, A.id);
      expect(h.toBuffer).not.toHaveBeenCalled();
    });

    it('row 3: access error (A-30) → 503, qrcode not called', async () => {
      const { GET } = await load(r.module);
      vi.mocked(getConsoleAccess).mockResolvedValue({ error: 'unavailable' } as never);
      await expectRefusal(r.name, await GET(req(r.path, `?center=${A.id}`)), 503, `${r.name} 503 access`, A.id);
      expect(h.toBuffer).not.toHaveBeenCalled();
    });
  });

  describe(`GET ${r.path} — row 4: id ∉ access.centers → 403, one body for other / unknown / inactive (AC-7, AC-9)`, () => {
    it('center admin of A: B (other active center), a random UUID and an inactive center → byte-identical 403s', async () => {
      const { GET } = await load(r.module);
      vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ centers: [A] }) as never);
      const bodies: string[] = [];
      for (const [what, id] of [['other center B', B.id], ['unknown id', UNKNOWN_ID], ['inactive center', INACTIVE.id]] as const) {
        bodies.push(await expectRefusal(r.name, await GET(req(r.path, `?center=${id}`)), 403, `${r.name} CA ${what}`, id));
      }
      expect(bodies[1], 'unknown = other').toBe(bodies[0]);
      expect(bodies[2], 'inactive = other').toBe(bodies[0]);
      expect(h.toBuffer).not.toHaveBeenCalled();
    });

    it('platform admin (active centers A, B): inactive and unknown ids → the same 403 body as the center admin gets', async () => {
      const { GET } = await load(r.module);
      vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ centers: [A] }) as never);
      const caBody = await (await GET(req(r.path, `?center=${B.id}`))).text();
      vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ role: 'platform_admin', centers: [A, B], active: B }) as never);
      for (const [what, id] of [['inactive center', INACTIVE.id], ['unknown id', UNKNOWN_ID]] as const) {
        const body = await expectRefusal(r.name, await GET(req(r.path, `?center=${id}`)), 403, `${r.name} PA ${what}`, id);
        expect(body, `PA ${what} = CA other-center body`).toBe(caBody);
      }
    });

    it('a platform admin with no active centers (centers [], activeCenter null) gets 403 for any id', async () => {
      const { GET } = await load(r.module);
      vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ role: 'platform_admin', centers: [], active: null }) as never);
      await expectRefusal(r.name, await GET(req(r.path, `?center=${A.id}`)), 403, `${r.name} no centers`, A.id);
    });
  });

  describe(`GET ${r.path} — row 5: PNG generation throws → 503`, () => {
    it('toBuffer rejects → 503 with the fixed R-503 copy, no detail of the error', async () => {
      const { GET } = await load(r.module);
      h.toBuffer.mockImplementation(async () => {
        throw new Error('qrcode exploded for e2e-center E2E Center');
      });
      const body = await expectRefusal(r.name, await GET(req(r.path, `?center=${A.id}`)), 503, `${r.name} 503 qrcode`, A.id);
      expect(body.includes('exploded'), 'no error message echoed').toBe(false);
      expect(h.toBuffer).toHaveBeenCalledTimes(1);
    });
  });
}

describe('GET /console/poster/png — row 6: 200 PNG download (AC-1 unit half, AC-6/AC-15 headers)', () => {
  it("center admin, own center → 200 image/png, attachment \"e2e-center.png\", no-store, bytes = qrcode(centerQrUrl, CENTER_QR_PNG_OPTIONS)", async () => {
    const { GET } = await load(PNG_MODULE);
    const res = await GET(req('/console/poster/png', `?center=${A.id}`));
    expect(res.status).toBe(200);
    expectNoStore(res, 'png 200');
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="e2e-center.png"');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'PNG signature').toBe(true);
    expect(bytes.equals(await expectedPng()), 'bytes = the shared options applied to centerQrUrl(slug)').toBe(true);
    expect(h.toBuffer).toHaveBeenCalledTimes(1);
    expect(h.toBuffer.mock.calls[0]![0], 'encodes exactly the center link (literal)').toBe(LINK_A);
    expect(h.toBuffer.mock.calls[0]![1], 'with CENTER_QR_PNG_OPTIONS').toEqual(CENTER_QR_PNG_OPTIONS);
  });

  it('uppercase form of a valid id → 200 for that center (case-insensitive, AC-11)', async () => {
    const { GET } = await load(PNG_MODULE);
    const res = await GET(req('/console/poster/png', `?center=${A.id.toUpperCase()}`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="e2e-center.png"');
    expect(Buffer.from(await res.arrayBuffer()).equals(await expectedPng())).toBe(true);
  });

  it('platform admin with active center B asking for A → A\'s PNG (the cookie never chooses the center, FR-4/D-30)', async () => {
    const { GET } = await load(PNG_MODULE);
    vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ role: 'platform_admin', centers: [A, B], active: B }) as never);
    const res = await GET(req('/console/poster/png', `?center=${A.id}`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="e2e-center.png"');
    expect(Buffer.from(await res.arrayBuffer()).equals(await expectedPng())).toBe(true);
    expect(h.toBuffer.mock.calls[0]![0]).toBe(LINK_A);
  });
});

describe('GET /console/poster/print — row 6: 200 poster HTML = shared builder output (AC-3 unit half, AC-4, AC-5)', () => {
  it('center admin, own center → 200 text/html; charset=utf-8, no Content-Disposition, no-store, body = centerPosterHtml(...)', async () => {
    const { GET } = await load(PRINT_MODULE);
    const res = await GET(req('/console/poster/print', `?center=${A.id}`));
    expect(res.status).toBe(200);
    expectNoStore(res, 'print 200');
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-disposition'), 'inline, no attachment').toBeNull();
    const body = await res.text();
    const png = await expectedPng();
    expect(body, 'shared builder output for the access.centers entry').toBe(
      centerPosterHtml({ slug: A.slug, name: A.name, pngBase64: png.toString('base64') }),
    );
    expect(body).toContain('Tea + Shake Combo - 1 Credit');
    expect(body).not.toMatch(/free/i);
  });

  it('embedded PNG = the PNG route\'s answer for the same center', async () => {
    const png = Buffer.from(await (await (await load(PNG_MODULE)).GET(req('/console/poster/png', `?center=${A.id}`))).arrayBuffer());
    const body = await (await (await load(PRINT_MODULE)).GET(req('/console/poster/print', `?center=${A.id}`))).text();
    const urls = [...body.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)].map((m) => m[1]!);
    expect(urls.length, 'exactly one embedded PNG').toBe(1);
    expect(Buffer.from(urls[0]!, 'base64').equals(png), 'embedded bytes = PNG route bytes').toBe(true);
  });

  it('platform admin with active center B asking for A → A\'s poster (name and slug from A\'s access.centers entry)', async () => {
    const { GET } = await load(PRINT_MODULE);
    vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ role: 'platform_admin', centers: [A, B], active: B }) as never);
    const res = await GET(req('/console/poster/print', `?center=${A.id}`));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toBe(centerPosterHtml({ slug: A.slug, name: A.name, pngBase64: (await expectedPng()).toString('base64') }));
    expect(body.includes(B.name), 'not the active center').toBe(false);
  });

  it('name and slug come from access.centers: a hostile stored name is escaped by the shared builder (AC-12 unit half)', async () => {
    const hostile = { id: '10000000-0000-4000-8000-0000000000d4', name: 'E2E Tmp <b>&"\' x', slug: 'e2e-tmp-hostile' };
    const { GET } = await load(PRINT_MODULE);
    vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ role: 'platform_admin', centers: [A, hostile], active: A }) as never);
    const res = await GET(req('/console/poster/print', `?center=${hostile.id}`));
    expect(res.status).toBe(200);
    const body = await res.text();
    const png = await h.realToBuffer!('https://wellness-pass-india.vercel.app/c/e2e-tmp-hostile', CENTER_QR_PNG_OPTIONS);
    expect(body).toBe(centerPosterHtml({ slug: hostile.slug, name: hostile.name, pngBase64: png.toString('base64') }));
    expect(body.includes('<b>'), 'no raw tag from the name').toBe(false);
    expect(body.split('E2E Tmp &lt;b&gt;&amp;&quot;&#39; x').length - 1, 'escaped in title, h1 and alt').toBe(3);
  });
});

describe('poster routes — read-only, no cookie, no own client (FR-4, FR-5, FR-8, AC-15)', () => {
  it('across every row on both routes: no cookies() read, no Supabase client, no console-admin call', async () => {
    const cases: Array<[unknown, string, () => void]> = [
      [admitted(), '?center=abc', () => {}],
      [null, `?center=${A.id}`, () => {}],
      [{ error: 'unavailable' }, `?center=${A.id}`, () => {}],
      [admitted(), `?center=${B.id}`, () => {}],
      [admitted(), `?center=${A.id}`, () => h.toBuffer.mockImplementationOnce(async () => { throw new Error('x'); })],
      [admitted(), `?center=${A.id}`, () => {}],
      [admitted({ role: 'platform_admin', centers: [A, B], active: B }), `?center=${A.id}`, () => {}],
    ];
    for (const r of ROUTES) {
      const { GET } = await load(r.module);
      for (const [access, search, arrange] of cases) {
        vi.mocked(getConsoleAccess).mockResolvedValue(access as never);
        arrange();
        const res = await GET(req(r.path, search));
        expectNoStore(res, `${r.name} ${search}`);
        await res.arrayBuffer();
      }
    }
    expect(cookies, 'the routes never read cookies themselves (active center ignored)').not.toHaveBeenCalled();
    expect(supabaseServer).not.toHaveBeenCalled();
    expect(supabaseWithToken).not.toHaveBeenCalled();
    expect(consoleAdmin).not.toHaveBeenCalled();
  });
});
