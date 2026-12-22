// 09 pilot-copy-display, plan step S4 (batch W-TV): the TV header — "Queue", the center name from the client's own
// anon read (rpc/tv_center) and the IST date beside the clock (spec AC-7, AC-10, AC-11, AC-13, AC-14, AC-6 non-smoke;
// ux §3, UX-AC-16..28; Test strategy §1, §5).
// Mocked like tv-board.spec.ts: every Supabase call of the page is answered by TvMock (test-utils/tv.ts), which from 09
// also routes and records rpc/tv_center (default reply JSON null = no name). No request reaches Supabase in the mocked
// tests, so they need no data and no service key (not prod: not @smoke). Two tests at the end read the real server
// (raw GET of the page; anon rpc/tv_center for the fixture e2e-center), both read-only.
// Slug `e2e-center` (valid format; the mock decides rows and name). Names are invented test strings; no personal data.
// Server time vs browser time: the page corrects its clock by the server time it was rendered with (06 D-61), so a test
// that needs a given displayed time moves the paused page clock with page.clock.setSystemTime (fires no timer, as the
// 06 "UX S11" test does) and computes the expected IST strings with its own arithmetic (below, never imported).
// Expected first result (RED, CI `web e2e`): every page test fails at its named guard `09 TV header not built`
// (tv-center-name not in the board); the raw-GET test on the same guard; the AC-6 real read is green on arrival (09-M1
// is on the branch since S2).
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  ABORT,
  BOARD_PATH,
  COPY,
  FALLBACK_BLOCK,
  HOLD,
  INTERVAL,
  LIVE_LINE,
  TvMock,
  addFetchProbe,
  addHiddenSwitch,
  advanceTo,
  anyOverflow,
  anyRows,
  board,
  boardStarts,
  colours,
  contrastRatio,
  failWith,
  guardBoard,
  pageNow,
  pauseNow,
  row,
  rows,
  setHidden,
  settle,
  step,
  visibleFallback,
  type Reply,
} from './test-utils/tv';

const NAME = 'E2E Center';
const INK = 'rgb(23, 59, 50)';
const CREAM = 'rgb(246, 246, 239)';
const DATE_RE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/;
const CLOCK_RE = /^\d{1,2}:\d{2}$/;
const TV_SIZES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
] as const;
const PGRST202: Reply = {
  type: 'json',
  status: 404,
  body: { code: 'PGRST202', message: 'Could not find the function public.tv_center(p_center_slug) in the schema cache' },
};
const RETRY = 30_000; // spec AC-8
const REFRESH = 600_000; // spec AC-8 (SETTINGS_REFRESH_MS)

// ---- IST arithmetic (test-side copy; never imported from the source) ----
const IST_MS = 19_800_000;
const DAY_MS = 86_400_000;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const istDateOf = (ms: number) => {
  const d = new Date(ms + IST_MS);
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};
/** The first instant after `after` whose IST time of day is `msOfDay`. */
const nextIst = (after: number, msOfDay: number) => {
  let t = Math.floor((after + IST_MS) / DAY_MS) * DAY_MS - IST_MS + msOfDay;
  if (t <= after) t += DAY_MS;
  return t;
};

// ---- page helpers ----
type OpenOpts = { clock?: { time?: number }; hidden?: boolean; viewport?: { width: number; height: number } };
async function open(page: Page, mock: TvMock, o: OpenOpts = {}): Promise<void> {
  await mock.install(page);
  if (o.clock) await page.clock.install(o.clock.time === undefined ? {} : { time: o.clock.time });
  await addFetchProbe(page);
  if (o.hidden) await addHiddenSwitch(page);
  if (o.viewport) await page.setViewportSize(o.viewport);
  await page.goto(BOARD_PATH);
}
const nameEl = (page: Page) => page.getByTestId('tv-center-name');
const dateEl = (page: Page) => page.getByTestId('tv-date');
const clockEl = (page: Page) => page.getByTestId('tv-clock');
const header = (page: Page) => board(page).locator('header');

/** Named guard of every page test: the 09 header elements exist. */
async function guardHeader(page: Page): Promise<void> {
  await guardBoard(page);
  await expect(nameEl(page), '09 TV header not built').toBeAttached();
  await expect(dateEl(page), '09 TV header not built (tv-date)').toBeAttached();
}
async function live(page: Page): Promise<void> {
  await expect(board(page), 'board is live after a good read').toHaveAttribute('data-state', 'live');
}
async function centerHit(mock: TvMock, n = 1): Promise<void> {
  await expect.poll(() => mock.center.length, { message: `the mocked tv_center route was hit ${n} time(s)` }).toBeGreaterThanOrEqual(n);
}
/** Fake-clock start times of the page's rpc/tv_center fetches (fetch probe). */
const centerStarts = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __wpTv?: { starts: { url: string; t: number }[] } }).__wpTv?.starts ?? [])
      .filter((s) => s.url.includes('/rpc/tv_center'))
      .map((s) => s.t),
  );
function noOtherSupabaseCall(mock: TvMock): void {
  expect(mock.unexpected, 'no Supabase call other than rpc/tv_board, rpc/tv_settings and rpc/tv_center').toEqual([]);
}
const text = async (l: Locator) => ((await l.textContent()) ?? '').trim();
const box = async (l: Locator, what: string) => {
  const b = await l.boundingBox();
  expect(b, `${what} has a box`).not.toBeNull();
  return b!;
};
const gaps = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i]!);
/**
 * A delay measured from a read's start on the page clock. The page answers a mocked read a little after the timer that
 * started it (the route reply crosses to the test process while `step` runs the rest of its ≤ 500 ms chunk), so the
 * next read, due a fixed time after the answer, starts between `want` and `want` + one chunk.
 */
function expectDelay(actual: number, want: number, what: string): void {
  expect(actual, `${what}: not before ${want} ms`).toBeGreaterThanOrEqual(want);
  expect(actual, `${what}: within ${want} ms + one 500 ms step`).toBeLessThanOrEqual(want + 600);
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

// ------------------------------------------------------------------------------------------------------------------
// AC-7, UX-AC-16, UX-AC-20
// ------------------------------------------------------------------------------------------------------------------
test('AC-7 / UX-AC-16 / UX-AC-20 header: Wellness Pass, Queue, name, date, clock in DOM order; the name request', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea')]) });
  mock.centerDefault = rows(NAME);
  await open(page, mock, { viewport: { width: 1920, height: 1080 } });
  await guardHeader(page);
  await live(page);
  await centerHit(mock);
  await expect(nameEl(page), 'tv-center-name = the name read').toHaveText(NAME);

  // AC-7: exactly POST {NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/tv_center, body {"p_center_slug":"e2e-center"}, apikey
  // + content-type + accept, no Authorization / Prefer / cookie / tracing headers, no query string.
  const req = mock.center[0]!;
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY;
  expect(req.method, 'name read: POST').toBe('POST');
  const u = new URL(req.url);
  expect(u.pathname + u.search, 'name read: path, no query').toBe('/rest/v1/rpc/tv_center');
  if (base) expect(req.url, 'name read: URL = NEXT_PUBLIC_SUPABASE_URL + path').toBe(base + '/rest/v1/rpc/tv_center');
  expect(req.body, 'name read: body').toBe('{"p_center_slug":"e2e-center"}');
  if (key) expect(req.headers['apikey'], 'name read: apikey = the public anon key').toBe(key);
  else expect(req.headers['apikey'], 'name read: apikey present').toBeTruthy();
  expect(req.headers['content-type'], 'name read: content-type').toBe('application/json');
  expect(req.headers['accept'], 'name read: accept').toBe('application/json');
  for (const banned of ['authorization', 'prefer', 'sentry-trace', 'baggage', 'cookie', 'x-client-info']) {
    expect(req.headers[banned], `name read: no ${banned} header`).toBeUndefined();
  }

  // UX-AC-16: one h1 "Queue"; DOM order eyebrow → h1 → name → date → clock, all inside the board's header
  await expect(page.getByRole('heading', { level: 1 }), 'exactly one h1').toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1, name: COPY.heading, exact: true })).toHaveCount(1);
  const order = await header(page).evaluate((h) => {
    const pick = [
      h.querySelector('.tv-eyebrow'),
      h.querySelector('h1'),
      h.querySelector('[data-testid="tv-center-name"]'),
      h.querySelector('[data-testid="tv-date"]'),
      h.querySelector('[data-testid="tv-clock"]'),
    ];
    const ok = pick.every((e) => e !== null);
    const inOrder = ok && pick.every((e, i) => i === 0 || (pick[i - 1]!.compareDocumentPosition(e!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
    return { ok, inOrder, texts: pick.map((e) => (e?.textContent ?? '').trim()), tags: pick.map((e) => e?.tagName.toLowerCase() ?? '') };
  });
  expect(order.ok, 'eyebrow, h1, tv-center-name, tv-date, tv-clock all inside the header').toBe(true);
  expect(order.inOrder, 'DOM order eyebrow → h1 → name → date → clock').toBe(true);
  expect(order.texts[0], 'eyebrow').toBe(COPY.eyebrow);
  expect(order.texts[1], 'h1').toBe(COPY.heading);
  expect(order.tags[2], 'tv-center-name is a <p>').toBe('p');
  expect(order.tags[3], 'tv-date is a <p>').toBe('p');
  await expect(dateEl(page), 'tv-date is Ddd D Mon').toHaveText(DATE_RE);
  await expect(clockEl(page), 'tv-clock unchanged HH:MM').toHaveText(CLOCK_RE);

  // boxes: date left of clock; both right of the name
  const n = await box(nameEl(page), 'tv-center-name');
  const d = await box(dateEl(page), 'tv-date');
  const c = await box(clockEl(page), 'tv-clock');
  expect(d.x + d.width, 'tv-date ends left of tv-clock').toBeLessThanOrEqual(c.x + 1);
  expect(d.x, 'tv-date right of tv-center-name').toBeGreaterThanOrEqual(n.x + n.width - 1);
  expect(c.x, 'tv-clock right of tv-center-name').toBeGreaterThanOrEqual(n.x + n.width - 1);
  // UX-AC-20: a short name is not cut
  const sw = await nameEl(page).evaluate((e) => ({ s: e.scrollWidth, c: e.clientWidth }));
  expect(sw.s, 'short name: scrollWidth ≤ clientWidth').toBeLessThanOrEqual(sw.c);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// UX-AC-21 no name
// ------------------------------------------------------------------------------------------------------------------
test('UX-AC-21 name read answers null: tv-center-name in the DOM, empty, no width; date and clock shown; board as 06 S10', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([]) }); // centerDefault = JSON null
  await open(page, mock, { viewport: { width: 1280, height: 720 } });
  await guardHeader(page);
  await live(page);
  await centerHit(mock);
  await settle(page, mock);
  await expect(nameEl(page), 'one tv-center-name').toHaveCount(1);
  await expect(nameEl(page), 'no name').toHaveText('');
  const b = await nameEl(page).boundingBox();
  expect(b === null || b.width === 0, `no rendered width (no separator rule), box ${JSON.stringify(b)}`).toBe(true);
  await expect(page.getByRole('heading', { level: 1, name: COPY.heading, exact: true })).toHaveCount(1);
  await expect(dateEl(page)).toHaveText(DATE_RE);
  await expect(clockEl(page)).toHaveText(CLOCK_RE);
  await expect(page.getByTestId('tv-empty-tea')).toHaveText(COPY.empty);
  await expect(page.getByTestId('tv-empty-shake')).toHaveText(COPY.empty);
  await expect(page.getByTestId('tv-connection')).toHaveText(LIVE_LINE);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// AC-13 / UX-AC-17 date from the server-corrected time
// ------------------------------------------------------------------------------------------------------------------
const SKEW = -3 * 3600_000; // browser clock 3 h behind the server (06 UX-AC-2b)

test('UX-AC-17 date and clock follow the server time, not the browser (browser −3 h): IST 10:42:30 → date of that day, 10:42', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([]) });
  mock.centerDefault = rows(NAME);
  await open(page, mock, { clock: { time: Date.now() + SKEW } });
  await guardHeader(page);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);

  const target = nextIst(Date.now() + 120_000, (10 * 60 + 42) * 60_000 + 30_000); // server-side instant, IST 10:42:30
  await page.clock.setSystemTime(target + SKEW); // the page adds its server offset (+3 h) back
  await step(page, mock, 2000);
  await expect(clockEl(page), 'tv-clock = server IST 10:42 (the browser would read 07:42)').toHaveText('10:42');
  await expect(dateEl(page), `tv-date = ${istDateOf(target)}`).toHaveText(istDateOf(target));
  noOtherSupabaseCall(mock);
});

test('UX-AC-17 IST midnight: tv-date and tv-clock change in the same tick (Ddd D Mon / 23:59 → next day / 00:00), server time', async ({ page }) => {
  test.setTimeout(90_000);
  const mock = new TvMock({ boardDefault: rows([]) });
  mock.centerDefault = rows(NAME);
  await open(page, mock, { clock: { time: Date.now() + SKEW } });
  await guardHeader(page);
  await live(page);
  await pauseNow(page);
  await settle(page, mock);

  const midnight = nextIst(Date.now() + 120_000, 0);
  const before = istDateOf(midnight - 1);
  const after = istDateOf(midnight);
  expect(before, 'test precondition: two different dates').not.toBe(after);
  await page.clock.setSystemTime(midnight - 8000 + SKEW);
  let sawBefore = false;
  let flipped = false;
  for (let i = 0; i < 25 && !flipped; i++) {
    await step(page, mock, 1000);
    const pair = `${await text(dateEl(page))} | ${await text(clockEl(page))}`;
    if (pair === `${before} | 23:59`) sawBefore = true;
    else if (pair === `${after} | 00:00`) flipped = true;
    else expect(pair, `tick ${i}: date and clock agree (either "${before} | 23:59" or "${after} | 00:00")`).toBe(`${before} | 23:59`);
  }
  expect(sawBefore, `saw "${before} | 23:59" before midnight (not vacuous)`).toBe(true);
  expect(flipped, `flipped to "${after} | 00:00" within 25 s of page time`).toBe(true);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// AC-14, UX-AC-22, AC-8 (page half): fail-soft name read
// ------------------------------------------------------------------------------------------------------------------
test('AC-14 / UX-AC-22 name read 404 PGRST202 (web before DB): board live as 06, no name, retried every 30 s; later success, failure, null', async ({ page }) => {
  test.setTimeout(240_000);
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea')]) });
  mock.centerDefault = PGRST202;
  await open(page, mock, { clock: {} });
  await guardHeader(page);
  await live(page);
  await centerHit(mock);
  const paused = await pauseNow(page);
  await settle(page, mock);
  const [c0] = await centerStarts(page);
  expect(c0, 'fetch probe saw the first name read').toBeDefined();

  // two more failed reads, 30 s apart; the board stays live and keeps its 2 s cadence; no name, no error text
  await advanceTo(page, mock, c0! + RETRY + 1000, 'second name read');
  let starts = await centerStarts(page);
  expect(starts.length, 'second name read').toBe(2);
  expect(starts[1]! - c0!, 'retry 30 s after the failed read (answer within 1 s of the start)').toBeGreaterThanOrEqual(RETRY);
  expect(starts[1]! - c0!).toBeLessThanOrEqual(RETRY + 1000);
  await advanceTo(page, mock, starts[1]! + RETRY + 1000, 'third name read');
  starts = await centerStarts(page);
  expect(starts.length, 'third name read').toBe(3);
  expectDelay(starts[2]! - starts[1]!, RETRY, 'retry 30 s after the failed read');
  await expect(board(page)).toHaveAttribute('data-state', 'live');
  await expect(page.getByTestId('tv-connection')).toHaveText(LIVE_LINE);
  await expect(page.getByTestId('tv-row-tea-001'), 'rows as 06').toHaveCount(1);
  await expect(nameEl(page), 'no name after failed reads').toHaveText('');
  const bodyText = await page.locator('body').innerText();
  for (const bad of ['PGRST202', 'schema cache', 'error', 'Error']) expect(bodyText, `no "${bad}" on the page`).not.toContain(bad);
  const boardAfterPause = (await boardStarts(page)).filter((t) => t >= paused);
  expect(boardAfterPause.length, 'board reads while the name read failed').toBeGreaterThanOrEqual(25);
  expect(gaps(boardAfterPause).every((g) => g === INTERVAL), `board cadence unchanged (gaps ${JSON.stringify(gaps(boardAfterPause))})`).toBe(true);

  // the migration arrives: the next retry shows the name
  mock.centerDefault = rows(NAME);
  await advanceTo(page, mock, starts[2]! + RETRY + 1000, 'fourth name read (success)');
  await expect(nameEl(page), 'later success → name shown').toHaveText(NAME);
  const s3 = (await centerStarts(page))[3]!;
  expectDelay(s3 - starts[2]!, RETRY, 'retry 30 s after the failed read');

  // a later failed read keeps the name (next read 10 min after the success)
  mock.centerDefault = failWith(500);
  await step(page, mock, s3 + REFRESH - (await pageNow(page)) - 1000, 2000);
  expect((await centerStarts(page)).length, 'no name read before 10 min').toBe(4);
  await advanceTo(page, mock, s3 + REFRESH + 1000, 'name read 10 min after the success');
  const s4 = (await centerStarts(page))[4];
  expect(s4, 'name read at +10 min').toBeDefined();
  expectDelay(s4! - s3, REFRESH, 'next read 10 min after the success');
  await expect(nameEl(page), 'a failed read keeps the shown name').toHaveText(NAME);

  // a later successful null removes it (center deactivated), 30 s after the failure
  mock.centerDefault = rows(null);
  await advanceTo(page, mock, s4! + RETRY + 1000, 'name read 30 s after the failure (null)');
  await expect(nameEl(page), 'a later null removes the name').toHaveText('');
  noOtherSupabaseCall(mock);
});

test('AC-10 name read held: board stays live at its 2 s cadence; the read is aborted at 10 s and retried 30 s later', async ({ page }) => {
  test.setTimeout(120_000);
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea')]) });
  mock.centerDefault = HOLD;
  await open(page, mock, { clock: {} });
  await guardHeader(page);
  await live(page);
  await centerHit(mock);
  const paused = await pauseNow(page);
  await settle(page, mock);
  const [c0] = await centerStarts(page);
  expect(c0).toBeDefined();
  expect(mock.heldCount, 'the name read is held').toBeGreaterThanOrEqual(1);

  await advanceTo(page, mock, c0! + 40_000 + 1000, 'abort at 10 s + retry at 30 s');
  const starts = await centerStarts(page);
  expect(starts.length, 'one retry after the aborted read').toBe(2);
  expectDelay(starts[1]! - c0!, 40_000, 'retry 30 s after the 10 s abort');
  await expect(board(page)).toHaveAttribute('data-state', 'live');
  await expect(page.getByTestId('tv-connection')).toHaveText(LIVE_LINE);
  await expect(page.getByTestId('tv-row-tea-001')).toHaveCount(1);
  await expect(nameEl(page)).toHaveText('');
  const boardAfterPause = (await boardStarts(page)).filter((t) => t >= paused);
  expect(gaps(boardAfterPause).every((g) => g === INTERVAL), `board cadence unchanged while the name read waits (gaps ${JSON.stringify(gaps(boardAfterPause))})`).toBe(true);
  expect(mock.settings.length, 'settings read once (no extra settings reads)').toBe(1);
  await mock.release(ABORT);
  noOtherSupabaseCall(mock);
});

test('AC-8 hidden: no name read while hidden; visible → the due read at once; visible again when not due → none', async ({ page }) => {
  test.setTimeout(120_000);
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea')]) });
  mock.centerDefault = failWith(500); // next read due 30 s after each failure
  await open(page, mock, { clock: {}, hidden: true });
  await guardHeader(page);
  await live(page);
  await centerHit(mock);
  await pauseNow(page);
  await settle(page, mock);
  const [c0] = await centerStarts(page);

  await setHidden(page, true);
  await advanceTo(page, mock, c0! + 2 * RETRY + 10_000, 'hidden past two retry times');
  expect((await centerStarts(page)).length, 'no name read while hidden').toBe(1);

  const back = await pageNow(page);
  await setHidden(page, false);
  await expect.poll(async () => (await centerStarts(page)).length, { message: 'one due name read at once on visible' }).toBe(2);
  expect((await centerStarts(page))[1], 'started at the visibility return (paused clock)').toBe(back);
  await settle(page, mock);

  await setHidden(page, true);
  await setHidden(page, false);
  await page.waitForTimeout(500); // real time; the paused clock fires nothing
  expect((await centerStarts(page)).length, 'visible again before the next retry is due → no read').toBe(2);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// UX-AC-23 name kept in every JS state; fallback
// ------------------------------------------------------------------------------------------------------------------
test('UX-AC-23 name, date and clock stay through reconnecting and stale; unchanged on back online', async ({ page }) => {
  const mock = new TvMock({ board: [rows([row(1, 'tea')])], boardDefault: failWith(500) });
  mock.centerDefault = rows(NAME);
  await open(page, mock, { clock: {} });
  await guardHeader(page);
  await live(page);
  await expect(nameEl(page)).toHaveText(NAME);
  const pausedAt = await pauseNow(page); // the good read was answered before this (live was seen), so lastOkAt ≤ pausedAt
  await settle(page, mock);
  const [start] = await boardStarts(page);
  const reads = mock.center.length;

  await advanceTo(page, mock, start! + 1.5 * INTERVAL, 'reconnecting');
  await expect(page.getByTestId('tv-connection')).toHaveText(/^Reconnecting… · last updated \d{2}:\d{2}:\d{2}$/);
  for (const [l, what] of [[nameEl(page), 'name'], [dateEl(page), 'date'], [clockEl(page), 'clock']] as const) await expect(l, `reconnecting: ${what} visible`).toBeVisible();
  await expect(nameEl(page)).toHaveText(NAME);

  await advanceTo(page, mock, Math.max(start!, pausedAt) + 2 * INTERVAL + 1 + 1000, 'stale (2 × interval after the good answer, D-57)');
  await expect(board(page)).toHaveAttribute('data-state', 'stale');
  await expect(anyRows(page), 'stale: rows removed').toHaveCount(0);
  await expect(nameEl(page), 'stale: name kept').toHaveText(NAME);
  await expect(nameEl(page)).toBeVisible();
  await expect(dateEl(page), 'stale: date shown').toHaveText(DATE_RE);
  await expect(clockEl(page), 'stale: clock shown').toHaveText(CLOCK_RE);

  mock.boardDefault = rows([row(2, 'tea')]);
  await step(page, mock, INTERVAL);
  await live(page);
  await expect(nameEl(page), 'back online: name unchanged').toHaveText(NAME);
  expect(mock.center.length, 'board recovery triggers no extra name read').toBe(reads);
  noOtherSupabaseCall(mock);
});

test.describe('no JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('UX-AC-23 fallback (no JS): Wellness Pass, Queue, --:--; tv-center-name and tv-date empty', async ({ page }) => {
    await page.goto(BOARD_PATH);
    await guardHeader(page);
    await expect(visibleFallback(page)).toHaveText(FALLBACK_BLOCK);
    await expect(page.getByText(COPY.eyebrow, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: COPY.heading, exact: true })).toBeVisible();
    await expect(clockEl(page)).toHaveText(COPY.clockPlaceholder);
    await expect(nameEl(page)).toHaveText('');
    await expect(dateEl(page)).toHaveText('');
  });
});

// ------------------------------------------------------------------------------------------------------------------
// UX-AC-24 text, not markup
// ------------------------------------------------------------------------------------------------------------------
test('UX-AC-24 a name with markup is shown as text: no <b> element in the header', async ({ page }) => {
  const markup = '<b>A&B</b> "Centre"';
  const mock = new TvMock({ boardDefault: rows([]) });
  mock.centerDefault = rows(markup);
  await open(page, mock);
  await guardHeader(page);
  await live(page);
  await expect(nameEl(page)).toHaveText(markup);
  expect(await nameEl(page).textContent(), 'textContent exactly the string').toBe(markup);
  await expect(header(page).locator('b'), 'no b element inside the header').toHaveCount(0);
  expect(await nameEl(page).evaluate((e) => e.children.length), 'tv-center-name has no child elements').toBe(0);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// UX-AC-19, UX-AC-25 (+ 06 UX-AC-20 re-run with a long name), UX-AC-26, UX-AC-28
// ------------------------------------------------------------------------------------------------------------------
const LONG = ('E2E Very Long Centre Name For The Queue Board Header Width Test ' + 'X'.repeat(80)).slice(0, 80);
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

test('UX-AC-19 / UX-AC-25 80-character name at 1920×1080 and 1280×720: cut with an ellipsis, date and clock whole, sizes, contrast; 06 UX-AC-20 still passes', async ({ page }) => {
  test.setTimeout(60_000);
  expect(LONG.length, 'test precondition: 80 characters').toBe(80);
  // 06 UX-AC-20 worst case: Tea 6 collect rows + 3 open, Shake 8 open rows. 11 U-4 (A9): collect rows are `ready` (no
  // served row on the TV) and come first, as tv_board returns them (ready first).
  const worst = [...range(1201, 6).map((t) => row(t, 'tea', 'ready')), ...range(1101, 3).map((t) => row(t, 'tea')), ...range(2101, 8).map((t) => row(t, 'shake', 'preparing'))];
  const mock = new TvMock({ boardDefault: rows(worst) });
  mock.centerDefault = rows(LONG);
  await mock.install(page);
  for (const [i, vp] of TV_SIZES.entries()) {
    const at = `${vp.width}×${vp.height}`;
    await page.setViewportSize(vp);
    await page.goto(BOARD_PATH);
    if (i === 0) await guardHeader(page);
    await live(page);
    await expect(nameEl(page), `${at}: full name in the DOM`).toHaveText(LONG);
    expect(await nameEl(page).textContent(), `${at}: textContent is all 80 characters`).toBe(LONG);
    const st = await nameEl(page).evaluate((e) => {
      const cs = getComputedStyle(e);
      return { ws: cs.whiteSpace, ov: cs.overflowX, to: cs.textOverflow, sw: e.scrollWidth, cw: e.clientWidth };
    });
    expect(st.ws, `${at}: white-space`).toBe('nowrap');
    expect(st.ov, `${at}: overflow`).toBe('hidden');
    expect(st.to, `${at}: text-overflow`).toBe('ellipsis');
    expect(st.sw, `${at}: the name is cut (scrollWidth > clientWidth)`).toBeGreaterThan(st.cw);

    const W = vp.width;
    const H = vp.height;
    const n = await box(nameEl(page), `${at} name`);
    const d = await box(dateEl(page), `${at} date`);
    expect(n.x + n.width, `${at}: name ends before the date`).toBeLessThanOrEqual(d.x + 1);
    for (const [l, what] of [[dateEl(page), 'tv-date'], [clockEl(page), 'tv-clock']] as const) {
      const b = await box(l, `${at} ${what}`);
      expect(b.x, `${at}: ${what} left`).toBeGreaterThanOrEqual(0.05 * W - 1);
      expect(b.x + b.width, `${at}: ${what} right`).toBeLessThanOrEqual(0.95 * W + 1);
      expect(b.y, `${at}: ${what} top`).toBeGreaterThanOrEqual(0.05 * H - 1);
      expect(b.y + b.height, `${at}: ${what} bottom`).toBeLessThanOrEqual(0.95 * H + 1);
      const sc = await l.evaluate((e) => ({ s: e.scrollWidth, c: e.clientWidth }));
      expect(sc.s, `${at}: ${what} not cut`).toBeLessThanOrEqual(sc.c);
    }
    const hb = await box(header(page), `${at} header`);
    expect(hb.height, `${at}: header height ≤ 7vh + 1 px`).toBeLessThanOrEqual(0.07 * H + 1);

    // UX-AC-25 sizes and contrast
    for (const [l, what] of [[nameEl(page), 'tv-center-name'], [dateEl(page), 'tv-date'], [clockEl(page), 'tv-clock']] as const) {
      const r = await l.evaluate((e) => parseFloat(getComputedStyle(e).fontSize) / window.innerHeight);
      expect(r, `${at}: ${what} font-size / innerHeight`).toBeGreaterThanOrEqual(0.044);
      const { color, background } = await colours(l);
      expect(color, `${at}: ${what} cream`).toBe(CREAM);
      expect(background, `${at}: ${what} on ink`).toBe(INK);
      expect(contrastRatio(color, background), `${at}: ${what} contrast`).toBeGreaterThanOrEqual(7);
    }

    // 06 UX-AC-20 with the long name shown: no scrollbars, 6 rows per column, everything inside the 5 % safe area
    const doc = await page.evaluate(() => {
      const e = document.documentElement;
      return { sw: e.scrollWidth, cw: e.clientWidth, sh: e.scrollHeight, ch: e.clientHeight };
    });
    expect(doc.sw, `${at}: no horizontal scroll`).toBeLessThanOrEqual(doc.cw);
    expect(doc.sh, `${at}: no vertical scroll`).toBeLessThanOrEqual(doc.ch);
    await expect(anyRows(page), `${at}: 6 rows per column`).toHaveCount(12);
    await expect(page.getByTestId('tv-overflow-tea')).toHaveText('+3 more waiting');
    await expect(page.getByTestId('tv-overflow-shake')).toHaveText('+2 more waiting');
    for (const el of [...(await anyRows(page).all()), ...(await anyOverflow(page).all()), page.getByTestId('tv-connection')]) {
      const name = await el.getAttribute('data-testid');
      const b = await box(el, `${at} ${name}`);
      expect(b.x, `${at}: ${name} left`).toBeGreaterThanOrEqual(0.05 * W - 1);
      expect(b.x + b.width, `${at}: ${name} right`).toBeLessThanOrEqual(0.95 * W + 1);
      expect(b.y, `${at}: ${name} top`).toBeGreaterThanOrEqual(0.05 * H - 1);
      expect(b.y + b.height, `${at}: ${name} bottom`).toBeLessThanOrEqual(0.95 * H + 1);
    }
  }
  noOtherSupabaseCall(mock);
});

test('UX-AC-26 with a name shown: no live region, nothing focusable, Tab stays on body', async ({ page }) => {
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea')]) });
  mock.centerDefault = rows(NAME);
  await open(page, mock);
  await guardHeader(page);
  await live(page);
  await expect(nameEl(page)).toHaveText(NAME);
  const b = board(page);
  for (const attr of ['aria-live', 'role']) expect(await b.getAttribute(attr), `tv-board has no ${attr}`).toBeNull();
  await expect(b.locator('[aria-live], [role="status"], [role="alert"], [role="log"]'), 'no live region inside tv-board').toHaveCount(0);
  await expect(b.locator('a, button, input, select, textarea, [tabindex], [contenteditable]'), 'nothing focusable inside tv-board').toHaveCount(0);
  for (const l of [nameEl(page), dateEl(page)]) {
    for (const attr of ['aria-live', 'role', 'aria-label', 'tabindex']) expect(await l.getAttribute(attr), `${await l.getAttribute('data-testid')} has no ${attr}`).toBeNull();
  }
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement === document.body), 'Tab × 3 leaves focus on body').toBe(true);
  noOtherSupabaseCall(mock);
});

test('UX-AC-28 narrow 390×844, 40-character name: name on its own line below Queue, one line; date and clock on the next line; no horizontal scroll', async ({ page }) => {
  const forty = LONG.slice(0, 40);
  const mock = new TvMock({ boardDefault: rows([row(1, 'tea'), row(2, 'shake')]) });
  mock.centerDefault = rows(forty);
  await open(page, mock, { viewport: { width: 390, height: 844 } });
  await guardHeader(page);
  await live(page);
  await expect(nameEl(page)).toHaveText(forty);
  const h1 = await box(page.getByRole('heading', { level: 1, name: COPY.heading, exact: true }), 'h1');
  const n = await box(nameEl(page), 'name');
  const d = await box(dateEl(page), 'date');
  const c = await box(clockEl(page), 'clock');
  expect(n.y, 'name below Queue').toBeGreaterThanOrEqual(h1.y + h1.height - 1);
  const st = await nameEl(page).evaluate((e) => {
    const cs = getComputedStyle(e);
    return { ws: cs.whiteSpace, to: cs.textOverflow, lh: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3 };
  });
  expect(st.ws, 'name: one line').toBe('nowrap');
  expect(st.to, 'name: ellipsis').toBe('ellipsis');
  expect(n.height, 'name: one line high').toBeLessThan(2 * st.lh);
  expect(d.y, 'date on the line below the name').toBeGreaterThanOrEqual(n.y + n.height - 1);
  expect(Math.abs(c.y + c.height - (d.y + d.height)), 'clock on the same line as the date').toBeLessThan(d.height);
  const sc = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(sc.sw, 'no horizontal scroll').toBeLessThanOrEqual(sc.cw);
  noOtherSupabaseCall(mock);
});

// ------------------------------------------------------------------------------------------------------------------
// Real server, read-only: AC-11 / UX-AC-18 raw GET, AC-6 non-smoke name read
// ------------------------------------------------------------------------------------------------------------------
test('AC-11 / UX-AC-18 server HTML of /tv/e2e-center: tv-clock --:--, tv-center-name and tv-date empty, no center name', async ({ request }) => {
  const res = await request.get(BOARD_PATH, { headers: { accept: 'text/html' } });
  const html = await res.text();
  expect(res.status(), 'HTTP 200').toBe(200);
  expect(html, '09 TV header not built').toMatch(/\bdata-testid="tv-center-name"/);
  expect(html, 'tv-center-name present and empty').toMatch(/<p\b[^>]*\bdata-testid="tv-center-name"[^>]*><\/p>/);
  expect(html, 'tv-date present and empty').toMatch(/<p\b[^>]*\bdata-testid="tv-date"[^>]*><\/p>/);
  expect(html, 'tv-clock --:--').toMatch(/<p\b[^>]*\bdata-testid="tv-clock"[^>]*>--:--<\/p>/);
  expect(html.includes(NAME), 'the fixture center name "E2E Center" is not in the server HTML or the RSC payload').toBe(false);
  expect(html, 'no tv_center reply data in the payload').not.toContain('p_center_slug');
});

test('AC-6 (non-smoke) anon rpc/tv_center for the fixture e2e-center → 200 "E2E Center"', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.post(`${url}/rest/v1/rpc/tv_center`, {
    headers: { apikey: key!, 'content-type': 'application/json' },
    data: { p_center_slug: 'e2e-center' },
  });
  const body = await res.text();
  expect(res.status(), `anon tv_center (got ${res.status()} ${body.slice(0, 200)})`).toBe(200);
  expect(body.trim(), 'exactly the JSON string of the fixture center name').toBe(JSON.stringify(NAME));
});
