// 08-A A11: console Daily counts `/console/queue/counts` (spec-08a.md AC-A3 (counts "Refresh", FR-5), AC-A7..A13,
// AC-A20 (tab half), intent metrics 2 and 3; UX §2b/§2c, UX-AC-A2, A16..A20, A22, A32, A33; Test strategy §3 rows A3,
// A7..A13, A20, §3a A19, §4, §5, §6).
// N (read-only, PR CI + hosted nightly): fixture center admin …0003 on E2E Center (storageState, 0 pin-login).
// L (ephemeral local stack only; each calls `test.skip(!isLocalStack(), …)` first, so the hosted nightly skips them):
// fixture day D at a throwaway center with every outcome (timezone trick, two snapshots, day-close job through psql),
// the 1,200-guest day, the empty day, and isolation. Every number on the page is compared with the spec §4 SQL
// (test-utils/ops.ts countsTruth: read-only selects as postgres, the API §2.4 waits SQL), never with a re-computation;
// the SQL is additionally checked against the outcomes the fixture created, so a fixture slip cannot pass silently.
// First assertion of every test after the page opens: the guard "08 counts page not built" (h1 "Daily counts"); until
// A11's code `/console/queue/counts` is a 404, so every test is red on that guard.
// Data (docs/test-data.md, spec §5): throwaway centers `e2e-tmp-<runId>-<n>` (deactivated in afterAll and by
// global-teardown); pool members (+91 90000 6xxxx–9xxxx, never deleted, D-38) with their own grants; pool staff per
// center; adjustments by the fixture PA …0004 with reason `E2E ops <runId>`; CA …0003 gets a temporary center_admin role
// at D, revoked in `finally`. Every visit ends in its test. No fixture wallet is written; nothing is printed.
// Copy typed from ux-08a.md §2/§7 (test-utils/ops.ts CCOPY).
// 11 B6 (spec AC-33 [B], E-13, O-7 (a); ux §6, UX-AC-18): new L case at a throwaway centre with a real Ready tea (one
// collected, one left open): the monitor shows "● Ready" and "1 open · 0 new · 0 preparing · 1 ready"; Daily counts
// shows "Made and collected" with the SQL medians (test-utils/ops.ts madeCollectedTruth), "—" for the shake, and the note.
import { expect, test, type Page, type Request } from '@playwright/test';
import { PHONES, storageFor } from './helpers';
import {
  adjustPoolCredits,
  assignRole,
  deactivateThrowawayCenters,
  fixtureCenterId,
  fixtureUserId,
  hasServiceKey,
  revokeRole,
  createGuestVisit,
  endGuestVisit,
} from './test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember, type CheckInMember } from './test-utils/checkin';
import { isLocalStack } from './test-utils/local-sql';
import {
  CCOPY,
  COUNTS_PATH,
  LIVE_PATH,
  QCOPY,
  QUEUE_PATH,
  advance,
  cancelActiveVisitsSql,
  checkInOverStaleVisit,
  completeTea,
  countLine,
  countLineOf,
  countsTruth,
  fmtWait,
  madeCollectedTruth,
  readCounter,
  readMadeLines,
  STATE_TEXT,
  createGuestVisitsSql,
  emptyOf,
  endVisits,
  expectedCounts,
  fullDate,
  guardCounts,
  guardQueue,
  h1,
  headingDate,
  introTimezone,
  main,
  opsReason,
  pickerHref,
  pickerLabel,
  pickerName,
  pickerNav,
  readCountsPage,
  readCountsTable,
  runCloseStaleVisits,
  serviceDayIn,
  setActiveCenter,
  setCenterTimezone,
  tabsNav,
  windowDays,
  visitServiceDays,
  type CountsTruth,
} from './test-utils/ops';
import { cancelWithRefund, freshPoolStaff } from './test-utils/queue-action';

const LOCAL_ONLY = 'local stack only (writes visits / runs SQL; spec Test strategy L)';
const NEEDS_KEY = 'needs a service key (local stack)';

function skipUnlessLocal() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), NEEDS_KEY);
}

test.afterAll(async () => {
  if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
});

async function openCounts(page: Page, query = ''): Promise<void> {
  const res = await page.goto(`${COUNTS_PATH}${query}`);
  await guardCounts(page);
  expect(res?.status(), `${COUNTS_PATH}${query} status`).toBe(200);
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// =====================================================================================================================
// N: fixture center admin …0003 on E2E Center (read-only)
// =====================================================================================================================
test.describe('08 daily counts (N): navigation, day picker, refresh', () => {
  test.use({ storageState: storageFor('ca') });

  test('AC-A20 / UX-AC-A2: the "Daily counts" tab opens the page; tab "Daily counts" and nav "Queue" are aria-current, "Live queue" is not', async ({ page }) => {
    await page.goto(QUEUE_PATH);
    await guardQueue(page);
    await tabsNav(page).getByRole('link', { name: QCOPY.tabCounts, exact: true }).click();
    await guardCounts(page);
    await expect(page, 'spec §9 ruling 28: today is the bare path, no ?day=').toHaveURL(new RegExp(`${COUNTS_PATH}$`));
    const tabs = tabsNav(page);
    await expect(tabs.getByRole('link', { name: QCOPY.tabCounts, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(tabs.getByRole('link', { name: QCOPY.tabLive, exact: true })).not.toHaveAttribute('aria-current', /.+/);
    await expect(tabs.getByRole('link', { name: QCOPY.tabLive, exact: true })).toHaveAttribute('href', QUEUE_PATH);
    const navQueue = page.getByRole('navigation', { name: 'Console' }).getByRole('link', { name: 'Queue', exact: true });
    await expect(navQueue).toHaveAttribute('aria-current', 'page');
    await expect(main(page).getByText(CCOPY.intro('E2E Center', await introTimezone(page, 'E2E Center')), { exact: true })).toBeVisible();
  });

  // R2 N-2 (ux-08a.md §14 1): "Live queue" ↔ "Daily counts" are two pages, so arriving on Daily counts from the Live
  // queue tab is a first load: focus is not moved, even though `day` differs from the previous Daily counts visit.
  test('UX §14 1 / N-2: ?day=T-1 → tab "Live queue" → tab "Daily counts": focus is NOT moved to the h1', async ({ page }) => {
    await openCounts(page);
    const T = serviceDayIn(await introTimezone(page, 'E2E Center'));
    const days = windowDays(T);
    await openCounts(page, `?day=${days[1]}`);
    await expect(pickerNav(page).getByRole('link').nth(1), 'T-1 selected').toHaveAttribute('aria-current', 'page');
    await page.evaluate(() => {
      (window as unknown as { __wpN2?: number }).__wpN2 = 1;
    });
    await tabsNav(page).getByRole('link', { name: QCOPY.tabLive, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${QUEUE_PATH}$`));
    await guardQueue(page);
    await tabsNav(page).getByRole('link', { name: QCOPY.tabCounts, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${COUNTS_PATH}$`));
    await guardCounts(page);
    await expect(pickerNav(page).getByRole('link').nth(0), 'today selected (rendered page, not loading.tsx)').toHaveAttribute('aria-current', 'page');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __wpN2?: number }).__wpN2), 'precondition: same document (client navigations, no full load)').toBe(1);
    await expect(h1(page), 'arrival from another page = first load: focus not on the h1').not.toBeFocused();
  });

  test('AC-A7 / UX-AC-A18: picker = Today, Yesterday + 5 dates (center-local); "Today" → the bare path, the others ?day= (ruling 28); exact accessible names, aria-hidden visible text + sr-only name, no aria-label (UX §13 3); "Yesterday" → ?day=T-1, aria-current, focus on the h1; untrusted ?day → today, never echoed', async ({ page }) => {
    await openCounts(page);
    const tz = await introTimezone(page, 'E2E Center');
    const T = serviceDayIn(tz);
    const days = windowDays(T);
    const links = pickerNav(page).getByRole('link');
    await expect(links).toHaveCount(7);
    for (let i = 0; i < 7; i++) {
      const link = links.nth(i);
      const label = i === 0 ? CCOPY.today : i === 1 ? CCOPY.yesterday : pickerLabel(days[i]!);
      await expect(link, `link ${i}: href (spec §9 ruling 28)`).toHaveAttribute('href', pickerHref(days[i]!, i));
      await expect(link, `link ${i}: visible label`).toContainText(label);
      await expect(link, `link ${i}: exact accessible name (UX §13 3)`).toHaveAccessibleName(pickerName(days[i]!, i));
      expect(await link.getAttribute('aria-label'), `link ${i}: no aria-label (UX §13 3)`).toBeNull();
      await expect(link.locator('[aria-label]'), `link ${i}: no aria-label inside`).toHaveCount(0);
      await expect(link.locator('span[aria-hidden="true"]'), `link ${i}: visible text in an aria-hidden span`).toHaveText(label);
      await expect(link.locator('span.sr-only'), `link ${i}: full name in an sr-only span`).toHaveText(pickerName(days[i]!, i));
      expect((await link.boundingBox())?.height ?? 0, `link ${i}: ≥ 48 px high`).toBeGreaterThanOrEqual(48);
    }
    await expect(pickerNav(page).getByRole('link', { name: `${CCOPY.today}, ${fullDate(T)}`, exact: true }), 'Today accessible name (UX §2b 4)').toBeVisible();
    await expect(pickerNav(page).getByRole('link', { name: `${CCOPY.yesterday}, ${fullDate(days[1]!)}`, exact: true }), 'Yesterday accessible name').toBeVisible();
    await expect(links.nth(0)).toHaveAttribute('aria-current', 'page');
    for (let i = 1; i < 7; i++) await expect(links.nth(i)).not.toHaveAttribute('aria-current', /.+/);
    await expect(main(page).getByRole('heading', { level: 2 }).filter({ hasText: headingDate(T) }), 'day heading line names today').toBeVisible();
    await expect(main(page)).toContainText(CCOPY.soFar);

    await links.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`${COUNTS_PATH}\\?day=${days[1]}$`));
    await guardCounts(page);
    await expect(pickerNav(page).getByRole('link').nth(1)).toHaveAttribute('aria-current', 'page');
    await expect(pickerNav(page).getByRole('link').nth(0)).not.toHaveAttribute('aria-current', /.+/);
    await expect(pickerNav(page).getByRole('link').nth(0), 'on T-1, "Today" still links to the bare path (ruling 28)').toHaveAttribute('href', COUNTS_PATH);
    await expect(h1(page), 'focus on the h1 after a day change').toBeFocused();
    await expect(main(page).getByRole('heading', { level: 2 }).filter({ hasText: headingDate(days[1]!) })).toBeVisible();
    await expect(main(page)).toContainText(CCOPY.countedAt);
    await expect(main(page)).not.toContainText('So far today');

    for (const raw of ['2020-01-01', 'bogus', 'zz9-UNTRUSTED']) {
      await openCounts(page, `?day=${encodeURIComponent(raw)}`);
      await expect(pickerNav(page).getByRole('link').nth(0), `?day=${raw} → today`).toHaveAttribute('aria-current', 'page');
      await expect(pickerNav(page).getByRole('link').nth(0), `?day=${raw}: "Today" is the bare path (ruling 28)`).toHaveAttribute('href', COUNTS_PATH);
      await expect(main(page).getByRole('heading', { level: 2 }).filter({ hasText: headingDate(T) })).toBeVisible();
      await expect(main(page).getByRole('alert'), `?day=${raw}: no error`).toHaveCount(0);
      // Next 16 puts the request URL into the raw HTML's router state; the rendered page must not echo it (07 A8/A9 rule).
      expect(await main(page).evaluate((el) => el.outerHTML), `?day=${raw}: the raw value is not rendered`).not.toContain(raw);
      expect(await main(page).innerText()).not.toContain(raw === '2020-01-01' ? '2020' : raw);
    }
  });

  test('AC-A3 / FR-5: "Refresh" re-reads the same parsed day; no auto-refresh (0 page reads during 60 s of page.clock)', async ({ page }) => {
    await page.clock.install();
    const reads: string[] = [];
    const isRead = (r: Request) => {
      const u = new URL(r.url());
      if (u.pathname !== COUNTS_PATH && u.pathname !== LIVE_PATH) return false;
      return r.headers()['next-router-prefetch'] === undefined;
    };
    await openCounts(page);
    const tz = await introTimezone(page, 'E2E Center');
    const days = windowDays(serviceDayIn(tz));
    const refreshToday = main(page).getByRole('link', { name: CCOPY.refresh, exact: true });
    await expect(refreshToday).toHaveAttribute('href', new RegExp(`^${COUNTS_PATH}(\\?day=${days[0]})?$`));
    await page.waitForTimeout(1500);
    page.on('request', (r) => {
      if (isRead(r)) reads.push(r.url());
    });
    await page.clock.runFor(60_000);
    await page.waitForTimeout(500);
    expect(reads, 'no automatic read in 60 s').toEqual([]);
    expect(await main(page).getByRole('button', { name: /^Refresh/ }).count(), 'Refresh is a link, no "Refresh now" button').toBe(0);

    await openCounts(page, `?day=${days[2]}`);
    const refresh = main(page).getByRole('link', { name: CCOPY.refresh, exact: true });
    await expect(refresh, 'Refresh keeps the parsed day').toHaveAttribute('href', `${COUNTS_PATH}?day=${days[2]}`);
    const reread = page.waitForRequest((r) => new URL(r.url()).pathname === COUNTS_PATH && new URL(r.url()).searchParams.get('day') === days[2] && r.headers()['next-router-prefetch'] === undefined);
    await refresh.click();
    await reread;
    await guardCounts(page);
    await expect(pickerNav(page).getByRole('link').nth(2)).toHaveAttribute('aria-current', 'page');
  });
});

// =====================================================================================================================
// L: fixture day D with every outcome (metric 3, metric 2), two snapshots
// =====================================================================================================================

/** A UTC−10/−11 zone whose local time is far from midnight (the fixture must not cross the service day). */
function earlyZone(): string {
  const minutesOfDay = (tz: string) => {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date());
    return Number(p.find((x) => x.type === 'hour')!.value) * 60 + Number(p.find((x) => x.type === 'minute')!.value);
  };
  const distance = (tz: string) => Math.min(minutesOfDay(tz), 1440 - minutesOfDay(tz));
  // Both are ≥ 24 h behind Pacific/Kiritimati (UTC+14), so moving D there always makes D an earlier service day.
  return distance('Pacific/Pago_Pago') >= distance('Pacific/Honolulu') ? 'Pacific/Pago_Pago' : 'Pacific/Honolulu';
}

async function expectPageMatches(page: Page, truth: CountsTruth, what: string): Promise<void> {
  const want = expectedCounts(truth);
  const got = await readCountsPage(page);
  expect(got.tiles, `${what}: tiles and guest drinks = SQL`).toEqual(want.tiles);
  await expect(main(page), `${what}: visits sub line`).toContainText(want.visitsSub);
  expect(got.busiest, `${what}: busiest hour = SQL`).toBe(want.busiest);
  expect(got.outcome, `${what}: outcome table = SQL (metric 3)`).toEqual(want.outcome);
  expect(got.hours, `${what}: hourly rows, waits and data-ms = SQL (metric 2)`).toEqual(want.hours);
  await expect(main(page).getByText(CCOPY.footnote, { exact: true }), `${what}: footnote`).toBeVisible();
  await expect(main(page).getByText(CCOPY.guestNote, { exact: true }), `${what}: guest drinks note (UX-AC-A33)`).toBeVisible();
}

test.describe('08 daily counts (L): fixture day D, every outcome, two snapshots', () => {
  test.use({ storageState: storageFor('ca') });

  test('AC-A8..A12 / UX-AC-A16, A17, A20, A33 (metrics 2, 3): every tile, outcome cell, guest drink, hourly wait (data-ms) and busiest hour = SQL, before and after the day-close job; CA = PA', async ({ page, context, browser }) => {
    skipUnlessLocal();
    test.setTimeout(300_000);
    await openCounts(page); // page guard first: fail fast before the fixture is built
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const caId = await fixtureUserId(PHONES.admin);
    const d = await checkinCenter();
    const y = await checkinCenter();
    await setCenterTimezone(d.id, earlyZone());
    const staff = await freshPoolStaff(d);
    const staffY = await freshPoolStaff(y);
    const assignment = await assignRole(caId, 'center_admin', d.id);
    const memberVisits: string[] = [];
    const guestVisits: string[] = [];
    const yVisits: string[] = [];
    try {
      // ---- members on D ----
      const member = async (): Promise<{ m: CheckInMember; visitId: string; day: string }> => {
        const m = await freshCheckInMember({ center: d, actorId: paId, credits: 3 });
        const a = await checkIn(m);
        memberVisits.push(a.visitId);
        return { m, visitId: a.visitId, day: a.serviceDay };
      };
      const m1 = await member(); // served + visit-linked adjustment
      const m2 = await member(); // staff-cancelled with refund
      const m3 = await member(); // left active → day_closed by the job (snapshot 2)
      const m4 = await member(); // day_closed by its own next check-in (lazy close, snapshot 1)
      // spec §9 ruling 29 (b): D is read from the DB (visits.service_day of the first fixture visit), never computed.
      const D = visitServiceDays([m1.visitId])[m1.visitId]!;
      expect(m1.day, 'check-in answer names the same service day as the row').toBe(D);

      await pause(1200);
      await completeTea(staff, m1.visitId);
      await pause(1500);
      await advance(staff, m1.visitId, 'shake', 'queued');
      await advance(staff, m1.visitId, 'shake', 'preparing');
      await advance(staff, m1.visitId, 'shake', 'ready'); // 11 A5 (E-13): preparing → ready → served
      await adjustPoolCredits({ membershipId: m1.m.membershipId, quantity: 1, reason: opsReason(), actorId: paId, visitId: m1.visitId });
      await adjustPoolCredits({ membershipId: m1.m.membershipId, quantity: 1, reason: opsReason(), actorId: paId }); // trap: unlinked
      await cancelWithRefund({ staff, visitId: m2.visitId, reason: opsReason() });
      // 11 A5 (E-13, AC-7 FIFO): m3 and m4 stay active, but their queued teas would block the guests' starts, so they are
      // started (preparing, fresh owners; no served_at, so no wait sample, and their outcomes are unchanged).
      await advance(staff, m3.visitId, 'tea', 'queued');
      await advance(staff, m4.visitId, 'tea', 'queued');

      // ---- guests on D ----
      const g1 = await createGuestVisit(d.id, staff.id); // served
      const g2 = await createGuestVisit(d.id, staff.id); // staff-cancelled
      const g3 = await createGuestVisit(d.id, staff.id); // tea served, left active → day_closed by the job
      const g4 = await createGuestVisit(d.id, staff.id); // untouched, left active → day_closed by the job
      guestVisits.push(g1.visitId, g2.visitId, g3.visitId, g4.visitId);
      // ruling 29 (b): every D-visit of the fixture has that same service_day (catches a midnight crossing, not a wrong count).
      const dVisitIds = [...[m1, m2, m3, m4].map((v) => v.visitId), ...guestVisits];
      const dDays = visitServiceDays(dVisitIds);
      for (const id of dVisitIds) expect(dDays[id], 'fixture visit on service day D (no midnight crossing)').toBe(D);
      await pause(2500);
      await completeTea(staff, g1.visitId);
      await pause(3000);
      await advance(staff, g1.visitId, 'shake', 'queued');
      await advance(staff, g1.visitId, 'shake', 'preparing');
      await advance(staff, g1.visitId, 'shake', 'ready');
      await endGuestVisit({ visitId: g2.visitId, actorId: staff.id, reason: opsReason() });
      await pause(4000);
      await advance(staff, g3.visitId, 'tea', 'queued');
      await advance(staff, g3.visitId, 'tea', 'preparing');
      await advance(staff, g3.visitId, 'tea', 'ready'); // tea served

      // ---- trap Y: another center's refund (never counted at D) ----
      const y1 = await freshCheckInMember({ center: y, actorId: paId, credits: 2 });
      const ya = await checkIn(y1);
      yVisits.push(ya.visitId);
      await cancelWithRefund({ staff: staffY, visitId: ya.visitId, reason: opsReason() });

      // ---- move D to UTC+14: D becomes an earlier service day; m4's next check-in closes its D visit (D-54) ----
      await setCenterTimezone(d.id, 'Pacific/Kiritimati');
      // ruling 29 (c): T (Kiritimati) is computed and asserted ≠ D; D is T−1 (Honolulu) or T−1/T−2 (Pago_Pago), in the window.
      const T = serviceDayIn('Pacific/Kiritimati');
      expect(T, 'after the switch D is an earlier service day').not.toBe(D);
      expect(windowDays(T).slice(1, 3), 'D is T−1 or T−2 (inside the picker window)').toContain(D);
      const m4t = await checkInOverStaleVisit(m4.m);
      memberVisits.push(m4t.visitId);
      expect(m4t.serviceDay, 'the new visit is on a later service day').not.toBe(D);
      expect(visitServiceDays([m4t.visitId])[m4t.visitId], 'the lazy-close check-in visit is on T (DB row)').toBe(T);
      await cancelWithRefund({ staff, visitId: m4t.visitId, reason: opsReason() }); // trap: counts on T, never on D

      // ---- snapshot 1 ----
      const s1 = countsTruth(d.id, D);
      expect([s1.member, s1.guest, s1.creditBacks], 'snapshot 1 SQL = the outcomes the fixture made').toEqual([
        { total: 4, served: 1, staffCancelled: 1, dayClosed: 1, active: 1 },
        { total: 4, served: 1, staffCancelled: 1, dayClosed: 0, active: 2 },
        { total: 2, refund: 1, adjustment: 1 },
      ]);
      expect(s1.guestServed, 'guest teas served|completed = 2, guest shakes served = 1').toEqual({ tea: 2, shake: 1 });
      expect(s1.waits.tea.day?.n, 'tea wait samples: m1, g1, g3').toBe(3);
      expect(s1.waits.shake.day?.n, 'shake wait samples: m1, g1').toBe(2);
      await setActiveCenter(context, d.id);
      // ruling 29 (d): opened with ?day=${D} (ruling 28 form), never by clicking "Yesterday".
      await openCounts(page, `?day=${D}`);
      const dIndex = windowDays(T).indexOf(D);
      const dLink = pickerNav(page).getByRole('link', { name: pickerName(D, dIndex), exact: true });
      await expect(dLink).toHaveAttribute('aria-current', 'page');
      await expect(dLink, 'a past day links with ?day= (ruling 28)').toHaveAttribute('href', `${COUNTS_PATH}?day=${D}`);
      await expectPageMatches(page, s1, 'snapshot 1');
      await expect(main(page)).toContainText(CCOPY.countedAt);
      await expect(main(page).getByText(CCOPY.footer('Pacific/Kiritimati'), { exact: true }), 'footer names the current timezone').toBeVisible();

      // ---- snapshot 2: the 15-min job closes m3, g3, g4 as day_closed ----
      runCloseStaleVisits();
      const s2 = countsTruth(d.id, D);
      expect([s2.member, s2.guest, s2.creditBacks], 'snapshot 2 SQL = every outcome on one day').toEqual([
        { total: 4, served: 1, staffCancelled: 1, dayClosed: 2, active: 0 },
        { total: 4, served: 1, staffCancelled: 1, dayClosed: 2, active: 0 },
        { total: 2, refund: 1, adjustment: 1 },
      ]);
      await page.reload();
      await guardCounts(page);
      await expectPageMatches(page, s2, 'snapshot 2');
      const caNumbers = await readCountsPage(page);

      // ---- the same day as PA = the same numbers (spec §6) ----
      const pa = await browser.newContext({ storageState: storageFor('pa') });
      try {
        await setActiveCenter(pa, d.id);
        const paPage = await pa.newPage();
        await openCounts(paPage, `?day=${D}`);
        expect(await readCountsPage(paPage), 'PA reads the same counts as CA').toEqual(caNumbers);
      } finally {
        await pa.close();
      }
    } finally {
      await endVisits(staff, [...memberVisits, ...guestVisits]);
      await endVisits(staffY, yVisits);
      await revokeRole(assignment);
    }
  });
});

// =====================================================================================================================
// L: 1,200 guest visits (AC-A13: reads page past PostgREST max_rows 1000), empty day, isolation
// =====================================================================================================================
test.describe('08 daily counts (L): volume, empty day, isolation', () => {
  test.use({ storageState: storageFor('pa') });

  test('AC-A13: 1,200 guest visits → guest total and active 1,200, "1,200 of 9,999", monitor "1,200 open · 1,200 new · 0 preparing · 0 ready"; all cancelled → staff-cancelled 1,200, active 0, "No tea orders waiting."', async ({ page, context }) => {
    skipUnlessLocal();
    test.setTimeout(300_000);
    await openCounts(page); // page guard first: fail fast before 1,200 visits are written
    const e = await checkinCenter();
    const staff = await freshPoolStaff(e);
    const reason = opsReason();
    try {
      createGuestVisitsSql({ center: e, staffId: staff.id, n: 1200 });
      await setActiveCenter(context, e.id);
      await openCounts(page);
      await expect(page.getByTestId('counts-tile-visits')).toHaveText('1,200');
      await expect(page.getByTestId('counts-tile-tokens')).toHaveText('1,200 of 9,999');
      expect((await readCountsTable(page, CCOPY.outcomeCaption)).slice(1).map((r) => r.map((c) => c.text))).toEqual([
        ['Member visits', '0', '0', '0', '0', '0'],
        ['Guest visits', '1,200', '0', '0', '0', '1,200'],
        ['Total', '1,200', '0', '0', '0', '1,200'],
      ]);
      await page.goto(QUEUE_PATH);
      await guardQueue(page);
      await expect(countLineOf(page, 'tea'), 'the monitor pages too').toHaveText('1,200 open · 1,200 new · 0 preparing · 0 ready');

      cancelActiveVisitsSql({ centerId: e.id, centerSlug: e.slug, staffId: staff.id, reason });
      await openCounts(page);
      expect((await readCountsTable(page, CCOPY.outcomeCaption)).slice(1).map((r) => r.map((c) => c.text))).toEqual([
        ['Member visits', '0', '0', '0', '0', '0'],
        ['Guest visits', '1,200', '0', '1,200', '0', '0'],
        ['Total', '1,200', '0', '1,200', '0', '0'],
      ]);
      await page.goto(QUEUE_PATH);
      await guardQueue(page);
      await expect(emptyOf(page, 'tea')).toHaveText(QCOPY.empty.tea);
    } finally {
      cancelActiveVisitsSql({ centerId: e.id, centerSlug: e.slug, staffId: staff.id, reason });
    }
  });

  test('UX-AC-A19: a day with no visits → only the dashed card (today / past day); picker and day heading stay; no tiles, tables or Tokens used', async ({ page, context }) => {
    skipUnlessLocal();
    const c = await checkinCenter();
    await setActiveCenter(context, c.id);
    await openCounts(page);
    const T = serviceDayIn(await introTimezone(page, c.name));
    await expect(page.getByTestId('counts-empty')).toHaveText(CCOPY.emptyToday(c.name));
    await expect(pickerNav(page).getByRole('link')).toHaveCount(7);
    await expect(main(page).getByRole('heading', { level: 2 }).filter({ hasText: headingDate(T) })).toBeVisible();
    await expect(main(page).getByRole('table')).toHaveCount(0);
    await expect(page.getByTestId('counts-tile-tokens')).toHaveCount(0);
    await expect(main(page)).not.toContainText('of 9,999');
    await pickerNav(page).getByRole('link').nth(1).click();
    await guardCounts(page);
    await expect(page.getByTestId('counts-empty')).toHaveText(CCOPY.emptyPast(c.name, windowDays(T)[1]!));
  });

  test('§6 / UX-AC-A22: CA …0003 sees E2E Center\'s own counts only (= SQL for E2E Center), never another center\'s; ?center= is ignored', async ({ browser }) => {
    skipUnlessLocal();
    test.setTimeout(120_000);
    const ca = await browser.newContext({ storageState: storageFor('ca') });
    const page = await ca.newPage();
    await openCounts(page); // page guard first
    const x = await checkinCenter();
    const staff = await freshPoolStaff(x);
    const g = await createGuestVisit(x.id, staff.id);
    try {
      await openCounts(page, `?center=${x.id}`);
      await expect(main(page).getByText(new RegExp(`^Visits, credits and waits at E2E Center for one service day\\.`))).toBeVisible();
      const tz = await introTimezone(page, 'E2E Center');
      const truth = countsTruth(await fixtureCenterId('e2e-center'), serviceDayIn(tz));
      if (truth.member.total + truth.guest.total === 0) {
        await expect(page.getByTestId('counts-empty')).toHaveText(CCOPY.emptyToday('E2E Center'));
      } else {
        const want = expectedCounts(truth);
        expect((await readCountsPage(page)).tiles, 'CA counts = E2E Center SQL').toEqual(want.tiles);
      }
      expect(await main(page).innerText(), "no X name on the CA's page").not.toContain(x.name);
    } finally {
      await endGuestVisit({ visitId: g.visitId, actorId: staff.id, reason: opsReason() });
      await ca.close();
    }
  });
});


// =====================================================================================================================
// 11 B6 — L: "Made and collected" from a real Ready order at a throwaway centre (UX-AC-18, AC-33 [B], O-7 (a))
// =====================================================================================================================
test.describe('11 daily counts (L): Made and collected', () => {
  test.use({ storageState: storageFor('pa') });

  test('UX-AC-18 / AC-33 [B]: a collected Ready tea and an open Ready tea → monitor "● Ready" and "1 open · 0 new · 0 preparing · 1 ready"; Daily counts "Made and collected": tea medians = SQL, shake "—", the note', async ({ page, context }) => {
    skipUnlessLocal();
    test.setTimeout(180_000);
    await openCounts(page); // page guard first
    const c = await checkinCenter();
    const staff = await freshPoolStaff(c);
    const visits: string[] = [];
    try {
      const g1 = await createGuestVisit(c.id, staff.id);
      visits.push(g1.visitId);
      const g2 = await createGuestVisit(c.id, staff.id);
      visits.push(g2.visitId);
      // g1 (FIFO-first): start → Ready → Served (made and collected); g2: start → Ready, left open (made only).
      await advance(staff, g1.visitId, 'tea', 'queued');
      await pause(1200);
      await advance(staff, g1.visitId, 'tea', 'preparing');
      await pause(1500);
      await advance(staff, g1.visitId, 'tea', 'ready');
      await advance(staff, g2.visitId, 'tea', 'queued');
      await pause(1200);
      await advance(staff, g2.visitId, 'tea', 'preparing');

      const D = visitServiceDays([g1.visitId])[g1.visitId]!;
      const truth = madeCollectedTruth(c.id, D);
      expect(truth.tea.made?.n, 'SQL: two teas reached Ready').toBe(2);
      expect(truth.tea.collected?.n, 'SQL: one tea was served after Ready').toBe(1);
      expect(truth.tea.collected!.median, 'SQL: collected ≥ the 1.5 s pause').toBeGreaterThanOrEqual(1500);
      expect(truth.shake, 'SQL: no shake reached Ready').toEqual({ made: null, collected: null });

      await setActiveCenter(context, c.id);
      await page.goto(QUEUE_PATH);
      await guardQueue(page);
      await expect(countLineOf(page, 'tea')).toHaveText(countLine(0, 0, 1));
      const rows = await readCounter(page, 'tea');
      expect(rows, 'one open tea row (g2)').toHaveLength(1);
      expect(rows[0]!.state).toMatch(STATE_TEXT.ready);

      await openCounts(page, `?day=${D}`);
      await expect(main(page).getByRole('heading', { level: 2, name: CCOPY.madeHeading, exact: true })).toBeVisible();
      expect(await readMadeLines(page)).toEqual([
        CCOPY.madeLine('Tea', fmtWait(truth.tea.made!.median), fmtWait(truth.tea.collected!.median)),
        CCOPY.madeLine('Shake', CCOPY.noData, CCOPY.noData),
      ]);
      await expect(main(page).getByText(CCOPY.madeNote, { exact: true })).toBeVisible();
      await expect(main(page).getByText(CCOPY.footnote, { exact: true }), 'the 08 wait footnote stays').toBeVisible();
    } finally {
      await endVisits(staff, visits);
    }
  });
});
