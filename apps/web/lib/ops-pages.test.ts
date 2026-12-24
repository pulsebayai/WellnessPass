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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Fragment, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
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

// A11: the real A9 counts loader wrapped in a spy (loadCenterTimezone stays real, through the fake client).
vi.mock('@/lib/daily-counts-query', async (importOriginal) => {
  const real = await importOriginal<{ loadDailyCounts: (id: string, day: string) => Promise<unknown> }>();
  return { ...real, loadDailyCounts: vi.fn(real.loadDailyCounts) };
});
import { loadDailyCounts } from '@/lib/daily-counts-query';

// A12: the centers list loader (A6) mocked per case; the "+ New center" client dialog stubbed.
// `loadCenters` is refused here: CentersSection must read through `loadCentersList(showInactive)` (plan A12, P-A3).
vi.mock('@/lib/centers-query', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadCentersList: vi.fn(async () => null),
  loadCenters: vi.fn(async () => {
    throw new Error('08 centers result line not built: CentersSection calls loadCenters(), not loadCentersList(showInactive) (plan A12)');
  }),
}));
import { loadCentersList } from '@/lib/centers-query';
vi.mock('@/components/console/NewCenterDialog', () => ({ NewCenterButton: () => null }));

// ---- local copy of the API §1 snapshot (never imported) ----
type MonitorRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: 'tea' | 'shake'; state: 'queued' | 'preparing' | 'ready'; queuedAt: string };
type MonitorSnapshot = {
  serviceDay: string;
  serverNow: string;
  timezone: string;
  tea: MonitorRow[];
  shake: MonitorRow[];
  open: { tea: { queued: number; preparing: number; ready: number }; shake: { queued: number; preparing: number; ready: number } };
  context: { teaServed: number; shakeLocked: number };
};
const SNAPSHOT: MonitorSnapshot = {
  serviceDay: '2026-12-16',
  serverNow: '2026-12-16T05:12:00.000Z',
  timezone: 'Asia/Kolkata',
  tea: [{ tokenNo: 15, visitKind: 'guest', kind: 'tea', state: 'queued', queuedAt: '2026-12-16T05:00:00+00:00' }],
  shake: [],
  open: { tea: { queued: 1, preparing: 0, ready: 0 }, shake: { queued: 0, preparing: 0, ready: 0 } },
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

// =====================================================================================================================
// 11 E-13 (A9, 11-A part; spec "11-A compatibility strings" row "console monitor", ux §6; AC-33 [A compat]): one counter
// panel rendered with react-dom/server. State cells "○ New" / "◐ Preparing" / "● Ready" (glyph aria-hidden); count line
// "{n} open · {q} new · {p} preparing · {r} ready", zero "0 open"; tokens only (no owner or staff name).
// =====================================================================================================================
const COUNTER_TABLE: string = '@/components/console/QueueCounterTable';
describe('11 Queue monitor counter panel accepts ready (A9)', () => {
  const NOW = '2026-12-16T05:12:00.000Z';
  const tea: MonitorRow[] = [
    { tokenNo: 21, visitKind: 'member', kind: 'tea', state: 'queued', queuedAt: '2026-12-16T05:00:00+00:00' },
    { tokenNo: 22, visitKind: 'guest', kind: 'tea', state: 'preparing', queuedAt: '2026-12-16T05:01:00+00:00' },
    { tokenNo: 23, visitKind: 'member', kind: 'tea', state: 'ready', queuedAt: '2026-12-16T05:02:00+00:00' },
    { tokenNo: 24, visitKind: 'member', kind: 'tea', state: 'ready', queuedAt: '2026-12-16T05:03:00+00:00' },
  ];
  async function render(rows: MonitorRow[], open: { queued: number; preparing: number; ready: number }, kind: 'tea' | 'shake' = 'tea') {
    const Table = (await component(COUNTER_TABLE, 'QueueCounterTable')) as (p: Record<string, unknown>) => ReactElement;
    return renderToStaticMarkup(createElement(Table, { kind, rows, serverNow: NOW, open, contextCount: 0 }));
  }
  const cell = (html: string, token: string) => {
    const m = html.match(new RegExp(`data-testid="queue-row-tea-${token}"[\\s\\S]*?</tr>`));
    expect(m, `row ${token} rendered`).not.toBeNull();
    return m![0];
  };

  it('state cells: queued "○ New", preparing "◐ Preparing", ready "● Ready"; each glyph aria-hidden', async () => {
    const html = await render(tea, { queued: 1, preparing: 1, ready: 2 });
    for (const [token, glyph, label] of [['021', '○', 'New'], ['022', '◐', 'Preparing'], ['023', '●', 'Ready'], ['024', '●', 'Ready']] as const) {
      const row = cell(html, token);
      expect(row, `${token}: glyph ${glyph} aria-hidden`).toMatch(new RegExp(`<span aria-hidden="true">${glyph}</span>`));
      expect(textOf(row), `${token}: state text`).toContain(`${glyph} ${label}`);
    }
    expect(textOf(html), 'the 05 pill "In queue" is not used in the console from 11').not.toContain('In queue');
  });

  it('count line "{n} open · {q} new · {p} preparing · {r} ready"; zero → "0 open"', async () => {
    const html = await render(tea, { queued: 1, preparing: 1, ready: 2 });
    expect(html).toMatch(/data-testid="queue-count-tea"[^>]*>4 open · 1 new · 1 preparing · 2 ready</);
    const readyOnly = await render([{ tokenNo: 9, visitKind: 'member', kind: 'shake', state: 'ready', queuedAt: '2026-12-16T05:03:00+00:00' }], { queued: 0, preparing: 0, ready: 1 }, 'shake');
    expect(readyOnly).toMatch(/data-testid="queue-count-shake"[^>]*>1 open · 0 new · 0 preparing · 1 ready</);
    const empty = await render([], { queued: 0, preparing: 0, ready: 0 });
    expect(empty).toMatch(/data-testid="queue-count-tea"[^>]*>0 open</);
    expect(textOf(empty)).not.toMatch(/waiting ·|0 waiting/);
  });
});

// =====================================================================================================================
// A11 — Daily counts page /console/queue/counts (spec API §2.7, §2.8, §8 P-A5; FR-2, FR-5, NFR Security; AC-A7..A12
// page half; UX §2b/§2c, UX-AC-A16..A21, A32, A33; Test strategy §3 row A7 and §3a A19).
// Page contract (plan A11): `requireConsoleAccess()`; no active center → h1 "Daily counts" + "No active centers yet.
// Create a center to see its counts." + "Go to Centers" (no read); T = centerServiceDay(await loadCenterTimezone(id),
// Date.now()) (null → couldn't-load card, no loadDailyCounts call); day = parseCountsDay(searchParams.day, T);
// loadDailyCounts(id, day) null → "We couldn't load the counts." (role="alert") + "Try again" built from the parsed day;
// else <QueueTabs current="counts" /> + <DayPicker days={countsDays(T)} selected={day} /> + <DailyCountsView counts
// centerName timezone isToday={day === T} />. DailyCountsView renders tiles, outcome table, guest drinks and the hourly
// table over hourRows(counts) with `data-ms` on every non-"—" wait cell (API §2.8) and the footnote.
// The clock is fixed (fake Date only) at 2026-12-16T05:12:00.000Z = Wed 16 Dec 2026, 10:42 am in Asia/Kolkata, so
// T = 2026-12-16 and the window is 2026-12-16 … 2026-12-10. Copy typed from ux-08a.md §2/§7, never imported.
// Red at the test commit: `app/console/queue/counts/page.tsx`, `components/console/DailyCountsView.tsx` and
// `components/console/DayPicker.tsx` do not exist ("Cannot find module" from load()).
// =====================================================================================================================
const COUNTS_PAGE: string = '@/app/console/queue/counts/page';
const VIEW_COMPONENT: string = '@/components/console/DailyCountsView';
const PICKER_COMPONENT: string = '@/components/console/DayPicker';
async function countsPage(): Promise<PageFn> {
  return ((await import(/* @vite-ignore */ COUNTS_PAGE)) as { default: PageFn }).default;
}

const NOW_UTC = '2026-12-16T05:12:00.000Z';
const T = '2026-12-16';
const WINDOW = ['2026-12-16', '2026-12-15', '2026-12-14', '2026-12-13', '2026-12-12', '2026-12-11', '2026-12-10'];

// ---- local copy of the API §2 DailyCounts type (never imported) ----
type KindCounts = { total: number; served: number; staffCancelled: number; dayClosed: number; active: number };
type WaitStats = { n: number; medianMs: number; p90Ms: number };
type DailyCounts = {
  serviceDay: string; // R2 N-4 (spec §9 38): no `days`; the page reads T once
  member: KindCounts;
  guest: KindCounts;
  creditBacks: { total: number; refund: number; adjustment: number };
  guestServed: { tea: number; shake: number };
  waits: { tea: { day: WaitStats | null; byHour: Record<number, WaitStats> }; shake: { day: WaitStats | null; byHour: Record<number, WaitStats> } };
  tokensUsed: number;
  visitsByHour: Record<number, { member: number; guest: number }>;
  peakHour: number | null;
  /** 11 B6 (ux §6, O-7 (a)): medians per kind, whole day; null without Ready times (days before R1.1). */
  madeAndCollected: Record<'tea' | 'shake', { made: WaitStats | null; collected: WaitStats | null }>;
};
const NO_READY: DailyCounts['madeAndCollected'] = { tea: { made: null, collected: null }, shake: { made: null, collected: null } };

/** Golden day: visits in 7–8 am and 10–11 am only (8 and 9 are gap hours, UX-AC-A32); hand-derived values. */
function golden(over: Partial<DailyCounts> = {}): DailyCounts {
  return {
    serviceDay: T,
    member: { total: 4, served: 1, staffCancelled: 1, dayClosed: 1, active: 1 },
    guest: { total: 3, served: 1, staffCancelled: 1, dayClosed: 0, active: 1 },
    creditBacks: { total: 2, refund: 1, adjustment: 1 },
    guestServed: { tea: 2, shake: 1 },
    waits: {
      tea: {
        day: { n: 3, medianMs: 65_400, p90Ms: 4_360_000 },
        byHour: { 7: { n: 2, medianMs: 65_400, p90Ms: 190_000 }, 10: { n: 1, medianMs: 4_360_000, p90Ms: 4_360_000 } },
      },
      shake: { day: { n: 2, medianMs: 59_499, p90Ms: 59_500 }, byHour: { 7: { n: 2, medianMs: 59_499, p90Ms: 59_500 } } },
    },
    tokensUsed: 7,
    visitsByHour: { 7: { member: 3, guest: 1 }, 10: { member: 1, guest: 2 } },
    peakHour: 7,
    madeAndCollected: NO_READY,
    ...over,
  };
}
function emptyDay(day: string): DailyCounts {
  const zero = { total: 0, served: 0, staffCancelled: 0, dayClosed: 0, active: 0 };
  return {
    serviceDay: day,
    member: { ...zero },
    guest: { ...zero },
    creditBacks: { total: 0, refund: 0, adjustment: 0 },
    guestServed: { tea: 0, shake: 0 },
    waits: { tea: { day: null, byHour: {} }, shake: { day: null, byHour: {} } },
    tokensUsed: 0,
    visitsByHour: {},
    peakHour: null,
    madeAndCollected: NO_READY,
  };
}

/** Renders a (possibly async) server component element to static markup. */
async function renderComponent(c: unknown, props: Record<string, unknown>): Promise<string> {
  const out = (c as (p: Record<string, unknown>) => ReactNode | Promise<ReactNode>)(props);
  return renderToStaticMarkup(createElement(Fragment, null, out instanceof Promise ? await out : out));
}

/** Static markup of a page tree (as the A10 cases: renderToStaticMarkup). */
async function renderTree(tree: ReactNode): Promise<string> {
  return renderToStaticMarkup(createElement(Fragment, null, tree));
}
/** href of the single "Try again" link (fails unless exactly one). */
function tryAgainHref(html: string): string {
  const all = [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>\s*Try again\s*<\/a>/g)];
  expect(all, 'exactly one "Try again" link').toHaveLength(1);
  return all[0]![1]!.replace(/&amp;/g, '&');
}

/** Visible text of a markup fragment: sr-only spans and aria-hidden spans are reported separately. */
function visibleText(html: string): string {
  return textOf(html.replace(/<span[^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>[\s\S]*?<\/span>/g, ' '));
}
/** Element with `data-testid="id"`: its inner markup (first match, non-nested same tag). */
function byTestId(html: string, id: string): string | null {
  const m = new RegExp(`<([a-z0-9]+)[^>]*data-testid="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(html);
  return m ? m[2]! : null;
}
type Cell = { tag: 'th' | 'td'; attrs: string; html: string; text: string; ms: string | null };
/** Rows of the table whose sr caption starts with `captionPrefix`: each row's cells in order. */
function tableRows(html: string, captionPrefix: string): Cell[][] {
  const tables = html.match(/<table[\s\S]*?<\/table>/g) ?? [];
  const table = tables.find((t) => {
    const cap = /<caption[^>]*>([\s\S]*?)<\/caption>/.exec(t);
    return cap !== null && textOf(cap[1]!).startsWith(captionPrefix);
  });
  expect(table, `a table captioned "${captionPrefix}…"`).toBeDefined();
  return (table!.match(/<tr[\s\S]*?<\/tr>/g) ?? []).map((tr) =>
    [...tr.matchAll(/<(th|td)(\s[^>]*)?>([\s\S]*?)<\/\1>/g)].map((m) => {
      const attrs = m[2] ?? '';
      const ms = /\sdata-ms="([^"]*)"/.exec(attrs);
      return { tag: m[1] as 'th' | 'td', attrs, html: m[3]!, text: visibleText(m[3]!), ms: ms ? ms[1]! : null };
    }),
  );
}

describe('Daily counts page /console/queue/counts (A11)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW_UTC));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`${role}: no ?day → loadDailyCounts(activeCenter.id, T); QueueTabs {current:"counts"}, DayPicker {days: T…T-6, selected: T}, DailyCountsView props exactly {counts, centerName, timezone, isToday:true}`, async () => {
      accessState.role = role;
      vi.mocked(loadDailyCounts).mockResolvedValueOnce(golden() as never);
      const [Page, QueueTabs, DayPicker, View] = [
        await countsPage(),
        await component(TABS_COMPONENT, 'QueueTabs'),
        await component(PICKER_COMPONENT, 'DayPicker'),
        await component(VIEW_COMPONENT, 'DailyCountsView'),
      ];
      const tree = await Page(params());
      expect(vi.mocked(loadDailyCounts).mock.calls, 'loader called once with the active center and T').toEqual([[A.id, T]]);

      const tabs = findAll(tree, QueueTabs);
      expect(tabs, 'exactly one QueueTabs').toHaveLength(1);
      expect(tabs[0]!.props, 'QueueTabs props exactly {current:"counts"}').toEqual({ current: 'counts' });

      const pickers = findAll(tree, DayPicker);
      expect(pickers, 'exactly one DayPicker').toHaveLength(1);
      expect(pickers[0]!.props, 'DayPicker props exactly {days: countsDays(T), selected: T}').toEqual({ days: WINDOW, selected: T });

      const views = findAll(tree, View);
      expect(views, 'exactly one DailyCountsView').toHaveLength(1);
      const props = views[0]!.props as Record<string, unknown>;
      expect(Object.keys(props).sort(), 'props exactly centerName, counts, isToday, timezone').toEqual(['centerName', 'counts', 'isToday', 'timezone']);
      expect(props.counts).toEqual(golden());
      expect(props.centerName).toBe(A.name);
      expect(props.timezone).toBe('Asia/Kolkata');
      expect(props.isToday).toBe(true);

      const json = JSON.stringify([tabs[0]!.props, pickers[0]!.props, props]);
      expect(json.match(UUID_G), 'no UUID in any counts-page component prop (NFR Security: the counts page serialises none)').toBeNull();
    });
  }

  it('?day=T-1 (inside the window) → loadDailyCounts(id, T-1); DayPicker selected T-1 (days still T…T-6); isToday false', async () => {
    vi.mocked(loadDailyCounts).mockResolvedValueOnce(golden({ serviceDay: '2026-12-15' }) as never);
    const [Page, DayPicker, View] = [await countsPage(), await component(PICKER_COMPONENT, 'DayPicker'), await component(VIEW_COMPONENT, 'DailyCountsView')];
    const tree = await Page(params({ day: '2026-12-15' }));
    expect(vi.mocked(loadDailyCounts).mock.calls).toEqual([[A.id, '2026-12-15']]);
    expect(findAll(tree, DayPicker)[0]!.props).toEqual({ days: WINDOW, selected: '2026-12-15' });
    expect((findAll(tree, View)[0]!.props as Record<string, unknown>).isToday).toBe(false);
  });

  it('?day=T-6 (oldest day of the window) is kept', async () => {
    vi.mocked(loadDailyCounts).mockResolvedValueOnce(golden({ serviceDay: '2026-12-10' }) as never);
    const Page = await countsPage();
    await Page(params({ day: '2026-12-10' }));
    expect(vi.mocked(loadDailyCounts).mock.calls).toEqual([[A.id, '2026-12-10']]);
  });

  for (const raw of ['bogus', '2020-01-01', '2026-12-17', '2026-12-09', '2026-02-30', '', ' 2026-12-16', '2026-12-16 ', '16-12-2026']) {
    it(`untrusted ?day=${JSON.stringify(raw)} → loader called with T; the raw value is in no prop (AC-A7, UX-AC-A18)`, async () => {
      vi.mocked(loadDailyCounts).mockResolvedValueOnce(golden() as never);
      const [Page, QueueTabs, DayPicker, View] = [
        await countsPage(),
        await component(TABS_COMPONENT, 'QueueTabs'),
        await component(PICKER_COMPONENT, 'DayPicker'),
        await component(VIEW_COMPONENT, 'DailyCountsView'),
      ];
      const tree = await Page(params({ day: raw }));
      expect(vi.mocked(loadDailyCounts).mock.calls).toEqual([[A.id, T]]);
      expect(findAll(tree, DayPicker)[0]!.props).toEqual({ days: WINDOW, selected: T });
      if (raw.trim() !== '' && raw.trim() !== T) {
        const json = JSON.stringify([...findAll(tree, QueueTabs), ...findAll(tree, DayPicker), ...findAll(tree, View)].map((e) => e.props));
        expect(json, 'raw ?day value never echoed').not.toContain(raw);
      }
    });
  }

  it('?day given twice (array) → T', async () => {
    vi.mocked(loadDailyCounts).mockResolvedValueOnce(golden() as never);
    const Page = await countsPage();
    await Page({ searchParams: Promise.resolve({ day: ['2026-12-15', '2026-12-14'] }) });
    expect(vi.mocked(loadDailyCounts).mock.calls).toEqual([[A.id, T]]);
  });

  it('loader null (?day=T-1) → "! We couldn\'t load the counts." (role="alert") + "Try again" → /console/queue/counts?day=T-1; no DailyCountsView, no table, no number (UX-AC-A19)', async () => {
    vi.mocked(loadDailyCounts).mockResolvedValueOnce(null as never);
    const [Page, View] = [await countsPage(), await component(VIEW_COMPONENT, 'DailyCountsView')];
    const tree = await Page(params({ day: '2026-12-15' }));
    expect(vi.mocked(loadDailyCounts).mock.calls).toEqual([[A.id, '2026-12-15']]);
    expect(findAll(tree, View), 'no counts view on a failed read').toHaveLength(0);
    const html = await renderTree(tree);
    expect(textOf(html)).toContain("We couldn't load the counts.");
    expect(html, 'the card is an alert').toMatch(/role="alert"[^>]*>[\s\S]*We couldn(&#x27;|')t load the counts\./);
    expect(tryAgainHref(html), '"Try again" keeps the parsed day, exactly (spec §9 ruling 28)').toBe('/console/queue/counts?day=2026-12-15');
    expect(html, 'no table').not.toContain('<table');
    expect(html, 'no data-ms').not.toContain('data-ms');
    for (const id of ['counts-tile-visits', 'counts-tile-credits-used', 'counts-tile-credit-backs', 'counts-tile-tokens', 'counts-guest-tea', 'counts-guest-shake', 'counts-busiest']) {
      expect(html, `no ${id}`).not.toContain(`data-testid="${id}"`);
    }
  });

  for (const [label, p] of [
    ['no ?day', {}],
    ['?day=T', { day: T }],
    ['?day=bogus', { day: 'bogus' }],
    ['?day=2026-12-09 (T-7, out of window)', { day: '2026-12-09' }],
    ['?day=2026-12-17 (T+1)', { day: '2026-12-17' }],
  ] as const) {
    it(`loader null with ${label} → "Try again" is exactly /console/queue/counts (D = T: canonical bare href, spec §9 ruling 28); the raw value is never in an href`, async () => {
      vi.mocked(loadDailyCounts).mockResolvedValueOnce(null as never);
      const Page = await countsPage();
      const html = await renderTree(await Page(params(p as Record<string, string>)));
      expect(vi.mocked(loadDailyCounts).mock.calls).toEqual([[A.id, T]]);
      expect(tryAgainHref(html)).toBe('/console/queue/counts');
      if ('day' in p && p.day !== T) expect(html, 'raw ?day value never rendered').not.toContain(p.day);
      expect(html, 'no href carries ?day=T').not.toContain(`?day=${T}`);
    });
  }

  for (const [label, day, selected] of [
    ['?day=T-1', '2026-12-15', '2026-12-15'],
    ['no ?day', undefined, T],
    ['?day=bogus', 'bogus', T],
  ] as const) {
    it(`loader null (${label}) → the card keeps tabs, h1, intro and the day picker (selected ${selected}) above it; no day heading line ("Counted at", "Refresh", h2) (UX §13 1, UX-AC-A19)`, async () => {
      vi.mocked(loadDailyCounts).mockResolvedValueOnce(null as never);
      const [Page, QueueTabs, DayPicker] = [await countsPage(), await component(TABS_COMPONENT, 'QueueTabs'), await component(PICKER_COMPONENT, 'DayPicker')];
      const tree = await Page(params(day === undefined ? {} : { day }));
      const tabs = findAll(tree, QueueTabs);
      expect(tabs, 'tabs on the read-failed card').toHaveLength(1);
      expect(tabs[0]!.props).toEqual({ current: 'counts' });
      const pickers = findAll(tree, DayPicker);
      expect(pickers, 'exactly one DayPicker on the read-failed card').toHaveLength(1);
      expect(pickers[0]!.props, 'same links, aria-current on the requested day').toEqual({ days: WINDOW, selected });
      const html = await renderTree(tree);
      expect(html).toMatch(/<h1[^>]*>\s*Daily counts\s*<\/h1>/);
      expect(textOf(html)).toContain("Visits, credits and waits at E2E Center for one service day. Service days follow E2E Center's local date (Asia/Kolkata).");
      const nav = html.search(/<nav[^>]*aria-label="Service day"/);
      const alert = html.search(/role="alert"/);
      expect(nav, 'the picker renders').toBeGreaterThanOrEqual(0);
      expect(alert, 'the alert card renders').toBeGreaterThanOrEqual(0);
      expect(nav, 'picker above the card').toBeLessThan(alert);
      expect(html, 'no day heading line (h2)').not.toMatch(/<h2[\s>]/);
      expect(textOf(html)).not.toMatch(/Counted at|So far today/);
      expect(html, 'no "Refresh" link').not.toMatch(/>\s*Refresh\s*</);
    });
  }

  for (const [label, reply] of [
    ["timezone ''", { data: { timezone: '' }, error: null }],
    ["timezone 'Not/AZone'", { data: { timezone: 'Not/AZone' }, error: null }],
    ['timezone null', { data: { timezone: null }, error: null }],
    ['0 rows', { data: null, error: null }],
    ['read error', { data: null, error: { message: 'boom' } }],
  ] as const) {
    it(`unreadable center timezone (${label}) → the couldn't-load card, no loadDailyCounts call, only the centers read (FR-2: no Asia/Kolkata fallback; AC-A7)`, async () => {
      centersReply = reply as typeof centersReply;
      const Page = await countsPage();
      const html = renderToStaticMarkup(await Page(params()));
      expect(textOf(html)).toContain("We couldn't load the counts.");
      expect(loadDailyCounts, 'no counts read with a guessed day').not.toHaveBeenCalled();
      expect(fromCalls, 'only the timezone read').toEqual(['centers']);
      expect(html).not.toContain('<table');
      expect(tryAgainHref(html), 'T null → "Try again" exactly /console/queue/counts (spec §9 ruling 28)').toBe('/console/queue/counts');
      expect(html, 'no day picker on the timezone-unreadable card (UX §13 1)').not.toContain('aria-label="Service day"');
      expect(html, 'no ?day= anywhere').not.toContain('?day=');
      expect(html).toMatch(/<h1[^>]*>\s*Daily counts\s*<\/h1>/);
    });

    it(`unreadable center timezone (${label}) with ?day=2026-12-15 → still no picker and a bare "Try again" (no day can be validated)`, async () => {
      centersReply = reply as typeof centersReply;
      const [Page, DayPicker] = [await countsPage(), await component(PICKER_COMPONENT, 'DayPicker')];
      const tree = await Page(params({ day: '2026-12-15' }));
      expect(findAll(tree, DayPicker), 'no DayPicker element').toHaveLength(0);
      const html = await renderTree(tree);
      expect(tryAgainHref(html)).toBe('/console/queue/counts');
      expect(html).not.toContain('2026-12-15');
    });
  }

  it('no active center (platform admin, no active centers) → h1 "Daily counts", "No active centers yet. Create a center to see its counts." + "Go to Centers"; no read, no tabs, no picker', async () => {
    accessState.role = 'platform_admin';
    accessState.activeCenter = null;
    accessState.centers = [];
    const [Page, QueueTabs, DayPicker, View] = [
      await countsPage(),
      await component(TABS_COMPONENT, 'QueueTabs'),
      await component(PICKER_COMPONENT, 'DayPicker'),
      await component(VIEW_COMPONENT, 'DailyCountsView'),
    ];
    const tree = await Page(params());
    expect(loadDailyCounts).not.toHaveBeenCalled();
    expect(fromCalls, 'no read at all').toEqual([]);
    expect(findAll(tree, QueueTabs)).toHaveLength(0);
    expect(findAll(tree, DayPicker)).toHaveLength(0);
    expect(findAll(tree, View)).toHaveLength(0);
    const html = renderToStaticMarkup(tree);
    expect(html).toMatch(/<h1[^>]*>\s*Daily counts\s*<\/h1>/);
    expect(textOf(html)).toContain('No active centers yet. Create a center to see its counts.');
    expect(html).toMatch(/<a[^>]*href="\/console\/centers"[^>]*>\s*Go to Centers\s*<\/a>/);
  });

  it('URL params are ignored for the center: ?center=<another id> never changes the center read (D-30)', async () => {
    const other = '10000000-0000-4000-8000-0000000000b2';
    vi.mocked(loadDailyCounts).mockResolvedValueOnce(golden() as never);
    const Page = await countsPage();
    const html = renderToStaticMarkup(await Page(params({ center: other })));
    expect(vi.mocked(loadDailyCounts).mock.calls).toEqual([[A.id, T]]);
    expect(html).not.toContain(other);
  });
});

describe('DailyCountsView (A11): tiles, outcome table, guest drinks, hourly table, data-ms, footnote (UX §2b, API §2.8)', () => {
  const props = (counts: DailyCounts, isToday = true) => ({ counts, centerName: A.name, timezone: 'Asia/Kolkata', isToday });

  it('tiles: Visits 7 ("4 members · 3 guests"), Credits used 4 ("1 per member visit"), Credits given back 2 ("50% of member visits · 1 refund · 1 adjustment"), Tokens used "7 of 9,999" ("Shared by members and guests")', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(golden()));
    const tile = (id: string) => {
      const inner = byTestId(html, id);
      expect(inner, `testID ${id}`).not.toBeNull();
      return visibleText(inner!);
    };
    expect(tile('counts-tile-visits')).toBe('7');
    expect(tile('counts-tile-credits-used')).toBe('4');
    expect(tile('counts-tile-credit-backs')).toBe('2');
    expect(tile('counts-tile-tokens')).toBe('7 of 9,999');
    expect(tile('counts-tile-credit-backs-sub')).toBe('50% of member visits · 1 refund · 1 adjustment');
    const text = textOf(html);
    for (const s of ['Visits', '4 members · 3 guests', 'Credits used', '1 per member visit', 'Credits given back', 'Tokens used', 'Shared by members and guests']) {
      expect(text, s).toContain(s);
    }
    expect(html, 'tiles are <dl> pairs').toContain('<dl');
  });

  it('pluralisation (UX §10 5): 1 member · 1 guest; 1 refund · 0 adjustments; 1 visit in the busiest line', async () => {
    const c = golden({
      member: { total: 1, served: 0, staffCancelled: 1, dayClosed: 0, active: 0 },
      guest: { total: 1, served: 1, staffCancelled: 0, dayClosed: 0, active: 0 },
      creditBacks: { total: 1, refund: 1, adjustment: 0 },
      visitsByHour: { 9: { member: 1, guest: 0 }, 10: { member: 0, guest: 1 } },
      waits: { tea: { day: null, byHour: {} }, shake: { day: null, byHour: {} } },
      peakHour: 9,
      tokensUsed: 2,
    });
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(c));
    expect(textOf(html)).toContain('1 member · 1 guest');
    expect(visibleText(byTestId(html, 'counts-tile-credit-backs-sub') ?? '')).toBe('100% of member visits · 1 refund · 0 adjustments');
    expect(visibleText(byTestId(html, 'counts-busiest') ?? '')).toBe('Busiest hour: 9–10 am (1 visit).');
  });

  it('singular "1 adjustment" with plural "0 refunds" (UX §13 5): "50% of member visits · 0 refunds · 1 adjustment"', async () => {
    const c = golden({
      member: { total: 2, served: 1, staffCancelled: 0, dayClosed: 1, active: 0 },
      creditBacks: { total: 1, refund: 0, adjustment: 1 },
    });
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(c));
    expect(visibleText(byTestId(html, 'counts-tile-credit-backs-sub') ?? '∅')).toBe('50% of member visits · 0 refunds · 1 adjustment');
    expect(textOf(html), 'visits sub: 2 members · 3 guests').toContain('2 members · 3 guests');
  });

  it('guests only (0 member visits) → credit-backs sub exactly "No member visits · 0 refunds · 0 adjustments" (no %, no "—"); visits sub "0 members · 2 guests" (UX §13 4, 5)', async () => {
    const c = golden({
      member: { total: 0, served: 0, staffCancelled: 0, dayClosed: 0, active: 0 },
      guest: { total: 2, served: 1, staffCancelled: 0, dayClosed: 0, active: 1 },
      creditBacks: { total: 0, refund: 0, adjustment: 0 },
      guestServed: { tea: 1, shake: 1 },
      visitsByHour: { 9: { member: 0, guest: 2 } },
      waits: { tea: { day: { n: 1, medianMs: 30_000, p90Ms: 30_000 }, byHour: { 9: { n: 1, medianMs: 30_000, p90Ms: 30_000 } } }, shake: { day: null, byHour: {} } },
      peakHour: 9,
      tokensUsed: 2,
    });
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(c));
    const sub = byTestId(html, 'counts-tile-credit-backs-sub');
    expect(visibleText(sub ?? '∅')).toBe('No member visits · 0 refunds · 0 adjustments');
    expect(sub ?? '', 'no "—" and no "no data" in the sub line').not.toMatch(/—|no data/);
    expect(visibleText(byTestId(html, 'counts-tile-credits-used') ?? '∅')).toBe('0');
    expect(textOf(html)).toContain('0 members · 2 guests');
    // UX §13 2: the hourly Visits cell counts guests too.
    const rows = tableRows(html, 'Waits and visits by hour, ');
    expect(rows.slice(1).map((r) => [r[0]!.text, r[1]!.text, r[2]!.text])).toEqual([
      ['9–10 am', '2', '2'],
      ['Whole day', '2', '2'],
    ]);
    expect(visibleText(byTestId(html, 'counts-busiest') ?? '∅')).toBe('Busiest hour: 9–10 am (2 visits).');
  });

  it('member visits but no credit-backs → "0% of member visits · 0 refunds · 0 adjustments" (UX §13 4)', async () => {
    const c = golden({ creditBacks: { total: 0, refund: 0, adjustment: 0 } });
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(c));
    expect(visibleText(byTestId(html, 'counts-tile-credit-backs-sub') ?? '∅')).toBe('0% of member visits · 0 refunds · 0 adjustments');
    expect(visibleText(byTestId(html, 'counts-tile-credit-backs') ?? '∅')).toBe('0');
  });

  it('"Visits by outcome": rows Member visits / Guest visits / Total (tfoot) × All, Served, Cancelled by staff, Ended at day close, Still open; definitions line', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(golden()));
    const rows = tableRows(html, 'Visits by outcome, ');
    const header = rows[0]!;
    expect(header.slice(1).map((c) => c.text), 'column headers').toEqual(['All', 'Served', 'Cancelled by staff', 'Ended at day close', 'Still open']);
    for (const c of header.slice(1)) expect(c.attrs, `${c.text}: scope="col"`).toContain('scope="col"');
    const body = rows.slice(1).map((r) => r.map((c) => c.text));
    expect(body).toEqual([
      ['Member visits', '4', '1', '1', '1', '1'],
      ['Guest visits', '3', '1', '1', '0', '1'],
      ['Total', '7', '2', '2', '1', '2'],
    ]);
    for (const r of rows.slice(1)) expect(r[0]!.tag === 'th' && r[0]!.attrs.includes('scope="row"'), `${r[0]!.text}: th scope="row"`).toBe(true);
    expect(html, 'Total row in <tfoot>').toMatch(/<tfoot[\s\S]*Total[\s\S]*<\/tfoot>/);
    expect(textOf(html)).toContain(
      'Served: the shake was served. Ended at day close: still open when the service day ended; for members the credit stays used unless someone gives it back. Still open: in a queue now (today) or not yet closed (the day-close job runs every 15 minutes).',
    );
  });

  it('"Guest drinks": Teas served to guests 2 · Shakes served to guests 1; note exact (UX-AC-A33)', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(golden()));
    expect(visibleText(byTestId(html, 'counts-guest-tea') ?? '∅')).toBe('2');
    expect(visibleText(byTestId(html, 'counts-guest-shake') ?? '∅')).toBe('1');
    const text = textOf(html);
    for (const s of ['Guest drinks', 'Teas served to guests', 'Shakes served to guests', 'Guests use no credit. These are drinks served without a credit.']) expect(text, s).toContain(s);
  });

  it('hourly table: rows 7–8 am … 10–11 am (gap hours 8, 9 with 0 and "—") + Whole day; wait cells carry data-ms = exact ms, "—" cells none; busiest line; footnote (AC-A11, A12, UX-AC-A17, A32)', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(golden()));
    const rows = tableRows(html, 'Waits and visits by hour, ');
    expect(rows[0]!.map((c) => c.text), 'column headers').toEqual([
      'Hour',
      'Visits',
      'Guests',
      'Teas served',
      'Tea wait, median',
      'Tea wait, 90th percentile',
      'Shakes served',
      'Shake wait, median',
      'Shake wait, 90th percentile',
    ]);
    for (const c of rows[0]!) expect(c.attrs, `${c.text}: scope="col"`).toContain('scope="col"');
    const body = rows.slice(1);
    expect(body.map((r) => r[0]!.text), 'row headers: first..last hour with data, gaps included, then Whole day').toEqual(['7–8 am', '8–9 am', '9–10 am', '10–11 am', 'Whole day']);
    for (const r of body) expect(r[0]!.tag === 'th' && r[0]!.attrs.includes('scope="row"'), `${r[0]!.text}: th scope="row"`).toBe(true);
    const D = '—';
    // [Visits, Guests, Teas served, tea median, tea p90, Shakes served, shake median, shake p90]
    expect(body.map((r) => r.slice(1).map((c) => (c.text.startsWith(D) ? D : c.text)))).toEqual([
      ['4', '1', '2', '1 min 5 s', '3 min 10 s', '2', '59 s', '1 min'],
      ['0', '0', '0', D, D, '0', D, D],
      ['0', '0', '0', D, D, '0', D, D],
      ['3', '2', '1', '1 h 12 min', '1 h 12 min', '0', D, D],
      ['7', '3', '3', '1 min 5 s', '1 h 12 min', '2', '59 s', '1 min'],
    ]);
    const WAIT_COLS = [4, 5, 7, 8];
    expect(body.map((r) => WAIT_COLS.map((i) => r[i]!.ms)), 'data-ms on wait cells = the exact medianMs/p90Ms; none on "—" cells').toEqual([
      ['65400', '190000', '59499', '59500'],
      [null, null, null, null],
      [null, null, null, null],
      ['4360000', '4360000', null, null],
      ['65400', '4360000', '59499', '59500'],
    ]);
    for (const r of body) for (const i of [0, 1, 2, 3, 6]) expect(r[i]!.ms, `${r[0]!.text} col ${i}: no data-ms on a non-wait cell`).toBeNull();
    // UX §13 2: Visits = member + guest visits (7–8 am: 3 + 1; 10–11 am: 1 + 2); "Whole day" Visits = the Visits tile.
    expect(body[body.length - 1]![1]!.text, 'Whole day Visits = Visits tile').toBe(visibleText(byTestId(html, 'counts-tile-visits') ?? '∅'));
    // UX §13 6: every "—" cell is exactly <span aria-hidden="true">—</span><span class="sr-only">no data</span>, no aria-label.
    const dashCells = body.flat().filter((c) => c.tag === 'td' && c.text === D);
    expect(dashCells.length, '"—" cells present (gap hours, shake waits at 10–11 am)').toBe(10);
    for (const c of dashCells) {
      expect(c.attrs, '"—" td: no aria-label').not.toContain('aria-label');
      expect(c.html, '"—" cell markup (UX §13 6)').toMatch(/^\s*<span(?=[^>]*\saria-hidden="true")(?![^>]*aria-label)[^>]*>—<\/span><span(?=[^>]*\sclass="[^"]*\bsr-only\b)(?![^>]*aria-label)[^>]*>no data<\/span>\s*$/);
    }
    expect(html.match(/data-ms="/g)?.length, 'exactly 10 data-ms attributes on the page').toBe(10);
    expect(html, 'Whole day row in <tfoot>').toMatch(/<tfoot[\s\S]*Whole day[\s\S]*<\/tfoot>/);
    expect(visibleText(byTestId(html, 'counts-busiest') ?? '∅')).toBe('Busiest hour: 7–8 am (4 visits).');
    expect(textOf(html)).toContain(
      'Wait = time from joining the queue to served. Tea joins at check-in; the shake joins when the tea is done. 90th percentile: 9 in 10 orders were served within this time. Teas served and Shakes served are counted in the hour the order joined its queue, the same hour as its wait.',
    );
  });

  it('hourly table scroll region: role="region", aria-label "Waits and visits by hour (scrolls sideways)", tabIndex 0 (UX §2b 9, UX-AC-A21)', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(golden()));
    const region = /<[a-z]+(?=[^>]*role="region")(?=[^>]*aria-label="Waits and visits by hour \(scrolls sideways\)")(?=[^>]*tabindex="0")[^>]*>/i.exec(html);
    expect(region, 'focusable labelled scroll region').not.toBeNull();
  });

  it('footer: "Times in Asia/Kolkata. Counts only: no names or phone numbers. Adjustments not linked to a visit are in the Audit log." ("Audit log" → /console/audit)', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(golden()));
    // textOf turns every tag into a space, so "…Audit log</a>." would read "…Audit log ." Drop a closing </a> only when the
    // punctuation follows it directly in the markup (no whitespace, which would render), then compare the copy exactly.
    const footerText = textOf(html.replace(/<\/a>(?:<!-- -->)?([.,])/g, '$1'));
    expect(footerText).toContain('Times in Asia/Kolkata. Counts only: no names or phone numbers. Adjustments not linked to a visit are in the Audit log.');
    expect(html).toMatch(/<a[^>]*href="\/console\/audit"[^>]*>\s*Audit log\s*<\/a>/);
    expect(html.match(UUID_G), 'no UUID in the counts markup').toBeNull();
  });

  it('no visits today → only the dashed card "No visits at E2E Center yet today. Check-ins and guest visits appear here." (counts-empty); no tiles, tables or guest section (UX-AC-A19)', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(emptyDay(T), true));
    expect(visibleText(byTestId(html, 'counts-empty') ?? '∅')).toBe('No visits at E2E Center yet today. Check-ins and guest visits appear here.');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('data-ms');
    for (const id of ['counts-tile-visits', 'counts-tile-tokens', 'counts-guest-tea', 'counts-busiest']) expect(html, `no ${id}`).not.toContain(`data-testid="${id}"`);
    expect(textOf(html), 'no Tokens used tile').not.toContain('of 9,999');
  });

  it('no visits on a past day → "No visits at E2E Center on 14 Dec 2026." (counts-empty)', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(emptyDay('2026-12-14'), false));
    expect(visibleText(byTestId(html, 'counts-empty') ?? '∅')).toBe('No visits at E2E Center on 14 Dec 2026.');
    expect(html).not.toContain('<table');
  });
});

// =====================================================================================================================
// 11 B6 — DailyCountsView "Made and collected" (spec AC-33 [B], O-7 (a); ux §6, §7 console.counts; UX-AC-18 vt half).
// After "Waits and visits by hour" (and its footnote), before the footer: h2 "Made and collected", one line per kind
// "Tea: made in {t} · collected {c} after ready" / "Shake: …" (medians, formatWaitStat; "—" without data), in <dl>
// markup, then the note. Not on an empty day (dashed card only). Copy typed from ux §6/§7. Red at the test commit: no
// section.
// =====================================================================================================================
describe('DailyCountsView 11 B6: Made and collected (AC-33 [B], ux §6)', () => {
  const props = (counts: DailyCounts, isToday = true) => ({ counts, centerName: A.name, timezone: 'Asia/Kolkata', isToday });
  const NOTE = 'Made: from joining the queue to Ready. Collected: from Ready to Served. Days before R1.1 have no Ready times.';
  const withReady = (): DailyCounts =>
    golden({
      madeAndCollected: {
        tea: { made: { n: 4, medianMs: 190_000, p90Ms: 300_000 }, collected: { n: 2, medianMs: 40_000, p90Ms: 120_000 } },
        shake: { made: { n: 1, medianMs: 4_360_000, p90Ms: 4_360_000 }, collected: { n: 1, medianMs: 30_400, p90Ms: 30_400 } },
      },
    });
  /** Markup from the "Made and collected" h2 up to (not including) the footer line. */
  function section(html: string): string {
    const h = /<h2[^>]*>\s*Made and collected\s*<\/h2>/.exec(html);
    expect(h, 'an h2 "Made and collected"').not.toBeNull();
    const rest = html.slice(h!.index);
    const end = rest.indexOf('Times in ');
    expect(end, 'the section sits before the footer').toBeGreaterThan(0);
    return rest.slice(0, end);
  }

  it('h2 "Made and collected" exactly once, after the hourly table and its footnote, before the footer', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(withReady()));
    expect(html.match(/<h2[^>]*>\s*Made and collected\s*<\/h2>/g), 'exactly one h2').toHaveLength(1);
    const at = html.search(/<h2[^>]*>\s*Made and collected\s*<\/h2>/);
    expect(at, 'after the "Waits and visits by hour" h2').toBeGreaterThan(html.search(/<h2[^>]*>\s*Waits and visits by hour\s*<\/h2>/));
    expect(at, 'after the hourly footnote').toBeGreaterThan(html.indexOf('Wait = time from joining the queue to served.'));
    expect(at, 'before the footer').toBeLessThan(html.indexOf('Times in Asia/Kolkata.'));
  });

  it('lines exact: "Tea: made in 3 min 10 s · collected 40 s after ready", "Shake: made in 1 h 12 min · collected 30 s after ready" (medians, formatWaitStat); <dl> markup; the note exact', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(withReady()));
    const sec = section(html);
    const text = visibleText(sec);
    expect(text).toContain('Tea: made in 3 min 10 s · collected 40 s after ready');
    expect(text).toContain('Shake: made in 1 h 12 min · collected 30 s after ready');
    expect(text.indexOf('Tea: made in'), 'tea before shake').toBeLessThan(text.indexOf('Shake: made in'));
    expect(sec, 'a description list (ux §6)').toContain('<dl');
    expect(text, 'the note (ux §6/§7)').toContain(NOTE);
    // p90s are tea made 300 000 → "5 min" and tea collected 120 000 → "2 min"; a digit before them is another value
    // ("1 h 12 min" is the shake median), so each p90 string is matched only as a whole number.
    expect(text, 'medians only: no p90 value in the lines').not.toMatch(/(?<!\d)(?:5|2) min/);
    expect(sec.match(UUID_G), 'no UUID').toBeNull();
  });

  it('no Ready times (a day before R1.1) → "Tea: made in — · collected — after ready" and the same for Shake; the note still shown', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(golden()));
    const text = visibleText(section(html));
    expect(text).toContain('Tea: made in — · collected — after ready');
    expect(text).toContain('Shake: made in — · collected — after ready');
    expect(text).toContain(NOTE);
  });

  it('made known, nothing collected yet → "Tea: made in 1 min 30 s · collected — after ready"', async () => {
    const c = golden({
      madeAndCollected: { tea: { made: { n: 1, medianMs: 90_000, p90Ms: 90_000 }, collected: null }, shake: { made: null, collected: null } },
    });
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(c));
    expect(visibleText(section(html))).toContain('Tea: made in 1 min 30 s · collected — after ready');
  });

  it('an empty day → the dashed card only: no "Made and collected"', async () => {
    const html = await renderComponent(await component(VIEW_COMPONENT, 'DailyCountsView'), props(emptyDay(T), true));
    expect(textOf(html)).not.toContain('Made and collected');
    expect(textOf(html)).not.toContain('after ready');
  });
});

describe('DayPicker (A11): links, hrefs, exact accessible names (spec §9 ruling 28; UX §2b 4, §13 3, UX-AC-A18)', () => {
  const VISIBLE = ['Today', 'Yesterday', 'Mon 14 Dec', 'Sun 13 Dec', 'Sat 12 Dec', 'Fri 11 Dec', 'Thu 10 Dec'];
  const NAMES = [
    'Today, 16 December 2026',
    'Yesterday, 15 December 2026',
    'Monday, 14 December 2026',
    'Sunday, 13 December 2026',
    'Saturday, 12 December 2026',
    'Friday, 11 December 2026',
    'Thursday, 10 December 2026',
  ];
  const HREFS = [
    '/console/queue/counts',
    '/console/queue/counts?day=2026-12-15',
    '/console/queue/counts?day=2026-12-14',
    '/console/queue/counts?day=2026-12-13',
    '/console/queue/counts?day=2026-12-12',
    '/console/queue/counts?day=2026-12-11',
    '/console/queue/counts?day=2026-12-10',
  ];
  type Link = { attrs: string; inner: string };
  function links(html: string): Link[] {
    const nav = /<nav(\s[^>]*)?>([\s\S]*?)<\/nav>/.exec(html);
    expect(nav, 'a <nav>').not.toBeNull();
    expect(nav![1] ?? '', 'nav aria-label="Service day"').toContain('aria-label="Service day"');
    return [...nav![2]!.matchAll(/<a(\s[^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({ attrs: m[1]!, inner: m[2]! }));
  }
  const hrefOf = (l: Link) => (/\shref="([^"]*)"/.exec(l.attrs)?.[1] ?? '').replace(/&amp;/g, '&');
  /** Accessible name from the markup: aria-hidden subtrees dropped (no aria-label allowed, asserted separately). */
  const nameOf = (l: Link) => textOf(l.inner.replace(/<span(?=[^>]*\saria-hidden="true")[^>]*>[\s\S]*?<\/span>/g, ' '));

  for (const [selected, current] of [
    [T, 0],
    ['2026-12-15', 1],
    ['2026-12-10', 6],
  ] as const) {
    it(`selected ${selected}: 7 links in order; "Today" → /console/queue/counts, others ?day=<date>; names exact; visible text aria-hidden, full name sr-only, no aria-label; aria-current="page" only on link ${current}`, async () => {
      const html = await renderComponent(await component(PICKER_COMPONENT, 'DayPicker'), { days: [...WINDOW], selected });
      const ls = links(html);
      expect(ls, '7 links').toHaveLength(7);
      expect(ls.map(hrefOf), 'hrefs (ruling 28)').toEqual(HREFS);
      expect(ls.map(nameOf), 'accessible names (UX §13 3)').toEqual(NAMES);
      ls.forEach((l, i) => {
        expect(l.attrs, `link ${i}: no aria-label`).not.toContain('aria-label');
        expect(l.inner, `link ${i}: no aria-label inside`).not.toContain('aria-label');
        const hidden = /<span(?=[^>]*\saria-hidden="true")[^>]*>([\s\S]*?)<\/span>/.exec(l.inner);
        expect(hidden && textOf(hidden[1]!), `link ${i}: visible text in an aria-hidden span`).toBe(VISIBLE[i]);
        const sr = /<span(?=[^>]*\sclass="[^"]*\bsr-only\b)[^>]*>([\s\S]*?)<\/span>/.exec(l.inner);
        expect(sr && textOf(sr[1]!), `link ${i}: full name in an sr-only span`).toBe(NAMES[i]);
        if (i === current) expect(l.attrs, `link ${i}: aria-current`).toContain('aria-current="page"');
        else expect(l.attrs, `link ${i}: no aria-current`).not.toContain('aria-current');
      });
      expect(html, 'never ?day=T').not.toContain(`?day=${T}`);
      expect(html.match(UUID_G), 'no UUID').toBeNull();
    });
  }
});

// =====================================================================================================================
// A12 — Centers section result line (UX §4, §13 5 and 8; UX-AC-A28). `loadCentersList` is mocked; the "+ New center"
// button is stubbed (client dialog, not under test here). Red at the test commit: no `centers-result-line`.
// =====================================================================================================================
describe('CentersSection (A12): result line copy, singulars, no live region (UX §13 5, 8)', () => {
  const row = (n: number, active: boolean) => ({
    id: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    slug: `e2e-c-${n}`,
    name: `E2E Center ${n}`,
    location: null,
    timezone: 'Asia/Kolkata',
    is_active: active,
    created_at: '2026-12-01T00:00:00.000Z',
  });
  async function render(showInactive: boolean, rows: ReturnType<typeof row>[], inactiveExist: boolean): Promise<string> {
    vi.mocked(loadCentersList).mockResolvedValueOnce({ rows, inactiveExist } as never);
    const Section = await component('@/components/console/CentersTable', 'CentersSection');
    return renderComponent(Section, { retryHref: '/console/centers', showInactive });
  }
  function resultLine(html: string): { open: string; text: string } | null {
    const m = /(<([a-z0-9]+)[^>]*data-testid="centers-result-line"[^>]*>)([\s\S]*?)<\/\2>/.exec(html);
    return m ? { open: m[1]!, text: textOf(m[3]!) } : null;
  }

  for (const [label, showInactive, rows, want] of [
    ['default, 1 active', false, [row(1, true)], 'Showing 1 active center.'],
    ['default, 3 active', false, [row(1, true), row(2, true), row(3, true)], 'Showing 3 active centers.'],
    ['inactive shown, 1 center', true, [row(1, false)], 'Showing 1 center.'],
    ['inactive shown, 2 centers', true, [row(1, true), row(2, false)], 'Showing all 2 centers, active first.'],
  ] as const) {
    it(`${label} → "${want}"; plain text (no role, no aria-live)`, async () => {
      const html = await render(showInactive, [...rows], rows.some((r) => !r.is_active));
      expect(vi.mocked(loadCentersList).mock.calls, 'loader called with showInactive').toEqual([[showInactive]]);
      const line = resultLine(html);
      expect(line, 'centers-result-line').not.toBeNull();
      expect(line!.text).toBe(want);
      expect(line!.open, 'no role on the result line (UX §13 8)').not.toMatch(/\srole=/);
      expect(line!.open, 'no aria-live on the result line').not.toContain('aria-live');
      expect(html, 'no role="status" anywhere in the section').not.toContain('role="status"');
    });
  }

  for (const [label, showInactive, inactiveExist] of [
    ['default, none active, inactive exist', false, true],
    ['inactive shown, no centers', true, false],
  ] as const) {
    it(`${label} → no result line (UX §13 5)`, async () => {
      const html = await render(showInactive, [], inactiveExist);
      expect(resultLine(html)).toBeNull();
      expect(textOf(html)).not.toMatch(/Showing /);
    });
  }
});

// =====================================================================================================================
// A13 — Settings page /console/settings (spec API §3 "Page", AC-A14 note, AC-A17; UX §3a, §3d; Test strategy §3 row A17).
// Page contract (plan A13): `requireConsoleAccess()`; center admin → `redirect('/console')` (the centers-page rule, no
// settings read); `loadPlatformSettings()` null → "! We couldn't load the settings." (role="alert") + "Try again" →
// /console/settings, no form; else `<SettingsForm initial={settings} />` (props exactly `{initial}`), with eyebrow
// "Network", h1 "Settings", the 10-minute intro and the Audit log link line. No active center needed.
// `loadPlatformSettings` is mocked per case (vi.mock is hoisted). Copy typed from ux-08a.md §3/§7.
// Red at the test commit: `app/console/settings/page.tsx` and `components/console/SettingsForm.tsx` do not exist
// ("Cannot find module" from load()).
// =====================================================================================================================
vi.mock('@/lib/platform-settings', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPlatformSettings: vi.fn(async () => null),
}));

const SETTINGS_PAGE: string = '@/app/console/settings/page';
const SETTINGS_FORM: string = '@/components/console/SettingsForm';
async function settingsPage(): Promise<PageFn> {
  return ((await import(/* @vite-ignore */ SETTINGS_PAGE)) as { default: PageFn }).default;
}
async function settingsLoader() {
  return vi.mocked((await import('@/lib/platform-settings')).loadPlatformSettings);
}
const STORED = { staffPollIntervalMs: 2000, tvPollIntervalMs: 5000, tvServedLingerS: 60 };

describe('Settings page /console/settings (A13)', () => {
  it('center admin → redirect("/console") (AC-A17, UX-AC-A23); no settings read', async () => {
    accessState.role = 'center_admin';
    const load = await settingsLoader();
    const Page = await settingsPage();
    await expect(Page(params())).rejects.toThrow('NEXT_REDIRECT /console');
    const { redirect } = await import('next/navigation');
    expect(vi.mocked(redirect).mock.calls).toEqual([['/console']]);
    expect(load).not.toHaveBeenCalled();
    expect(fromCalls, 'no read at all').toEqual([]);
  });

  for (const [label, activeCenter, centers] of [
    ['with an active center', A, [A]],
    ['with no active center (values are platform-wide)', null, []],
  ] as const) {
    it(`platform admin ${label} → SettingsForm with props exactly {initial: the stored values}; eyebrow, h1, intro, Audit log link`, async () => {
      accessState.role = 'platform_admin';
      accessState.activeCenter = activeCenter;
      accessState.centers = [...centers];
      const load = await settingsLoader();
      load.mockResolvedValueOnce({ ...STORED });
      const [Page, SettingsForm] = [await settingsPage(), await component(SETTINGS_FORM, 'SettingsForm')];
      const tree = await Page(params());
      expect(load).toHaveBeenCalledTimes(1);
      const forms = findAll(tree, SettingsForm);
      expect(forms, 'exactly one SettingsForm').toHaveLength(1);
      expect(forms[0]!.props, 'props exactly {initial}').toEqual({ initial: STORED });
      const html = await renderTree(tree);
      const text = textOf(html);
      expect(text).toContain('Network');
      expect(html).toMatch(/<h1[^>]*>\s*Settings\s*<\/h1>/);
      expect(text, 'AC-A14 note (UX §3a intro)').toContain('These apply to every center. Staff phones and TV boards pick up a change within 10 minutes.');
      expect(text).toContain('Past changes are listed in the Audit log.');
      expect(html, 'the Audit log link: Platform scope, "Centers and settings" category').toMatch(/<a[^>]*href="\/console\/audit\?scope=platform&amp;category=center"/);
      expect(text, 'no error card').not.toContain("We couldn't load the settings.");
    });
  }

  it('settings read null → "! We couldn\'t load the settings." (role="alert") + "Try again" → /console/settings; no SettingsForm, no input (UX §3d)', async () => {
    accessState.role = 'platform_admin';
    const load = await settingsLoader();
    load.mockResolvedValueOnce(null);
    const [Page, SettingsForm] = [await settingsPage(), await component(SETTINGS_FORM, 'SettingsForm')];
    const tree = await Page(params());
    expect(findAll(tree, SettingsForm), 'no form on a failed read').toHaveLength(0);
    const html = await renderTree(tree);
    expect(textOf(html)).toContain("We couldn't load the settings.");
    expect(html, 'the card is an alert').toMatch(/role="alert"[^>]*>[\s\S]*We couldn(&#x27;|')t load the settings\./);
    expect(tryAgainHref(html)).toBe('/console/settings');
    expect(html, 'no input').not.toContain('<input');
    expect(textOf(html)).not.toContain('Review changes');
  });
});

// =====================================================================================================================
// 11 B6 — Settings without the TV linger field (spec AC-33 [B], E-15, D-59 amended, D-9 (a); ux §6). The page still
// reads and passes the stored three values (`initial` exactly as read, linger included: the form sends it back
// unchanged), but the rendered form has two fields only and never names the linger. Red at the test commit: the
// rendered form still shows "TV keeps served orders" (three inputs).
// =====================================================================================================================
describe('Settings page 11 B6: no TV linger field (D-59 amended)', () => {
  for (const linger of [60, 0, 600]) {
    it(`stored linger ${linger}: SettingsForm initial = the stored values incl. tvServedLingerS ${linger}; rendered: exactly 2 inputs (Staff refresh, TV refresh), no "TV keeps served orders", no linger help`, async () => {
      accessState.role = 'platform_admin';
      const load = await settingsLoader();
      const stored = { ...STORED, tvServedLingerS: linger };
      load.mockResolvedValueOnce({ ...stored });
      const [Page, SettingsForm] = [await settingsPage(), await component(SETTINGS_FORM, 'SettingsForm')];
      const tree = await Page(params());
      const forms = findAll(tree, SettingsForm);
      expect(forms).toHaveLength(1);
      expect(forms[0]!.props, 'props exactly {initial}, linger kept').toEqual({ initial: stored });
      const html = await renderTree(tree);
      const text = textOf(html);
      expect(html.match(/<input\b/g), 'two inputs').toHaveLength(2);
      expect(text).toContain('Staff refresh');
      expect(text).toContain('TV refresh');
      expect(text, 'no linger label').not.toContain('TV keeps served orders');
      expect(text, 'no linger help').not.toContain('How long a served order stays on the TV board');
      expect(text, 'no linger range').not.toContain('0 to 600 seconds');
    });
  }
});
