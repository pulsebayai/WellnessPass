// 08-B B8 (batch W2) — the server page `/console/menu` (plan B8 interfaces; spec-08b API §3, FR, AC-B15 (page half);
// ux-08b.md §2, §2c "Read failed" and "No active center"; Test strategy §3 row B15 (vt menu-page), §3a UX-AC-B15
// read-failed card).
// Page contract (plan B8, P-B6): `requireConsoleAccess()`; no active center → h1 "Drinks menu" + "No active centers yet.
// Create a center to set up its menu." + link "Go to Centers" (/console/centers), no read; else
// `loadMenu(access.activeCenter.id)`; null → h1 + intro + "! We couldn't load the menu." (role="alert") + "Try again"
// (same URL), no sections; else `<MenuEditor centerId centerName rows role />` with props exactly these four.
// Harness: the `ops-pages.test.ts` pattern (server page called as an async function with `requireConsoleAccess` mocked;
// element tree walked through `props.children`; states without the client editor rendered with react-dom/server).
// `loadMenu` is mocked per case (its own behaviour is pinned by `menu-query.test.ts`).
// Copy typed from ux-08b.md §7 (never imported). Fixture-style ids and names only.
// Red at the test commit: `app/console/menu/page.tsx` and `components/console/MenuEditor.tsx` do not exist
// ("Cannot find module" from load()).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/console/menu',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

const A = { id: '10000000-0000-4000-8000-0000000000a1', name: 'E2E Center', slug: 'e2e-center' };
const B = { id: '10000000-0000-4000-8000-0000000000b2', name: 'E2E Center B', slug: 'e2e-center-b' };
const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

type Role = 'platform_admin' | 'center_admin';
const accessState: { role: Role; activeCenter: typeof A | null; centers: (typeof A)[] } = { role: 'center_admin', activeCenter: A, centers: [A] };

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireConsoleAccess: vi.fn(async () => ({
    userId: '00000000-0000-4000-8000-000000000003',
    displayName: 'E2E Admin',
    staleCenter: false,
    ...accessState,
  })),
}));

vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(async () => {
    throw new Error('menu page: no direct Supabase read (the page reads through loadMenu)');
  }),
  supabaseWithToken: vi.fn(),
  consoleAdmin: vi.fn(),
}));

vi.mock('@/lib/menu-query', () => ({ loadMenu: vi.fn(async () => null) }));
import { loadMenu } from '@/lib/menu-query';

vi.mock('@/app/console/actions', () => ({
  addMenuItem: vi.fn(),
  renameMenuItem: vi.fn(),
  setMenuItemActive: vi.fn(),
  reorderMenuItems: vi.fn(),
}));

// ---- local copy of MenuRow (API §4; never imported) ----
type Row = { id: string; kind: 'tea_flavor' | 'tea_temperature' | 'shake'; label: string; sortOrder: number; isActive: boolean };
const ROWS: Row[] = [
  { id: '30000000-0000-4000-8000-000000000001', kind: 'tea_flavor', label: 'Ginger', sortOrder: 0, isActive: true },
  { id: '30000000-0000-4000-8000-000000000002', kind: 'tea_flavor', label: 'Peach', sortOrder: 1, isActive: false },
  { id: '30000000-0000-4000-8000-000000000003', kind: 'tea_temperature', label: 'Hot', sortOrder: 0, isActive: true },
  { id: '30000000-0000-4000-8000-000000000004', kind: 'shake', label: 'Vanilla', sortOrder: 0, isActive: true },
];

const COPY = {
  h1: 'Drinks menu',
  intro: (c: string) =>
    `What members and staff can order at ${c}. Items are listed in the order members see them. Changes show the next time someone opens the order screen; orders already placed keep their names.`,
  loadError: "We couldn't load the menu.",
  tryAgain: 'Try again',
  noCenter: 'No active centers yet. Create a center to set up its menu.',
  goToCenters: 'Go to Centers',
  sections: ['Tea flavors', 'Tea temperatures', 'Shakes', 'Shake ice'], // 10: + Shake ice (approved l.88 edit)
};

// ---- modules under test (non-literal specifiers: typecheck and build stay green before they exist) ----
type PageFn = (p: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactElement>;
const PAGE: string = '@/app/console/menu/page';
const EDITOR: string = '@/components/console/MenuEditor';
async function page(): Promise<PageFn> {
  return ((await import(/* @vite-ignore */ PAGE)) as { default: PageFn }).default;
}
async function editor(): Promise<unknown> {
  const m = (await import(/* @vite-ignore */ EDITOR)) as Record<string, unknown>;
  const c = m.MenuEditor ?? m.default;
  expect(c, `${EDITOR} exports MenuEditor`).toBeTypeOf('function');
  return c;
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
const textOf = (html: string) =>
  norm(html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
const params = (p: Record<string, string> = {}) => ({ searchParams: Promise.resolve(p) });

beforeEach(() => {
  vi.clearAllMocks();
  accessState.role = 'center_admin';
  accessState.activeCenter = A;
  accessState.centers = [A];
});

describe('Drinks menu page /console/menu (B8, AC-B15 page half)', () => {
  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`${role}: loadMenu(active center id) once; MenuEditor with props exactly {centerId, centerName, rows, role} (P-B6)`, async () => {
      accessState.role = role;
      vi.mocked(loadMenu).mockResolvedValueOnce(structuredClone(ROWS) as never);
      const [Page, MenuEditor] = [await page(), await editor()];
      const tree = await Page(params());
      expect(vi.mocked(loadMenu).mock.calls, 'one read, for the active center').toEqual([[A.id]]);
      const editors = findAll(tree, MenuEditor);
      expect(editors, 'exactly one MenuEditor').toHaveLength(1);
      const props = editors[0]!.props as Record<string, unknown>;
      expect(Object.keys(props).sort()).toEqual(['centerId', 'centerName', 'role', 'rows']);
      expect(props.centerId).toBe(A.id);
      expect(props.centerName).toBe(A.name);
      expect(props.role).toBe(role);
      expect(props.rows, 'the loader rows, unchanged').toEqual(ROWS);
      const json = JSON.stringify(props) + String(editors[0]!.key ?? '');
      const allowed = new Set([A.id, ...ROWS.map((r) => r.id)]);
      expect([...new Set(json.match(UUID_G) ?? [])].filter((u) => !allowed.has(u)), 'no UUID but the center id and item ids').toEqual([]);
      expect(json, 'no menu code reaches the client').not.toMatch(/"code"/);
    });
  }

  it('platform admin whose active center is B → reads B and passes B (never a fallback)', async () => {
    accessState.role = 'platform_admin';
    accessState.activeCenter = B;
    accessState.centers = [A, B];
    vi.mocked(loadMenu).mockResolvedValueOnce([] as never);
    const [Page, MenuEditor] = [await page(), await editor()];
    const tree = await Page(params());
    expect(vi.mocked(loadMenu).mock.calls).toEqual([[B.id]]);
    const props = findAll(tree, MenuEditor)[0]!.props as Record<string, unknown>;
    expect(props.centerId).toBe(B.id);
    expect(props.centerName).toBe(B.name);
    expect(props.rows, 'an empty menu is a success (empty cards), not an error').toEqual([]);
  });

  it('URL params are ignored: ?center=<another id> never changes the read and is not echoed (D-30)', async () => {
    vi.mocked(loadMenu).mockResolvedValueOnce(structuredClone(ROWS) as never);
    const [Page, MenuEditor] = [await page(), await editor()];
    const tree = await Page(params({ center: B.id, centerId: B.id }));
    expect(vi.mocked(loadMenu).mock.calls).toEqual([[A.id]]);
    expect(JSON.stringify(findAll(tree, MenuEditor)[0]!.props)).not.toContain(B.id);
  });

  it('loadMenu null → h1 "Drinks menu", the intro, "! We couldn\'t load the menu." (role="alert") + "Try again" → /console/menu; no editor, no sections (UX-AC-B15)', async () => {
    vi.mocked(loadMenu).mockResolvedValueOnce(null as never);
    const [Page, MenuEditor] = [await page(), await editor()];
    const tree = await Page(params());
    expect(findAll(tree, MenuEditor), 'no client editor on a failed read').toHaveLength(0);
    const html = renderToStaticMarkup(tree);
    const text = textOf(html);
    expect(html, 'h1 "Drinks menu"').toMatch(/<h1[^>]*>\s*Drinks menu\s*<\/h1>/);
    expect(html, 'h1 tabIndex -1').toMatch(/<h1[^>]*tabindex="-1"/);
    expect(text).toContain(COPY.intro(A.name));
    expect(text).toContain(COPY.loadError);
    expect(html, 'the card is an alert').toMatch(/role="alert"[^>]*>[\s\S]*We couldn(&#x27;|')t load the menu\./);
    expect(html, '"Try again" links to the same URL').toMatch(/<a[^>]*href="\/console\/menu"[^>]*>\s*Try again\s*<\/a>/);
    expect(html, 'the "!" is aria-hidden').toMatch(/<span[^>]*aria-hidden="true"[^>]*>!\s*<\/span>/);
    for (const s of COPY.sections) expect(text, `no section "${s}"`).not.toContain(s);
    expect(html).not.toContain('<ol');
  });

  it('no active center (platform admin, no active centers) → h1 + "No active centers yet. Create a center to set up its menu." + "Go to Centers"; no read', async () => {
    accessState.role = 'platform_admin';
    accessState.activeCenter = null;
    accessState.centers = [];
    const [Page, MenuEditor] = [await page(), await editor()];
    const tree = await Page(params());
    expect(loadMenu).not.toHaveBeenCalled();
    expect(findAll(tree, MenuEditor)).toHaveLength(0);
    const html = renderToStaticMarkup(tree);
    const text = textOf(html);
    expect(html).toMatch(/<h1[^>]*>\s*Drinks menu\s*<\/h1>/);
    expect(text).toContain(COPY.noCenter);
    expect(html).toMatch(/<a[^>]*href="\/console\/centers"[^>]*>\s*Go to Centers\s*<\/a>/);
    for (const s of COPY.sections) expect(text).not.toContain(s);
  });
});
