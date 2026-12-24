// 14-B pw-web B2 (batch W-STAFF; 02 UX §6 access changed, D-20 live role reads; Maestro parity `access-changed`, first
// half): the staff role revoked while the Queue is open on the web app.
//   - pool staff on the Queue; its only role is revoked (admin-db, soft revoke); the next foreground read (tab hidden →
//     visible, react-native-web AppState) leaves staff mode through the existing path: the counter tabs go away and
//     the one-time notice "Your staff access has ended. Ask your center admin if this is wrong." shows; no page error
//     (guard fixture), no sign-out, no "Your access changed" sign-in line.
// Expected green on arrival (14-A shims + the 11-B screens); B2's parity proof for `access-changed` (role half; the PIN
// reset half is 14-A's session.spec / signout-routes coverage).
// Data: pool staff (staff role, no membership) at a fresh throwaway centre; no visit, no ledger row. Service key only.
import { test, expect } from './test-utils/guard';
import { activeAssignments, deactivateThrowawayCenters, hasServiceKey, pinLoginBudget, revokeRole } from '../test-utils/admin-db';
import { setVisibility } from './test-utils/member';
import { authKeys, phoneInput } from './test-utils/signin';
import { ACCESS_ENDED, poolStaffAt, signInToQueue, staffCenter, tab } from './test-utils/staff';

const NEEDS_KEY = 'needs a service key for pool staff at a throwaway centre (local stack and hosted dev only)';

test.describe('web staff access changed (14-B B2; Maestro access-changed) @desktop', () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(1);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('parity access-changed: role revoked on the Queue → next foreground read → staff mode ends with the one-time notice, still signed in', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    await signInToQueue(page, staff, center.name);
    const roles = await activeAssignments(staff.id);
    expect(roles.length, 'exactly one active role').toBe(1);
    await revokeRole(roles[0]!.id);
    await setVisibility(page, 'hidden');
    await setVisibility(page, 'visible');
    await expect(page.getByText(ACCESS_ENDED, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(tab(page, 'tea')).toHaveCount(0);
    await expect(phoneInput(page), 'not signed out').toHaveCount(0);
    expect(await authKeys(page), 'the session is kept').toHaveLength(1);
    await expect(page.getByText('Your access changed. Please sign in again.', { exact: true })).toHaveCount(0);
  });
});
