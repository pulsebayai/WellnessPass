// 08-A Playwright helpers for the console Queue (spec-08a.md Test strategy §1, §5; plan A10, appended by A11).
// New file, tester-owned; changes no existing helper. Used by queue-monitor.spec.ts, queue-monitor-states.spec.ts and
// ops-a11y.spec.ts (A10), daily-counts.spec.ts and ops-a11y.spec.ts counts cases (A11).
// - Copy (QCOPY) and the UX §0.6 "Waiting (monitor)" formatter are typed from ux-08a.md §1/§7, never imported from
//   the source.
// - MonitorMock: page.route for the page's own GET /console/queue/live (same origin). It answers each request from a
//   queue (a snapshot built for the center id the request names, an error status, a redirect, an abort or a hold), records
//   every request and its `center` param. Fetch probe: start/answer times (page clock) and in-flight count of
//   /console/queue/live fetches, so a test can step page.clock and wait for each read to finish (06 TvMock pattern).
// - Table reader: rows by the spec §13 testIDs `queue-row-{kind}-{token}`; cells by the counter table's `scope` headers.
// - Real-data fixture helpers (L): order ids, staff start/step through `queue-action` (11 A5), ending every visit in `finally`.
// 11 E-13 (A9, 11-A part; spec "11-A compatibility strings" row "console monitor", ux §6): open orders are
// queued|preparing|ready; counts {queued, preparing, ready}; count line "{n} open · {q} new · {p} preparing · {r} ready" /
// "0 open"; states "○ New" / "◐ Preparing" / "● Ready"; announcement "Updated. Tea counter {n} open, shake counter {m} open.".
// Test data: mocked snapshots use test-made token numbers only; real data uses throwaway centers and pool accounts
// (docs/test-data.md); no names, phones or ids are printed.
import { formatToken } from '@wp/domain';
import { expect, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { adminDb, runId, type ThrowawayUser } from './admin-db';
import { sessionTokenFor, type CheckInCenter, type CheckInMember } from './checkin';
import { localSql } from './local-sql';
import { freshPoolStaff, postQueueAction } from './queue-action';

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
    manual: (tea: number, shake: number) => `Updated. Tea counter ${tea} open, shake counter ${shake} open.`,
    failed: "Couldn't refresh the queue.",
    stale: 'The queue is not up to date.',
    recovered: 'The queue is up to date again.',
  },
} as const;

/** Count line (11 ux §6): "{n} open · {q} new · {p} preparing · {r} ready", n = q + p + r; zero: "0 open". */
export const countLine = (queued: number, preparing: number, ready = 0) =>
  queued + preparing + ready === 0 ? '0 open' : `${queued + preparing + ready} open · ${queued} new · ${preparing} preparing · ${ready} ready`;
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
export const STATE_TEXT = { queued: glyphText('○', 'New'), preparing: glyphText('◐', 'Preparing'), ready: glyphText('●', 'Ready') } as const;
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
export type MRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: Kind; state: 'queued' | 'preparing' | 'ready'; queuedAt: string };
export type SnapshotSpec = {
  serverNow: string;
  tea?: MRow[];
  shake?: MRow[];
  context?: { teaServed: number; shakeLocked: number };
  centerName?: string;
  timezone?: string;
  serviceDay?: string;
};
export const mrow = (kind: Kind, tokenNo: number, state: MRow['state'], queuedAt: string, visitKind: 'member' | 'guest' = 'member'): MRow => ({
  tokenNo,
  visitKind,
  kind,
  state,
  queuedAt,
});
const opens = (rows: MRow[]) => ({
  queued: rows.filter((r) => r.state === 'queued').length,
  preparing: rows.filter((r) => r.state === 'preparing').length,
  ready: rows.filter((r) => r.state === 'ready').length,
});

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

// 11 A5 (E-13; spec AC-4, AC-6, AC-12, AC-13): `advance` is retired. `queued` is left by `start`, which takes a person
// with no open (preparing/ready) order, so every start uses a fresh throwaway pool staff at the visit's centre ("one
// throwaway staff per open order"); `preparing`/`ready` are left by `step` from that order's owner only; tea `served`
// (Tea done) is a `step` by the caller's staff (any staff of the centre). Starts must follow FIFO (AC-7): callers start
// the oldest queued token of a kind first.
const opsOwners = new Map<string, ThrowawayUser>();

async function visitCenter(visitId: string): Promise<{ id: string; slug: string; name: string }> {
  const v = await adminDb().from('visits').select('center_id').eq('id', visitId).single();
  if (v.error || !v.data) throw new Error(`ops: read the visit failed: ${v.error?.code ?? 'no row'}`);
  const c = await adminDb().from('centers').select('id, slug, name').eq('id', String(v.data.center_id)).single();
  if (c.error || !c.data) throw new Error(`ops: read the visit's centre failed: ${c.error?.code ?? 'no row'}`);
  return { id: String(c.data.id), slug: String(c.data.slug), name: String(c.data.name) };
}

/**
 * One staff transition through `queue-action` from `expectedState` to its next state (queued → preparing → ready →
 * served → completed for tea; queued → preparing → ready → served for shake); throws unless applied. Returns the time
 * the answer arrived.
 */
export async function advance(staff: ThrowawayUser, visitId: string, kind: Kind, expectedState: string): Promise<number> {
  const orderId = await orderIdOf(visitId, kind);
  let actor = staff;
  let body: Record<string, unknown>;
  if (expectedState === 'queued') {
    actor = await freshPoolStaff(await visitCenter(visitId));
    opsOwners.set(orderId, actor);
    body = { action: 'start', idempotencyKey: randomUUID(), orderId };
  } else {
    if (expectedState === 'preparing' || expectedState === 'ready') actor = opsOwners.get(orderId) ?? staff;
    body = { action: 'step', idempotencyKey: randomUUID(), orderId, expectedState };
  }
  const a = await postQueueAction(actor, body);
  const answeredAt = Date.now();
  if (a.status !== 200 || a.body?.ok !== true || a.body?.noop === true) {
    throw new Error(`ops: ${String(body.action)} ${kind} from ${expectedState} → ${a.status} ${String(a.body?.code ?? (a.body ? 'noop' : 'non-JSON'))}`);
  }
  return answeredAt;
}

/** Tea queued → preparing → ready → served → completed (unlocks the shake). */
export async function completeTea(staff: ThrowawayUser, visitId: string): Promise<void> {
  for (const s of ['queued', 'preparing', 'ready', 'served']) await advance(staff, visitId, 'tea', s);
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

/** Service-role read: row test ids of a center's open orders today (queued|preparing|ready on active visits), per kind. */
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
    for (const o of row.orders ?? []) if (o.state === 'queued' || o.state === 'preparing' || o.state === 'ready') out[o.kind].push(rowTestId(o.kind, row.token_no));
  }
  return out;
}

// =====================================================================================================================
// A11 — Daily counts (`/console/queue/counts`): copy, the UX §0.6 formats re-typed, DOM readers, the spec §4 SQL checks
// and the fixture helpers of daily-counts.spec.ts / ops-a11y.spec.ts. Copy typed from ux-08a.md §2/§7 (never imported).
// =====================================================================================================================
export const COUNTS_PATH = '/console/queue/counts';
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ymd = (day: string) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return { y, m, d, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
};
/** "Mon 14 Dec" (day picker, UX §0.6 Date). */
export const pickerLabel = (day: string) => {
  const { m, d, wd } = ymd(day);
  return `${WEEKDAYS_SHORT[wd]} ${d} ${MONTHS_SHORT[m - 1]}`;
};
/** "16 December 2026" (picker accessible names). */
export const fullDate = (day: string) => {
  const { y, m, d } = ymd(day);
  return `${d} ${MONTHS_LONG[m - 1]} ${y}`;
};
/** "Wednesday 16 December 2026" (day heading line h2). */
export const headingDate = (day: string) => `${WEEKDAYS_LONG[ymd(day).wd]} ${fullDate(day)}`;
/** "16 Dec 2026" (UX §0.6 Date; past-day empty card). */
export const shortDate = (day: string) => {
  const { y, m, d } = ymd(day);
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
};
/**
 * Exact accessible name of picker link `index` (0 = Today, 1 = Yesterday) for `day` (ux-08a.md §13 3):
 * "Today, 16 December 2026", "Yesterday, 15 December 2026", "Monday, 14 December 2026".
 */
export const pickerName = (day: string, index: number) =>
  `${index === 0 ? 'Today' : index === 1 ? 'Yesterday' : WEEKDAYS_LONG[ymd(day).wd]}, ${fullDate(day)}`;
/** Exact href of picker link `index` for `day` (spec §9 ruling 28: "Today" is the bare path, never `?day=T`). */
export const pickerHref = (day: string, index: number) => (index === 0 ? '/console/queue/counts' : `/console/queue/counts?day=${day}`);
/** [T, T-1, …, T-6] (UTC date math). */
export function windowDays(today: string): string[] {
  const { y, m, d } = ymd(today);
  return Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
}

export const CCOPY = {
  h1: 'Daily counts',
  intro: (center: string, tz: string) => `Visits, credits and waits at ${center} for one service day. Service days follow ${center}'s local date (${tz}).`,
  pickerNav: 'Service day',
  today: 'Today',
  yesterday: 'Yesterday',
  refresh: 'Refresh',
  soFar: /So far today · counted at (?:[1-9]|1[0-2]):[0-5]\d\s[ap]m/,
  countedAt: /Counted at (?:[1-9]|1[0-2]):[0-5]\d\s[ap]m/,
  emptyToday: (center: string) => `No visits at ${center} yet today. Check-ins and guest visits appear here.`,
  emptyPast: (center: string, day: string) => `No visits at ${center} on ${shortDate(day)}.`,
  loadError: "We couldn't load the counts.",
  outcomeCaption: /^Visits by outcome, /,
  hoursCaption: /^Waits and visits by hour, /,
  outcomeHeaders: ['All', 'Served', 'Cancelled by staff', 'Ended at day close', 'Still open'],
  hourHeaders: ['Hour', 'Visits', 'Guests', 'Teas served', 'Tea wait, median', 'Tea wait, 90th percentile', 'Shakes served', 'Shake wait, median', 'Shake wait, 90th percentile'],
  region: 'Waits and visits by hour (scrolls sideways)',
  guestNote: 'Guests use no credit. These are drinks served without a credit.',
  footnote:
    'Wait = time from joining the queue to served. Tea joins at check-in; the shake joins when the tea is done. 90th percentile: 9 in 10 orders were served within this time. Teas served and Shakes served are counted in the hour the order joined its queue, the same hour as its wait.',
  footer: (tz: string) => `Times in ${tz}. Counts only: no names or phone numbers. Adjustments not linked to a visit are in the Audit log.`,
  noData: '—',
  // 11 B6 (ux §6, §7 console.counts; O-7 (a)): medians per kind, whole day.
  madeHeading: 'Made and collected',
  madeLine: (kind: 'Tea' | 'Shake', made: string, collected: string) => `${kind}: made in ${made} · collected ${collected} after ready`,
  madeNote: 'Made: from joining the queue to Ready. Collected: from Ready to Served. Days before R1.1 have no Ready times.',
} as const;

// ---- UX §0.6 formats (re-typed from the UX and API §9 rulings 1–3, never imported from the source) ----
export const fmtCount = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(n);
export const plural = (n: number, one: string, many: string) => `${fmtCount(n)} ${n === 1 ? one : many}`;
/** Wait statistic: round once to whole seconds, then truncate (ruling 2). */
export function fmtWait(ms: number | null): string {
  if (ms === null) return CCOPY.noData;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 === 0 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
/** Percentage (ruling 3). */
export function fmtPercent(part: number, whole: number): string {
  if (whole === 0) return CCOPY.noData;
  const pct = (part * 100) / whole;
  if (part > 0 && pct < 0.5) return '<1%';
  // R2 N-8 (ux-08a.md §14 2): part < whole never shows "100%".
  if (part < whole && Math.round(pct) >= 100) return '>99%';
  return `${Math.round(pct)}%`;
}
/** Hour bucket (ruling 1). */
export function fmtHour(h: number): string {
  const half = (x: number) => (x < 12 || x === 24 ? 'am' : 'pm');
  const t = (x: number) => (x % 12 === 0 ? 12 : x % 12);
  return half(h) === half(h + 1) ? `${t(h)}–${t(h + 1)} ${half(h)}` : `${t(h)} ${half(h)} – ${t(h + 1)} ${half(h + 1)}`;
}

// ---- DOM readers ----
/** First assertion of every counts page test (plan A11 / spec §10 named guard). */
export async function guardCounts(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: CCOPY.h1, exact: true }), '08 counts page not built').toBeVisible();
}
export const pickerNav = (page: Page) => page.getByRole('navigation', { name: CCOPY.pickerNav });
export const countsTestId = (page: Page, id: string) => page.getByTestId(id);
/** The center timezone as the page states it in its intro ("… local date ({tz})."). */
export async function introTimezone(page: Page, center: string): Promise<string> {
  const intro = main(page).getByText(new RegExp(`^Visits, credits and waits at ${esc(center)} for one service day\\.`));
  const m = /\(([^()]+)\)\.\s*$/.exec(norm((await intro.textContent()) ?? ''));
  expect(m, 'intro names the timezone').not.toBeNull();
  return m![1]!;
}

export type CountsCell = { text: string; ms: string | null; tag: string; scope: string | null };
/** Cells of every row of the table whose accessible name (caption) matches `caption`; visible text only (sr-only dropped). */
export async function readCountsTable(page: Page, caption: RegExp): Promise<CountsCell[][]> {
  const table = main(page).getByRole('table', { name: caption });
  await expect(table, `table ${caption}`).toHaveCount(1);
  return table.evaluate((t) => {
    const hiddenForSight = (el: Element) => {
      if (el.classList.contains('sr-only')) return true;
      const s = getComputedStyle(el);
      return s.position === 'absolute' && parseFloat(s.width) <= 1 && parseFloat(s.height) <= 1;
    };
    const visible = (root: Element) => {
      const parts: string[] = [];
      const walk = (n: Node) => {
        if (n.nodeType === Node.ELEMENT_NODE && hiddenForSight(n as Element)) return;
        if (n.nodeType === Node.TEXT_NODE) parts.push(n.textContent ?? '');
        n.childNodes.forEach(walk);
      };
      walk(root);
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    };
    return Array.from(t.querySelectorAll('tr')).map((tr) =>
      Array.from(tr.querySelectorAll(':scope > th, :scope > td')).map((c) => ({
        text: visible(c),
        ms: c.getAttribute('data-ms'),
        tag: c.tagName.toLowerCase(),
        scope: c.getAttribute('scope'),
      })),
    );
  });
}

// ---- spec §4 SQL checks (read-only, as postgres on the ephemeral stack; one statement, `key|value` lines) ----
export type CountsTruth = {
  member: { total: number; served: number; staffCancelled: number; dayClosed: number; active: number };
  guest: { total: number; served: number; staffCancelled: number; dayClosed: number; active: number };
  creditBacks: { total: number; refund: number; adjustment: number };
  guestServed: { tea: number; shake: number };
  tokensUsed: number;
  visitsByHour: Record<number, { member: number; guest: number }>;
  waits: Record<Kind, { day: { n: number; median: number; p90: number } | null; byHour: Record<number, { n: number; median: number; p90: number }> }>;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** The API §2.4 waits SQL, verbatim in substance, per hour (`grouped`) or for the whole day. */
function waitsSql(kind: Kind, centerId: string, day: string, grouped: boolean): string {
  const ms = 'floor(extract(epoch from o.served_at)*1000) - floor(extract(epoch from o.queued_at)*1000)';
  const hour = 'extract(hour from o.queued_at at time zone c.timezone)';
  return `select 'wait|${kind}|' || ${grouped ? `${hour}::text` : `'day'`} || '|' || count(*) || '|' ||
    percentile_disc(0.5) within group (order by ${ms}) || '|' || percentile_disc(0.9) within group (order by ${ms})
    from public.orders o join public.visits v on v.id = o.visit_id join public.centers c on c.id = v.center_id
    where v.center_id = '${centerId}' and v.service_day = '${day}' and o.kind = '${kind}' and o.served_at is not null
    ${grouped ? `group by ${hour}` : ''}`;
}
export function countsTruth(centerId: string, day: string): CountsTruth {
  if (!UUID_RE.test(centerId) || !DAY_RE.test(day)) throw new Error('ops: countsTruth needs a UUID and a YYYY-MM-DD day');
  const v = `(select * from public.visits where center_id = '${centerId}' and service_day = '${day}')`;
  const sql = `
    select 'visits|' || kind || '|total|' || count(*) from ${v} x group by kind
    union all select 'visits|' || kind || '|served|' || count(*) from ${v} x where status = 'completed' group by kind
    union all select 'visits|' || kind || '|staffCancelled|' || count(*) from ${v} x where status = 'cancelled' and end_reason = 'staff_cancelled' group by kind
    union all select 'visits|' || kind || '|dayClosed|' || count(*) from ${v} x where status = 'cancelled' and end_reason = 'day_closed' group by kind
    union all select 'visits|' || kind || '|active|' || count(*) from ${v} x where status = 'active' group by kind
    union all select 'cb|total|' || count(distinct l.visit_id) from public.credit_ledger l join ${v} x on x.id = l.visit_id
      where x.kind = 'member' and l.entry_type in ('refund','adjustment')
    union all select 'cb|' || l.entry_type || '|' || count(distinct l.visit_id) from public.credit_ledger l join ${v} x on x.id = l.visit_id
      where x.kind = 'member' and l.entry_type in ('refund','adjustment') group by l.entry_type
    union all select 'gs|tea|' || count(*) from public.orders o join ${v} x on x.id = o.visit_id where x.kind = 'guest' and o.kind = 'tea' and o.state in ('served','completed')
    union all select 'gs|shake|' || count(*) from public.orders o join ${v} x on x.id = o.visit_id where x.kind = 'guest' and o.kind = 'shake' and o.state = 'served'
    union all select 'tokens|' || coalesce(max(token_no), 0) from ${v} x
    union all select 'vh|' || extract(hour from x.accepted_at at time zone c.timezone)::text || '|' || x.kind || '|' || count(*)
      from ${v} x join public.centers c on c.id = x.center_id group by extract(hour from x.accepted_at at time zone c.timezone), x.kind
    union all ${waitsSql('tea', centerId, day, true)}
    union all ${waitsSql('tea', centerId, day, false)}
    union all ${waitsSql('shake', centerId, day, true)}
    union all ${waitsSql('shake', centerId, day, false)}`;
  const zero = () => ({ total: 0, served: 0, staffCancelled: 0, dayClosed: 0, active: 0 });
  const t: CountsTruth = {
    member: zero(),
    guest: zero(),
    creditBacks: { total: 0, refund: 0, adjustment: 0 },
    guestServed: { tea: 0, shake: 0 },
    tokensUsed: 0,
    visitsByHour: {},
    waits: { tea: { day: null, byHour: {} }, shake: { day: null, byHour: {} } },
  };
  for (const line of localSql(sql).split('\n').map((l) => l.trim()).filter(Boolean)) {
    const p = line.split('|');
    if (p[0] === 'visits') (t[p[1] as 'member' | 'guest'] as Record<string, number>)[p[2]!] = Number(p[3]);
    else if (p[0] === 'cb') (t.creditBacks as Record<string, number>)[p[1]!] = Number(p[2]);
    else if (p[0] === 'gs') (t.guestServed as Record<string, number>)[p[1]!] = Number(p[2]);
    else if (p[0] === 'tokens') t.tokensUsed = Number(p[1]);
    else if (p[0] === 'vh') {
      const h = Number(p[1]);
      t.visitsByHour[h] ??= { member: 0, guest: 0 };
      t.visitsByHour[h]![p[2] as 'member' | 'guest'] = Number(p[3]);
    } else if (p[0] === 'wait') {
      const s = { n: Number(p[3]), median: Number(p[4]), p90: Number(p[5]) };
      if (p[2] === 'day') t.waits[p[1] as Kind].day = s;
      else t.waits[p[1] as Kind].byHour[Number(p[2])] = s;
    }
  }
  return t;
}

/**
 * 11 B6 (O-7 (a)): whole-day medians per kind as the page must show them, from SQL (read-only, as postgres on the
 * ephemeral stack): made = ready_at − queued_at, collected = served_at − ready_at, both timestamps set; nearest rank =
 * percentile_disc(0.5), the same ms truncation as the waits SQL. null when the kind has no sample.
 */
export type MadeTruth = Record<Kind, { made: { n: number; median: number } | null; collected: { n: number; median: number } | null }>;
export function madeCollectedTruth(centerId: string, day: string): MadeTruth {
  if (!UUID_RE.test(centerId) || !DAY_RE.test(day)) throw new Error('ops: madeCollectedTruth needs a UUID and a YYYY-MM-DD day');
  const ms = (a: string, b: string) => `floor(extract(epoch from o.${a})*1000) - floor(extract(epoch from o.${b})*1000)`;
  const from = `from public.orders o join public.visits v on v.id = o.visit_id where v.center_id = '${centerId}' and v.service_day = '${day}'`;
  const sql = `
    select 'made|' || o.kind || '|' || count(*) || '|' || percentile_disc(0.5) within group (order by ${ms('ready_at', 'queued_at')})
      ${from} and o.ready_at is not null and o.queued_at is not null group by o.kind
    union all select 'collected|' || o.kind || '|' || count(*) || '|' || percentile_disc(0.5) within group (order by ${ms('served_at', 'ready_at')})
      ${from} and o.served_at is not null and o.ready_at is not null group by o.kind`;
  const t: MadeTruth = { tea: { made: null, collected: null }, shake: { made: null, collected: null } };
  for (const line of localSql(sql).split('\n').map((l) => l.trim()).filter(Boolean)) {
    const [what, kind, n, median] = line.split('|') as ['made' | 'collected', Kind, string, string];
    t[kind][what] = { n: Number(n), median: Number(median) };
  }
  return t;
}

/** 11 B6: visible text (sr-only dropped) of every <dl> in main whose text starts "Tea: made in" / "Shake: made in". */
export async function readMadeLines(page: Page): Promise<string[]> {
  return main(page)
    .locator('dl')
    .evaluateAll((dls) => {
      const hiddenForSight = (el: Element) => {
        if (el.classList.contains('sr-only')) return true;
        const s = getComputedStyle(el);
        return s.position === 'absolute' && parseFloat(s.width) <= 1 && parseFloat(s.height) <= 1;
      };
      const visible = (root: Element) => {
        const parts: string[] = [];
        const walk = (n: Node) => {
          if (n.nodeType === Node.ELEMENT_NODE && hiddenForSight(n as Element)) return;
          if (n.nodeType === Node.TEXT_NODE) parts.push(n.textContent ?? '');
          n.childNodes.forEach(walk);
        };
        walk(root);
        return parts.join(' ').replace(/\s+/g, ' ').trim();
      };
      const lines: string[] = [];
      for (const dl of dls) {
        const text = visible(dl);
        for (const m of text.matchAll(/(?:Tea|Shake) ?: made in .*? after ready/g)) lines.push(m[0].replace(/ :/, ':'));
      }
      return lines;
    });
}

/**
 * `visits.service_day` of each visit id, read from the DB (spec §9 ruling 29 (b): D is read, never computed as "T−1").
 * Read-only select as postgres on the ephemeral stack; throws unless every id has exactly one row.
 */
export function visitServiceDays(visitIds: string[]): Record<string, string> {
  if (visitIds.length === 0) return {};
  assertUuid(...visitIds);
  const out: Record<string, string> = {};
  const lines = localSql(`select id || '|' || service_day::text from public.visits where id in (${visitIds.map((id) => `'${id}'`).join(', ')})`)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    const [id, day] = line.split('|');
    if (!id || !day || !DAY_RE.test(day)) throw new Error('ops: unexpected service_day row');
    out[id] = day;
  }
  if (Object.keys(out).length !== new Set(visitIds).size) throw new Error('ops: a fixture visit has no row');
  return out;
}

/** What the counts page must show for `t` (UX §2b), built with the test's own formatters. */
export function expectedCounts(t: CountsTruth) {
  const total = (k: 'member' | 'guest') => t[k].total;
  const hours = [...Object.keys(t.visitsByHour), ...Object.keys(t.waits.tea.byHour), ...Object.keys(t.waits.shake.byHour)].map(Number);
  const rows = hours.length === 0 ? [] : Array.from({ length: Math.max(...hours) - Math.min(...hours) + 1 }, (_, i) => Math.min(...hours) + i);
  const waitCells = (s: { median: number; p90: number } | null | undefined) =>
    s ? [{ text: fmtWait(s.median), ms: String(s.median) }, { text: fmtWait(s.p90), ms: String(s.p90) }] : [{ text: CCOPY.noData, ms: null }, { text: CCOPY.noData, ms: null }];
  const hourRow = (label: string, visits: number, guests: number, tea: { n: number; median: number; p90: number } | null | undefined, shake: { n: number; median: number; p90: number } | null | undefined) => [
    { text: label, ms: null },
    { text: fmtCount(visits), ms: null },
    { text: fmtCount(guests), ms: null },
    { text: fmtCount(tea?.n ?? 0), ms: null },
    ...waitCells(tea),
    { text: fmtCount(shake?.n ?? 0), ms: null },
    ...waitCells(shake),
  ];
  let peak: number | null = null;
  for (const h of Object.keys(t.visitsByHour).map(Number).sort((a, b) => a - b)) {
    const n = t.visitsByHour[h]!.member + t.visitsByHour[h]!.guest;
    if (peak === null || n > t.visitsByHour[peak]!.member + t.visitsByHour[peak]!.guest) peak = h;
  }
  const kindRow = (label: string, k: { total: number; served: number; staffCancelled: number; dayClosed: number; active: number }) =>
    [label, k.total, k.served, k.staffCancelled, k.dayClosed, k.active].map((x) => (typeof x === 'number' ? fmtCount(x) : x));
  const sum = (f: 'total' | 'served' | 'staffCancelled' | 'dayClosed' | 'active') => t.member[f] + t.guest[f];
  return {
    tiles: {
      'counts-tile-visits': fmtCount(total('member') + total('guest')),
      'counts-tile-credits-used': fmtCount(total('member')),
      'counts-tile-credit-backs': fmtCount(t.creditBacks.total),
      'counts-tile-tokens': `${fmtCount(t.tokensUsed)} of 9,999`,
      // ux-08a.md §13 4: with 0 member visits the sub reads exactly "No member visits · 0 refunds · 0 adjustments".
      'counts-tile-credit-backs-sub':
        total('member') === 0
          ? 'No member visits · 0 refunds · 0 adjustments'
          : `${fmtPercent(t.creditBacks.total, total('member'))} of member visits · ${plural(t.creditBacks.refund, 'refund', 'refunds')} · ${plural(t.creditBacks.adjustment, 'adjustment', 'adjustments')}`,
      'counts-guest-tea': fmtCount(t.guestServed.tea),
      'counts-guest-shake': fmtCount(t.guestServed.shake),
    } as Record<string, string>,
    visitsSub: `${plural(total('member'), 'member', 'members')} · ${plural(total('guest'), 'guest', 'guests')}`,
    busiest: peak === null ? null : `Busiest hour: ${fmtHour(peak)} (${plural(t.visitsByHour[peak]!.member + t.visitsByHour[peak]!.guest, 'visit', 'visits')}).`,
    outcome: [
      kindRow('Member visits', t.member),
      kindRow('Guest visits', t.guest),
      ['Total', ...(['total', 'served', 'staffCancelled', 'dayClosed', 'active'] as const).map((f) => fmtCount(sum(f)))],
    ],
    hours: [
      ...rows.map((h) => hourRow(fmtHour(h), (t.visitsByHour[h]?.member ?? 0) + (t.visitsByHour[h]?.guest ?? 0), t.visitsByHour[h]?.guest ?? 0, t.waits.tea.byHour[h], t.waits.shake.byHour[h])),
      hourRow('Whole day', total('member') + total('guest'), total('guest'), t.waits.tea.day, t.waits.shake.day),
    ],
  };
}

/** Reads every number of the counts page (success state) in the shape of expectedCounts(). */
export async function readCountsPage(page: Page) {
  const tiles: Record<string, string> = {};
  for (const id of ['counts-tile-visits', 'counts-tile-credits-used', 'counts-tile-credit-backs', 'counts-tile-tokens', 'counts-tile-credit-backs-sub', 'counts-guest-tea', 'counts-guest-shake']) {
    tiles[id] = norm((await page.getByTestId(id).innerText()) ?? '');
  }
  const busiestLoc = page.getByTestId('counts-busiest');
  const busiest = (await busiestLoc.count()) ? norm(await busiestLoc.innerText()) : null;
  const outcome = (await readCountsTable(page, CCOPY.outcomeCaption)).slice(1).map((r) => r.map((c) => c.text));
  const hours = (await readCountsTable(page, CCOPY.hoursCaption)).slice(1).map((r) => r.map((c) => ({ text: c.text.startsWith(CCOPY.noData) ? CCOPY.noData : c.text, ms: c.ms })));
  return { tiles, busiest, outcome, hours };
}

// ---- fixture helpers (L) ----
export async function setCenterTimezone(centerId: string, tz: string): Promise<void> {
  const c = await adminDb().from('centers').select('slug').eq('id', centerId).single();
  if (c.error || !c.data || !String(c.data.slug).startsWith('e2e-tmp-')) throw new Error('ops: timezone changes only at throwaway e2e-tmp-* centers');
  const { error } = await adminDb().from('centers').update({ timezone: tz }).eq('id', centerId);
  if (error) throw new Error(`ops: set timezone failed: ${error.code ?? 'error'}`);
}

/** member-checkin with the member's own session, without checkIn()'s "no active visit" pre-check (lazy close, D-54). */
export async function checkInOverStaleVisit(m: CheckInMember): Promise<{ visitId: string; tokenNo: number; serviceDay: string }> {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('ops: SUPABASE_URL / SUPABASE_ANON_KEY not set');
  const token = await sessionTokenFor(m.user.id);
  const res = await fetch(`${url}/functions/v1/member-checkin`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, apikey: anonKey, 'content-type': 'application/json', 'x-region': 'ap-south-1' },
    body: JSON.stringify({ idempotencyKey: randomUUID(), centerSlug: m.center.slug, surprise: false, ...m.center.menu }),
  });
  type Answer = { ok?: boolean; code?: string; visitId?: string; tokenNo?: number; serviceDay?: string };
  let body: Answer | null = null;
  try {
    body = (await res.json()) as Answer;
  } catch {
    // reported below
  }
  if (res.status !== 200 || !body?.ok || typeof body.visitId !== 'string') throw new Error(`ops: member-checkin → ${res.status} ${body?.code ?? 'non-JSON body'}`);
  return { visitId: body.visitId, tokenNo: Number(body.tokenNo), serviceDay: String(body.serviceDay) };
}

/** SQL string literal (single quotes doubled). */
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
function assertUuid(...ids: string[]): void {
  for (const id of ids) if (!UUID_RE.test(id)) throw new Error('ops: not a UUID');
}

/**
 * `n` guest visits at throwaway center `center` in one psql statement as owner (`queue_create_guest_visit` in a loop,
 * fresh keys, sha256 hashes, pool staff actor; spec §3 row A13). Throws unless every call answered ok.
 */
export function createGuestVisitsSql(o: { center: CheckInCenter; staffId: string; n: number }): void {
  if (!o.center.slug.startsWith('e2e-tmp-')) throw new Error('ops: bulk guests only at throwaway centers');
  assertUuid(o.center.id, o.staffId, o.center.menu.teaFlavorId, o.center.menu.temperatureId, o.center.menu.shakeId);
  if (!Number.isInteger(o.n) || o.n < 1 || o.n > 2000) throw new Error('ops: bulk guest count out of range');
  localSql(`do $$ declare i int; k uuid; r jsonb; begin
    for i in 1..${o.n} loop
      k := gen_random_uuid();
      r := public.queue_create_guest_visit('${o.staffId}', k, encode(sha256(convert_to(k::text, 'UTF8')), 'hex'), '${o.center.id}',
             '${o.center.menu.teaFlavorId}', false, '${o.center.menu.temperatureId}', '${o.center.menu.shakeId}');
      if coalesce((r->>'ok')::boolean, false) is not true then raise exception 'guest create refused: %', r->>'code'; end if;
    end loop; end $$;`);
}

/** Staff-cancels every active visit at throwaway center `centerId` in one psql statement (`queue_cancel_visit`, no refund). */
export function cancelActiveVisitsSql(o: { centerId: string; centerSlug: string; staffId: string; reason: string }): void {
  if (!o.centerSlug.startsWith('e2e-tmp-')) throw new Error('ops: bulk cancel only at throwaway centers');
  assertUuid(o.centerId, o.staffId);
  localSql(`do $$ declare v record; k uuid; r jsonb; begin
    for v in select id from public.visits where center_id = '${o.centerId}' and status = 'active' loop
      k := gen_random_uuid();
      r := public.queue_cancel_visit('${o.staffId}', k, encode(sha256(convert_to(k::text, 'UTF8')), 'hex'), v.id, ${lit(o.reason)}, false);
      if coalesce((r->>'ok')::boolean, false) is not true then raise exception 'cancel refused: %', r->>'code'; end if;
    end loop; end $$;`);
}

/** Runs the 15-min day-close job once (psql as owner; the function is revoked from service_role). L only. */
export function runCloseStaleVisits(): void {
  localSql('select private.close_stale_visits()');
}
