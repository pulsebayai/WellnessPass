// 06 TV board, mocked (plan step 4b, batch W2; spec "UX flows & screens" §7, Test strategy §1, §5, §6, §10).
// Every Supabase call of the page is answered by TvMock (test-utils/tv.ts): POST rpc/tv_board and rpc/tv_settings are
// routed by URL predicate, any other Supabase API call is refused and recorded. No request reaches Supabase, so these
// tests need no data and no service key and run on every target (not prod: not @smoke).
// Slug `e2e-center` (valid format; the mock decides the rows). Rows are test-made token numbers only.
// Timing tests install page.clock before goto, let the page start with the clock flowing, wait for the start state,
// then pause and step the clock (TvMock + fetch probe: each chunk waits until the page has its answer).
// Expected first result (RED, CI `web e2e`): every test fails at its first assertion, the named guard
// `06 TV board not built` (today /tv/<slug> is the 01 placeholder: 200, no tv-board).
// Copy is typed from spec UX §4 (test-utils/tv.ts COPY), never imported from the source.
// 11 E-12 (A9, 11-A part; spec AC-21, AC-30, "11-A compatibility strings" row "TV `ready`"): tv_board returns no served
// row and returns `ready` rows first; `ready` reads "Ready, Collect!!" for both kinds (icon `ready`, lime). Mocked collect
// rows are therefore `ready` rows in server order (ready first); the client keeps the returned order (no client sort in
// 11-A); the overflow keeps the 06 rule (the "+r more ready" split is 11-B).
// 11 B5 (ux §5, spec AC-30, C-6; UX-AC-16, UX-AC-17): the client puts `ready` rows first in both columns (stable), and
// the overflow line reads "+{r} more ready · +{w} more waiting" (r = hidden ready, w = hidden queued + preparing; each
// part only when > 0). UX-AC-32 (c) and the UX-AC-20 worst case now hide a ready row (aligned/stricter, owner 23 Dec rule).
import { expect, test, type Page, type Route } from '@playwright/test';
import {
  ABORT,
  BOARD_PATH,
  COPY,
  FALLBACK_BLOCK,
  HOLD,
  INTERVAL,
  LIVE_LINE,
  PRIVACY,
  RECONNECTING_LINE,
  STALE_PANEL,
  STARTING_PANEL,
  TvMock,
  addFetchProbe,
  addHiddenSwitch,
  addLoadStamp,
  advanceTo,
  anyEmpty,
  anyOverflow,
  anyRows,
  board,
  boardStarted,
  boardStarts,
  colours,
  connectionTime,
  contrastRatio,
  expectColumn,
  failWith,
  guardBoard,
  istHhMm,
  loadAt,
  minuteOfDay,
  pageNow,
  pauseNow,
  row,
  rowId,
  rows,
  secondOfDay,
  setHidden,
  settle,
  spokenText,
  step,
  visibleFallback,
  type Kind,
  type Reply,
  type WireRow,
} from './test-utils/tv';

const INK = 'rgb(23, 59, 50)';
const CREAM = 'rgb(246, 246, 239)';
const LIME = 'rgb(200, 223, 133)';
const TV_SIZES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
] as const;

type OpenOpts = { clock?: { time?: number }; hidden?: boolean; viewport?: { width: number; height: number } };

/** Routes, optional clock / hidden switch / viewport, fetch probe, then goto. No assertion here. */
async function open(page: Page, mock: TvMock, o: OpenOpts = {}): Promise<void> {
  await mock.install(page);
  if (o.clock) await page.clock.install(o.clock.time === undefined ? {} : { time: o.clock.time });
  await addFetchProbe(page);
  if (o.hidden) await addHiddenSwitch(page);
  if (o.viewport) await page.setViewportSize(o.viewport);
  await page.goto(BOARD_PATH);
}

async function routeHit(mock: TvMock): Promise<void> {
  await expect.poll(() => mock.board.length, { message: 'the mocked tv_board route was hit' }).toBeGreaterThan(0);
}

async function live(page: Page): Promise<void> {
  await expect(board(page), 'board is live after a good read').toHaveAttribute('data-state', 'live');
}

function noOtherSupabaseCall(mock: TvMock): void {
  expect(mock.unexpected, 'no Supabase call other than rpc/tv_board, rpc/tv_settings and rpc/tv_center').toEqual([]);
}

/** Steps the paused clock until the next board read has an answer (at most 5 s of page time). */
async function nextRead(page: Page, mock: TvMock): Promise<void> {
  const n = mock.board.length;
  for (let i = 0; i < 10 && mock.board.length === n; i++) await step(page, mock, 500);
  expect(mock.board.length, 'the next board read happened').toBeGreaterThan(n);
  await settle(page, mock);
}

async function expectRow(page: Page, kind: Kind, token: number, status: string, icon: string): Promise<void> {
  const id = rowId(kind, token);
  const r = page.getByTestId(id);
  await expect(r, `${id}: one row`).toHaveCount(1);
  await expect(r.getByTestId('tv-token'), `${id}: tv-token`).toHaveText(id.split('-').pop()!);
  const svg = r.getByTestId('tv-status-icon');
  await expect(svg, `${id}: one tv-status-icon`).toHaveCount(1);
  expect(await svg.evaluate((e) => e.tagName.toLowerCase()), `${id}: tv-status-icon is an svg`).toBe('svg');
  await expect(svg, `${id}: icon aria-hidden`).toHaveAttribute('aria-hidden', 'true');
  await expect(svg, `${id}: data-icon`).toHaveAttribute('data-icon', icon);
  await expect(r.getByTestId('tv-status'), `${id}: tv-status`).toHaveText(status);
}

const ids = (kind: Kind, tokens: number[]) => tokens.map((t) => rowId(kind, t));
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

// ------------------------------------------------------------------------------------------------------------------
// AC-5, AC-7 (page half), UX-AC-16
// ------------------------------------------------------------------------------------------------------------------
test('AC-5 poll request: POST, URL, body, headers (no Authorization, Prefer, sentry-trace, baggage, cookie)', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea')]) });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await expect.poll(() => mock.settings.length, { message: 'the mocked tv_settings route was hit' }).toBeGreaterThan(0);

  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY;
  const checks: [string, (typeof mock.board)[number], string, string][] = [
    ['board', mock.board[0]!, '/rest/v1/rpc/tv_board?select=token_no,kind,state', '{"p_center_slug":"e2e-center"}'],
    ['settings', mock.settings[0]!, '/rest/v1/rpc/tv_settings', '{}'],
  ];
  for (const [what, req, pathAndQuery, body] of checks) {
    expect(req.method, `${what}: method`).toBe('POST');
    const u = new URL(req.url);
    expect(u.pathname + u.search, `${what}: path and query`).toBe(pathAndQuery);
    if (base) expect(req.url, `${what}: URL = NEXT_PUBLIC_SUPABASE_URL + path`).toBe(base + pathAndQuery);
    expect(req.body, `${what}: body`).toBe(body);
    const h = req.headers;
    if (key) expect(h['apikey'], `${what}: apikey = the public anon key`).toBe(key);
    else expect(h['apikey'], `${what}: apikey present`).toBeTruthy();
    expect(h['content-type'], `${what}: content-type`).toBe('application/json');
    expect(h['accept'], `${what}: accept`).toBe('application/json');
    for (const banned of ['authorization', 'prefer', 'sentry-trace', 'baggage', 'cookie', 'x-client-info']) {
      expect(h[banned], `${what}: no ${banned} header`).toBeUndefined();
    }
  }
  noOtherSupabaseCall(mock);
});

test('AC-7 hidden: no request over 5 × interval; visible → one board + one settings at once', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea')]) });
  await open(page, mock, { clock: {}, hidden: true });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);

  const b0 = mock.board.length;
  const s0 = mock.settings.length;
  await setHidden(page, true);
  await step(page, mock, 5 * INTERVAL);
  expect(mock.board.length, 'no board request while hidden (5 × interval)').toBe(b0);
  expect(mock.settings.length, 'no settings request while hidden (5 × interval)').toBe(s0);

  await setHidden(page, false);
  await expect.poll(() => mock.board.length, { message: 'one board read at once on visible' }).toBe(b0 + 1);
  await expect.poll(() => mock.settings.length, { message: 'one settings read at once on visible' }).toBe(s0 + 1);
  await settle(page, mock);
  await page.waitForTimeout(500); // real time; the paused page clock fires nothing
  expect(mock.board.length, 'exactly one board read on visible').toBe(b0 + 1);
  expect(mock.settings.length, 'exactly one settings read on visible').toBe(s0 + 1);
  noOtherSupabaseCall(mock);
});

test('UX-AC-16 hidden tab: stale panel while the return read is in flight, then rows', async ({ page }) => {
  const before = [row(1, 'tea'), row(2, 'tea')];
  const after = [row(3, 'tea'), row(4, 'shake')];
  const mock = new TvMock({ boardDefault: rows(before) });
  await open(page, mock, { clock: {}, hidden: true });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);

  const b0 = mock.board.length;
  await setHidden(page, true);
  await step(page, mock, 5 * INTERVAL);
  expect(mock.board.length, 'no board request while hidden').toBe(b0);

  mock.boardQueue.push(HOLD);
  await setHidden(page, false);
  await expect.poll(() => mock.board.length, { message: 'one board read at once on visible' }).toBe(b0 + 1);
  await expect(board(page), 'return read in flight: stale').toHaveAttribute('data-state', 'stale');
  await expect(page.getByTestId('tv-panel-stale'), 'return read in flight: stale panel').toBeVisible();
  await expect(anyRows(page), 'return read in flight: no token rows').toHaveCount(0);

  await mock.release(rows(after));
  await live(page);
  await expect(page.getByTestId('tv-panel-stale'), 'stale panel gone after the return read').toHaveCount(0);
  await expectColumn(page, 'tea', [rowId('tea', 3)], 'after the return read');
  await expectColumn(page, 'shake', [rowId('shake', 4)], 'after the return read');
  noOtherSupabaseCall(mock);
});

// Review nit 3 (UX §5 S11, AC-7, FR-3): on return the board recomputes its view at once. Unlike UX-AC-16 (which steps
// the clock while hidden, so the 1 s UI tick turns the board stale before the return), here no timer runs while hidden
// (a hidden TV tab's timers are throttled): the paused page clock's wall time jumps 5 × interval with
// page.clock.setSystemTime, which fires no timer. Both return reads are held, so no answer can trigger a recompute
// either; only the visibility return itself can. Expected: S7 (stale panel, no rows) immediately, not the old rows as
// live until the next tick or answer.
test('UX S11 return to visible: stale at once, before the next 1 s tick or any answer (last good read > 2 × interval old)', async ({ page }) => {
  const before = [row(1, 'tea'), row(2, 'tea')];
  const mock = new TvMock({ boardDefault: rows(before) });
  await open(page, mock, { clock: {}, hidden: true });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);
  await expectColumn(page, 'tea', ids('tea', [1, 2]), 'before hiding');

  const b0 = mock.board.length;
  const s0 = mock.settings.length;
  await setHidden(page, true);
  const t0 = await pageNow(page);
  const back = t0 + 5 * INTERVAL;
  await page.clock.setSystemTime(back);
  expect(await pageNow(page), 'test precondition: page wall time moved 5 × interval').toBe(back);
  await page.waitForTimeout(300); // real time; the paused clock fires nothing
  await expect(board(page), 'test precondition: no UI tick while hidden (paused clock), still live').toHaveAttribute('data-state', 'live');
  await expect(anyRows(page), 'test precondition: the old rows are still in the DOM while hidden').toHaveCount(2);
  expect(mock.board.length, 'no board request while hidden').toBe(b0);
  expect(mock.settings.length, 'no settings request while hidden').toBe(s0);

  mock.boardQueue.push(HOLD);
  mock.settingsReply = HOLD;
  await setHidden(page, false);
  await expect.poll(() => mock.board.length, { message: 'one board read at once on visible (held)' }).toBe(b0 + 1);
  await expect.poll(() => mock.settings.length, { message: 'one settings read at once on visible (held)' }).toBe(s0 + 1);
  expect(await pageNow(page), 'test precondition: clock still paused at the return time (no tick can have run)').toBe(back);

  await expect(board(page), 'return to visible recomputes at once: stale, not the old rows as live').toHaveAttribute('data-state', 'stale');
  await expect(page.getByTestId('tv-panel-stale'), 'return to visible: stale panel at once').toBeVisible();
  await expect(anyRows(page), 'return to visible: no token rows at once').toHaveCount(0);
  expect(await pageNow(page), 'still before the next 1 s tick (clock paused)').toBe(back);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// Clock (UX-AC-2 flip, UX-AC-2b)
// ------------------------------------------------------------------------------------------------------------------
test('UX-AC-2 minute flip within 1 s', async ({ page }) => {
  test.setTimeout(120_000);
  const mock = new TvMock({ boardDefault: rows([]) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);

  const clockEl = page.getByTestId('tv-clock');
  let first: string | null = null;
  let flippedTo: string | null = null;
  for (let i = 0; i < 64; i++) {
    await step(page, mock, 1000);
    const c = ((await clockEl.textContent()) ?? '').trim();
    expect(c, `step ${i}: tv-clock is HH:MM`).toMatch(/^\d{1,2}:\d{2}$/);
    const conn = await connectionTime(page);
    expect(conn, `step ${i}: connection line shows the last good read time`).not.toBeNull();
    // The clock is never behind the last good read's minute, and at most one minute ahead of it (reads every 2 s).
    const ahead = (minuteOfDay(c) - minuteOfDay(conn!) + 1440) % 1440;
    expect([0, 1], `step ${i}: clock ${c} vs last read ${conn}`).toContain(ahead);
    if (first === null) first = c;
    else if (c !== first && flippedTo === null) {
      flippedTo = c;
      expect((minuteOfDay(c) - minuteOfDay(first) + 1440) % 1440, 'the clock moves to the next minute').toBe(1);
      break;
    }
  }
  expect(flippedTo, 'the clock passed a minute boundary within 64 s of page time').not.toBeNull();
  noOtherSupabaseCall(mock);
});

test('UX-AC-2b clock corrected by server time (device −3 h)', async ({ page }) => {
  const deviceSkew = -3 * 3600_000;
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea')]) });
  await open(page, mock, { clock: { time: Date.now() + deviceSkew } });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);

  const real = Date.now();
  const clockText = ((await page.getByTestId('tv-clock').textContent()) ?? '').trim();
  expect([istHhMm(real - 60_000), istHhMm(real), istHhMm(real + 60_000)], 'tv-clock = server IST HH:MM (± 1 min), not the device time').toContain(clockText);
  const conn = await connectionTime(page);
  expect(conn, 'connection line: Live · updated HH:MM:SS').not.toBeNull();
  const realSec = Math.floor(((real + 19_800_000) % 86_400_000) / 1000);
  const diff = Math.abs(((secondOfDay(conn!) - realSec + 43_200 + 86_400) % 86_400) - 43_200);
  expect(diff, `updated time ${conn} is IST from the corrected clock (within 90 s of server time)`).toBeLessThanOrEqual(90);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// Starting (UX-AC-3, 3b)
// ------------------------------------------------------------------------------------------------------------------
test('UX-AC-3 starting: held read', async ({ page }) => {
  const mock = new TvMock({ boardDefault: HOLD });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  const now = await pauseNow(page);
  const [start] = await boardStarts(page);
  expect(start, 'fetch probe saw the board read').toBeDefined();
  expect(now - start!, 'test precondition: less than requestTimeoutMs(2000) = 3000 ms since the read started').toBeLessThan(3000);

  await expect(board(page)).toHaveAttribute('data-state', 'starting');
  await expect(page.getByTestId('tv-panel-starting')).toBeVisible();
  await expect(page.getByTestId('tv-panel-starting')).toHaveText(STARTING_PANEL);
  await expect(page.getByTestId('tv-connection')).toHaveText(COPY.connecting);
  await expect(anyRows(page), 'no tv-row-*').toHaveCount(0);
  await expect(anyEmpty(page), 'no tv-empty-*').toHaveCount(0);
  await expect(anyOverflow(page), 'no tv-overflow-*').toHaveCount(0);
  noOtherSupabaseCall(mock);
});

test('UX-AC-3b failed reads before the first good read → Reconnecting…, then stale', async ({ page }) => {
  const mock = new TvMock({ boardDefault: failWith(500) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await expect(page.getByTestId('tv-connection'), 'after the first failed read').toHaveText(COPY.reconnectingNoTime);
  await pauseNow(page);
  await settle(page, mock);
  const [start] = await boardStarts(page);

  await advanceTo(page, mock, start! + 1.5 * INTERVAL, 'start + 1.5 × interval');
  await expect(board(page), 'start + 1.5 × interval').toHaveAttribute('data-state', 'starting');
  await expect(page.getByTestId('tv-panel-starting')).toHaveText(STARTING_PANEL);
  await expect(page.getByTestId('tv-connection')).toHaveText(COPY.reconnectingNoTime);
  await expect(anyRows(page)).toHaveCount(0);
  await expect(anyEmpty(page)).toHaveCount(0);
  await expect(anyOverflow(page)).toHaveCount(0);

  await advanceTo(page, mock, start! + 2 * INTERVAL + 1 + 1000, 'start + 2 × interval + 1 ms, checked within 1 s');
  await expect(board(page), 'past start + 2 × interval').toHaveAttribute('data-state', 'stale');
  await expect(page.getByTestId('tv-panel-starting'), 'starting panel gone').toHaveCount(0);
  await expect(page.getByTestId('tv-panel-stale')).toHaveText(STALE_PANEL);
  await expect(page.getByTestId('tv-connection'), 'no "last updated" (never a good read)').toHaveText(COPY.reconnectingNoTime);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// Rows (UX-AC-4, 5, 6, 7)
// ------------------------------------------------------------------------------------------------------------------
test('UX-AC-4 status text + icon per kind and state', async ({ page }) => {
  const mock = new TvMock({
    boardDefault: rows([row(3, 'tea', 'ready'), row(6, 'shake', 'ready'), row(1, 'tea', 'queued'), row(2, 'tea', 'preparing'), row(4, 'shake', 'queued'), row(5, 'shake', 'preparing')]),
  });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await expectRow(page, 'tea', 1, COPY.queued, 'queued');
  await expectRow(page, 'tea', 2, COPY.preparing, 'preparing');
  await expectRow(page, 'tea', 3, COPY.ready, 'ready');
  await expectRow(page, 'shake', 4, COPY.queued, 'queued');
  await expectRow(page, 'shake', 5, COPY.preparing, 'preparing');
  await expectRow(page, 'shake', 6, COPY.ready, 'ready');
  expect(await spokenText(page.getByTestId(rowId('tea', 3))), 'ux §5: "Token 003 Ready, Collect!!"').toBe('Token 003 Ready, Collect!!');
  expect(await spokenText(page.getByTestId(rowId('shake', 6))), 'ux §5: "Token 006 Ready, Collect!!"').toBe('Token 006 Ready, Collect!!');
  for (const kind of ['tea', 'shake'] as const) {
    const text = (await page.getByTestId(`tv-column-${kind}`).textContent()) ?? '';
    expect(text, `${kind}: no "Served" label (retired in 11)`).not.toContain('Served');
    expect(text, `${kind}: no "please collect" label (retired in 11)`).not.toContain('please collect');
  }
  noOtherSupabaseCall(mock);
});

test('UX-AC-5 token format 007, 012, 999, 1000', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([row(7, 'tea'), row(12, 'tea'), row(999, 'shake'), row(1000, 'shake')]) });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  for (const [kind, token, shown] of [['tea', 7, '007'], ['tea', 12, '012'], ['shake', 999, '999'], ['shake', 1000, '1000']] as const) {
    await expect(page.getByTestId(`tv-row-${kind}-${shown}`).getByTestId('tv-token'), `token ${token}`).toHaveText(shown);
  }
  noOtherSupabaseCall(mock);
});

test('UX-AC-6 unknown state → Ask at the counter', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const mock = new TvMock({ boardDefault: rows([row(5, 'tea', 'teleported'), row(8, 'shake', 42)]) });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await expectRow(page, 'tea', 5, COPY.unknown, 'unknown');
  await expectRow(page, 'shake', 8, COPY.unknown, 'unknown');
  expect(await board(page).textContent(), 'the unknown state value is never printed').not.toContain('teleported');
  expect(errors, 'no page error').toEqual([]);
  noOtherSupabaseCall(mock);
});

test('UX-AC-7 empty queue', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([]) });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await expect(page.getByTestId('tv-empty-tea')).toHaveText(COPY.empty);
  await expect(page.getByTestId('tv-empty-shake')).toHaveText(COPY.empty);
  await expect(page.getByTestId('tv-connection')).toHaveText(LIVE_LINE);
  for (const kind of ['tea', 'shake'] as const) {
    const o = page.getByTestId(`tv-overflow-${kind}`);
    await expect(o, `tv-overflow-${kind} present while live`).toHaveCount(1);
    expect(((await o.textContent()) ?? '').trim(), `tv-overflow-${kind}: no overflow text`).toBe('');
  }
  await expect(anyRows(page)).toHaveCount(0);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// Overflow, served, order (UX-AC-9, 10, 11, 12, 31, 32)
// ------------------------------------------------------------------------------------------------------------------
test('UX-AC-9 overflow +3 / +1', async ({ page }) => {
  const tea9 = range(101, 9).map((t) => row(t, 'tea'));
  const shake6 = range(201, 6).map((t) => row(t, 'shake'));
  const mock = new TvMock({ boardDefault: rows([...tea9, ...shake6]) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);
  await expectColumn(page, 'tea', ids('tea', range(101, 6)), '9 tea rows');
  await expect(page.getByTestId('tv-overflow-tea')).toHaveText('+3 more waiting');
  await expectColumn(page, 'shake', ids('shake', range(201, 6)), '6 shake rows');
  expect(((await page.getByTestId('tv-overflow-shake').textContent()) ?? '').trim(), 'tv-overflow-shake empty').toBe('');

  mock.boardDefault = rows([...range(101, 7).map((t) => row(t, 'tea')), ...shake6]);
  await nextRead(page, mock);
  await expectColumn(page, 'tea', ids('tea', range(101, 6)), '7 tea rows');
  await expect(page.getByTestId('tv-overflow-tea')).toHaveText('+1 more waiting');
  noOtherSupabaseCall(mock);
});

test('UX-AC-10 overflow counts hidden open shake rows only (2 ready rows first, then 6 open)', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([row(301, 'shake', 'ready'), row(302, 'shake', 'ready'), ...range(201, 6).map((t) => row(t, 'shake', t % 2 ? 'queued' : 'preparing'))]) });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await expectColumn(page, 'shake', ids('shake', [301, 302, ...range(201, 4)]), '2 ready + 6 open shake rows');
  await expect(page.getByTestId('tv-column-shake').getByText(COPY.ready, { exact: true }), 'both ready rows visible').toHaveCount(2);
  await expect(page.getByTestId('tv-overflow-shake'), 'hidden 205, 206 are "waiting"').toHaveText('+2 more waiting');
  noOtherSupabaseCall(mock);
});

test('UX-AC-11 ready row (11: was the served linger row), lime, gone after the next read', async ({ page }) => {
  const open1 = [row(11, 'tea'), row(21, 'shake'), row(22, 'shake', 'preparing')];
  const mock = new TvMock({ boardDefault: rows([row(12, 'tea', 'ready'), row(23, 'shake', 'ready'), ...open1]) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);
  for (const [kind, token] of [['tea', 12], ['shake', 23]] as const) {
    await expectRow(page, kind, token, COPY.ready, 'ready');
    const r = page.getByTestId(rowId(kind, token));
    await expect(r.getByTestId('tv-token'), `${kind} ready token lime`).toHaveCSS('color', LIME);
    await expect(r.getByTestId('tv-status'), `${kind} ready status lime`).toHaveCSS('color', LIME);
  }
  mock.boardDefault = rows(open1);
  await nextRead(page, mock);
  await expect(page.getByTestId(rowId('tea', 12)), 'ready tea row gone after the next read (served)').toHaveCount(0);
  await expect(page.getByTestId(rowId('shake', 23)), 'ready shake row gone after the next read (served)').toHaveCount(0);
  await expectColumn(page, 'tea', ids('tea', [11]), 'next read');
  await expectColumn(page, 'shake', ids('shake', [21, 22]), 'next read');
  noOtherSupabaseCall(mock);
});

test('UX-AC-12 no re-sorting of open rows', async ({ page }) => {
  const mock = new TvMock({
    boardDefault: rows([row(10, 'tea'), row(8, 'tea', 'preparing'), row(9, 'tea'), row(5, 'shake', 'queued'), row(3, 'shake', 'preparing'), row(6, 'shake', 'queued')]),
  });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await expectColumn(page, 'tea', ids('tea', [10, 8, 9]), 'returned order');
  await expectColumn(page, 'shake', ids('shake', [5, 3, 6]), 'returned order');
  noOtherSupabaseCall(mock);
});

test('UX-AC-31 collect (ready) rows first, as returned by the server', async ({ page }) => {
  const first: WireRow[] = [row(4, 'tea', 'ready'), row(6, 'tea', 'ready'), row(3, 'shake', 'ready'), row(10, 'tea', 'queued'), row(11, 'tea', 'preparing'), row(5, 'shake', 'queued')];
  const mock = new TvMock({ boardDefault: rows(first) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);
  await expectColumn(page, 'tea', ids('tea', [4, 6, 10, 11]), 'collect rows first');
  for (const t of [4, 6]) {
    await expectRow(page, 'tea', t, COPY.ready, 'ready');
    await expect(page.getByTestId(rowId('tea', t)).getByTestId('tv-token')).toHaveCSS('color', LIME);
    await expect(page.getByTestId(rowId('tea', t)).getByTestId('tv-status')).toHaveCSS('color', LIME);
  }
  await expectColumn(page, 'shake', ids('shake', [3, 5]), 'shake in returned order (ready first)');
  await expectRow(page, 'shake', 3, COPY.ready, 'ready');

  mock.boardDefault = rows(first.filter((r) => !(r.kind === 'tea' && r.token_no === 4)));
  await nextRead(page, mock);
  await expect(page.getByTestId(rowId('tea', 4)), '004 gone').toHaveCount(0);
  await expectColumn(page, 'tea', ids('tea', [6, 10, 11]), 'next read without tea 004');
  noOtherSupabaseCall(mock);
});

test('UX-AC-32 overflow with collect rows (a)–(e)', async ({ page }) => {
  const O = (kind: Kind, from: number, n: number) => range(from, n).map((t) => row(t, kind, 'queued'));
  const C = (kind: Kind, from: number, n: number) => range(from, n).map((t) => row(t, kind, 'ready'));
  const cases: { name: string; body: WireRow[]; kind: Kind; shown: number[]; absent: number[]; overflow: string }[] = [
    { name: '(a)', body: [...C('tea', 201, 2), ...O('tea', 101, 8)], kind: 'tea', shown: [201, 202, 101, 102, 103, 104], absent: [105, 106, 107, 108], overflow: '+4 more waiting' },
    { name: '(b)', body: [...C('tea', 201, 1), ...O('tea', 101, 6)], kind: 'tea', shown: [201, 101, 102, 103, 104, 105], absent: [106], overflow: '+1 more waiting' },
    { name: '(c)', body: [...C('tea', 201, 7), ...O('tea', 101, 3)], kind: 'tea', shown: range(201, 6), absent: [207, 101, 102, 103], overflow: '+1 more ready · +3 more waiting' },
    { name: '(d)', body: [...C('shake', 401, 1), ...O('shake', 301, 8)], kind: 'shake', shown: [401, ...range(301, 5)], absent: [306, 307, 308], overflow: '+3 more waiting' },
    { name: '(e)', body: [...C('tea', 201, 1), ...O('tea', 101, 5)], kind: 'tea', shown: [201, 101, 102, 103, 104, 105], absent: [], overflow: '' },
  ];
  const mock = new TvMock({ boardDefault: rows(cases[0]!.body) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);
  for (const [i, c] of cases.entries()) {
    if (i > 0) {
      mock.boardDefault = rows(c.body);
      await nextRead(page, mock);
    }
    await expectColumn(page, c.kind, ids(c.kind, c.shown), c.name);
    for (const t of c.absent) await expect(page.getByTestId(rowId(c.kind, t)), `${c.name}: ${t} not in the DOM`).toHaveCount(0);
    const o = page.getByTestId(`tv-overflow-${c.kind}`);
    await expect(o, `${c.name}: overflow line present`).toHaveCount(1);
    if (c.overflow) await expect(o, `${c.name}: overflow`).toHaveText(c.overflow);
    else expect(((await o.textContent()) ?? '').trim(), `${c.name}: overflow empty`).toBe('');
  }
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// 11 B5: ready first in both columns + overflow split (ux §5, spec AC-30, C-6; 11 UX-AC-16, UX-AC-17)
// ------------------------------------------------------------------------------------------------------------------
const RETIRED_SERVED_TEA = 'Ready \u2013 please collect'; // 06 label (EN DASH), retired in 11

async function noRetiredText(page: Page, what: string): Promise<void> {
  const text = (await board(page).textContent()) ?? '';
  expect(text, `${what}: no "Ready – please collect" anywhere on the board`).not.toContain(RETIRED_SERVED_TEA);
  expect(text, `${what}: no "Served" anywhere on the board`).not.toMatch(/served/i);
}

test('11 UX-AC-16 ready rows first in both columns (client order), "Ready, Collect!!", a served token leaves on the next read', async ({ page }) => {
  // Deliberately NOT ready-first on the wire: the client must still put Ready rows first in each column (ux §5).
  const first: WireRow[] = [row(11, 'tea', 'queued'), row(12, 'tea', 'preparing'), row(19, 'shake', 'queued'), row(13, 'tea', 'ready'), row(20, 'shake', 'ready')];
  const mock = new TvMock({ boardDefault: rows(first) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);
  await expectColumn(page, 'tea', ids('tea', [13, 11, 12]), 'tea: ready first, then the rest in returned order');
  await expectColumn(page, 'shake', ids('shake', [20, 19]), 'shake: ready first');
  await expectRow(page, 'tea', 11, COPY.queued, 'queued');
  await expectRow(page, 'tea', 12, COPY.preparing, 'preparing');
  await expectRow(page, 'tea', 13, COPY.ready, 'ready');
  await expectRow(page, 'shake', 20, COPY.ready, 'ready');
  await expectRow(page, 'shake', 19, COPY.queued, 'queued');
  await noRetiredText(page, 'first read');

  // 013 served: tv_board no longer returns it
  mock.boardDefault = rows(first.filter((r) => !(r.kind === 'tea' && r.token_no === 13)));
  await nextRead(page, mock);
  await expect(page.getByTestId(rowId('tea', 13)), '013 gone after it is served').toHaveCount(0);
  await expectColumn(page, 'tea', ids('tea', [11, 12]), 'next read without 013');
  await expectColumn(page, 'shake', ids('shake', [20, 19]), 'next read, shake unchanged');
  await noRetiredText(page, 'next read');
  noOtherSupabaseCall(mock);
});

test('11 UX-AC-17 overflow split: 7 ready + 1 queued tea → 6 ready rows, "+1 more ready · +1 more waiting"; single parts', async ({ page }) => {
  const r7 = range(201, 7).map((t) => row(t, 'tea', 'ready'));
  const mock = new TvMock({ boardDefault: rows([row(101, 'tea', 'queued'), ...r7]) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);
  await expectColumn(page, 'tea', ids('tea', range(201, 6)), '6 ready rows (the queued row returned first is hidden)');
  await expect(page.getByTestId(rowId('tea', 101)), 'queued 101 hidden').toHaveCount(0);
  await expect(page.getByTestId(rowId('tea', 207)), 'ready 207 hidden').toHaveCount(0);
  await expect(page.getByTestId('tv-overflow-tea')).toHaveText('+1 more ready · +1 more waiting');
  expect(((await page.getByTestId('tv-overflow-shake').textContent()) ?? '').trim(), 'tv-overflow-shake empty').toBe('');

  // only ready hidden: 9 ready shakes → "+3 more ready"
  mock.boardDefault = rows(range(301, 9).map((t) => row(t, 'shake', 'ready')));
  await nextRead(page, mock);
  await expectColumn(page, 'shake', ids('shake', range(301, 6)), '9 ready shakes');
  await expect(page.getByTestId('tv-overflow-shake')).toHaveText('+3 more ready');
  expect(((await page.getByTestId('tv-overflow-tea').textContent()) ?? '').trim(), 'tv-overflow-tea empty').toBe('');

  // only waiting hidden: 2 ready + 6 preparing/queued → "+2 more waiting" (the existing copy)
  mock.boardDefault = rows([...range(401, 6).map((t) => row(t, 'shake', t % 2 ? 'queued' : 'preparing')), row(501, 'shake', 'ready'), row(502, 'shake', 'ready')]);
  await nextRead(page, mock);
  await expectColumn(page, 'shake', ids('shake', [501, 502, 401, 402, 403, 404]), 'ready first, then waiting');
  await expect(page.getByTestId('tv-overflow-shake')).toHaveText('+2 more waiting');
  await noRetiredText(page, 'overflow');
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// Freshness (UX-AC-13, 14, 15, 17)
// ------------------------------------------------------------------------------------------------------------------
const R0: WireRow[] = [row(1, 'tea'), row(2, 'tea', 'preparing'), row(3, 'shake')];
const R0_TEA = ids('tea', [1, 2]);
const R0_SHAKE = ids('shake', [3]);

/** Good read R0 first, then `after` for every later read; returns the first read's start (page time) and its time text. */
async function goodThen(page: Page, after: Reply): Promise<{ mock: TvMock; start: number; shown: string }> {
  const mock = new TvMock({ board: [rows(R0)], boardDefault: after });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await expect(page.getByTestId(R0_TEA[0]!), 'the first good read is shown').toHaveCount(1);
  await pauseNow(page);
  await settle(page, mock);
  const [start] = await boardStarts(page);
  const shown = await connectionTime(page);
  expect(shown, 'connection line carries the good read time').not.toBeNull();
  return { mock, start: start!, shown: shown! };
}

test('UX-AC-13 reconnecting, not yet stale', async ({ page }) => {
  const { mock, start, shown } = await goodThen(page, failWith(500));
  await advanceTo(page, mock, start + 1.5 * INTERVAL, 'T + 1.5 × interval');
  expect(mock.board.length, 'a read failed after the good one').toBeGreaterThanOrEqual(2);
  await expect(board(page)).toHaveAttribute('data-state', 'live');
  await expectColumn(page, 'tea', R0_TEA, 'rows from T still shown');
  await expectColumn(page, 'shake', R0_SHAKE, 'rows from T still shown');
  await expect(page.getByTestId('tv-connection')).toHaveText(`Reconnecting… · last updated ${shown}`);
  noOtherSupabaseCall(mock);
});

for (const [mode, reply] of [['error status', failWith(500)], ['network abort', ABORT], ['no answer', HOLD]] as const) {
  test(`UX-AC-14 stale hides tokens (${mode})`, async ({ page }) => {
    const { mock, start, shown } = await goodThen(page, reply);
    await advanceTo(page, mock, start + 2 * INTERVAL + 1 + 1000, 'T + 2 × interval + 1 ms, checked within 1 s');
    await expect(board(page)).toHaveAttribute('data-state', 'stale');
    await expect(anyRows(page), '0 tv-row-*').toHaveCount(0);
    await expect(anyEmpty(page), '0 tv-empty-*').toHaveCount(0);
    await expect(anyOverflow(page), '0 tv-overflow-*').toHaveCount(0);
    await expect(page.getByTestId('tv-panel-stale')).toBeVisible();
    await expect(page.getByTestId('tv-panel-stale')).toHaveText(STALE_PANEL);
    await expect(page.getByTestId('tv-connection')).toHaveText(`Reconnecting… · last updated ${shown}`);
    noOtherSupabaseCall(mock);
  });
}

test('UX-AC-15 back online shows exactly the new rows', async ({ page }) => {
  const { mock, start, shown } = await goodThen(page, failWith(500));
  await advanceTo(page, mock, start + 2 * INTERVAL + 1 + 1000, 'stale');
  await expect(board(page)).toHaveAttribute('data-state', 'stale');

  mock.boardDefault = rows([row(2, 'tea', 'ready'), row(7, 'shake')]);
  await step(page, mock, INTERVAL);
  await expect(page.getByTestId('tv-panel-stale'), 'within one interval: stale panel gone').toHaveCount(0);
  await expect(board(page)).toHaveAttribute('data-state', 'live');
  await expectColumn(page, 'tea', ids('tea', [2]), 'exactly the new rows');
  await expectColumn(page, 'shake', ids('shake', [7]), 'exactly the new rows');
  await expect(page.getByTestId('tv-connection')).toHaveText(LIVE_LINE);
  expect(await connectionTime(page), 'a new updated time').not.toBe(shown);
  noOtherSupabaseCall(mock);
});

test('UX-AC-17 connection line visible in all four states', async ({ page }) => {
  const mock = new TvMock({ board: [HOLD], boardDefault: failWith(500) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  const conn = page.getByTestId('tv-connection');
  const vp = page.viewportSize()!;
  const inViewport = async (what: string) => {
    await expect(conn, `${what}: visible`).toBeVisible();
    const b = (await conn.boundingBox())!;
    expect(b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width && b.y + b.height <= vp.height, `${what}: inside the viewport ${JSON.stringify(b)}`).toBe(true);
  };

  const t0 = await pauseNow(page);
  await expect(board(page)).toHaveAttribute('data-state', 'starting');
  await expect(conn).toHaveText(COPY.connecting);
  await inViewport('starting');

  await mock.release(rows(R0));
  await expect(board(page)).toHaveAttribute('data-state', 'live');
  await expect(conn).toHaveText(LIVE_LINE);
  const shown = (await connectionTime(page))!;
  await inViewport('live');

  await advanceTo(page, mock, t0 + 1.5 * INTERVAL, 'reconnecting');
  await expect(board(page)).toHaveAttribute('data-state', 'live');
  await expect(conn).toHaveText(`Reconnecting… · last updated ${shown}`);
  await inViewport('reconnecting');

  await advanceTo(page, mock, t0 + 2 * INTERVAL + 1 + 1000, 'stale');
  await expect(board(page)).toHaveAttribute('data-state', 'stale');
  await expect(conn).toHaveText(RECONNECTING_LINE);
  await expect(conn).toHaveText(`Reconnecting… · last updated ${shown}`);
  await inViewport('stale');
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// Look (UX-AC-18, 19, 20, 24, 28) and accessibility (UX-AC-22, 23)
// ------------------------------------------------------------------------------------------------------------------
const MIXED: WireRow[] = [row(3, 'tea', 'ready'), row(6, 'shake', 'ready'), row(1, 'tea', 'queued'), row(2, 'tea', 'preparing'), row(4, 'shake', 'queued'), row(5, 'shake', 'preparing')];

test('UX-AC-18 contrast ≥ 7 : 1', async ({ page }) => {
  const mock = new TvMock({ board: [rows(MIXED)], boardDefault: failWith(500) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await expect(page.getByTestId(rowId('tea', 1))).toHaveCount(1);
  await pauseNow(page);
  await settle(page, mock);
  const [start] = await boardStarts(page);

  await expect(board(page), 'board background ink').toHaveCSS('background-color', INK);
  for (const [kind, t] of [['tea', 1], ['tea', 2], ['shake', 4], ['shake', 5]] as const) {
    await expect(page.getByTestId(rowId(kind, t)).getByTestId('tv-token'), `${kind} ${t}: cream token`).toHaveCSS('color', CREAM);
  }
  for (const [kind, t] of [['tea', 3], ['shake', 6]] as const) {
    const r = page.getByTestId(rowId(kind, t));
    await expect(r.getByTestId('tv-token'), `${kind} ${t}: lime token`).toHaveCSS('color', LIME);
    await expect(r.getByTestId('tv-status'), `${kind} ${t}: lime status`).toHaveCSS('color', LIME);
  }
  const live7 = [
    ...(await board(page).getByTestId('tv-token').all()),
    ...(await board(page).getByTestId('tv-status').all()),
    ...(await board(page).getByRole('heading').all()),
    page.getByTestId('tv-connection'),
    page.getByTestId('tv-clock'),
    board(page).getByText(COPY.eyebrow, { exact: true }),
  ];
  expect(live7.length, 'elements checked').toBeGreaterThanOrEqual(12 + 3 + 3);
  for (const el of live7) {
    const { color, background } = await colours(el);
    const ratio = contrastRatio(color, background);
    expect(ratio, `${await el.evaluate((e) => e.getAttribute('data-testid') ?? e.textContent)}: ${color} on ${background}`).toBeGreaterThanOrEqual(7);
  }

  await advanceTo(page, mock, start! + 2 * INTERVAL + 1 + 1000, 'stale');
  const panel = page.getByTestId('tv-panel-stale');
  await expect(panel).toBeVisible();
  await expect(panel, 'stale panel text ink').toHaveCSS('color', INK);
  await expect(panel, 'stale panel background lime').toHaveCSS('background-color', LIME);
  const panelTexts = await panel.locator('*').filter({ hasText: /\S/ }).all();
  expect(panelTexts.length, 'stale panel text elements').toBeGreaterThan(0);
  for (const el of [panel, ...panelTexts, page.getByTestId('tv-connection')]) {
    const { color, background } = await colours(el);
    expect(contrastRatio(color, background), `stale: ${color} on ${background}`).toBeGreaterThanOrEqual(7);
  }
  noOtherSupabaseCall(mock);
});

test('UX-AC-19 token and status size at 1920×1080 and 1280×720', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows(MIXED) });
  await mock.install(page);
  for (const [i, vp] of TV_SIZES.entries()) {
    await page.setViewportSize(vp);
    await page.goto(BOARD_PATH);
    if (i === 0) {
      await guardBoard(page);
      await routeHit(mock);
    }
    await live(page);
    const tokens = await board(page).getByTestId('tv-token').all();
    expect(tokens.length, `${vp.width}×${vp.height}: tokens`).toBe(6);
    for (const t of tokens) {
      const s = await t.evaluate((e) => {
        const cs = getComputedStyle(e);
        return { size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight), numeric: cs.fontVariantNumeric, h: window.innerHeight };
      });
      expect(s.size / s.h, `${vp.width}×${vp.height}: token font-size / innerHeight`).toBeGreaterThanOrEqual(0.075);
      expect(s.weight, `${vp.width}×${vp.height}: token font-weight`).toBeGreaterThanOrEqual(700);
      expect(s.numeric, `${vp.width}×${vp.height}: token tabular-nums`).toContain('tabular-nums');
    }
    for (const st of await board(page).getByTestId('tv-status').all()) {
      const r = await st.evaluate((e) => parseFloat(getComputedStyle(e).fontSize) / window.innerHeight);
      expect(r, `${vp.width}×${vp.height}: status font-size / innerHeight`).toBeGreaterThanOrEqual(0.037);
    }
  }
  noOtherSupabaseCall(mock);
});

test('UX-AC-20 no scrollbars, 5 % safe area, worst case, two viewports', async ({ page }) => {
  // Tea: 7 collect (ready) 4-digit rows (longest label, first as tv_board returns them) then 3 open → 6 collect rows
  // shown, "+1 more ready · +3 more waiting" (11 B5: the longest overflow line). Shake: 8 open 4-digit rows → 6 shown,
  // "+2 more waiting".
  const worst = [...range(1201, 7).map((t) => row(t, 'tea', 'ready')), ...range(1101, 3).map((t) => row(t, 'tea')), ...range(2101, 8).map((t) => row(t, 'shake', 'preparing'))];
  const mock = new TvMock({ boardDefault: rows(worst) });
  await mock.install(page);
  for (const [i, vp] of TV_SIZES.entries()) {
    await page.setViewportSize(vp);
    await page.goto(BOARD_PATH);
    if (i === 0) {
      await guardBoard(page);
      await routeHit(mock);
    }
    await live(page);
    const at = `${vp.width}×${vp.height}`;
    await expectColumn(page, 'tea', ids('tea', range(1201, 6)), `${at} worst case`);
    await expect(page.getByTestId('tv-overflow-tea')).toHaveText('+1 more ready · +3 more waiting');
    await expect(page.getByTestId('tv-overflow-shake')).toHaveText('+2 more waiting');
    const sc = await page.evaluate(() => {
      const d = document.documentElement;
      return { sw: d.scrollWidth, cw: d.clientWidth, sh: d.scrollHeight, ch: d.clientHeight };
    });
    expect(sc.sw, `${at}: no horizontal scroll`).toBeLessThanOrEqual(sc.cw);
    expect(sc.sh, `${at}: no vertical scroll`).toBeLessThanOrEqual(sc.ch);
    const W = vp.width;
    const H = vp.height;
    const boxes = [
      ...(await anyRows(page).all()),
      ...(await anyOverflow(page).all()),
      page.getByTestId('tv-connection'),
      page.getByTestId('tv-clock'),
    ];
    expect(boxes.length, `${at}: elements checked`).toBe(12 + 2 + 2);
    for (const el of boxes) {
      const name = await el.getAttribute('data-testid');
      const b = (await el.boundingBox())!;
      expect(b, `${at}: ${name} has a box`).not.toBeNull();
      expect(b.x, `${at}: ${name} left`).toBeGreaterThanOrEqual(0.05 * W - 1);
      expect(b.x + b.width, `${at}: ${name} right`).toBeLessThanOrEqual(0.95 * W + 1);
      expect(b.y, `${at}: ${name} top`).toBeGreaterThanOrEqual(0.05 * H - 1);
      expect(b.y + b.height, `${at}: ${name} bottom`).toBeLessThanOrEqual(0.95 * H + 1);
    }
  }
  noOtherSupabaseCall(mock);
});

test('UX-AC-22 no live region, nothing focusable', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows(MIXED) });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  const b = board(page);
  for (const attr of ['aria-live', 'role']) expect(await b.getAttribute(attr), `tv-board has no ${attr}`).toBeNull();
  await expect(b.locator('[aria-live], [role="status"], [role="alert"], [role="log"]'), 'no live region inside tv-board').toHaveCount(0);
  await expect(b.locator('a, button, input, select, textarea, [tabindex], [contenteditable]'), 'nothing focusable inside tv-board').toHaveCount(0);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement === document.body), 'Tab × 3 leaves focus on body').toBe(true);
  noOtherSupabaseCall(mock);
});

test('UX-AC-23 screen reader names', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([row(12, 'tea', 'queued'), row(3, 'shake', 'preparing')]) });
  await open(page, mock);
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await expect(page.getByRole('region', { name: COPY.tea, exact: true }), 'Tea region').toHaveAttribute('data-testid', 'tv-column-tea');
  await expect(page.getByRole('region', { name: COPY.shake, exact: true }), 'Shake region').toHaveAttribute('data-testid', 'tv-column-shake');
  await expect(page.getByRole('heading', { level: 1, name: COPY.heading, exact: true })).toHaveCount(1);
  const r = page.getByTestId('tv-row-tea-012');
  expect(await r.evaluate((e) => e.tagName.toLowerCase()), 'row is an li').toBe('li');
  expect(await spokenText(r), 'tv-row-tea-012 reads "Token 012 Waiting"').toBe('Token 012 Waiting');
  expect(await spokenText(page.getByTestId('tv-row-shake-003')), 'tv-row-shake-003 reads "Token 003 Preparing"').toBe('Token 003 Preparing');
  noOtherSupabaseCall(mock);
});

test('UX-AC-24 no motion', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows(MIXED) });
  await open(page, mock, { clock: {} });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);
  mock.boardDefault = rows([row(2, 'tea', 'ready'), row(1, 'tea', 'preparing'), row(9, 'shake')]);
  await nextRead(page, mock);
  await expectColumn(page, 'tea', ids('tea', [2, 1]), 'changed read');
  expect(await page.evaluate(() => document.getAnimations().length), 'no animations').toBe(0);
  for (const r of await anyRows(page).all()) {
    const d = await r.evaluate((e) => getComputedStyle(e).transitionDuration);
    expect(d.split(',').map((x) => x.trim()), `${await r.getAttribute('data-testid')}: transition-duration`).toEqual(d.split(',').map(() => '0s'));
  }
  noOtherSupabaseCall(mock);
});

test('UX-AC-28 narrow 390×844', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows(MIXED) });
  await open(page, mock, { viewport: { width: 390, height: 844 } });
  await guardBoard(page);
  await routeHit(mock);
  await live(page);
  const tea = (await page.getByTestId('tv-column-tea').boundingBox())!;
  const shake = (await page.getByTestId('tv-column-shake').boundingBox())!;
  expect(tea.y, 'Tea above Shake').toBeLessThan(shake.y);
  const sc = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(sc.sw, 'no horizontal scroll').toBeLessThanOrEqual(sc.cw);
  for (const t of await board(page).getByTestId('tv-token').all()) {
    expect(await t.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)), 'token font-size ≥ 32 px').toBeGreaterThanOrEqual(32);
  }
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  expect(html, 'no +91').not.toMatch(PRIVACY.plus91);
  expect(html, 'no 10-digit run starting 6–9').not.toMatch(PRIVACY.phone);
  expect(html, 'no UUID').not.toMatch(PRIVACY.uuid);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// Watchdog (UX-AC-26, 26b; spec Test strategy §5: every script request under /_next/static/ aborted or held)
// ------------------------------------------------------------------------------------------------------------------
test('UX-AC-26 watchdog: every /_next/static script aborted → fallback at 20 s', async ({ page, context }) => {
  const mock = new TvMock({ boardDefault: rows(R0) });
  await mock.install(page);
  let blocked = 0;
  await page.route('**/_next/static/**', async (route) => {
    if (route.request().resourceType() === 'script') {
      blocked += 1;
      await route.abort().catch(() => undefined);
    } else await route.continue().catch(() => undefined);
  });
  await page.clock.install({});
  await addLoadStamp(page);
  await page.goto(BOARD_PATH, { waitUntil: 'domcontentloaded' });
  await guardBoard(page);
  await expect.poll(() => blocked, { message: 'no Next script blocked' }).toBeGreaterThan(0);
  const t0 = await loadAt(page);

  await page.clock.pauseAt(t0 + 19_000);
  expect(await boardStarted(page), 'load + 19 s: window.WpTvBoardStarted !== true').toBe(false);
  await expect(page.getByTestId('tv-panel-starting'), 'load + 19 s: starting panel').toBeVisible();
  await expect(visibleFallback(page), 'load + 19 s: no visible tv-fallback').toHaveCount(0);

  await page.clock.runFor(1999);
  await expect(board(page), 'load + 20 s (checked within 1 s): fallback').toHaveAttribute('data-state', 'fallback');
  await expect(visibleFallback(page), 'one visible tv-fallback').toHaveCount(1);
  await expect(visibleFallback(page)).toHaveText(FALLBACK_BLOCK);
  await expect(page.getByTestId('tv-panel-starting')).toBeHidden();
  await expect(page.getByTestId('tv-connection')).toBeHidden();
  await expect(anyRows(page), 'no token rows').toHaveCount(0);
  expect(mock.board.length, 'the client never started, so no board read').toBe(0);

  // Chunks load normally: no tv-fallback is visible at any time after the board starts (25 s of page time).
  const p2 = await context.newPage();
  const mock2 = new TvMock({ boardDefault: rows(R0) });
  await open(p2, mock2, { clock: {} });
  await live(p2);
  await pauseNow(p2);
  await settle(p2, mock2);
  for (let s = 0; s < 25; s++) {
    await step(p2, mock2, 1000);
    await expect(visibleFallback(p2), `normal load, +${s + 1} s: no visible tv-fallback`).toHaveCount(0);
    expect(await board(p2).getAttribute('data-state'), `normal load, +${s + 1} s: data-state`).not.toBe('fallback');
  }
  noOtherSupabaseCall(mock2);
  await p2.unrouteAll({ behavior: 'ignoreErrors' });
});

test('UX-AC-26b late start takes over after the fallback', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows(R0) });
  await mock.install(page);
  const parked: Route[] = [];
  let released = false;
  await page.route('**/_next/static/**', async (route) => {
    if (route.request().resourceType() === 'script' && !released) parked.push(route);
    else await route.continue().catch(() => undefined);
  });
  await page.clock.install({});
  await addLoadStamp(page);
  await addFetchProbe(page);
  await page.goto(BOARD_PATH, { waitUntil: 'domcontentloaded' });
  await guardBoard(page);
  await expect.poll(() => parked.length, { message: 'no Next script blocked' }).toBeGreaterThan(0);
  const t0 = await loadAt(page);

  await page.clock.pauseAt(t0 + 25_000);
  await expect(board(page), 'load + 25 s: watchdog fallback').toHaveAttribute('data-state', 'fallback');
  await expect(visibleFallback(page)).toHaveCount(1);

  released = true;
  for (const r of parked.splice(0)) await r.continue().catch(() => undefined);
  const until = (await pageNow(page)) + 2 * INTERVAL + 1000;
  while ((await board(page).getAttribute('data-state')) !== 'live' && (await pageNow(page)) < until) {
    await page.clock.runFor(250);
    await settle(page, mock);
  }
  await expect(board(page), 'late start: data-state live within 2 × interval + 1 s').toHaveAttribute('data-state', 'live');
  expect(await pageNow(page), 'late start took over within 2 × interval + 1 s of page time').toBeLessThanOrEqual(until);
  await expect(visibleFallback(page), 'no visible tv-fallback after the late start').toHaveCount(0);
  await expectColumn(page, 'tea', R0_TEA, 'mocked rows after the late start');
  await expectColumn(page, 'shake', R0_SHAKE, 'mocked rows after the late start');
  noOtherSupabaseCall(mock);
});
