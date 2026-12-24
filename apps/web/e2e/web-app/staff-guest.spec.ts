// 14-B pw-web B2 (batch W-STAFF; 07-B guest visit D-65, 10 ice D-68; ux §0.3, UX-AC-W3; Maestro parity `staff-guest`):
// "Add guest" on the web app.
//   - parity: Add guest → Ginger, Hot, Vanilla → Add guest visit → Done = exactly 6 clicks (maestro-taps staff-guest,
//     B0: 6) at a centre with two items per group (nothing preselected); "Guest visit added" with the guest token;
//     the guest's tea appears on the Tea tab; one guest visit, no ledger row (admin-db);
//   - ice: at a throwaway centre that offers ice ("With ice" / "Without ice"), the "Shake ice" group shows and is
//     required; With ice is snapshotted on the shake (`ice_label`);
//   - UX-AC-W3 + ux §0.3: the guest sheet opened from the keyboard is a dialog (title focus, Tab kept inside, Esc =
//     Cancel, focus back on Add guest); its radio groups take the arrow keys (select + move focus, aria-checked).
// Expected green on arrival (14-A S10/S12: dialogs, ChoiceGroup keyboard); recorded, not a red.
// Data: pool staff at fresh throwaway centres (test-owned menu, ice items via ops_upsert_menu_item); guests need no
// account and no wallet; every guest visit is ended in `finally` (cancel without refund; guests are never refundable).
import { test, expect } from './test-utils/guard';
import { adminDb, deactivateThrowawayCenters, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { ordersOf, radio } from './test-utils/checkin';
import { MAESTRO_TAPS, activeVisitsAt, addIce, card, counted, endVisits, expectDialog, poolStaffAt, signInToQueue, staffCenter } from './test-utils/staff';

const NEEDS_KEY = 'needs a service key for pool staff at throwaway centres (local stack and hosted dev only)';
const TITLE = 'Add a guest';
const TITLE_DONE = 'Guest visit added';

test.describe('web staff guest visit (14-B B2; Maestro staff-guest; UX-AC-W3) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(3);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('parity staff-guest: 6 clicks add a guest; token shown; tea on the Tea tab; one guest visit, no ledger row @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await staffCenter({ rich: true });
    const staff = await poolStaffAt([center]);
    try {
      await signInToQueue(page, staff, center.name);
      const c = counted(page);
      c.start();
      await c.click(page.getByTestId('queue-add-guest'), 'state', 'Add guest');
      await expect(page.getByText(TITLE, { exact: true })).toBeVisible({ timeout: 10_000 });
      for (const [group, name] of [['Tea flavor', 'Ginger'], ['Tea temperature', 'Hot'], ['Shake', 'Vanilla']] as const) {
        await expect(radio(page, group, name), `${group}: nothing preselected`).toHaveAttribute('aria-checked', 'false');
        await c.click(radio(page, group, name), 'state', name);
        await expect(radio(page, group, name)).toHaveAttribute('aria-checked', 'true');
      }
      await c.click(page.getByTestId('guest-submit'), 'state', 'Add guest visit');
      await expect(page.getByText(TITLE_DONE, { exact: true })).toBeVisible({ timeout: 15_000 });
      const tokenLabel = await page.getByTestId('guest-token').getAttribute('aria-label');
      expect(tokenLabel).toMatch(/^Guest token \d( \d){2,3}$/);
      await c.click(page.getByTestId('guest-done'), 'state', 'Done');
      await expect(page.getByTestId('guest-sheet')).toHaveCount(0, { timeout: 10_000 });
      c.end();
      expect(c.n, 'guest visit = maestro-taps staff-guest').toBe(MAESTRO_TAPS.staffGuest);

      const visits = await activeVisitsAt(center.id);
      expect(visits.length, 'one active visit').toBe(1);
      expect(visits[0]!.kind).toBe('guest');
      await expect(card(page, 'tea', visits[0]!.token_no), 'the guest tea is on the Tea tab').toBeVisible({ timeout: 15_000 });
      const l = await adminDb().from('credit_ledger').select('id', { count: 'exact', head: true }).eq('visit_id', visits[0]!.id);
      expect(l.count ?? -1, 'no ledger row for a guest (D-65)').toBe(0);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('ice: at a centre that offers ice the Shake ice group is required; With ice is snapshotted on the shake @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await staffCenter({ rich: true });
    await addIce(center);
    const staff = await poolStaffAt([center]);
    try {
      await signInToQueue(page, staff, center.name);
      await page.getByTestId('queue-add-guest').click();
      await expect(page.getByTestId('guest-ice-group')).toBeVisible({ timeout: 10_000 });
      for (const [group, name] of [['Tea flavor', 'Ginger'], ['Tea temperature', 'Hot'], ['Shake', 'Vanilla']] as const) await radio(page, group, name).click();
      await expect(radio(page, 'Shake ice', 'With ice')).toHaveAttribute('aria-checked', 'false');
      await page.getByTestId('guest-submit').click();
      await expect(page.getByTestId('guest-ice-error'), 'ice is required while the centre offers it').toBeVisible({ timeout: 5_000 });
      expect(await activeVisitsAt(center.id)).toEqual([]);
      await radio(page, 'Shake ice', 'With ice').click();
      await page.getByTestId('guest-submit').click();
      await expect(page.getByText(TITLE_DONE, { exact: true })).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('guest-done').click();
      const v = await activeVisitsAt(center.id);
      expect(v.length).toBe(1);
      const shake = (await ordersOf(v[0]!.id)).find((o) => o.kind === 'shake');
      expect(shake?.ice_label, 'ice snapshotted on the shake (D-68)').toBe('With ice');
    } finally {
      await endVisits(center, staff);
    }
  });

  test('UX-AC-W3: the guest sheet is a dialog; its radio groups take the arrow keys (select, focus, aria-checked)', async ({ page }, info) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.skip(info.project.name === 'web-app-webkit', 'WebKit skips buttons on Tab by default');
    const center = await staffCenter({ rich: true });
    const staff = await poolStaffAt([center]);
    try {
      await signInToQueue(page, staff, center.name);
      const add = page.getByTestId('queue-add-guest');
      await add.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByText(TITLE, { exact: true })).toBeVisible({ timeout: 10_000 });
      // Radios first (the dialog check ends with Esc).
      await radio(page, 'Tea flavor', 'Ginger').click();
      await radio(page, 'Tea flavor', 'Ginger').focus();
      await page.keyboard.press('ArrowDown');
      await expect(radio(page, 'Tea flavor', 'Lemon'), 'ArrowDown selects the next flavour').toHaveAttribute('aria-checked', 'true');
      await expect(radio(page, 'Tea flavor', 'Lemon')).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(radio(page, 'Tea flavor', 'Ginger')).toHaveAttribute('aria-checked', 'true');
      // Re-open fresh so focus starts on the title, then the dialog contract.
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('guest-sheet')).toHaveCount(0, { timeout: 5_000 });
      await add.focus();
      await page.keyboard.press('Enter');
      // The sheet reads its menu on every open: wait for the choices (no focus change) so Tab never walks a list
      // that is re-rendering (desktop flake in red run 51553814482: focus left the sheet at Tab #5 while it loaded).
      await expect(radio(page, 'Tea flavor', 'Ginger')).toBeVisible({ timeout: 10_000 });
      await expectDialog(page, { titleText: TITLE, trigger: add });
      expect(await activeVisitsAt(center.id), 'no guest visit was created').toEqual([]);
    } finally {
      await endVisits(center, staff);
    }
  });
});
