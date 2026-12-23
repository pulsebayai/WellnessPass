// 08-A A10: console Queue monitor client states (spec-08a.md AC-A1 (no local ticking), AC-A3, AC-A4, AC-A5, AC-A6,
// AC-A20 (Queue nav half, P-A11); UX-AC-A2 (live half), A3, A4, A7–A13, A15; Test strategy §3 rows A1, A3–A6, A20,
// §3a). N: runs on PR CI and on the hosted nightly; read-only (no DB write anywhere in this file).
// Method (06 TV-board pattern): the page is server-rendered for the viewer's real active center; every later refresh
// (`GET /console/queue/live`, same origin) is answered by MonitorMock (test-utils/ops.ts) through page.route, echoing the
// center id the request names; page.clock is installed before goto and paused after the page opens, then stepped while
// a fetch probe waits for each read to finish. A few cases use the real route read-only (row checks, header switch).
// Viewers: fixture center admin …0003 (E2E Center only) and platform admin …0004 via auth.setup storageState (0
// pin-login). Mocked snapshots hold test-made token numbers only.
// First assertion of every test after the page opens: the guard "08 queue page not built" (h1 "Queue"); until A10's code
// /console/queue is a 404, so every test is red on that guard.
// Copy typed from ux-08a.md §1/§7 (test-utils/ops.ts QCOPY), never imported from the source.
// 11 E-13 (A9, 11-A part): count line, state and announcement copy per 11 ux §6 (test-utils/ops.ts); the 11 AC-33 case
// below adds a mocked `ready` row.
import { expect, test, type Page } from '@playwright/test';
import { storageFor } from './helpers';
import { fixtureCenterId, hasServiceKey } from './test-utils/admin-db';
import {
  LIVE_PATH,
  MonitorMock,
  QCOPY,
  QUEUE_PATH,
  REFRESH_FAILED_LINE,
  STALE_LINE,
  STALE_MS,
  STATE_TEXT,
  STATUS_LIVE,
  STATUS_STALE,
  addHiddenSwitch,
  addLiveProbe,
  announcer,
  contextOf,
  countLine,
  countLineOf,
  counterTable,
  emptyOf,
  expectRows,
  guardCounts,
  guardQueue,
  isoShift,
  liveError,
  liveProbe,
  main,
  mrow,
  nextLiveRead,
  openRowIds,
  pauseLive,
  readCounter,
  refreshButton,
  refreshLine,
  refreshStatus,
  rowIds,
  setActiveCenter,
  setHidden,
  staleLineAt,
  statusAt,
  settleLive,
  shakeContext,
  snapshot,
  stepLive,
  tabsNav,
  teaContext,
  LIVE_HOLD,
  type SnapshotSpec,
} from './test-utils/ops';

const NOW = () => new Date().toISOString();
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** UX-AC-A3 example board: tea 015 guest queued first, 012 member queued, 013 preparing; shake 010 queued. */
function exampleBoard(serverNow: string): SnapshotSpec {
  return {
    serverNow,
    tea: [
      mrow('tea', 15, 'queued', isoShift(serverNow, -6 * 60_000), 'guest'),
      mrow('tea', 12, 'queued', isoShift(serverNow, -4 * 60_000)),
      mrow('tea', 13, 'preparing', isoShift(serverNow, -3 * 60_000)),
    ],
    shake: [mrow('shake', 10, 'queued', isoShift(serverNow, -30_000))],
    context: { teaServed: 1, shakeLocked: 1 },
  };
}

type OpenOpts = { hidden?: boolean; viewport?: { width: number; height: number } };
/** Mock + clock + probe (+ hidden switch / viewport), goto, guard, pause the clock. */
async function openMocked(page: Page, mock: MonitorMock, o: OpenOpts = {}): Promise<void> {
  await mock.install(page);
  await page.clock.install();
  await addLiveProbe(page);
  if (o.hidden) await addHiddenSwitch(page);
  if (o.viewport) await page.setViewportSize(o.viewport);
  const res = await page.goto(QUEUE_PATH);
  await guardQueue(page);
  expect(res?.status(), `${QUEUE_PATH} status`).toBe(200);
  await pauseLive(page);
}

/** Runs the paused clock to absolute page time `target`. */
async function advanceTo(page: Page, mock: MonitorMock, target: number, what: string): Promise<void> {
  const now = await page.evaluate(() => Date.now());
  expect(now, `precondition: page clock not yet past ${what}`).toBeLessThanOrEqual(target);
  if (target > now) await stepLive(page, mock, target - now);
}

const lastAnswer = async (page: Page) => {
  const p = await liveProbe(page);
  return p.answers[p.answers.length - 1]!;
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

// =====================================================================================================================
// Center admin …0003 at E2E Center
// =====================================================================================================================
test.describe('08 queue monitor states (N): center admin', () => {
  test.use({ storageState: storageFor('ca') });

  test('AC-A20 / UX-AC-A1 / UX-AC-A2: nav "Queue" opens the monitor and is aria-current; tabs "Live queue" (current) and "Daily counts"', async ({ page }) => {
    await page.goto(QUEUE_PATH);
    await guardQueue(page);
    await page.goto('/console');
    const navQueue = page.getByRole('navigation', { name: 'Console' }).getByRole('link', { name: 'Queue', exact: true });
    await navQueue.click();
    await expect(page).toHaveURL(/\/console\/queue$/);
    await guardQueue(page);
    await expect(navQueue).toHaveAttribute('href', QUEUE_PATH);
    await expect(navQueue).toHaveAttribute('aria-current', 'page');
    const live = tabsNav(page).getByRole('link', { name: QCOPY.tabLive, exact: true });
    const counts = tabsNav(page).getByRole('link', { name: QCOPY.tabCounts, exact: true });
    await expect(live).toHaveAttribute('aria-current', 'page');
    await expect(live).toHaveAttribute('href', QUEUE_PATH);
    await expect(counts).not.toHaveAttribute('aria-current', 'page');
    await expect(counts).toHaveAttribute('href', '/console/queue/counts');
    await expect(main(page).getByText(QCOPY.intro('E2E Center'), { exact: true })).toBeVisible();
    await expect(refreshStatus(page)).toHaveText(STATUS_LIVE);
    await expect(refreshButton(page)).toHaveText(QCOPY.refreshNow);
  });

  test('AC-A1 / UX-AC-A3 / UX-AC-A4: rows in snapshot order, staff states, guest tag on guest rows only, count and context lines; refreshes name their center', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))] });
    await openMocked(page, mock);
    await nextLiveRead(page, mock, 'the first refresh (≤ 30 s after load)');

    const centerId = mock.seen[0]!.center;
    expect(centerId, 'the refresh names a center UUID').toMatch(new RegExp(`^${UUID.source}$`, 'i'));
    expect(new URL(mock.seen[0]!.url).pathname).toBe(LIVE_PATH);

    await expectRows(page, 'tea', ['queue-row-tea-015', 'queue-row-tea-012', 'queue-row-tea-013'], 'UX-AC-A3');
    await expectRows(page, 'shake', ['queue-row-shake-010'], 'UX-AC-A3');
    const tea = await readCounter(page, 'tea');
    expect(tea.map((r) => r.state)).toEqual([expect.stringMatching(STATE_TEXT.queued), expect.stringMatching(STATE_TEXT.queued), expect.stringMatching(STATE_TEXT.preparing)]);
    expect(tea.map((r) => r.guest), '"◇ Guest" on 015 only').toEqual([true, false, false]);
    expect(tea.map((r) => r.waiting)).toEqual(['6 min', '4 min', '3 min']);
    const shake = await readCounter(page, 'shake');
    expect(shake.map((r) => [r.state, r.waiting, r.guest])).toEqual([[expect.stringMatching(STATE_TEXT.queued), 'Under 1 min', false]]);
    await expect(page.getByTestId('queue-row-tea-015')).toContainText(/◇\s*Guest/);
    await expect(countLineOf(page, 'tea')).toHaveText('3 open · 2 new · 1 preparing · 0 ready');
    await expect(countLineOf(page, 'shake')).toHaveText(countLine(1, 0));
    await expect(contextOf(page, 'tea')).toHaveText(teaContext(1));
    await expect(contextOf(page, 'shake')).toHaveText(shakeContext(1));
    for (const s of mock.seen) expect(s.center, 'every refresh names the same rendered center (D-30)').toBe(centerId);
  });

  // 11 AC-33 [A compat] (spec "11-A compatibility strings" row "console monitor", ux §6): the refresh body may hold
  // `ready` rows (route and client in one deploy); they are listed and counted as open with "● Ready" (glyph
  // aria-hidden), the count line and the manual announcement count them, and no owner name is shown (tokens only).
  test('11 AC-33: a ready row (tea and shake) is listed as "● Ready", counted as open in the count line and the announcement', async ({ page }) => {
    const s = NOW();
    const board: SnapshotSpec = {
      serverNow: s,
      tea: [mrow('tea', 31, 'queued', isoShift(s, -5 * 60_000)), mrow('tea', 32, 'preparing', isoShift(s, -4 * 60_000)), mrow('tea', 33, 'ready', isoShift(s, -3 * 60_000), 'guest')],
      shake: [mrow('shake', 34, 'ready', isoShift(s, -2 * 60_000))],
      context: { teaServed: 0, shakeLocked: 0 },
    };
    const mock = new MonitorMock({ replies: [snapshot(board), snapshot(board)] });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    await expectRows(page, 'tea', ['queue-row-tea-031', 'queue-row-tea-032', 'queue-row-tea-033'], '11 AC-33 tea');
    await expectRows(page, 'shake', ['queue-row-shake-034'], '11 AC-33 shake');
    const tea = await readCounter(page, 'tea');
    expect(tea.map((r) => r.state)).toEqual([expect.stringMatching(STATE_TEXT.queued), expect.stringMatching(STATE_TEXT.preparing), expect.stringMatching(STATE_TEXT.ready)]);
    expect(tea.map((r) => r.waiting)).toEqual(['5 min', '4 min', '3 min']);
    expect(tea.map((r) => r.guest)).toEqual([false, false, true]);
    const shake = await readCounter(page, 'shake');
    expect(shake.map((r) => r.state)).toEqual([expect.stringMatching(STATE_TEXT.ready)]);
    await expect(countLineOf(page, 'tea')).toHaveText('3 open · 1 new · 1 preparing · 1 ready');
    await expect(countLineOf(page, 'tea')).toHaveText(countLine(1, 1, 1));
    await expect(countLineOf(page, 'shake')).toHaveText('1 open · 0 new · 0 preparing · 1 ready');
    const hidden = await main(page).evaluate((root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const out: boolean[] = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if ((n.textContent ?? '').includes('●')) out.push(!!n.parentElement?.closest('[aria-hidden="true"]'));
      }
      return out;
    });
    expect(hidden.length, '● present').toBeGreaterThan(0);
    expect(hidden.every(Boolean), '● is aria-hidden').toBe(true);
    await refreshButton(page).click();
    await settleLive(page, mock);
    await expect(announcer(page)).toHaveText('Updated. Tea counter 3 open, shake counter 1 open.');
    await expect(announcer(page)).toHaveText(QCOPY.announce.manual(3, 1));
    expect(await main(page).textContent(), 'no "waiting"/"in queue" count wording left').not.toMatch(/\d+ waiting ·|in queue/);
  });

  test('AC-A1 (FR-4): waiting times do not tick locally; they change only when a new snapshot lands', async ({ page }) => {
    const s1 = NOW();
    const queuedAt = isoShift(s1, -4 * 60_000);
    const row = mrow('tea', 21, 'queued', queuedAt);
    const mock = new MonitorMock({ replies: [snapshot({ serverNow: s1, tea: [row] }), snapshot({ serverNow: isoShift(s1, 60_000), tea: [row] })] });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    const waiting = page.getByTestId('queue-row-tea-021').locator('td').nth(1);
    await expect(waiting).toHaveText('4 min');
    const t0 = await lastAnswer(page);
    await advanceTo(page, mock, t0 + 25_000, '+25 s');
    await expect(waiting, 'no local ticking at +25 s').toHaveText('4 min');
    await advanceTo(page, mock, t0 + 29_000, '+29 s');
    await expect(waiting, 'no local ticking at +29 s').toHaveText('4 min');
    expect(mock.seen.length, 'no new read before 30 s').toBe(1);
    await nextLiveRead(page, mock);
    await expect(waiting, 'the new snapshot (serverNow + 60 s) changes it').toHaveText('5 min');
  });

  test('AC-A3: next read exactly 30 s after the last answer; one read in flight ("Refresh now" twice during a held read → 1 request); busy "Refreshing…"; manual read announces', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))] });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    const t0 = await lastAnswer(page);
    mock.push(snapshot(exampleBoard(NOW())));
    await advanceTo(page, mock, t0 + 29_999, '30 s − 1 ms');
    expect(mock.seen.length, 'no read at +29,999 ms').toBe(1);
    await advanceTo(page, mock, t0 + 30_000, '30 s');
    expect(mock.seen.length, 'one read at +30,000 ms').toBe(2);

    // Manual read held: busy label, disabled, second press sends nothing.
    mock.push(LIVE_HOLD);
    await refreshButton(page).click();
    await expect.poll(() => mock.seen.length).toBe(3);
    await expect(refreshButton(page)).toHaveText(QCOPY.refreshing);
    await expect(refreshButton(page)).toBeDisabled();
    await refreshButton(page).click({ force: true, timeout: 2000 }).catch(() => undefined);
    expect(mock.seen.length, 'one read in flight').toBe(3);
    const board = exampleBoard(NOW());
    await mock.release(snapshot({ ...board, tea: board.tea!.slice(0, 2) }));
    await settleLive(page, mock);
    await expect(refreshButton(page)).toHaveText(QCOPY.refreshNow);
    await expect(refreshButton(page)).toBeEnabled();
    await expect(announcer(page)).toHaveText(QCOPY.announce.manual(2, 1));
    expect(mock.seen.length).toBe(3);
  });

  // ux-08a.md §12 1 (designer, 16 Dec): a press during an automatic read adopts it as a manual one: no second request,
  // "Refreshing…" with aria-disabled="true" (never native `disabled`, so focus stays), the §1f announcement when it lands;
  // further presses while busy are ignored. (A press during a manual read: native `disabled`, covered above.)
  async function heldAutomaticRead(page: Page, mock: MonitorMock): Promise<void> {
    await nextLiveRead(page, mock);
    const t0 = await lastAnswer(page);
    mock.push(LIVE_HOLD);
    await advanceTo(page, mock, t0 + 30_000, 'the automatic read');
    expect(mock.seen.length, 'the automatic read is in flight (held)').toBe(2);
    expect(mock.heldCount).toBe(1);
    await expect(refreshButton(page), 'automatic read: label unchanged').toHaveText(QCOPY.refreshNow);
    expect(await refreshButton(page).evaluate((b) => (b as HTMLButtonElement).disabled), 'automatic read: never native disabled').toBe(false);
    await expect(refreshButton(page), 'automatic read: not aria-disabled').not.toHaveAttribute('aria-disabled', 'true');
  }
  async function expectAdoptedBusy(page: Page): Promise<void> {
    await expect(refreshButton(page)).toHaveText(QCOPY.refreshing);
    await expect(refreshButton(page)).toHaveAttribute('aria-disabled', 'true');
    expect(await refreshButton(page).evaluate((b) => (b as HTMLButtonElement).disabled), 'adopted read: aria-disabled, never native disabled').toBe(false);
    await expect(refreshButton(page), 'focus stays on the button').toBeFocused();
  }

  test('UX §12 1: "Refresh now" pressed during a held automatic read adopts it: exactly 1 request, "Refreshing…" + aria-disabled, focus kept, the manual announcement on landing', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))] });
    await openMocked(page, mock);
    await heldAutomaticRead(page, mock);
    await refreshButton(page).focus();
    await page.keyboard.press('Enter');
    await expectAdoptedBusy(page);
    expect(mock.seen.length, 'no second request').toBe(2);
    const board = exampleBoard(NOW());
    await mock.release(snapshot({ ...board, tea: board.tea!.slice(0, 2) }));
    await settleLive(page, mock);
    await expect(announcer(page)).toHaveText(QCOPY.announce.manual(2, 1));
    await expect(refreshButton(page)).toHaveText(QCOPY.refreshNow);
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled', 'true');
    await expect(refreshButton(page), 'focus still on the button after landing').toBeFocused();
    expect(mock.seen.length, 'still exactly 1 request for the adopted read').toBe(2);
  });

  test('UX §12 1: further presses while the adopted read is busy are ignored (no request, still "Refreshing…")', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))] });
    await openMocked(page, mock);
    await heldAutomaticRead(page, mock);
    await refreshButton(page).click();
    await expectAdoptedBusy(page);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await refreshButton(page).click({ force: true });
    await settleLive(page, mock);
    expect(mock.seen.length, 'presses while busy send nothing').toBe(2);
    await expectAdoptedBusy(page);
    await mock.release(snapshot(exampleBoard(NOW())));
    await settleLive(page, mock);
    await expect(announcer(page)).toHaveText(QCOPY.announce.manual(3, 1));
    expect(mock.seen.length).toBe(2);
  });

  test('UX §12 1: a failed adopted read announces the §1f failure copy and shows the failure line; focus kept', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))], fallback: snapshot(exampleBoard(NOW())) });
    await openMocked(page, mock);
    await heldAutomaticRead(page, mock);
    await refreshButton(page).focus();
    await page.keyboard.press('Enter');
    await expectAdoptedBusy(page);
    await mock.release(liveError(503));
    await settleLive(page, mock);
    await expect(announcer(page)).toHaveText(QCOPY.announce.failed);
    await expect(refreshLine(page)).toHaveText(REFRESH_FAILED_LINE);
    await expect(refreshButton(page)).toHaveText(QCOPY.refreshNow);
    await expect(refreshButton(page)).toBeFocused();
    expect(mock.seen.length).toBe(2);
  });

  test('UX-AC-A8: hidden tab → no refresh request; visible again → exactly one read at once, then the 30 s cadence', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))], fallback: snapshot(exampleBoard(NOW())) });
    await openMocked(page, mock, { hidden: true });
    await nextLiveRead(page, mock);
    const n = mock.seen.length;
    await setHidden(page, true);
    await stepLive(page, mock, 90_000);
    expect(mock.seen.length, 'no request while hidden (90 s)').toBe(n);
    await setHidden(page, false);
    await expect.poll(() => mock.seen.length, { message: 'one read at once on return' }).toBe(n + 1);
    await settleLive(page, mock);
    const t = await lastAnswer(page);
    await advanceTo(page, mock, t + 29_000, '+29 s after the return read');
    expect(mock.seen.length, 'exactly one read on return').toBe(n + 1);
    await advanceTo(page, mock, t + 30_000, '+30 s');
    expect(mock.seen.length, 'cadence resumes').toBe(n + 2);
  });

  test('AC-A4 / UX-AC-A7: a failed refresh keeps the rows and shows the failure line; stale at exactly 60,000 ms (not 59,999); a good read clears both and announces recovery', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))], fallback: liveError(503) });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    const lastOk = await lastAnswer(page);
    await expect(refreshLine(page)).toHaveCount(0);
    await expect(refreshStatus(page), 'designer ruling 1: the client clock at the last good read, center timezone').toHaveText(statusAt('live', lastOk));

    await advanceTo(page, mock, lastOk + 30_000, 'the failing read');
    await expect(refreshLine(page)).toHaveText(REFRESH_FAILED_LINE);
    await expectRows(page, 'tea', ['queue-row-tea-015', 'queue-row-tea-012', 'queue-row-tea-013'], 'last good rows stay');
    await expect(announcer(page)).toHaveText(QCOPY.announce.failed);
    await expect(refreshStatus(page), 'a failed read keeps the last good time').toHaveText(statusAt('live', lastOk));

    await advanceTo(page, mock, lastOk + STALE_MS - 1, '59,999 ms');
    await expect(refreshLine(page), 'not stale at 59,999 ms').not.toHaveText(STALE_LINE);
    await expect(refreshStatus(page)).toHaveText(statusAt('live', lastOk));
    await page.clock.runFor(1);
    await settleLive(page, mock);
    await expect(refreshLine(page), 'stale at 60,000 ms').toHaveText(STALE_LINE);
    await expect(refreshLine(page), 'stale banner = h:mm am/pm of the last good read').toHaveText(staleLineAt(lastOk));
    await expect(refreshStatus(page)).toHaveText(STATUS_STALE);
    await expect(refreshStatus(page)).toHaveText(statusAt('stale', lastOk));
    await expect(announcer(page)).toHaveText(QCOPY.announce.stale);
    await expectRows(page, 'tea', ['queue-row-tea-015', 'queue-row-tea-012', 'queue-row-tea-013'], 'rows still visible while stale');

    mock.push(snapshot(exampleBoard(NOW())));
    await refreshButton(page).click();
    await settleLive(page, mock);
    await expect(refreshLine(page), 'both lines gone after a good read').toHaveCount(0);
    await expect(refreshStatus(page)).toHaveText(statusAt('live', await lastAnswer(page)));
    await expect(announcer(page), 'recovered wins over manual_ok').toHaveText(QCOPY.announce.recovered);
  });

  // R2 I-2 (spec §9 36, D-57): back to a cached monitor must not present the old snapshot as current. initialAt =
  // min(client now, serverNow): after 120 s of page time on Daily counts, the server's serverNow (cached RSC or a refetch,
  // both ≤ real time) is ≥ 120 s behind the page clock, so the monitor mounts stale and reads at once.
  // Clock: the page clock runs (resumed) for the two client navigations, because Next's router is not exercised under a
  // paused page.clock anywhere else in this suite; it is paused again before the held read is released, so the "Updated"
  // time equals the probe's answer time (as in the other cases). With a running clock the back navigation itself takes
  // page time, so "at once" is bounded by 10 s, well under the 30 s cadence the old initialAt (= mount time) gives.
  test("D-57 / I-2: back to a cached monitor is shown stale and reads at once, never 'Updated <now>'", async ({ page }) => {
    const mock = new MonitorMock({ fallback: snapshot(exampleBoard(NOW())) });
    await openMocked(page, mock);
    await page.evaluate(() => {
      (window as unknown as { __wpI2?: number }).__wpI2 = 1;
    });
    await page.clock.resume();
    await tabsNav(page).getByRole('link', { name: QCOPY.tabCounts, exact: true }).click();
    await expect(page).toHaveURL(/\/console\/queue\/counts$/);
    await guardCounts(page);
    await page.clock.fastForward(120_000);
    const n = mock.seen.length;
    mock.queue.length = 0;
    mock.push(LIVE_HOLD);
    const tBack = await page.evaluate(() => Date.now());
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${QUEUE_PATH}$`));
    await guardQueue(page);
    expect(await page.evaluate(() => (window as unknown as { __wpI2?: number }).__wpI2), 'precondition: same document (client back navigation, no full load)').toBe(1);

    await expect.poll(() => mock.seen.length, { message: 'one refresh read at once after back', timeout: 10_000 }).toBe(n + 1);
    const p = await liveProbe(page);
    const started = p.starts[p.starts.length - 1]!;
    expect(started - tBack, 'the read starts at mount, not at the 30 s cadence').toBeLessThan(10_000);
    expect(mock.heldCount, 'the read is held').toBe(1);
    await pauseLive(page);
    await expect(refreshLine(page), 'the stale line, not a current snapshot').toHaveText(STALE_LINE);
    await expect(refreshStatus(page), 'the stale status form ("Last updated …")').toHaveText(STATUS_STALE);
    await expect(refreshStatus(page), "never 'Updated <now> · refreshes every 30 seconds'").not.toHaveText(STATUS_LIVE);
    await expect(announcer(page), 'stale announced at mount').toHaveText(QCOPY.announce.stale);
    expect(mock.seen.length, 'exactly one read in flight').toBe(n + 1);

    await mock.release(snapshot(exampleBoard(NOW())));
    await settleLive(page, mock);
    await expect(refreshLine(page), 'both lines gone after the read lands').toHaveCount(0);
    await expect(refreshStatus(page)).toHaveText(statusAt('live', await lastAnswer(page)));
    await expect(announcer(page)).toHaveText(QCOPY.announce.recovered);
    expect(mock.seen.length).toBe(n + 1);
  });

  test('UX-AC-A9: offline → "Refresh now" disabled with "Connect to the internet to refresh." under it, no request for 90 s, stale still appears; online → exactly one read at once', async ({ page, context }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))], fallback: snapshot(exampleBoard(NOW())) });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    const n = mock.seen.length;
    await context.setOffline(true);
    try {
      await expect(refreshButton(page)).toBeDisabled();
      const help = main(page).getByText(QCOPY.offlineHelp, { exact: true });
      await expect(help).toBeVisible();
      const [b, h] = [await refreshButton(page).boundingBox(), await help.boundingBox()];
      expect(h!.y, 'the reason sits under the button').toBeGreaterThanOrEqual(b!.y + b!.height - 1);
      await stepLive(page, mock, 90_000);
      expect(mock.seen.length, 'auto-refresh paused offline').toBe(n);
      await expect(refreshLine(page), 'stale once 60 s passed').toHaveText(STALE_LINE);
    } finally {
      await context.setOffline(false);
    }
    await expect.poll(() => mock.seen.length, { message: 'one read at once on reconnect' }).toBe(n + 1);
    await settleLive(page, mock);
    expect(mock.seen.length).toBe(n + 1);
    await expect(refreshButton(page)).toBeEnabled();
  });

  test('UX-AC-A11: empty lists → both dashed cards and "0 open"; no context lines', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot({ serverNow: NOW() })] });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    await expect(emptyOf(page, 'tea')).toHaveText(QCOPY.empty.tea);
    await expect(emptyOf(page, 'shake')).toHaveText(QCOPY.empty.shake);
    await expect(countLineOf(page, 'tea')).toHaveText('0 open');
    await expect(countLineOf(page, 'shake')).toHaveText('0 open');
    await expect(counterTable(page, 'tea')).toHaveCount(0);
    await expect(counterTable(page, 'shake')).toHaveCount(0);
    await expect(contextOf(page, 'tea')).toHaveCount(0);
    await expect(contextOf(page, 'shake')).toHaveCount(0);
  });

  test('AC-A5 / UX-AC-A10 (mocked 409): "The center changed in another tab. Reload to see the queue for E2E Center B." + "Reload"; rows hidden; no further request', async ({ page }) => {
    const mock = new MonitorMock({
      replies: [snapshot(exampleBoard(NOW())), { type: 'json', status: 409, body: { ok: false, code: 'center_changed', activeCenterName: 'E2E Center B' } }],
      fallback: snapshot(exampleBoard(NOW())),
    });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    await nextLiveRead(page, mock, 'the 409 read');
    const card = main(page).getByRole('alert').filter({ hasText: QCOPY.centerChanged('E2E Center B') });
    await expect(card).toBeVisible();
    await expect(card.getByRole('link', { name: QCOPY.reload, exact: true })).toBeVisible();
    await expect(page.locator('[data-testid^="queue-row-"]'), 'last data hidden').toHaveCount(0);
    const n = mock.seen.length;
    await stepLive(page, mock, 90_000);
    expect(mock.seen.length, 'polling stopped').toBe(n);
  });

  test('designer ruling 3 / architect 26: a 409 center_changed without activeCenterName is an ordinary failed refresh (failure line, rows kept, polling continues)', async ({ page }) => {
    const mock = new MonitorMock({
      replies: [snapshot(exampleBoard(NOW())), { type: 'json', status: 409, body: { ok: false, code: 'center_changed' } }],
      fallback: snapshot(exampleBoard(NOW())),
    });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    await nextLiveRead(page, mock, 'the nameless 409 read');
    await expect(refreshLine(page)).toHaveText(REFRESH_FAILED_LINE);
    await expect(main(page).getByText(/The center changed in another tab/), 'no center-changed card').toHaveCount(0);
    await expectRows(page, 'tea', ['queue-row-tea-015', 'queue-row-tea-012', 'queue-row-tea-013'], 'last good rows stay');
    await nextLiveRead(page, mock, 'polling continues after the failed read');
    await expect(refreshLine(page), 'a good read clears the failure line').toHaveCount(0);
  });

  test('AC-A6 / UX-AC-A10 (mocked 403): "This center\'s queue is no longer available to you. Reload the page." + "Reload"; rows hidden; no further request', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW())), liveError(403, 'center_unavailable')], fallback: snapshot(exampleBoard(NOW())) });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    await nextLiveRead(page, mock, 'the 403 read');
    const card = main(page).getByRole('alert').filter({ hasText: QCOPY.unavailable });
    await expect(card).toBeVisible();
    await expect(card.getByRole('link', { name: QCOPY.reload, exact: true })).toBeVisible();
    await expect(page.locator('[data-testid^="queue-row-"]')).toHaveCount(0);
    const n = mock.seen.length;
    await stepLive(page, mock, 90_000);
    expect(mock.seen.length, 'polling stopped').toBe(n);
  });

  for (const [what, reply] of [
    ['401 unauthorized', liveError(401, 'unauthorized')],
    ['an opaque redirect (proxy sign-out handling)', { type: 'redirect', location: '/login' } as const],
  ] as const) {
    test(`AC-A6: ${what} → the page goes to /console/access-changed`, async ({ page }) => {
      const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW())), reply] });
      await openMocked(page, mock);
      await nextLiveRead(page, mock);
      const nav = page.waitForRequest((r) => new URL(r.url()).pathname === '/console/access-changed', { timeout: 20_000 });
      mock.fallback = liveError(503);
      await refreshButton(page).click();
      await nav;
    });
  }

  test('AC-A6 (real route, read-only): own center → 200 with exactly the API §1a keys; E2E Center B → 403; bad id → 400; no-store, no CORS', async ({ page }) => {
    test.skip(!hasServiceKey(), 'needs a service key to look up the fixture center ids (local and dev)');
    const a = await fixtureCenterId('e2e-center');
    const b = await fixtureCenterId('e2e-center-b');
    await page.goto(QUEUE_PATH);
    await guardQueue(page);
    const own = await page.request.get(`${LIVE_PATH}?center=${a}`);
    expect(own.status()).toBe(200);
    const body = (await own.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['centerId', 'centerName', 'context', 'ok', 'open', 'serverNow', 'serviceDay', 'shake', 'tea', 'timezone']);
    expect(body).toMatchObject({ ok: true, centerId: a, centerName: 'E2E Center' });
    const other = await page.request.get(`${LIVE_PATH}?center=${b}`);
    expect(other.status()).toBe(403);
    expect(await other.json()).toEqual({ ok: false, code: 'center_unavailable' });
    const bad = await page.request.get(`${LIVE_PATH}?center=e2e-center`);
    expect(bad.status()).toBe(400);
    expect(await bad.json()).toEqual({ ok: false, code: 'invalid_request' });
    for (const r of [own, other, bad]) {
      expect(r.headers()['cache-control']).toBe('no-store');
      expect(Object.keys(r.headers()).filter((k) => k.startsWith('access-control-'))).toEqual([]);
    }
  });

  test('UX-AC-A12 ♿: captions, scope="col" headers, row headers read "token 0 1 5, Guest", glyphs aria-hidden, status text not live; 3 row-changing refreshes announce nothing and keep focus', async ({ page }) => {
    const s = NOW();
    const boards: SnapshotSpec[] = [
      exampleBoard(s),
      { serverNow: s, tea: [mrow('tea', 12, 'queued', isoShift(s, -60_000))] },
      { serverNow: s, tea: [mrow('tea', 12, 'preparing', isoShift(s, -60_000)), mrow('tea', 16, 'queued', isoShift(s, -1000), 'guest')] },
      { serverNow: s, shake: [mrow('shake', 12, 'queued', isoShift(s, -1000))] },
    ];
    const mock = new MonitorMock({ replies: boards.map((b) => snapshot(b)) });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);

    await expect(counterTable(page, 'tea')).toBeVisible();
    await expect(counterTable(page, 'shake')).toBeVisible();
    await readCounter(page, 'tea'); // asserts the scope="col" headers Token · State · Waiting
    await expect(page.getByTestId('queue-row-tea-015').getByRole('rowheader')).toHaveAccessibleName(/^token 0 1 5[,\s]*Guest$/);
    await expect(page.getByTestId('queue-row-tea-012').getByRole('rowheader')).toHaveAccessibleName('token 0 1 2');
    for (const glyph of ['○', '◐', '◇']) {
      const hidden = await main(page).evaluate((root, g) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const out: boolean[] = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if ((n.textContent ?? '').includes(g)) out.push(!!n.parentElement?.closest('[aria-hidden="true"]'));
        }
        return out;
      }, glyph);
      expect(hidden.length, `${glyph} present`).toBeGreaterThan(0);
      expect(hidden.every(Boolean), `${glyph} is aria-hidden`).toBe(true);
    }
    const live = await refreshStatus(page).evaluate((el) => {
      for (let n: Element | null = el; n; n = n.parentElement) {
        if (n.getAttribute('aria-live') || ['status', 'alert', 'log'].includes(n.getAttribute('role') ?? '')) return true;
      }
      return false;
    });
    expect(live, 'the status text is not in a live region').toBe(false);
    await expect(announcer(page)).toHaveAttribute('role', 'status');

    await refreshButton(page).focus();
    const before = await announcer(page).textContent();
    for (let i = 1; i <= 3; i++) {
      await nextLiveRead(page, mock, `automatic refresh ${i}`);
      expect(await announcer(page).textContent(), `refresh ${i}: announcer unchanged`).toBe(before);
      await expect(refreshButton(page), `refresh ${i}: focus unchanged`).toBeFocused();
    }
    expect(await rowIds(page, 'shake'), 'the rows did change').toEqual(['queue-row-shake-012']);
  });

  test('UX-AC-A13 ♿: TAB "Live queue" → "Daily counts" → "Refresh now" → no stop inside the tables; ≥ 48 px targets; Enter keeps focus on "Refresh now"', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW())), snapshot(exampleBoard(NOW()))] });
    await openMocked(page, mock);
    await nextLiveRead(page, mock);
    const live = tabsNav(page).getByRole('link', { name: QCOPY.tabLive, exact: true });
    const counts = tabsNav(page).getByRole('link', { name: QCOPY.tabCounts, exact: true });
    await live.focus();
    await page.keyboard.press('Tab');
    await expect(counts).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(refreshButton(page)).toBeFocused();
    await page.keyboard.press('Tab');
    const inTable = await page.evaluate(() => !!document.activeElement?.closest('table'));
    expect(inTable, 'no focus stop inside the tables').toBe(false);
    for (const [name, loc] of [['Live queue', live], ['Daily counts', counts], ['Refresh now', refreshButton(page)]] as const) {
      expect((await loc.boundingBox())!.height, `${name} ≥ 48 px high`).toBeGreaterThanOrEqual(48);
    }
    await refreshButton(page).focus();
    await page.keyboard.press('Enter');
    await settleLive(page, mock);
    expect(mock.seen.length, 'Enter sent one read').toBe(2);
    await expect(refreshButton(page)).toBeFocused();
  });

  for (const vp of [
    { width: 1280, height: 900, side: true },
    { width: 1024, height: 900, side: true },
    { width: 768, height: 900, side: false },
    { width: 360, height: 800, side: false },
  ]) {
    test(`UX-AC-A15: ${vp.width} px → counters ${vp.side ? 'side by side' : 'stacked'}${vp.width === 360 ? ', no horizontal page scroll' : ''}`, async ({ page }) => {
      const mock = new MonitorMock({ replies: [snapshot(exampleBoard(NOW()))] });
      await openMocked(page, mock, { viewport: { width: vp.width, height: vp.height } });
      await nextLiveRead(page, mock);
      const tea = (await main(page).getByRole('heading', { level: 2, name: QCOPY.counter.tea, exact: true }).boundingBox())!;
      const shake = (await main(page).getByRole('heading', { level: 2, name: QCOPY.counter.shake, exact: true }).boundingBox())!;
      if (vp.side) {
        expect(Math.abs(tea.y - shake.y), 'same row').toBeLessThan(4);
        expect(shake.x, 'Shake right of Tea').toBeGreaterThan(tea.x + tea.width);
      } else {
        expect(shake.y, 'Shake below Tea').toBeGreaterThan(tea.y + tea.height);
      }
      if (vp.width === 360) {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, 'no horizontal page scroll at 360 px').toBeLessThanOrEqual(0);
      }
    });
  }
});

// =====================================================================================================================
// Platform admin …0004: header center switch (real route, read-only)
// =====================================================================================================================
test.describe('08 queue monitor states (N): platform admin', () => {
  test.use({ storageState: storageFor('pa') });

  test('AC-A5 / UX-AC-A10 / UX-AC-A6: another tab switches to E2E Center B → the next refresh shows the center-changed card; reloading shows B', async ({ page, context }) => {
    test.skip(!hasServiceKey(), 'needs a service key to look up the fixture center ids (local and dev)');
    test.setTimeout(90_000);
    const a = await fixtureCenterId('e2e-center');
    const b = await fixtureCenterId('e2e-center-b');
    await setActiveCenter(context, a);
    await page.goto(QUEUE_PATH);
    await guardQueue(page);
    await expect(main(page).getByText(QCOPY.intro('E2E Center'), { exact: true })).toBeVisible();

    await setActiveCenter(context, b); // what the header picker in another tab writes
    const card = main(page).getByRole('alert').filter({ hasText: QCOPY.centerChanged('E2E Center B') });
    await expect(async () => {
      if (await refreshButton(page).isVisible()) await refreshButton(page).click({ timeout: 1000 }).catch(() => undefined);
      await expect(card).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await expect(card.getByRole('link', { name: QCOPY.reload, exact: true })).toBeVisible();
    await expect(page.locator('[data-testid^="queue-row-"]'), 'rows hidden').toHaveCount(0);

    await page.reload();
    await guardQueue(page);
    await expect(main(page).getByText(QCOPY.intro('E2E Center B'), { exact: true }), 'the intro names B').toBeVisible();
    const want = await openRowIds(b);
    expect((await rowIds(page, 'tea')).sort()).toEqual([...want.tea].sort());
    expect((await rowIds(page, 'shake')).sort()).toEqual([...want.shake].sort());
  });
});
