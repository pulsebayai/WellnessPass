// 08-A A10 — server pages of the console Queue (spec API §1a last bullets, FR-2, FR-3, NFR Security; AC-A2 (props),
// AC-A7 (no timezone fallback), UX §1c states; Test strategy §3 rows A2, A7 and §3a A11). Appended by A11 (counts page)
// and A13 (settings page).
// Harness (`audit-filters-props.test.ts` pattern): the server page is called as an async function with
// `requireConsoleAccess` mocked; its element tree is walked through `props.children`. States without a client
// component are rendered with react-dom/server to read their copy. `loadQueueMonitor` is the real A7 loader wrapped in
// a spy (fake `supabaseServer`), so the unreadable-timezone case runs the real FR-2 path.
// Monitor page contract (API §1a): `requireConsoleAccess()`; no active center → "No active centers yet. Create a center
// to see its queue." + "Go to Centers" (no loader call, no tabs); else `loadQueueMonitor(access.activeCenter.id)`;
// null → "We couldn't load the queue." card (role="alert") + "Try again" (same URL), no tables; else
// `<QueueTabs current="live" />` + `<QueueMonitor centerId centerName snapshot />` with props exactly these three.
// Copy typed from ux-08a.md §7 (never imported). Fixture-style ids and names only.
// Red at the test commit: `app/console/queue/page.tsx`, `components/console/QueueMonitor.tsx` and
// `components/console/QueueTabs.tsx` do not exist ("Cannot find module" from load()).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/console/queue',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

const A = { id: '10000000-0000-4000-8000-0000000000a1', name: 'E2E Center', slug: 'e2e-center' };
const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

type Role = 'platform_admin' | 'center_admin';
const accessState: { role: Role; activeCenter: typeof A | null; centers: (typeof A)[] } = {
  role: 'center_admin',
  activeCenter: A,
  centers: [A],
};

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireConsoleAccess: vi.fn(async () => ({
    userId: '00000000-0000-4000-8000-000000000003',
    displayName: 'E2E Admin',
    staleCenter: false,
    ...accessState,
  })),
}));

// ---- fake PostgREST client: records every request; replies per table ----
const fromCalls: string[] = [];
let centersReply: { data: unknown; error: { message: string } | null } = { data: { timezone: 'Asia/Kolkata' }, error: null };
function fakeSupabase() {
  return {
    from(table: string) {
      fromCalls.push(table);
      const reply = table === 'centers' ? centersReply : { data: [], error: null };
      const settled = Promise.resolve(reply);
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
  consoleAdmin: vi.fn(),
}));

vi.mock('@/lib/queue-monitor-query', async (importOriginal) => {
  const real = await importOriginal<{ loadQueueMonitor: (id: string) => Promise<unknown> }>();
  return { ...real, loadQueueMonitor: vi.fn(real.loadQueueMonitor) };
});
import { loadQueueMonitor } from '@/lib/queue-monitor-query';

// ---- local copy of the API §1 snapshot (never imported) ----
type MonitorRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: 'tea' | 'shake'; state: 'queued' | 'preparing'; queuedAt: string };
type MonitorSnapshot = {
  serviceDay: string;
  serverNow: string;
  timezone: string;
  tea: MonitorRow[];
  shake: MonitorRow[];
  open: { tea: { queued: number; preparing: number }; shake: { queued: number; preparing: number } };
  context: { teaServed: number; shakeLocked: number };
};
const SNAPSHOT: MonitorSnapshot = {
  serviceDay: '2026-12-16',
  serverNow: '2026-12-16T05:12:00.000Z',
  timezone: 'Asia/Kolkata',
  tea: [{ tokenNo: 15, visitKind: 'guest', kind: 'tea', state: 'queued', queuedAt: '2026-12-16T05:00:00+00:00' }],
  shake: [],
  open: { tea: { queued: 1, preparing: 0 }, shake: { queued: 0, preparing: 0 } },
  context: { teaServed: 0, shakeLocked: 1 },
};

// ---- modules under test (non-literal specifiers: typecheck and build stay green before they exist) ----
type PageFn = (p: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactElement>;
const MONITOR_PAGE: string = '@/app/console/queue/page';
const MONITOR_COMPONENT: string = '@/components/console/QueueMonitor';
const TABS_COMPONENT: string = '@/components/console/QueueTabs';
async function monitorPage(): Promise<PageFn> {
  return ((await import(/* @vite-ignore */ MONITOR_PAGE)) as { default: PageFn }).default;
}
/** The component export (named, as every console component; default accepted). */
async function component(spec: string, name: string): Promise<unknown> {
  const m = (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  const c = m[name] ?? m.default;
  expect(c, `${spec} exports ${name}`).toBeTypeOf('function');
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
/** Visible text of static markup (tags dropped, entities decoded for the few the copy uses). */
const textOf = (html: string) =>
  norm(html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
const params = (p: Record<string, string> = {}) => ({ searchParams: Promise.resolve(p) });

beforeEach(() => {
  vi.clearAllMocks();
  fromCalls.length = 0;
  centersReply = { data: { timezone: 'Asia/Kolkata' }, error: null };
  accessState.role = 'center_admin';
  accessState.activeCenter = A;
  accessState.centers = [A];
});

describe('Queue monitor page /console/queue (A10)', () => {
  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`${role}: renders QueueTabs {current:"live"} and QueueMonitor with props exactly {centerId, centerName, snapshot} (AC-A2)`, async () => {
      accessState.role = role;
      vi.mocked(loadQueueMonitor).mockResolvedValueOnce(structuredClone(SNAPSHOT) as never);
      const [Page, QueueMonitor, QueueTabs] = [await monitorPage(), await component(MONITOR_COMPONENT, 'QueueMonitor'), await component(TABS_COMPONENT, 'QueueTabs')];
      const tree = await Page(params());

      expect(vi.mocked(loadQueueMonitor).mock.calls, 'loader called once with the active center id').toEqual([[A.id]]);
      const monitors = findAll(tree, QueueMonitor);
      expect(monitors, 'exactly one QueueMonitor').toHaveLength(1);
      const props = monitors[0]!.props as Record<string, unknown>;
      expect(Object.keys(props).sort(), 'props exactly centerId, centerName, snapshot').toEqual(['centerId', 'centerName', 'snapshot']);
      expect(props.centerId).toBe(A.id);
      expect(props.centerName).toBe(A.name);
      expect(props.snapshot).toEqual(SNAPSHOT);

      const json = JSON.stringify(props) + String(monitors[0]!.key ?? '');
      expect(new Set(json.match(UUID_G) ?? []), 'the only UUID in the client props/key is the center id (T-A10)').toEqual(new Set([A.id]));

      const tabs = findAll(tree, QueueTabs);
      expect(tabs, 'exactly one QueueTabs').toHaveLength(1);
      expect(tabs[0]!.props, 'QueueTabs props exactly {current:"live"}').toEqual({ current: 'live' });
    });
  }

  it('loader null → card "We couldn\'t load the queue." (role="alert") + "Try again" → /console/queue; no QueueMonitor, no tabs, no table, no "Refresh now" (UX-AC-A11, UX §12 3)', async () => {
    vi.mocked(loadQueueMonitor).mockResolvedValueOnce(null as never);
    const [Page, QueueMonitor, QueueTabs] = [await monitorPage(), await component(MONITOR_COMPONENT, 'QueueMonitor'), await component(TABS_COMPONENT, 'QueueTabs')];
    const tree = await Page(params());
    expect(findAll(tree, QueueMonitor), 'no client monitor on a failed first read').toHaveLength(0);
    expect(findAll(tree, QueueTabs), 'designer §12 3: tabs only on a successful first read').toHaveLength(0);
    const html = renderToStaticMarkup(tree);
    const text = textOf(html);
    expect(text).toContain("We couldn't load the queue.");
    expect(html, 'the card is an alert').toMatch(/role="alert"[^>]*>[\s\S]*We couldn(&#x27;|')t load the queue\./);
    expect(html, '"Try again" links to the same URL').toMatch(/<a[^>]*href="\/console\/queue"[^>]*>\s*Try again\s*<\/a>/);
    expect(html, 'no table').not.toContain('<table');
    expect(text, 'no refresh row').not.toContain('Refresh now');
  });

  it('unreadable center timezone (real loader, FR-2: no Asia/Kolkata fallback) → the couldn\'t-load card and no visits request (AC-A7)', async () => {
    for (const tz of ['', 'Not/AZone', null]) {
      fromCalls.length = 0;
      centersReply = { data: { timezone: tz }, error: null };
      const Page = await monitorPage();
      const html = renderToStaticMarkup(await Page(params()));
      expect(textOf(html), `timezone ${JSON.stringify(tz)}: error card`).toContain("We couldn't load the queue.");
      expect(fromCalls, `timezone ${JSON.stringify(tz)}: only the centers read, no visits read with a guessed day`).toEqual(['centers']);
    }
  });

  it('no active center (platform admin, no active centers) → "No active centers yet. Create a center to see its queue." + "Go to Centers"; no loader call, no tabs', async () => {
    accessState.role = 'platform_admin';
    accessState.activeCenter = null;
    accessState.centers = [];
    const [Page, QueueTabs, QueueMonitor] = [await monitorPage(), await component(TABS_COMPONENT, 'QueueTabs'), await component(MONITOR_COMPONENT, 'QueueMonitor')];
    const tree = await Page(params());
    expect(loadQueueMonitor).not.toHaveBeenCalled();
    expect(fromCalls, 'no read at all').toEqual([]);
    expect(findAll(tree, QueueTabs), 'no tabs').toHaveLength(0);
    expect(findAll(tree, QueueMonitor), 'no monitor').toHaveLength(0);
    const html = renderToStaticMarkup(tree);
    const text = textOf(html);
    expect(text).toContain('No active centers yet. Create a center to see its queue.');
    expect(html).toMatch(/<a[^>]*href="\/console\/centers"[^>]*>\s*Go to Centers\s*<\/a>/);
    expect(text, 'no tab labels').not.toMatch(/Live queue|Daily counts/);
  });

  it('URL params are ignored: ?center=<another id> never changes the center read (D-30) and is not echoed', async () => {
    const other = '10000000-0000-4000-8000-0000000000b2';
    vi.mocked(loadQueueMonitor).mockResolvedValueOnce(structuredClone(SNAPSHOT) as never);
    const [Page, QueueMonitor] = [await monitorPage(), await component(MONITOR_COMPONENT, 'QueueMonitor')];
    const tree = await Page(params({ center: other }));
    expect(vi.mocked(loadQueueMonitor).mock.calls).toEqual([[A.id]]);
    const props = findAll(tree, QueueMonitor)[0]!.props as Record<string, unknown>;
    expect(JSON.stringify(props)).not.toContain(other);
  });
});
