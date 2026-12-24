// 14-B pw-web B2 (batch W-STAFF; 03 UX §9c Member view, 04 check-in; ux §0.9, §5; Maestro parity `staff-member-view`,
// `staff-checkin-member-view`): a staff member who is also a member, on the web app.
//   - staff-member-view: Queue → More → "Member view" → the wallet of that centre ("2 shakes left at <centre>", pill
//     "Member view", "Staff view" button, no counter tabs, web hint card instead of "Check in"); title "Wellness Pass";
//     "Staff view" → the Queue again ("Queue · Wellness Pass", R25);
//   - staff-checkin-member-view (web: no camera, so the check-in starts at `/checkin/<slug>`, D-71 (f)): signed-in
//     staff-member → Confirm → Continue → Order → Place order → the visit status ("Order placed."), one visit, one
//     debit at the staff member's own membership (admin-db); the visit is ended in `finally` by a colleague (no refund).
// Red at the B2 test commit (expected): the Queue title after "Staff view" (R25). Everything else green on arrival.
// Data: pool staff with a membership + grant at a fresh throwaway centre (granted by the fixture platform admin, D-41);
// a second pool staff for the clean-up. Never a fixture wallet. Service key only (local stack and hosted dev).
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, hasServiceKey, ledgerOf, pinLoginBudget } from '../test-utils/admin-db';
import { hero, hint } from './test-utils/member';
import { radio, visitsAt } from './test-utils/checkin';
import { STAFF_TITLES, endVisits, platformAdminId, poolStaffAt, poolStaffMember, signInToQueue, staffCenter, tab } from './test-utils/staff';

const NEEDS_KEY = 'needs a service key for pool staff with a membership (local stack and hosted dev only)';

test.describe('web staff Member view and check-in (14-B B2; Maestro staff-member-view, staff-checkin-member-view) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(3);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('parity staff-member-view: More → Member view → wallet (hint, no Check in, no tabs) → Staff view → Queue with its title', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const { staff } = await poolStaffMember(center, actorId, 2);
    await signInToQueue(page, staff, center.name);
    await expect(hero(page, `2 shakes left at ${center.name}`)).toHaveCount(0);
    await page.getByRole('button', { name: 'More options', exact: true }).click();
    await page.getByRole('button', { name: 'Member view', exact: true }).click();
    await expect(hero(page, `2 shakes left at ${center.name}`)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Member view', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Staff view', exact: true })).toBeVisible();
    await expect(tab(page, 'tea')).toHaveCount(0);
    await expect(hint(page), 'web hint card (ux §5)').toBeVisible();
    await expect(page.getByRole('button', { name: /^Check in/ })).toHaveCount(0);
    await expect(page, 'Member view = home title (ux §0.9)').toHaveTitle(STAFF_TITLES.home);
    await page.getByRole('button', { name: 'Staff view', exact: true }).click();
    await expect(tab(page, 'tea')).toBeVisible({ timeout: 20_000 });
    await expect(hero(page, `2 shakes left at ${center.name}`)).toHaveCount(0);
    await expect(page, 'back on the Queue (R25)').toHaveTitle(STAFF_TITLES.queue, { timeout: 10_000 });
  });

  test('parity staff-checkin-member-view: /checkin/<slug> → Confirm → Order → placed; one visit, one debit at own membership @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const { staff, membershipId } = await poolStaffMember(center, actorId, 2);
    const colleague = await poolStaffAt([center]);
    try {
      await signInToQueue(page, staff, center.name);
      await page.goto(`/checkin/${center.slug}`);
      await expect(page.getByText('CHECK IN AT', { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('confirm-price-line')).toHaveText('Tea + Shake Combo - 1 Credit');
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(page.getByText('Choose your tea and shake', { exact: true })).toBeVisible({ timeout: 10_000 });
      for (const [group, name] of [['Tea flavor', 'Ginger'], ['Tea temperature', 'Hot'], ['Shake', 'Vanilla']] as const) await radio(page, group, name).click();
      await expect(page.getByText(`1 credit will be used at ${center.name}.`, { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Place order', exact: true }).click();
      await expect(page).toHaveURL(/\/visit\?/, { timeout: 20_000 });
      await expect(page.getByText('Order placed.', { exact: true })).toBeVisible({ timeout: 20_000 });
      const visits = await visitsAt(staff.id, center.id);
      expect(visits.length, 'one visit').toBe(1);
      const debits = (await ledgerOf(membershipId)).filter((e) => e.entry_type === 'debit');
      expect(debits.length, 'one debit at the staff member\'s own membership').toBe(1);
    } finally {
      await endVisits(center, colleague);
    }
  });
});
