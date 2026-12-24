// 14 pw-web S11 (batch W-MEMBER-A): the member's visit status on the web app. AC-12 / D-57 (amended by D-71): the
// status screen polls `my_visits` every 10 s while visible and pauses while the tab is hidden (react-native-web AppState
// follows `document.visibilityState`), then reads once on return. ux §0.4: a "Refresh" text button in the header row
// (name "Refresh order status", ≥ 48 px) reads once. ux §0.9: title "Your visit · Wellness Pass"; Back to home returns
// to the wallet with "Wellness Pass" (the title follows the screen shown, not the last one mounted).
// Hidden is simulated (Playwright cannot hide a real tab): `document.visibilityState`/`hidden` overridden and
// `visibilitychange` fired, the same shape as idle.spec.ts. Real time is used (the 10 s interval), no fake clock.
// Data (spec T9): one fresh pool member (+91 90000 6xxxx–9xxxx, never deleted, D-38) per project, attached and granted
// 2 credits at a throwaway centre e2e-tmp-<runId>-<n> with the test-owned menu, checked in once through the real
// `member-checkin` (test-utils/checkin.ts, H-1/H-2/H-3); the centre is deactivated in afterAll / global-teardown.
// Never a fixture wallet. Service key only (local stack and hosted dev); skipped elsewhere.
// S11 addendum (R12): the §7d notice "i" (`/visit?centerId=<id>&notice=1`, shown from the screen's own read), the
// state-pill glyphs and the ticking clocks sit under aria-hidden="true".
// Red at the test commit: no `web-refresh-button` on the status screen, title not "Your visit · Wellness Pass".
// The hidden/visible pause itself is expected green on arrival (S6 shims + react-native-web AppState).
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, fixtureUserId, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember, type CheckInAccepted, type CheckInMember } from '../test-utils/checkin';
import { PHONES } from './test-utils/signin';
import {
  REFRESH_TEXT,
  TITLES,
  VISIT_REFRESH_LABEL,
  glyphProbe,
  hiddenFromAt,
  isRest,
  isStatusRead,
  record,
  refreshButton,
  setVisibility,
  signInToVisit,
} from './test-utils/member';
import * as staffPoll from './test-utils/staff';

const NEEDS_KEY = 'needs a service key for a pool check-in (local stack and hosted dev only)';
const POLL_MS = 10_000; // CHECKIN_REFRESH_MS (@wp/domain)

let member: CheckInMember | null = null;
let accepted: CheckInAccepted | null = null;

/** Signs the pool member in on `/`; the home route opens the active visit's status screen by itself (04 UX §9). */
async function openStatus(page: Page): Promise<void> {
  const m = member!;
  await page.goto('/');
  await signInToVisit(page, m.user.local, m.center.id);
  await expect(page.getByText(`YOUR VISIT AT ${m.center.name.toUpperCase()}`)).toBeVisible({ timeout: 20_000 });
}

test.describe('web visit status (S11; AC-12, D-57; ux §0.4, §0.7, §0.9)', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    if (!hasServiceKey()) return;
    await pinLoginBudget.prepare(4);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await checkinCenter();
    member = await freshCheckInMember({ center, actorId, credits: 2 });
    accepted = await checkIn(member);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('polls every 10 s while visible; hidden → no request at all; visible again → exactly one status read at once', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    await openStatus(page);
    const status = record(page, isStatusRead);
    const t0 = Date.now();
    // Non-vacuity: the screen polls while visible (one read within one interval + slack).
    await expect.poll(() => status.list.length, { message: 'a poll while visible', timeout: POLL_MS + 5_000 }).toBeGreaterThanOrEqual(1);
    expect(Date.now() - t0).toBeLessThan(POLL_MS + 5_000);

    await setVisibility(page, 'hidden');
    await page.waitForTimeout(500); // a read already in flight may land
    const any = record(page, isRest);
    const hiddenAt = Date.now();
    await page.waitForTimeout(2 * POLL_MS + 2_000);
    expect(any.list.filter((r) => r.t > hiddenAt).map((r) => r.path), 'no PostgREST request while hidden (AC-12)').toEqual([]);

    const back = record(page, isStatusRead);
    await setVisibility(page, 'visible');
    const visibleAt = Date.now();
    await expect.poll(() => back.list.length, { message: 'one status read on return', timeout: 5_000 }).toBe(1);
    await page.waitForTimeout(3_000);
    expect(back.list.filter((r) => r.t - visibleAt < POLL_MS - 2_000).length, 'exactly one status read right after the return').toBe(1);
    await expect(page.getByText(`YOUR VISIT AT ${member!.center.name.toUpperCase()}`)).toBeVisible();
  });

  test('Refresh in the header row: text "Refresh", name "Refresh order status", ≥ 48 px, after Back to home; one status read per click', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    await openStatus(page);
    const b = refreshButton(page);
    await expect(b).toBeVisible();
    await expect(b).toHaveText(REFRESH_TEXT);
    await expect(b).toHaveAccessibleName(VISIT_REFRESH_LABEL);
    const box = await b.boundingBox();
    expect(box && box.width >= 47.5 && box.height >= 47.5, `Refresh target ≥ 48 px (got ${box?.width}×${box?.height})`).toBe(true);
    const placement = await page.evaluate(() => {
      const r = document.querySelector('[data-testid="web-refresh-button"]');
      if (!r || !r.parentElement) return 'missing';
      const back = Array.from(r.parentElement.children).find((c) => (c.textContent ?? '').trim() === 'Back to home');
      if (!back) return 'Back to home is not in the same row';
      if (r.parentElement.lastElementChild !== r) return 'not the last child';
      return back.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING ? 'ok' : 'before Back to home';
    });
    expect(placement, 'Refresh is the last child of the status header row, after Back to home').toBe('ok');

    // Click right after a poll, so the next poll is ~10 s away: the click's read is the only one in the window.
    const status = record(page, isStatusRead);
    await expect.poll(() => status.list.length, { timeout: POLL_MS + 5_000 }).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(1_000);
    const clickAt = Date.now();
    await b.click();
    await expect.poll(() => status.list.filter((r) => r.t >= clickAt).length, { message: 'Refresh reads once', timeout: 5_000 }).toBe(1);
    await page.waitForTimeout(1_500);
    expect(status.list.filter((r) => r.t >= clickAt).length).toBe(1);
    expect(accepted?.tokenNo).toBeGreaterThan(0);
  });

  test('titles: "Your visit · Wellness Pass" on the status screen; Back to home → wallet with "Wellness Pass"', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    await openStatus(page);
    await expect(page).toHaveTitle(TITLES.visit);
    const title = await page.title();
    expect(title, 'no token, centre or name in the title').not.toMatch(/\d|E2E|e2e-tmp/);
    await page.getByRole('button', { name: 'Back to home' }).click();
    await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
    await expect(page.getByText(`Hello, ${member!.user.name}`, { exact: true })).toBeVisible();
    await expect(page).toHaveTitle(TITLES.home);
  });

  test('R12: with the notice flag the "i" notice, the pill glyphs and the clocks are hidden from assistive tech', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    await openStatus(page);
    await page.goto(`/visit?centerId=${member!.center.id}&notice=1`);
    await expect(page.getByText(/^You're already checked in at .+, token \d{3,4}\.$/)).toBeVisible({ timeout: 20_000 });
    expect(await hiddenFromAt(page, 'visit-card-clock-tea'), 'tea clock hidden (R12)').toBe(true);
    const g = await glyphProbe(page);
    expect(g.exposed, 'visit status with notice: glyphs exposed (R12)').toEqual([]);
    expect(g.hidden.some((h) => h.startsWith('i')), 'non-vacuity: the notice "i"').toBe(true);
  });
});

// 14-B B2 (batch W-STAFF; plan-14B "Tests" row polling.spec.ts; AC-12, D-57 as amended by D-71; ux §0.7), appended
// (cases above unchanged): the staff Queue polls `staff_queue` at the platform interval while visible, makes no
// `staff_queue` read while the tab is hidden, and reads once at once on return. Tagged @desktop (all three projects).
// Expected green on arrival (14-A shims; react-native-web AppState).
// Data: pool staff (staff role, no membership) at a fresh throwaway centre; no visit. Service key only.

test.describe('web staff Queue polling (14-B B2; AC-12, D-57) @desktop', () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(1);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('Queue: polls while visible; hidden → no staff_queue read; visible → one read at once', async ({ page }) => {
    test.skip(!hasServiceKey(), 'needs a service key for pool staff (local stack and hosted dev only)');
    const center = await staffPoll.staffCenter();
    const staff = await staffPoll.poolStaffAt([center]);
    await staffPoll.signInToQueue(page, staff, center.name);
    const reads = record(page, staffPoll.isStaffQueueRead);
    await expect.poll(() => reads.list.length, { message: 'the Queue polls while visible', timeout: 35_000 }).toBeGreaterThanOrEqual(2);

    await setVisibility(page, 'hidden');
    await page.waitForTimeout(1_000); // a read already in flight may land
    const hiddenAt = Date.now();
    await page.waitForTimeout(8_000);
    expect(reads.list.filter((r) => r.t > hiddenAt).length, 'no staff_queue read while hidden (AC-12)').toBe(0);

    // Taken before the event: the return read can start before page.evaluate resolves (first red run 51549154995).
    const visibleAt = Date.now();
    await setVisibility(page, 'visible');
    await expect.poll(() => reads.list.filter((r) => r.t >= visibleAt).length, { message: 'one read on return', timeout: 3_000 }).toBeGreaterThanOrEqual(1);
    expect(reads.list.filter((r) => r.t >= visibleAt && r.t - visibleAt < 700).length, 'exactly one read right after the return').toBe(1);
    await expect(staffPoll.tab(page, 'tea')).toBeVisible();
  });
});
