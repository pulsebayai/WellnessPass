// 14 pw-web S15a (single: session; rulings R31 + R32, reviewer S15 I-1 + N-3; spec §5 "Session-user changes", §6.3,
// T6 "S15 ruling tests"; ux §2): routes outside Index that show account data follow every change of the session user,
// and a user-chosen sign-out in one tab shows no info line in the others.
//   (a) tab A on `/visit?centerId=<id>` (token + centre shown); tab B (same context) signs out on `/` → tab A goes to
//       `/`: Sign in (phone field), no centre name, no token, no info line (R32: chosen sign-out = no line);
//   (b) a fresh signed-out load of `/visit?centerId=<id>` → `/`, Sign in, no visit text;
//   (c) tab A on `/checkin/<slug>` at Order (balance shown); tab B signs out → tab A stays on the route with Sign in in
//       place and "Sign in to check in.", no "CHECK IN AT", no centre name, no balance; then a second pool member signs
//       in in tab A → Confirm for that member (own balance), never the first member's Order;
//   (d) home, two tabs: tab B's visible Sign out → tab A Sign in with no info line, never "Your access changed".
// Tab B signs out with the wallet's visible Sign out on `/`: Confirm, Order and the visit status have no Sign out
// button, so (a) and (c) reach it there (the session is shared by the context's tabs).
// Data (spec T9, docs/test-data.md): (a)/(c) fresh member-pool accounts (+91 90000 6xxxx–9xxxx, never deleted) at a
// throwaway centre e2e-tmp-<runId>-<n> (deactivated in afterAll / global-teardown); (a) checks in once through the
// real `member-checkin` (as done-tea.spec.ts); (c) never places an order. (b) needs no account (a random centre id:
// nothing is read for it while signed out). (d) the fixture member only signs in and reads. Never a fixture wallet.
// pin-login paced per runner IP (pinLoginBudget).
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, fixtureUserId, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember } from '../test-utils/checkin';
import { CHECKIN_INFO, MEMBER_HELLO, PHONES, authKeys, phoneInput, signInInfo, signOutButton } from './test-utils/signin';
import { signIn, signInToVisit } from './test-utils/member';
import { CHECK_IN_AT, ORDER_H1, signInPool } from './test-utils/checkin';

const NEEDS_KEY = 'needs a service key for pool members at a throwaway centre (local stack and hosted dev only)';
/** index.tsx's line for an unsolicited sign-out: never after a sign-out the user chose in another tab (R32). */
const ACCESS_CHANGED = 'Your access changed. Please sign in again.';
/** The visit status screen's own controls (VisitStatusScreen): present on every state of `/visit`. */
const visitRefresh = (page: Page) => page.getByRole('button', { name: 'Refresh order status' });
/** The token block (accessible header "Your token is 0 1 2 at <centre>"). */
const tokenBlock = (page: Page) => page.locator('[aria-label^="Your token is"]');
const pathname = (page: Page) => new URL(page.url()).pathname;

/** Tab B: open `/` in the same context (already signed in), reach the wallet and press its visible Sign out. */
async function signOutInOtherTab(other: Page, o: { activeVisit: boolean }): Promise<void> {
  await other.goto('/');
  if (o.activeVisit) {
    // 04 UX §9: the home route opens the active visit by itself; Back to home returns to the wallet.
    await expect(other).toHaveURL(/\/visit\?/, { timeout: 20_000 });
    await other.getByRole('button', { name: 'Back to home' }).click();
  }
  await expect(signOutButton(other)).toBeVisible({ timeout: 20_000 });
  await signOutButton(other).click();
  await expect(phoneInput(other)).toBeVisible({ timeout: 10_000 });
}

test.describe('web routes follow a sign-out in another tab (S15a; R31, R32; spec §5, §6.3; ux §2)', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    // Per project: (a) 1 + (c) 2 + (d) 1.
    await pinLoginBudget.prepare(4);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('(a) /visit in tab A → tab B signs out on / → tab A on /: Sign in, no centre, no token, no info line @dev-write', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await checkinCenter();
    const member = await freshCheckInMember({ center, actorId, credits: 2 });
    await checkIn(member);

    await page.goto('/');
    await signInToVisit(page, member.user.local, center.id);
    await expect(page.getByText(`YOUR VISIT AT ${center.name.toUpperCase()}`)).toBeVisible({ timeout: 20_000 });
    await expect(tokenBlock(page)).toBeVisible();

    const other = await context.newPage();
    await signOutInOtherTab(other, { activeVisit: true });

    await expect.poll(() => pathname(page), { message: 'tab A leaves /visit for / (R31)', timeout: 15_000 }).toBe('/');
    await expect(phoneInput(page)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(center.name)).toHaveCount(0);
    await expect(page.getByText(center.name.toUpperCase())).toHaveCount(0);
    await expect(tokenBlock(page)).toHaveCount(0);
    await expect(visitRefresh(page)).toHaveCount(0);
    await page.waitForTimeout(1_000);
    await expect(signInInfo(page), 'no info line after a sign-out chosen in another tab (R32)').toHaveCount(0);
    await expect(page.getByText(ACCESS_CHANGED, { exact: true })).toHaveCount(0);
    expect(await authKeys(page)).toEqual([]);
    await other.close();
  });

  test('(b) a fresh signed-out load of /visit?centerId=<id> → /, Sign in, no visit screen', async ({ page }) => {
    await page.goto(`/visit?centerId=${randomUUID()}`);
    await expect.poll(() => pathname(page), { message: 'signed out: /visit leaves for / (R31)', timeout: 15_000 }).toBe('/');
    await expect(phoneInput(page)).toBeVisible({ timeout: 10_000 });
    await expect(visitRefresh(page)).toHaveCount(0);
    await expect(page.getByText(/YOUR VISIT AT/)).toHaveCount(0);
    await expect(page.getByText("This visit has ended. Ask at the counter if something's wrong.")).toHaveCount(0);
    await expect(page.getByText('Loading your order…')).toHaveCount(0);
  });

  test('(c) /checkin at Order in tab A → tab B signs out → Sign in in place; a second member then gets own Confirm, never the first Order @dev-write', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await checkinCenter();
    const first = await freshCheckInMember({ center, actorId, credits: 2 });
    const second = await freshCheckInMember({ center, actorId, credits: 3 });
    const route = `/checkin/${center.slug}`;

    await page.goto(route);
    await expect(signInInfo(page)).toHaveText(CHECKIN_INFO, { timeout: 20_000 });
    await signInPool(page, first.user);
    await expect(page.getByText(CHECK_IN_AT, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(`2 shakes left at ${center.name}`, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByText(ORDER_H1, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Shakes left after: 1', { exact: true })).toBeVisible();

    const other = await context.newPage();
    await signOutInOtherTab(other, { activeVisit: false });

    await expect(signInInfo(page), 'Sign in in place on the check-in route (R31)').toHaveText(CHECKIN_INFO, { timeout: 15_000 });
    expect(pathname(page), 'the route stays (no redirect, no ?next)').toBe(route);
    await expect(phoneInput(page)).toBeVisible();
    await expect(page.getByText(CHECK_IN_AT, { exact: true })).toHaveCount(0);
    await expect(page.getByText(ORDER_H1, { exact: true })).toHaveCount(0);
    await expect(page.getByText(center.name)).toHaveCount(0);
    await expect(page.getByText(/shakes? left/i)).toHaveCount(0);
    expect(await authKeys(page)).toEqual([]);

    // A different member signs in in place: Confirm for them (own balance), never the first member's Order.
    await signInPool(page, second.user);
    await expect(page.getByText(CHECK_IN_AT, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(`3 shakes left at ${center.name}`, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(ORDER_H1, { exact: true })).toHaveCount(0);
    await expect(page.getByText(/Shakes left after:/)).toHaveCount(0);
    await expect(page.getByText(`2 shakes left at ${center.name}`, { exact: true })).toHaveCount(0);
    expect(pathname(page)).toBe(route);
    await other.close();
  });

  test('(d) home, two tabs: tab B Sign out → tab A Sign in with no info line, never "Your access changed"', async ({ page, context }) => {
    await page.goto('/');
    await signIn(page, PHONES.member, MEMBER_HELLO);
    const other = await context.newPage();
    await other.goto('/');
    await expect(other.getByText(MEMBER_HELLO, { exact: true })).toBeVisible({ timeout: 20_000 });

    await signOutButton(other).click();
    await expect(phoneInput(other)).toBeVisible({ timeout: 10_000 });
    await expect(phoneInput(page), 'tab A follows the sign-out').toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(1_000);
    await expect(page.getByText(ACCESS_CHANGED, { exact: true }), 'a chosen sign-out is not "access changed" (R32)').toHaveCount(0);
    await expect(signInInfo(page)).toHaveCount(0);
    await expect(signInInfo(other)).toHaveCount(0);
    expect(await authKeys(page)).toEqual([]);
    await other.close();
  });
});
