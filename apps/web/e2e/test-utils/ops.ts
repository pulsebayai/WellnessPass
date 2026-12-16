// 08-A Playwright helpers for the console Queue (spec-08a.md Test strategy §1, §5; plan A10, appended by A11).
// New file, tester-owned; changes no existing helper. Used by queue-monitor.spec.ts, queue-monitor-states.spec.ts and
// ops-a11y.spec.ts (A10), daily-counts.spec.ts (A11).
// - Copy (QCOPY) and the UX §0.6 "Waiting (monitor)" formatter are typed from ux-08a.md §1/§7, never imported from
//   the source.
// - MonitorMock: page.route for the page's own GET /console/queue/live (same origin). It answers each request from a
//   queue (a snapshot built for the center id the request names, an error status, a redirect, an abort or a hold), records
//   every request and its `center` param. Fetch probe: start/answer times (page clock) and in-flight count of
//   /console/queue/live fetches, so a test can step page.clock and wait for each read to finish (06 TvMock pattern).
// - Table reader: rows by the spec §13 testIDs `queue-row-{kind}-{token}`; cells by the counter table's `scope` headers.
// - Real-data fixture helpers (L): order ids, staff advances through `queue-action`, ending every visit in `finally`.
// Test data: mocked snapshots use test-made token numbers only; real data uses throwaway centers and pool accounts
// (docs/test-data.md); no names, phones or ids are printed.
import { formatToken } from '@wp/domain';
import { expect, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { adminDb, runId, type ThrowawayUser } from './admin-db';
import { postQueueAction } from './queue-action';

export const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
export const QUEUE_PATH = '/console/queue';
export const LIVE_PATH = '/console/queue/live';
export const REFRESH_MS = 30_000;
export const STALE_MS = 60_000;

export type Kind = 'tea' | 'shake';

// ---------------------------------------------------------------------------------------------------------------
// Copy (ux-08a.md §1, §7)
// ---------------------------------------------------------------------------------------------------------------
export const QCOPY = {
  h1: 'Queue',
  tabsNav: 'Queue views',
  tabLive: 'Live queue',
  tabCounts: 'Daily counts',
  intro: (center: string) => `Open orders at ${center} today, longest wait first. Staff move orders on their phones; nothing can be changed here.`,
  footer: (tz: string) => `Times in ${tz}. Tokens only: names and phone numbers are not shown here.`,
  refreshNow: 'Refresh now',
  refreshing: 'Refreshing…',
  offlineHelp: 'Connect to the internet to refresh.',
  counter: { tea: 'Tea counter', shake: 'Shake counter' } as Record<Kind, string>,
  caption: { tea: 'Tea counter, open orders, longest wait first', shake: 'Shake counter, open orders, longest wait first' } as Record<Kind, string>,
  headers: ['Token', 'State', 'Waiting'],
  empty: { tea: 'No tea orders waiting.', shake: 'No shake orders waiting.' } as Record<Kind, string>,
  guest: 'Guest',
  loadError: "We couldn't load the queue.",
  tryAgain: 'Try again',
  centerChanged: (center: string) => `The center changed in another tab. Reload to see the queue for ${center}.`,
  unavailable: "This center's queue is no longer available to you. Reload the page.",
  reload: 'Reload',
  noCenter: 'No active centers yet. Create a center to see its queue.',
  goToCenters: 'Go to Centers',
  announce: {
    manual: (tea: number, shake: number) => `Updated. Tea counter ${tea} waiting, shake counter ${shake} waiting.`,
    failed: "Couldn't refresh the queue.",
    stale: 'The queue is not up to date.',
    recovered: 'The queue is up to date again.',
  },
} as const;

/** Count line: "{n} waiting · {q} in queue · {p} preparing"; zero: "0 waiting" (UX §1a 6). */
export const countLine = (queued: number, preparing: number) =>
  queued + preparing === 0 ? '0 waiting' : `${queued + preparing} waiting · ${queued} in queue · ${preparing} preparing`;
/** Context lines (UX §1a 6, §7; singular for 1). */
export const teaContext = (k: number) => (k === 1 ? 'Also 1 tea served, waiting for Tea done.' : `Also ${k} teas served, waiting for Tea done.`);
export const shakeContext = (k: number) => (k === 1 ? 'Also 1 shake locked until its tea is done.' : `Also ${k} shakes locked until their tea is done.`);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// UX §0.6 / §11.1 (designer ruling 16 Dec): h:mm:ss am/pm (status line) and h:mm am/pm (stale banner), no leading zero
// on the hour, lower-case am/pm, en-IN in the center timezone; the time is the client clock at the last good read.
const CLOCK_S = String.raw`(?:[1-9]|1[0-2]):[0-5]\d:[0-5]\d\s[ap]m`;
const CLOCK_M = String.raw`(?:[1-9]|1[0-2]):[0-5]\d\s[ap]m`;
/** Whole-element text with an optional leading aria-hidden glyph (e.g. "!", "○"). */
export const glyphText = (glyph: string, text: string) => new RegExp(`^\\s*${esc(glyph)}\\s*${esc(text)}\\s*$`);
export const STATE_TEXT = { queued: glyphText('○', 'In queue'), preparing: glyphText('◐', 'Preparing') } as const;
export const STATUS_LIVE = new RegExp(`^\\s*Updated ${CLOCK_S} · refreshes every 30 seconds\\s*$`);
export const STATUS_STALE = new RegExp(`^\\s*Last updated ${CLOCK_S}\\s*$`);
export const REFRESH_FAILED_LINE = glyphText('!', "Couldn't refresh. Trying again in 30 seconds.");
export const STALE_LINE = new RegExp(`^\\s*!\\s*Not updated since ${CLOCK_M}\\. These orders may have changed\\.\\s*$`);

/** Clock text of epoch `ms` in `tz` (UX §0.6, re-typed): "10:42:15 am" (seconds) or "10:42 am". */
export function clockText(ms: number, tz: string, seconds: boolean): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? NaN);
  const h23 = get('hour') % 24;
  const h12 = h23 % 12 === 0 ? 12 : h23 % 12;
  const mm = String(get('minute')).padStart(2, '0');
  const ss = String(get('second')).padStart(2, '0');
  return `${h12}:${mm}${seconds ? `:${ss}` : ''} ${h23 < 12 ? 'am' : 'pm'}`;
}
/** Whole-element text matcher for the status line / stale banner at a known time (any whitespace before am/pm). */
export const statusAt = (kind: 'live' | 'stale', ms: number, tz = 'Asia/Kolkata') => {
  const t = esc(clockText(ms, tz, true)).replace(' ', '\\s');
  return new RegExp(kind === 'live' ? `^\\s*Updated ${t} · refreshes every 30 seconds\\s*$` : `^\\s*Last updated ${t}\\s*$`);
};
export const staleLineAt = (ms: number, tz = 'Asia/Kolkata') =>
  new RegExp(`^\\s*!\\s*Not updated since ${esc(clockText(ms, tz, false)).replace(' ', '\\s')}\\. These orders may have changed\\.\\s*$`);

/** UX §0.6 "Waiting (monitor)": floor minutes; < 1 min "Under 1 min"; < 60 min "{m} min"; else "{h} h {m} min". */
export function formatWaiting(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return 'Under 1 min';
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
/** Screen-reader token: "token 0 1 5". */
export const srToken = (n: number) => `token ${formatToken(n).split('').join(' ')}`;
export const rowTestId = (kind: Kind, token: number) => `queue-row-${kind}-${formatToken(token)}`;

// ---------------------------------------------------------------------------------------------------------------
// Live bodies (API §1a row 7)
// ---------------------------------------------------------------------------------------------------------------
export type MRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: Kind; state: 'queued' | 'preparing'; queuedAt: string };
export type SnapshotSpec = {
  serverNow: string;
  tea?: MRow[];
  shake?: MRow[];
  context?: { teaServed: number; shakeLocked: number };
  centerName?: string;
  timezone?: string;
  serviceDay?: string;
};
export const mrow = (kind: Kind, tokenNo: number, state: 'queued' | 'preparing', queuedAt: string, visitKind: 'member' | 'guest' = 'member'): MRow => ({
  tokenNo,
  visitKind,
  kind,
  state,
  queuedAt,
});
const opens = (rows: MRow[]) => ({ queued: rows.filter((r) => r.state === 'queued').length, preparing: rows.filter((r) => r.state === 'preparing').length });

/** A body `parseLiveBody` accepts for `centerId` (open counts derived from the rows). */
export function liveBody(centerId: string, s: SnapshotSpec): Record<string, unknown> {
  const tea = s.tea ?? [];
  const shake = s.shake ?? [];
  return {
    ok: true,
    centerId,
    centerName: s.centerName ?? 'E2E Center',
    serviceDay: s.serviceDay ?? s.serverNow.slice(0, 10),
    serverNow: s.serverNow,
    timezone: s.timezone ?? 'Asia/Kolkata',
    tea,
    shake,
    open: { tea: opens(tea), shake: opens(shake) },
    context: s.context ?? { teaServed: 0, shakeLocked: 0 },
  };
}
/** ISO time `ms` before/after `base`. */
export const isoShift = (base: string, ms: number) => new Date(Date.parse(base) + ms).toISOString();

// ---------------------------------------------------------------------------------------------------------------
// MonitorMock (page.route on the page's own refresh route)
// ---------------------------------------------------------------------------------------------------------------
export type LiveReply =
  | { type: 'snapshot'; spec: SnapshotSpec | ((n: number) => SnapshotSpec) }
  | { type: 'json'; status: number; body: unknown }
  | { type: 'redirect'; location: string }
  | { type: 'abort' }
  | { type: 'hold' };
export const snapshot = (spec: SnapshotSpec): LiveReply => ({ type: 'snapshot', spec });
export const liveError = (status = 503, code = 'error'): LiveReply => ({ type: 'json', status, body: { ok: false, code } });
export const LIVE_HOLD: LiveReply = { type: 'hold' };
export const LIVE_ABORT: LiveReply = { type: 'abort' };

export type SeenLive = { url: string; center: string | null; method: string };
const isLive = (u: URL) => u.pathname === LIVE_PATH;

export class MonitorMock {
  queue: LiveReply[] = [];
  fallback: LiveReply;
  readonly seen: SeenLive[] = [];
  private held: Route[] = [];

  constructor(o: { replies?: LiveReply[]; fallback?: LiveReply } = {}) {
    this.queue = [...(o.replies ?? [])];
    this.fallback = o.fallback ?? liveError(503);
  }

  get heldCount(): number {
    return this.held.length;
  }

  push(...r: LiveReply[]): void {
    this.queue.push(...r);
  }

  async install(page: Page): Promise<void> {
    await page.route(isLive, (route) => this.handle(route));
  }

  private async handle(route: Route): Promise<void> {
    const req = route.request();
    const u = new URL(req.url());
    const center = u.searchParams.get('center');
    this.seen.push({ url: req.url(), center, method: req.method() });
    const reply = this.queue.shift() ?? this.fallback;
    await this.answer(route, reply, center ?? '');
  }

  private async answer(route: Route, reply: LiveReply, center: string): Promise<void> {
    try {
      if (reply.type === 'hold') {
        this.held.push(route);
        return;
      }
      if (reply.type === 'abort') {
        await route.abort('failed');
        return;
      }
      if (reply.type === 'redirect') {
        await route.fulfill({ status: 307, headers: { location: reply.location, 'cache-control': 'no-store' }, body: '' });
        return;
      }
      const body = reply.type === 'snapshot' ? liveBody(center, typeof reply.spec === 'function' ? reply.spec(this.seen.length) : reply.spec) : reply.body;
      const status = reply.type === 'snapshot' ? 200 : reply.status;
      await route.fulfill({ status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) });
    } catch {
      // the page aborted the read (10 s client limit) or closed
    }
  }

  /** Answers every held request with `reply` (default: abort). */
  async release(reply: LiveReply = LIVE_ABORT): Promise<void> {
    const held = this.held.splice(0);
    for (const r of held) {
      const center = new URL(r.request().url()).searchParams.get('center') ?? '';
      await this.answer(r, reply, center);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Init scripts and clock stepping
// ---------------------------------------------------------------------------------------------------------------
/** Records page-clock start and answer times of /console/queue/live fetches and the number in flight. */
export async function addLiveProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Probe = { inflight: number; starts: number[]; answers: number[] };
    const w = window as unknown as { __wpLive: Probe; fetch: typeof fetch };
    const probe: Probe = { inflight: 0, starts: [], answers: [] };
    w.__wpLive = probe;
    const orig = window.fetch;
    w.fetch = function probeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.indexOf('/console/queue/live') === -1) return orig.call(window, input, init);
      probe.inflight += 1;
      probe.starts.push(Date.now());
      const p = orig.call(window, input, init);
      p.then(
        () => {
          probe.inflight -= 1;
          probe.answers.push(Date.now());
        },
        () => {
          probe.inflight -= 1;
          probe.answers.push(Date.now());
        },
      );
      return p;
    };
  });
}

type ProbeView = { inflight: number; starts: number[]; answers: number[] };
export const liveProbe = (page: Page): Promise<ProbeView> =>
  page.evaluate(() => (window as unknown as { __wpLive?: { inflight: number; starts: number[]; answers: number[] } }).__wpLive ?? { inflight: 0, starts: [], answers: [] });

/** Waits until every refresh read the page started has an answer (held mock requests excepted). */
export async function settleLive(page: Page, mock: MonitorMock): Promise<void> {
  await expect
    .poll(async () => (await liveProbe(page)).inflight - mock.heldCount, { message: 'page finished its in-flight queue reads', timeout: 10_000 })
    .toBeLessThanOrEqual(0);
  // One more turn for React to render the answer. Not requestAnimationFrame: page.clock fakes rAF as a clock timer
  // (playwright-core 1.65.1 coreBundle, fake `requestAnimationFrame` → clock.addTimer "AnimationFrame"), so it never fires
  // while the clock is paused (run 49758962729). MessageChannel is not faked and is what React's scheduler uses; two
  // round trips let a scheduled render run. Assertions after this still auto-retry; no page time passes here.
  await page.evaluate(
    () =>
      new Promise<void>((r) => {
        let n = 0;
        const ch = new MessageChannel();
        ch.port1.onmessage = () => {
          n += 1;
          if (n >= 2) {
            ch.port1.close();
            r();
          } else ch.port2.postMessage(0);
        };
        ch.port2.postMessage(0);
      }),
  );
}

/** Runs the paused page clock forward by `ms` in chunks of ≤ `chunk`, letting each read finish before the next. */
export async function stepLive(page: Page, mock: MonitorMock, ms: number, chunk = 1000): Promise<void> {
  let left = ms;
  while (left > 0) {
    const n = Math.min(chunk, left);
    await page.clock.runFor(n);
    await settleLive(page, mock);
    left -= n;
  }
}

/** Steps the paused clock until the mock sees one more refresh request (≤ 35 s of page time), then settles. */
export async function nextLiveRead(page: Page, mock: MonitorMock, what = 'the next refresh read'): Promise<void> {
  const n = mock.seen.length;
  for (let i = 0; i < 70 && mock.seen.length === n; i++) await stepLive(page, mock, 500, 500);
  expect(mock.seen.length, `${what} happened`).toBeGreaterThan(n);
  await settleLive(page, mock);
}

/** Pauses the page clock slightly ahead of its current time (pauseAt to the past throws). */
export async function pauseLive(page: Page, ahead = 300): Promise<number> {
  const t = (await page.evaluate(() => Date.now())) + ahead;
  await page.clock.pauseAt(t);
  return t;
}

/** `document.hidden` / `visibilityState` backed by a flag (same switch as test-utils/tv.ts, own copy). */
export async function addHiddenSwitch(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __wpHidden: boolean };
    w.__wpHidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => w.__wpHidden === true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (w.__wpHidden === true ? 'hidden' : 'visible') });
  });
}
export async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    (window as unknown as { __wpHidden: boolean }).__wpHidden = h;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

/** Sets the active-center UI preference cookie (path /console). */
export async function setActiveCenter(context: BrowserContext, centerId: string): Promise<void> {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value: centerId, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

// ---------------------------------------------------------------------------------------------------------------
// DOM reads
// ---------------------------------------------------------------------------------------------------------------
export const main = (page: Page) => page.getByRole('main');
export const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
export const tabsNav = (page: Page) => page.getByRole('navigation', { name: QCOPY.tabsNav });
export const refreshButton = (page: Page) => main(page).getByRole('button', { name: /^(Refresh now|Refreshing…)$/ });
export const counterTable = (page: Page, kind: Kind) => main(page).getByRole('table', { name: QCOPY.caption[kind] });
export const countLineOf = (page: Page, kind: Kind) => page.getByTestId(`queue-count-${kind}`);
export const contextOf = (page: Page, kind: Kind) => page.getByTestId(`queue-context-${kind}`);
export const emptyOf = (page: Page, kind: Kind) => page.getByTestId(`queue-empty-${kind}`);
export const refreshStatus = (page: Page) => page.getByTestId('queue-refresh-status');
export const refreshLine = (page: Page) => page.getByTestId('queue-refresh-line');
export const announcer = (page: Page) => page.getByTestId('queue-announcer');
export const anyQueueRows = (page: Page) => page.locator('[data-testid^="queue-row-"]');

/** First assertion of every monitor page test (plan A10 / spec §10 named guard). */
export async function guardQueue(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: QCOPY.h1, exact: true }), '08 queue page not built').toBeVisible();
}

/** Row test ids of one counter, top to bottom. */
export async function rowIds(page: Page, kind: Kind): Promise<string[]> {
  return page.locator(`[data-testid^="queue-row-${kind}-"]`).evaluateAll((els) => els.map((e) => e.getAttribute('data-testid') ?? ''));
}
export async function expectRows(page: Page, kind: Kind, ids: string[], what: string): Promise<void> {
  await expect.poll(() => rowIds(page, kind), { message: `${what}: ${kind} counter rows top to bottom` }).toEqual(ids);
}

export type CounterRow = { id: string; token: string; guest: boolean; state: string; waiting: string };
const norm = (t: string) => t.replace(/\s+/g, ' ').trim();

/** One counter table read by its `scope="col"` headers (Token row header, then State, Waiting). */
export async function readCounter(page: Page, kind: Kind): Promise<CounterRow[]> {
  const table = counterTable(page, kind);
  const headers = (await table.locator('thead th[scope="col"]').allInnerTexts()).map(norm);
  expect(headers, `${kind}: scope="col" headers Token · State · Waiting`).toEqual([...QCOPY.headers]);
  const rows = table.locator('tbody tr');
  const n = await rows.count();
  const out: CounterRow[] = [];
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    const id = (await r.getAttribute('data-testid')) ?? '';
    const th = r.locator(':scope > th[scope="row"]');
    expect(await th.count(), `${kind} row ${i}: one th[scope="row"] token cell`).toBe(1);
    const tds = (await r.locator(':scope > td').allTextContents()).map(norm);
    expect(tds.length, `${kind} row ${i}: State and Waiting cells`).toBe(2);
    const tokenText = norm((await th.textContent()) ?? '');
    out.push({ id, token: id.split('-').pop() ?? '', guest: /Guest/.test(tokenText), state: tds[0]!, waiting: tds[1]! });
  }
  return out;
}

/** Text of an element without aria-hidden subtrees, whitespace normalised. */
export async function spokenText(loc: Locator): Promise<string> {
  return loc.evaluate((el) => {
    const parts: string[] = [];
    const walk = (n: Node) => {
      if (n.nodeType === Node.ELEMENT_NODE && (n as Element).getAttribute('aria-hidden') === 'true') return;
      if (n.nodeType === Node.TEXT_NODE) parts.push(n.textContent ?? '');
      n.childNodes.forEach(walk);
    };
    walk(el);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Real-data fixture helpers (L; service key; throwaway centers and pool accounts only)
// ---------------------------------------------------------------------------------------------------------------
export const opsReason = () => `E2E ops ${runId()}`;

export async function orderIdOf(visitId: string, kind: Kind): Promise<string> {
  const { data, error } = await adminDb().from('orders').select('id').eq('visit_id', visitId).eq('kind', kind).single();
  if (error || !data) throw new Error(`ops: read ${kind} order failed: ${error?.code ?? 'no row'}`);
  return String(data.id);
}

/** One staff advance through `queue-action` (expected state → next); throws unless applied. */
export async function advance(staff: ThrowawayUser, visitId: string, kind: Kind, expectedState: string): Promise<number> {
  const orderId = await orderIdOf(visitId, kind);
  const a = await postQueueAction(staff, { action: 'advance', idempotencyKey: randomUUID(), orderId, expectedState });
  const answeredAt = Date.now();
  if (a.status !== 200 || a.body?.ok !== true || a.body?.noop === true) {
    throw new Error(`ops: advance ${kind} from ${expectedState} → ${a.status} ${String(a.body?.code ?? (a.body ? 'noop' : 'non-JSON'))}`);
  }
  return answeredAt;
}

/** Tea queued → preparing → served → completed (unlocks the shake). */
export async function completeTea(staff: ThrowawayUser, visitId: string): Promise<void> {
  for (const s of ['queued', 'preparing', 'served']) await advance(staff, visitId, 'tea', s);
}

/** Ends every still-active visit (staff cancel, no refund, reason `E2E ops <runId>`). Safe in `finally`. */
export async function endVisits(staff: ThrowawayUser, visitIds: string[]): Promise<void> {
  const problems: string[] = [];
  for (const visitId of visitIds) {
    const v = await adminDb().from('visits').select('status').eq('id', visitId).maybeSingle();
    if (v.error || !v.data) {
      problems.push(`read ${v.error?.code ?? 'no row'}`);
      continue;
    }
    if (v.data.status !== 'active') continue;
    const a = await postQueueAction(staff, { action: 'cancel', idempotencyKey: randomUUID(), visitId, reason: opsReason(), refund: false });
    if (a.status !== 200 || a.body?.ok !== true) problems.push(`cancel ${a.status} ${String(a.body?.code ?? 'non-JSON')}`);
  }
  if (problems.length) throw new Error(`ops: could not end every visit: ${problems.join(', ')}`);
}

/** Center-local service day (YYYY-MM-DD) of now. */
export function serviceDayIn(tz: string, at = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

/** Service-role read: row test ids of a center's open orders today (queued|preparing on active visits), per kind. */
export async function openRowIds(centerId: string): Promise<Record<Kind, string[]>> {
  const c = await adminDb().from('centers').select('timezone').eq('id', centerId).single();
  if (c.error || !c.data) throw new Error(`ops: read center timezone failed: ${c.error?.code ?? 'no row'}`);
  const day = serviceDayIn(String(c.data.timezone));
  const v = await adminDb()
    .from('visits')
    .select('token_no, orders!orders_visit_center_fk(kind, state)')
    .eq('center_id', centerId)
    .eq('service_day', day)
    .eq('status', 'active');
  if (v.error) throw new Error(`ops: read visits failed: ${v.error.code ?? 'error'}`);
  const out: Record<Kind, string[]> = { tea: [], shake: [] };
  for (const row of (v.data ?? []) as { token_no: number; orders: { kind: Kind; state: string }[] }[]) {
    for (const o of row.orders ?? []) if (o.state === 'queued' || o.state === 'preparing') out[o.kind].push(rowTestId(o.kind, row.token_no));
  }
  return out;
}
