// 13 W (P4 + P5) — T4: the server page `/console/poster` and the poster section of the platform admin's center detail
// page `/console/centers/[slug]` (spec 13 AC-6, AC-8, AC-9 (detail half), FR-4, FR-6, API §5, D-30; ux.md §2a, §2d
// "No active center", §3, copy C-3..C-19, C-23, C-24, C-29..C-34; UX-AC-4, UX-AC-11, UX-AC-12; plan P4/P5 interfaces).
// Harness: the `menu-page.test.ts` / `ops-pages.test.ts` pattern — the server page is called as an async function with
// `requireConsoleAccess` mocked, its element tree is walked through `props.children` (composite structure: which
// client component gets which props), and the whole tree is rendered with react-dom/server to read copy, hrefs and
// attributes. The two client components (`PosterPreview`, `PosterActions`) are rendered for real: Next server-renders
// client components too, so their first render must be SSR-safe (no `navigator` read during render).
// Page contract (plan P4): `requireConsoleAccess()`; the center is `access.activeCenter` only (URL params ignored,
// D-30); no DB read beyond admission; `activeCenter === null` → h1 + dashed card C-23 + "Go to Centers" only.
// Detail contract (plan P5): between the details `<dl>` and "Center admins", only when `center.is_active`: h2 C-29,
// line C-30, `<PosterActions variant="detail" centerId={center.id} slug={center.slug} />`; no preview.
// Copy typed from ux.md §4 (never imported). Fixture-style ids and names only; no phone, no member.
// Red at the test commit: `app/console/poster/page.tsx`, `components/console/PosterActions.tsx` and
// `components/console/PosterPreview.tsx` do not exist ("Cannot find module" from load()); the detail-page active case
// fails on the missing section. The detail-page inactive and center-admin-redirect cases are pins (green on arrival).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/console/poster',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: ReactNode } & Record<string, unknown>) => createElement('a', { href, ...rest }, children),
}));

const A = { id: '10000000-0000-4000-8000-0000000000a1', name: 'E2E Center', slug: 'e2e-center' };
const B = { id: '10000000-0000-4000-8000-0000000000b2', name: 'E2E Center B', slug: 'e2e-center-b' };
const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

type Role = 'platform_admin' | 'center_admin';
type Center = typeof A;
const accessState: { role: Role; activeCenter: Center | null; centers: Center[] } = { role: 'center_admin', activeCenter: A, centers: [A] };

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireConsoleAccess: vi.fn(async () => ({
    userId: '00000000-0000-4000-8000-000000000004',
    displayName: 'E2E Admin',
    staleCenter: false,
    ...accessState,
  })),
}));

// ---- fake PostgREST client: only the detail page reads (its own `centers` row); the poster page must not read ----
const fromCalls: string[] = [];
let detailRow: Record<string, unknown> | null = null;
function fakeSupabase() {
  return {
    from(table: string) {
      fromCalls.push(table);
      const settled = Promise.resolve(table === 'centers' ? { data: detailRow, error: null } : { data: [], error: null });
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') return settled.then.bind(settled);
            if (prop === 'maybeSingle' || prop === 'single') return () => settled;
            return () => builder;
          },
        },
      );
      return builder;
    },
  };
}
vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(async () => fakeSupabase()),
  supabaseWithToken: vi.fn(),
  consoleAdmin: vi.fn(async () => {
    throw new Error('poster pages: no console-admin call (read-only feature)');
  }),
}));
import { consoleAdmin, supabaseServer } from '@/lib/supabase-server';

// Detail-page neighbours (unchanged by 13): stubs, so the test reads only the poster section and the page skeleton.
vi.mock('@/components/console/StaffTable', () => ({
  formatAdded: (s: string) => s,
  loadStaffRows: vi.fn(async () => []),
  StaffTable: () => null,
}));
vi.mock('@/components/console/AddPersonDialog', () => ({ AddPersonButton: () => createElement('button', { type: 'button' }, '+ Add center admin') }));
vi.mock('@/components/console/CenterStatusAction', () => ({
  CenterStatusAction: ({ isActive }: { isActive: boolean }) => createElement('button', { type: 'button' }, isActive ? 'Deactivate center' : 'Reactivate center'),
}));

// ---- copy (ux.md §4) ----
const COPY = {
  title: 'Check-in poster · Wellness Pass',
  h1: 'Check-in poster',
  intro: (c: string) => `Members scan this code with the Wellness Pass app to check in at ${c}. Print it and put it up where members arrive.`,
  alt: (c: string) => `Check-in code for ${c}`,
  caption: (c: string, s: string) => `Code for ${c} · Center code: ${s}`,
  says: 'The A5 poster shows the center name, this code, three steps to check in, “Tea + Shake Combo - 1 Credit” and the center code.',
  openPrint: 'Open print page (opens in a new tab)',
  openPrintHint: 'A5 poster, ready to print.',
  downloadPng: 'Download PNG',
  downloadPngHint: (s: string) => `Image file ${s}.png (1024 × 1024 px), for sharing or your own design.`,
  howTo: 'How to print',
  steps: [
    'Select Open print page.',
    'In the new tab, press Ctrl + P (Cmd + P on a Mac).',
    'Choose A5 paper and 100% scale, and turn off headers and footers.',
    'Check that the print preview shows one page with the whole code, then print.',
    'Put the poster up where members arrive, at eye level and out of direct glare. Scan it once with the app to check it works.',
  ],
  note: (c: string) => `The code never changes for ${c}. If a poster is torn or faded, print a new one: old and new posters both work.`,
  offline: 'Connect to the internet to download or print the poster.',
  noCenter: 'No active centers yet. Create a center to get its check-in poster.',
  goToCenters: 'Go to Centers',
  detailH2: 'Check-in poster',
  detailLine: (c: string) => `Members scan this code with the Wellness Pass app to check in at ${c}.`,
  detailPng: 'Download QR poster',
  detailPngHint: (s: string) => `Image file ${s}.png.`,
  detailPrint: 'Open print page (opens in a new tab)',
  detailPrintHint: 'A5 poster. Print at 100% scale on A5 paper.',
} as const;
const pngHref = (id: string) => `/console/poster/png?center=${id}`;
const printHref = (id: string) => `/console/poster/print?center=${id}`;

// ---- modules under test (non-literal specifiers: typecheck and build stay green before they exist) ----
type PosterPageFn = (p?: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactElement>;
type DetailPageFn = (p: { params: Promise<{ slug: string }> }) => Promise<ReactElement>;
const PAGE: string = '@/app/console/poster/page';
const ACTIONS: string = '@/components/console/PosterActions';
const PREVIEW: string = '@/components/console/PosterPreview';
const DETAIL: string = '@/app/console/centers/[slug]/page';

async function posterPage(): Promise<{ Page: PosterPageFn; metadata: unknown }> {
  const m = (await import(/* @vite-ignore */ PAGE)) as { default: PosterPageFn; metadata?: unknown };
  return { Page: m.default, metadata: m.metadata };
}
async function component(spec: string, name: string): Promise<(props: Record<string, unknown>) => ReactNode> {
  const m = (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  const c = m[name] ?? m.default;
  expect(c, `${spec} exports ${name}`).toBeTypeOf('function');
  return c as (props: Record<string, unknown>) => ReactNode;
}
const actions = () => component(ACTIONS, 'PosterActions');
const preview = () => component(PREVIEW, 'PosterPreview');
async function detailPage(): Promise<DetailPageFn> {
  return ((await import(/* @vite-ignore */ DETAIL)) as { default: DetailPageFn }).default;
}

/** Every element of `type` in the tree (walks props.children of the returned elements). */
function findAll(node: ReactNode, type: unknown, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const n of node) findAll(n as ReactNode, type, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  if (node.type === type) out.push(node);
  findAll((node.props as { children?: ReactNode }).children, type, out);
  return out;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const decode = (s: string) =>
  s
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
const textOf = (html: string) => norm(decode(html.replace(/<title>[\s\S]*?<\/title>/gi, ' ').replace(/<[^>]+>/g, ' ')));
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const searchParams = (p: Record<string, string> = {}) => ({ searchParams: Promise.resolve(p) });

type Anchor = { attrs: string; text: string; at: number };
function anchors(html: string): Anchor[] {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((m) => ({ attrs: m[1]!, text: textOf(m[2]!), at: m.index ?? 0 }));
}
function attr(a: Anchor, name: string): string | null {
  const m = a.attrs.match(new RegExp(`\\s${name}(?:="([^"]*)")?(?=\\s|$|/)`));
  return m ? decode(m[1] ?? '') : null;
}
function anchorNamed(html: string, name: string): Anchor {
  const found = anchors(html).filter((a) => a.text === name);
  expect(found, `exactly one link named "${name}"`).toHaveLength(1);
  return found[0]!;
}
/** Text of the element(s) an anchor's aria-describedby points at, joined by a space. */
function description(html: string, a: Anchor): string {
  const ids = (attr(a, 'aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids
    .map((id) => {
      const m = html.match(new RegExp(`<(\\w+)\\b[^>]*\\sid="${escRe(id)}"[^>]*>([\\s\\S]*?)</\\1>`));
      return m ? textOf(m[2]!) : `(no element with id ${id})`;
    })
    .join(' ');
}

beforeEach(() => {
  vi.clearAllMocks();
  fromCalls.length = 0;
  accessState.role = 'center_admin';
  accessState.activeCenter = A;
  accessState.centers = [A];
  detailRow = null;
});

// =====================================================================================================================
// /console/poster (P4)
// =====================================================================================================================
describe('Check-in poster page /console/poster (13 P4; AC-6, UX-AC-4, UX-AC-11)', () => {
  it('exports metadata.title "Check-in poster · Wellness Pass" (C-3)', async () => {
    const { metadata } = await posterPage();
    expect((metadata as { title?: unknown } | undefined)?.title).toBe(COPY.title);
  });

  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`${role}, active center E2E Center → one PosterPreview {centerId, name, slug} and one PosterActions variant "page" {centerId, slug} for that center; no DB read, no write`, async () => {
      accessState.role = role;
      accessState.centers = role === 'platform_admin' ? [A, B] : [A];
      const [{ Page }, PosterPreview, PosterActions] = [await posterPage(), await preview(), await actions()];
      const tree = await Page(searchParams());
      const previews = findAll(tree, PosterPreview);
      expect(previews, 'exactly one PosterPreview').toHaveLength(1);
      expect(previews[0]!.props).toMatchObject({ centerId: A.id, name: A.name, slug: A.slug });
      const acts = findAll(tree, PosterActions);
      expect(acts, 'exactly one PosterActions').toHaveLength(1);
      expect(acts[0]!.props).toMatchObject({ variant: 'page', centerId: A.id, slug: A.slug });
      const json = JSON.stringify([previews[0]!.props, acts[0]!.props]);
      expect([...new Set(json.match(UUID_G) ?? [])], 'no id but the active center id reaches the client').toEqual([A.id]);
      expect(fromCalls, 'no DB read beyond admission').toEqual([]);
      expect(supabaseServer).not.toHaveBeenCalled();
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  it('success markup: title, one h1 (tabIndex -1, first heading), intro, preview box (testid, 240 px box, img alt/src, caption), C-8, the two actions in order with hints, How to print (5 steps), note — in reading order', async () => {
    const { Page } = await posterPage();
    const html = renderToStaticMarkup(await Page(searchParams()));
    const text = textOf(html);

    expect([...html.matchAll(/<title>([\s\S]*?)<\/title>/gi)].map((m) => decode(m[1]!)), 'one <title>').toEqual([COPY.title]);
    const h1s = [...html.matchAll(/<h1\b([^>]*)>([\s\S]*?)<\/h1>/gi)];
    expect(h1s.map((m) => textOf(m[2]!)), 'exactly one h1').toEqual([COPY.h1]);
    expect(h1s[0]![1], 'h1 tabIndex -1').toMatch(/tabindex="-1"/);
    const firstHeading = html.match(/<h[1-6]\b/i);
    expect(firstHeading?.[0], 'the h1 is the first heading').toBe('<h1');

    expect(text).toContain(COPY.intro(A.name));
    expect(html, 'preview box carries data-testid="poster-preview"').toMatch(/data-testid="poster-preview"/);
    const imgs = [...html.matchAll(/<img\b([^>]*)>/gi)].map((m) => m[1]!);
    expect(imgs, 'one image: the code preview').toHaveLength(1);
    expect(decode(imgs[0]!.match(/\salt="([^"]*)"/)?.[1] ?? '(none)'), 'alt C-6').toBe(COPY.alt(A.name));
    expect(decode(imgs[0]!.match(/\ssrc="([^"]*)"/)?.[1] ?? '(none)'), 'src = the PNG route for the active center').toBe(pngHref(A.id));
    expect(text).toContain(COPY.caption(A.name, A.slug));
    expect(text).toContain(COPY.says);

    const print = anchorNamed(html, COPY.openPrint);
    expect(attr(print, 'href'), 'print href names the active center id (D-30)').toBe(printHref(A.id));
    expect(attr(print, 'target')).toBe('_blank');
    expect(attr(print, 'rel') ?? '', 'rel contains noopener').toMatch(/(^|\s)noopener(\s|$)/);
    expect(description(html, print), 'hint C-10 via aria-describedby').toBe(COPY.openPrintHint);
    const png = anchorNamed(html, COPY.downloadPng);
    expect(attr(png, 'href'), 'PNG href names the active center id (D-30)').toBe(pngHref(A.id));
    expect(attr(png, 'download'), 'PNG link has the download attribute').not.toBeNull();
    expect(attr(png, 'target'), 'download stays in this tab').toBeNull();
    expect(description(html, png), 'hint C-12 via aria-describedby').toBe(COPY.downloadPngHint(A.slug));
    expect(print.at, '"Open print page" before "Download PNG" (primary first)').toBeLessThan(png.at);

    expect([...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => textOf(m[1]!)), 'h2 "How to print"').toContain(COPY.howTo);
    const ol = html.match(/<ol\b[^>]*>([\s\S]*?)<\/ol>/i);
    expect(ol, 'an <ol> for the steps').not.toBeNull();
    expect([...ol![1]!.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => textOf(m[1]!)), 'the five steps C-14..C-18 in order').toEqual([...COPY.steps]);
    expect(text).toContain(COPY.note(A.name));

    const order = [
      html.indexOf('data-testid="poster-preview"'),
      print.at,
      png.at,
      html.search(/<h2\b[^>]*>\s*How to print/),
      html.indexOf('The code never changes for'),
    ];
    expect(order.every((x) => x >= 0), `all parts present ${order.join(',')}`).toBe(true);
    expect([...order].sort((x, y) => x - y), 'preview → Open print page → Download PNG → How to print → note').toEqual(order);
    expect(text.indexOf(COPY.intro(A.name)), 'intro before the preview').toBeLessThan(text.indexOf(COPY.caption(A.name, A.slug)));

    expect(text, 'online on first render: no offline line').not.toContain(COPY.offline);
    expect(html, 'no button: links only (read-only page)').not.toMatch(/<button\b/i);
    expect(html, 'no form').not.toMatch(/<form\b/i);
    expect(text, 'no "free" (09 combo-copy scan)').not.toMatch(/\bfree\b/i);
    expect(text, 'no "shake credit"').not.toMatch(/shake credit/i);
    expect(html, 'no phone').not.toMatch(/90000|\+91/);
  });

  it('platform admin whose active center is E2E Center B → the page, preview and both actions name B only (cookie = UI preference)', async () => {
    accessState.role = 'platform_admin';
    accessState.activeCenter = B;
    accessState.centers = [A, B];
    const { Page } = await posterPage();
    const html = renderToStaticMarkup(await Page(searchParams()));
    const text = textOf(html);
    expect(text).toContain(COPY.intro(B.name));
    expect(text).toContain(COPY.caption(B.name, B.slug));
    expect(attr(anchorNamed(html, COPY.openPrint), 'href')).toBe(printHref(B.id));
    expect(attr(anchorNamed(html, COPY.downloadPng), 'href')).toBe(pngHref(B.id));
    expect(html, 'no other center id').not.toContain(A.id);
    expect([...new Set(html.match(UUID_G) ?? [])].filter((u) => u !== B.id), 'no UUID but B').toEqual([]);
  });

  it('URL params are ignored: ?center=<another id> never changes the center and is not echoed (D-30)', async () => {
    const { Page } = await posterPage();
    const html = renderToStaticMarkup(await Page(searchParams({ center: B.id, centerId: B.id, slug: B.slug })));
    expect(attr(anchorNamed(html, COPY.openPrint), 'href')).toBe(printHref(A.id));
    expect(attr(anchorNamed(html, COPY.downloadPng), 'href')).toBe(pngHref(A.id));
    expect(html).not.toContain(B.id);
    expect(html).not.toContain(B.slug);
  });

  it('UX-AC-11: no active center (platform admin, no active centers) → title, h1, dashed card C-23 + "Go to Centers" → /console/centers; no preview, no actions, no How to print, no read', async () => {
    accessState.role = 'platform_admin';
    accessState.activeCenter = null;
    accessState.centers = [];
    const [{ Page }, PosterPreview, PosterActions] = [await posterPage(), await preview(), await actions()];
    const tree = await Page(searchParams());
    expect(findAll(tree, PosterPreview), 'no PosterPreview').toHaveLength(0);
    expect(findAll(tree, PosterActions), 'no PosterActions').toHaveLength(0);
    const html = renderToStaticMarkup(tree);
    const text = textOf(html);
    expect([...html.matchAll(/<title>([\s\S]*?)<\/title>/gi)].map((m) => decode(m[1]!))).toEqual([COPY.title]);
    expect([...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => textOf(m[1]!))).toEqual([COPY.h1]);
    expect(html).toMatch(/<h1[^>]*tabindex="-1"/);
    expect(text).toContain(COPY.noCenter);
    const links = anchors(html);
    expect(links.map((a) => [a.text, attr(a, 'href')]), 'one link: Go to Centers').toEqual([[COPY.goToCenters, '/console/centers']]);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toContain('poster-preview');
    expect(html).not.toContain('/console/poster/');
    for (const s of [COPY.openPrint, COPY.downloadPng, COPY.howTo, 'Center code:']) expect(text, `no "${s}"`).not.toContain(s);
    expect(fromCalls).toEqual([]);
  });
});

// =====================================================================================================================
// The two client components on their own (ux.md §2a, §2d, §3)
// =====================================================================================================================
describe('PosterActions / PosterPreview (13 P4/P5; ux.md §2a 3, §3 3)', () => {
  it('variant "detail": "Download QR poster" (PNG, download, hint C-32) then "Open print page (opens in a new tab)" (new tab, hint C-34); no offline line', async () => {
    const PosterActions = await actions();
    const html = renderToStaticMarkup(createElement(PosterActions, { variant: 'detail', centerId: A.id, slug: A.slug }));
    const png = anchorNamed(html, COPY.detailPng);
    expect(attr(png, 'href')).toBe(pngHref(A.id));
    expect(attr(png, 'download')).not.toBeNull();
    expect(description(html, png)).toBe(COPY.detailPngHint(A.slug));
    const print = anchorNamed(html, COPY.detailPrint);
    expect(attr(print, 'href')).toBe(printHref(A.id));
    expect(attr(print, 'target')).toBe('_blank');
    expect(attr(print, 'rel') ?? '').toMatch(/(^|\s)noopener(\s|$)/);
    expect(description(html, print)).toBe(COPY.detailPrintHint);
    expect(png.at, '"Download QR poster" first (ux §3 order)').toBeLessThan(print.at);
    expect(anchors(html), 'exactly two links').toHaveLength(2);
    expect(textOf(html)).not.toContain(COPY.offline);
    expect(html, 'no "Download PNG" label on the detail variant').not.toContain(COPY.downloadPng);
  });

  it('variant "page": "Open print page (opens in a new tab)" then "Download PNG", hints C-10 / C-12; exactly two links', async () => {
    const PosterActions = await actions();
    const html = renderToStaticMarkup(createElement(PosterActions, { variant: 'page', centerId: B.id, slug: B.slug }));
    const print = anchorNamed(html, COPY.openPrint);
    const png = anchorNamed(html, COPY.downloadPng);
    expect(attr(print, 'href')).toBe(printHref(B.id));
    expect(attr(png, 'href')).toBe(pngHref(B.id));
    expect(description(html, print)).toBe(COPY.openPrintHint);
    expect(description(html, png)).toBe(COPY.downloadPngHint(B.slug));
    expect(print.at).toBeLessThan(png.at);
    expect(anchors(html)).toHaveLength(2);
    expect(html, 'online on first render: no aria-disabled').not.toMatch(/aria-disabled="true"/);
  });

  it('PosterPreview: box data-testid="poster-preview" holding the img (alt C-6, src = PNG route) and the caption C-7; no alert on first render', async () => {
    const PosterPreview = await preview();
    const html = renderToStaticMarkup(createElement(PosterPreview, { centerId: A.id, name: A.name, slug: A.slug }));
    const box = html.indexOf('data-testid="poster-preview"');
    const img = html.search(/<img\b/i);
    expect(box, 'preview box present').toBeGreaterThanOrEqual(0);
    expect(img, 'img inside / after the box').toBeGreaterThan(box);
    expect(html).toContain(`alt="${COPY.alt(A.name)}"`);
    expect(html).toContain(`src="${pngHref(A.id)}"`);
    expect(textOf(html)).toContain(COPY.caption(A.name, A.slug));
    expect(html, 'no error card before the image fails').not.toMatch(/role="alert"/);
  });
});

// =====================================================================================================================
// /console/centers/[slug] poster section (P5)
// =====================================================================================================================
const detailFor = (c: Center, isActive: boolean) => ({
  id: c.id,
  slug: c.slug,
  name: c.name,
  location: null,
  timezone: 'Asia/Kolkata',
  is_active: isActive,
  created_at: '2026-12-01T00:00:00Z',
});
const slugParams = (slug: string) => ({ params: Promise.resolve({ slug }) });

describe('Center detail page: poster section (13 P5; AC-8, AC-9, UX-AC-12)', () => {
  it('active center E2E Center, platform admin whose active center is E2E Center B → h2 "Check-in poster" between the details list and "Center admins", line C-30, one PosterActions variant "detail" for this page\'s center; no preview', async () => {
    accessState.role = 'platform_admin';
    accessState.activeCenter = B;
    accessState.centers = [A, B];
    detailRow = detailFor(A, true);
    const [Detail, PosterActions, PosterPreview] = [await detailPage(), await actions(), await preview()];
    const tree = await Detail(slugParams(A.slug));
    const acts = findAll(tree, PosterActions);
    expect(acts, 'exactly one PosterActions').toHaveLength(1);
    expect(acts[0]!.props).toMatchObject({ variant: 'detail', centerId: A.id, slug: A.slug });
    expect(findAll(tree, PosterPreview), 'no preview on the detail page').toHaveLength(0);

    const html = renderToStaticMarkup(tree);
    const h2s = [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => ({ t: textOf(m[1]!), at: m.index ?? 0 }));
    const poster = h2s.filter((h) => h.t === COPY.detailH2);
    expect(poster, 'one h2 "Check-in poster"').toHaveLength(1);
    const admins = h2s.find((h) => h.t === 'Center admins');
    expect(admins, 'h2 "Center admins" kept').toBeDefined();
    expect(html.indexOf('</dl>'), 'after the details list').toBeLessThan(poster[0]!.at);
    expect(poster[0]!.at, 'before "Center admins"').toBeLessThan(admins!.at);
    expect(textOf(html)).toContain(COPY.detailLine(A.name));
    expect(attr(anchorNamed(html, COPY.detailPng), 'href'), 'PNG names this page\'s center, not the cookie').toBe(pngHref(A.id));
    expect(attr(anchorNamed(html, COPY.detailPrint), 'href'), 'print names this page\'s center, not the cookie').toBe(printHref(A.id));
    expect(html, 'the active-center cookie\'s center never appears').not.toContain(B.id);
    expect(html).not.toMatch(/<img\b/i);
  });

  it('pin: inactive center → no "Check-in poster" heading, no "Download QR poster", no "Open print page", no poster URL (green on arrival)', async () => {
    accessState.role = 'platform_admin';
    accessState.centers = [B];
    accessState.activeCenter = B;
    detailRow = detailFor(A, false);
    const Detail = await detailPage();
    const html = renderToStaticMarkup(await Detail(slugParams(A.slug)));
    const text = textOf(html);
    expect(text, 'the page rendered the inactive center').toContain("This center is inactive. Its staff and admins can't use it.");
    expect([...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => textOf(m[1]!))).not.toContain(COPY.detailH2);
    for (const s of [COPY.detailPng, 'Open print page', COPY.detailLine(A.name)]) expect(text, `no "${s}"`).not.toContain(s);
    expect(html).not.toContain('/console/poster');
  });

  it('pin: a center admin opening the detail page is still redirected to /console (green on arrival)', async () => {
    accessState.role = 'center_admin';
    detailRow = detailFor(A, true);
    const Detail = await detailPage();
    await expect(Detail(slugParams(A.slug))).rejects.toThrow('NEXT_REDIRECT /console');
  });
});
