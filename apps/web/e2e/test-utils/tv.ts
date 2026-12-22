// 06 TV board Playwright helpers (spec Test strategy §6; plan step 4b). New file, tester-owned; changes no existing
// helper. Used by tv-board.spec.ts (mocked), tv-real.spec.ts, tv-visibility.spec.ts and tv.spec.ts; from 09 also
// tv-header.spec.ts.
// - TvMock: one route helper per spec file for the Supabase calls the board makes (POST rpc/tv_board and
//   rpc/tv_settings; from 09 also rpc/tv_center, the center-name read, whose default reply is JSON null = "no name",
//   so every 06 mocked test renders exactly as before; 09 spec Test strategy §1 "TvMock"). It fulfils rows / an
//   error status, aborts, or holds a request until released, records every POST it sees, and refuses (and records) any other Supabase REST/Auth/Functions call. Every fulfilled POST carries
//   `access-control-allow-origin: *` (page origin ≠ Supabase origin, credentials omitted). The route matchers are URL
//   predicates on the pathname, so they are host-agnostic and never depend on glob handling of `?`.
//   CORS preflight (finding, Playwright 1.65.1 coreBundle crNetworkManager `isInterceptedOptionsPreflight`): when any
//   route is registered, Chromium's preflight OPTIONS is fulfilled by Playwright itself (204, echoed origin, method and
//   headers) and never reaches the route handler. The handler still answers OPTIONS (204 + CORS headers) in case a
//   future Playwright passes it through; `mock.options` counts such calls.
// - Init scripts: a fetch probe that records the fake-clock start time of each board/settings fetch and the number in
//   flight (so a test can step page.clock and wait for the page to finish a read before stepping again), a hidden-page
//   switch (`document.hidden` / `visibilityState` getters backed by a flag) and a load-time stamp.
// - page.clock notes (finding, same file, injected clock.ts): `pauseAt(t)` with t before the page's current fake time
//   throws "Cannot fast-forward to the past", so pauseNow() pauses a little ahead; `runFor` fires timers one by one and
//   yields a MessageChannel task between them; React's scheduler uses MessageChannel (not faked), so renders and
//   hydration proceed while the clock is paused.
// Test data: mocked rows are test-made token numbers only; no names, phones or ids.
import { expect, type Locator, type Page, type Route } from '@playwright/test';

export const MOCK_SLUG = 'e2e-center';
export const BOARD_PATH = `/tv/${MOCK_SLUG}`;
export const INTERVAL = 2000; // platform default tv_poll_interval_ms; the settings mock answers this value
export const ROWS_PER_COLUMN = 6;

// Copy typed from spec "UX flows & screens" §4 (never imported from the source).
export const COPY = {
  title: 'Queue · Wellness Pass',
  eyebrow: 'Wellness Pass',
  heading: 'Queue',
  tea: 'Tea',
  shake: 'Shake',
  queued: 'Waiting',
  preparing: 'Preparing',
  ready: 'Ready, Collect!!', // 11 (U-5, E-12): one label for both kinds; the 06 served labels are retired
  unknown: 'Ask at the counter',
  empty: 'No tokens waiting',
  connecting: 'Connecting…',
  reconnectingNoTime: 'Reconnecting…',
  startingTitle: 'Starting the board…',
  startingBody: 'Token numbers will show here in a moment.',
  staleTitle: 'Reconnecting…',
  staleBody: 'Token numbers will show again when the connection is back.',
  staleHelp: 'Please ask at the counter.',
  fallbackTitle: "The live board can't run in this browser.",
  fallbackBody: 'Please ask at the counter for your token.',
  fallbackStaff: 'Staff: open this page in a newer browser. See the TV set-up sheet.',
  clockPlaceholder: '--:--',
} as const;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole-element text = exactly these lines in order (whitespace between them free). */
export const linesRe = (...lines: string[]) => new RegExp(`^\\s*${lines.map(esc).join('\\s*')}\\s*$`);
export const STARTING_PANEL = linesRe(COPY.startingTitle, COPY.startingBody);
export const STALE_PANEL = linesRe(COPY.staleTitle, COPY.staleBody, COPY.staleHelp);
export const FALLBACK_BLOCK = linesRe(COPY.fallbackTitle, COPY.fallbackBody, COPY.fallbackStaff);
export const LIVE_LINE = /^Live · updated (\d{2}:\d{2}:\d{2})$/;
export const RECONNECTING_LINE = /^Reconnecting… · last updated (\d{2}:\d{2}:\d{2})$/;
export const PRIVACY = { plus91: /\+91/, phone: /\b[6-9]\d{9}\b/, uuid: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i };

// ---------------------------------------------------------------------------------------------------------------
// Rows and replies
// ---------------------------------------------------------------------------------------------------------------
export type Kind = 'tea' | 'shake';
export type WireRow = { token_no: number; kind: Kind; state: unknown };
export const row = (token_no: number, kind: Kind, state: unknown = 'queued'): WireRow => ({ token_no, kind, state });
/** `tv-row-<kind>-<formatted token>` (formatToken: 3 digits zero-padded, 4 digits as is). */
export const rowId = (kind: Kind, token: number) => `tv-row-${kind}-${String(token).padStart(3, '0')}`;

export type Reply =
  | { type: 'json'; status: number; body: unknown }
  | { type: 'abort' }
  | { type: 'hold' };
export const rows = (r: unknown): Reply => ({ type: 'json', status: 200, body: r });
export const failWith = (status = 500): Reply => ({ type: 'json', status, body: { code: 'XX000', message: 'mocked failure' } });
export const ABORT: Reply = { type: 'abort' };
export const HOLD: Reply = { type: 'hold' };

export type SeenRequest = { method: string; url: string; headers: Record<string, string>; body: string | null };

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST',
  'access-control-allow-headers': 'apikey, content-type, accept',
};

const isBoard = (u: URL) => u.pathname.endsWith('/rest/v1/rpc/tv_board');
const isSettings = (u: URL) => u.pathname.endsWith('/rest/v1/rpc/tv_settings');
const isCenter = (u: URL) => u.pathname.endsWith('/rest/v1/rpc/tv_center');
const isSupabaseApi = (u: URL) => /\/(rest|auth|functions|realtime|storage)\/v1\//.test(u.pathname);

/** Mock of the board's Supabase calls (06 spec Test strategy §6; 09: + rpc/tv_center). One instance per page. */
export class TvMock {
  boardQueue: Reply[] = [];
  boardDefault: Reply = rows([]);
  settingsReply: Reply = rows(INTERVAL);
  readonly board: SeenRequest[] = [];
  readonly settings: SeenRequest[] = [];
  /** 09: name reads answer `centerQueue` first, then `centerDefault` (JSON null = no name). */
  centerQueue: Reply[] = [];
  centerDefault: Reply = rows(null);
  readonly center: SeenRequest[] = [];
  readonly unexpected: string[] = [];
  options = 0;
  private held: Route[] = [];

  constructor(o: { board?: Reply[]; boardDefault?: Reply; settings?: Reply } = {}) {
    if (o.board) this.boardQueue = [...o.board];
    if (o.boardDefault) this.boardDefault = o.boardDefault;
    if (o.settings) this.settingsReply = o.settings;
  }

  get heldCount(): number {
    return this.held.length;
  }

  async install(page: Page): Promise<void> {
    await page.route((u) => isSupabaseApi(u) && !isBoard(u) && !isSettings(u) && !isCenter(u), async (route) => {
      this.unexpected.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      await route.abort().catch(() => undefined);
    });
    await page.route(isBoard, (route) => this.handle(route, 'board'));
    await page.route(isSettings, (route) => this.handle(route, 'settings'));
    await page.route(isCenter, (route) => this.handle(route, 'center'));
  }

  private async handle(route: Route, which: 'board' | 'settings' | 'center'): Promise<void> {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      this.options += 1;
      await route.fulfill({ status: 204, headers: CORS }).catch(() => undefined);
      return;
    }
    const seen: SeenRequest = { method: req.method(), url: req.url(), headers: await req.allHeaders(), body: req.postData() };
    let reply: Reply;
    if (which === 'board') {
      this.board.push(seen);
      reply = this.boardQueue.shift() ?? this.boardDefault;
    } else if (which === 'center') {
      this.center.push(seen);
      reply = this.centerQueue.shift() ?? this.centerDefault;
    } else {
      this.settings.push(seen);
      reply = this.settingsReply;
    }
    await this.answer(route, reply);
  }

  private async answer(route: Route, reply: Reply): Promise<void> {
    try {
      if (reply.type === 'hold') {
        this.held.push(route);
        return;
      }
      if (reply.type === 'abort') {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: reply.status,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify(reply.body),
      });
    } catch {
      // the page aborted the request (poller time limit) or closed: nothing to answer
    }
  }

  /** Answers every held request with `reply` (default: abort). */
  async release(reply: Reply = ABORT): Promise<void> {
    const held = this.held.splice(0);
    for (const r of held) await this.answer(r, reply);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Init scripts (add before goto)
// ---------------------------------------------------------------------------------------------------------------
// Page-side reads cast `window` inline: page.evaluate serialises only the closure, never outer helpers.

/** Records the (fake) start time of each rpc/tv_* fetch and the number in flight. Delegates unchanged. */
export async function addFetchProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __wpTv: { inflight: number; starts: { url: string; t: number }[] }; fetch: typeof fetch };
    const probe = { inflight: 0, starts: [] as { url: string; t: number }[] };
    w.__wpTv = probe;
    const orig = window.fetch;
    w.fetch = function probeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.indexOf('/rest/v1/rpc/tv_') === -1) return orig.call(window, input, init);
      probe.inflight += 1;
      probe.starts.push({ url, t: Date.now() });
      const p = orig.call(window, input, init);
      const done = () => {
        probe.inflight -= 1;
      };
      p.then(done, done);
      return p;
    };
  });
}

/** `document.hidden` / `visibilityState` backed by `window.__wpHidden` (spec Test strategy §6 "Hidden page"). */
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

/** Stamps `window.__wpLoadAt = Date.now()` at document start (fake time when the clock is installed first). */
export async function addLoadStamp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __wpLoadAt: number }).__wpLoadAt = Date.now();
  });
}

export const loadAt = (page: Page) => page.evaluate(() => (window as unknown as { __wpLoadAt: number }).__wpLoadAt);
export const pageNow = (page: Page) => page.evaluate(() => Date.now());
export const boardStarts = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __wpTv?: { starts: { url: string; t: number }[] } }).__wpTv?.starts ?? [])
      .filter((s) => s.url.includes('/rpc/tv_board'))
      .map((s) => s.t),
  );
export const boardStarted = (page: Page) => page.evaluate(() => (window as unknown as { WpTvBoardStarted?: unknown }).WpTvBoardStarted === true);

// ---------------------------------------------------------------------------------------------------------------
// Clock stepping (page.clock installed before goto)
// ---------------------------------------------------------------------------------------------------------------
/** Pauses the page clock slightly ahead of its current time (pauseAt to the past throws). Returns the pause time. */
export async function pauseNow(page: Page, ahead = 300): Promise<number> {
  const t = (await pageNow(page)) + ahead;
  await page.clock.pauseAt(t);
  return t;
}

/** Waits until every board/settings fetch the page started has an answer (held mock requests excepted). */
export async function settle(page: Page, mock: TvMock): Promise<void> {
  await expect
    .poll(async () => (await page.evaluate(() => (window as unknown as { __wpTv?: { inflight: number } }).__wpTv?.inflight ?? 0)) - mock.heldCount, {
      message: 'page finished its in-flight TV reads',
      timeout: 10_000,
    })
    .toBeLessThanOrEqual(0);
}

/** Runs the paused clock forward by `ms` in chunks of ≤ `chunk`, letting each read finish before the next chunk. */
export async function step(page: Page, mock: TvMock, ms: number, chunk = 500): Promise<void> {
  let left = ms;
  while (left > 0) {
    const n = Math.min(chunk, left);
    await page.clock.runFor(n);
    await settle(page, mock);
    left -= n;
  }
}

/** Runs the paused clock to the absolute fake time `target` (fails if the page is already past it). */
export async function advanceTo(page: Page, mock: TvMock, target: number, what: string): Promise<void> {
  const now = await pageNow(page);
  expect(now, `test precondition: page clock not yet past ${what}`).toBeLessThanOrEqual(target);
  await step(page, mock, target - now);
}

// ---------------------------------------------------------------------------------------------------------------
// DOM reads
// ---------------------------------------------------------------------------------------------------------------
export const board = (page: Page) => page.getByTestId('tv-board');
export const anyRows = (page: Page) => page.locator('[data-testid^="tv-row-"]');
export const anyEmpty = (page: Page) => page.locator('[data-testid^="tv-empty-"]');
export const anyOverflow = (page: Page) => page.locator('[data-testid^="tv-overflow-"]');
export const visibleFallback = (page: Page) => page.getByTestId('tv-fallback').locator('visible=true');

/** First assertion of every page test (spec Test strategy §4, named guard). */
export async function guardBoard(page: Page): Promise<void> {
  await expect(board(page), '06 TV board not built').toBeAttached();
}

/** Row test ids of one column, top to bottom. */
export async function columnRowIds(page: Page, kind: Kind): Promise<string[]> {
  return page
    .getByTestId(`tv-column-${kind}`)
    .locator('[data-testid^="tv-row-"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid') ?? ''));
}

export async function expectColumn(page: Page, kind: Kind, ids: string[], what: string): Promise<void> {
  await expect.poll(() => columnRowIds(page, kind), { message: `${what}: ${kind} column rows top to bottom` }).toEqual(ids);
}

/** Time part of the connection line (live or reconnecting), or null. */
export async function connectionTime(page: Page): Promise<string | null> {
  const t = ((await page.getByTestId('tv-connection').textContent()) ?? '').replace(/\s+/g, ' ').trim();
  const m = LIVE_LINE.exec(t) ?? RECONNECTING_LINE.exec(t);
  return m ? m[1]! : null;
}

/** Text of an element without aria-hidden subtrees, text nodes joined by a space, whitespace normalised. */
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
// Colour and IST arithmetic (test-side copies; never imported from the source)
// ---------------------------------------------------------------------------------------------------------------
export function parseRgb(css: string): [number, number, number, number] {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/.exec(css);
  if (!m) throw new Error(`not an rgb() colour: ${css}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function luminance([r, g, b]: [number, number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(fg: string, bg: string): number {
  const a = luminance(parseRgb(fg));
  const b = luminance(parseRgb(bg));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Computed text colour and the first non-transparent background colour up the tree. */
export async function colours(loc: Locator): Promise<{ color: string; background: string }> {
  return loc.evaluate((el) => {
    const color = getComputedStyle(el).color;
    let n: Element | null = el;
    while (n) {
      const bg = getComputedStyle(n).backgroundColor;
      if (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg)) return { color, background: bg };
      n = n.parentElement;
    }
    return { color, background: 'rgb(255, 255, 255)' };
  });
}

const IST_MS = 19_800_000;
/** IST 'HH:MM' of epoch ms (UTC + 05:30). */
export const istHhMm = (ms: number) => {
  const d = new Date(ms + IST_MS);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
/** Minutes since midnight of 'HH:MM' or 'HH:MM:SS'. */
export const minuteOfDay = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h! * 60 + m!;
};
/** Seconds since midnight of 'HH:MM:SS'. */
export const secondOfDay = (t: string) => {
  const [h, m, s] = t.split(':').map(Number);
  return h! * 3600 + m! * 60 + s!;
};
