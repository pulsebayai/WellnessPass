// 14-B pw-web B2 (batch W-STAFF; plan-14B R20, R25; ux §0.3, §0.9; Maestro parity `signin-staff`,
// `staff-center-chooser`, `staff-multi-center`): staff sign-in and the centre chooser on the web app.
//   - signin-staff: pool staff with one centre signs in and lands on that centre's Queue (no chooser);
//   - staff-center-chooser: two centres → "Choose your center" (title "Wellness Pass", ux §0.9); a click on a row opens
//     that centre's Queue (title "Queue · Wellness Pass", R25); "Change center" opens the chooser with the current centre
//     checked; choosing the other centre switches the Queue; "Close" keeps it;
//   - R20 keyboard: the rows are radios with `aria-checked` (none checked on a first choice, the current centre in the
//     Change variant); arrows move focus ONLY (a row commits on Enter or a click, so an arrow never opens a Queue);
//     exactly one row in the Tab order; Enter on the focused row opens that centre's Queue;
//   - staff-multi-center: a revoked second role while the chooser shows → after the next foreground read the one
//     remaining centre's Queue opens.
// Red at the B2 test commit (expected): Queue title, chooser `aria-checked`, roving tabindex, arrows inert.
// Green on arrival (expected, recorded): sign-in, click choice, Change/Close, the revoked-role read.
// Data: pool staff (staff roles, no membership) at fresh throwaway centres; no visit, no ledger row. Service key only.
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { activeAssignments, deactivateThrowawayCenters, hasServiceKey, pinLoginBudget, revokeRole } from '../test-utils/admin-db';
import { setVisibility } from './test-utils/member';
import { CHOOSER_H1, STAFF_TITLES, poolStaffAt, signInToChooser, signInToQueue, staffCenter, tab, focusedInfo } from './test-utils/staff';

const NEEDS_KEY = 'needs a service key for pool staff at throwaway centres (local stack and hosted dev only)';

/** Chooser rows (role radio), named "<centre>, Staff" (no location at throwaway centres). */
const row = (page: Page, centerName: string) => page.getByRole('radio', { name: `${centerName}, Staff`, exact: true });
const rowAttrs = (page: Page) =>
  page.getByRole('radio').evaluateAll((els) => els.map((e) => ({ name: e.getAttribute('aria-label'), checked: e.getAttribute('aria-checked'), tabindex: e.getAttribute('tabindex') })));

test.describe('web staff sign-in and centre chooser (14-B B2; Maestro signin-staff, staff-center-chooser, staff-multi-center; R20, R25) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(6);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('parity signin-staff: one centre → its Queue at once (no chooser); the counter tabs show', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    await signInToQueue(page, staff, center.name);
    await expect(page.getByText(CHOOSER_H1, { exact: true })).toHaveCount(0);
    await expect(tab(page, 'shake')).toBeVisible();
    await expect(tab(page, 'postserve')).toBeVisible();
  });

  test('parity staff-center-chooser: chooser (title "Wellness Pass") → click a centre → its Queue ("Queue · Wellness Pass"); Change shows it checked; switch; Close', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const a = await staffCenter();
    const b = await staffCenter();
    const staff = await poolStaffAt([a, b]);
    await signInToChooser(page, staff);
    await expect(page, 'chooser = staff home title (ux §0.9)').toHaveTitle(STAFF_TITLES.home);
    await expect(row(page, a.name)).toBeVisible();
    await expect(row(page, b.name)).toBeVisible();
    await expect(tab(page, 'tea')).toHaveCount(0);

    await row(page, b.name).click();
    await expect(tab(page, 'tea')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(b.name, { exact: true }).first()).toBeVisible();
    await expect(page, 'Queue title after the choice (R25)').toHaveTitle(STAFF_TITLES.queue, { timeout: 10_000 });

    const change = page.getByRole('button', { name: 'Change center', exact: true });
    await change.click();
    await expect(page.getByText(CHOOSER_H1, { exact: true })).toBeVisible();
    await expect(row(page, b.name), 'Change: the current centre is checked (aria-checked, R20)').toHaveAttribute('aria-checked', 'true');
    await expect(row(page, a.name)).toHaveAttribute('aria-checked', 'false');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByText(CHOOSER_H1, { exact: true })).toHaveCount(0);
    await expect(page.getByText(b.name, { exact: true }).first()).toBeVisible();

    await change.click();
    await row(page, a.name).click();
    await expect(page.getByText(CHOOSER_H1, { exact: true })).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByText(a.name, { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(b.name, { exact: true })).toHaveCount(0);
    await expect(page).toHaveTitle(STAFF_TITLES.queue);
  });

  test('R20 chooser keyboard: radios with aria-checked; one row in the Tab order; arrows move focus only (no Queue opens); Enter opens the focused centre', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const a = await staffCenter();
    const b = await staffCenter();
    const staff = await poolStaffAt([a, b]);
    await signInToChooser(page, staff);
    // Rows sorted by name (StaffCenterChooser); a first choice checks none.
    const names = [a.name, b.name].sort((x, y) => x.localeCompare(y));
    expect(await rowAttrs(page), 'first choice: none checked; only the first row is a Tab stop (R20)').toEqual([
      { name: `${names[0]}, Staff`, checked: 'false', tabindex: '0' },
      { name: `${names[1]}, Staff`, checked: 'false', tabindex: '-1' },
    ]);
    // B2 red-run fix (51565256382): the chooser moves focus to its heading 150 ms after it appears (FOCUS_DELAY_MS);
    // wait for that before focusing a row, so the heading focus cannot land between the arrow presses.
    await expect
      .poll(() => page.evaluate(() => (document.activeElement?.textContent ?? '').trim()), { message: 'the chooser heading takes focus first', timeout: 5_000 })
      .toBe(CHOOSER_H1);
    await row(page, names[0]!).focus();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, names[1]!), 'ArrowDown moves focus to the next centre').toBeFocused();
    await page.waitForTimeout(800);
    await expect(page.getByText(CHOOSER_H1, { exact: true }), 'an arrow never commits (no Queue opens)').toBeVisible();
    await expect(tab(page, 'tea')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(row(page, names[0]!), 'ArrowDown wraps to the first centre').toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(row(page, names[1]!), 'ArrowUp wraps to the last centre').toBeFocused();
    const f = await focusedInfo(page);
    expect(f.role).toBe('radio');
    await page.keyboard.press('Enter');
    await expect(tab(page, 'tea'), 'Enter commits the focused centre').toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(names[1]!, { exact: true }).first()).toBeVisible();
  });

  test('parity staff-multi-center: the second role revoked while the chooser shows → next foreground read opens the remaining centre\'s Queue', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const a = await staffCenter();
    const b = await staffCenter();
    const staff = await poolStaffAt([a, b]);
    await signInToChooser(page, staff);
    const roleB = (await activeAssignments(staff.id)).find((r) => r.center_id === b.id);
    expect(roleB, 'the role at centre B').toBeTruthy();
    await revokeRole(roleB!.id);
    await setVisibility(page, 'hidden');
    await setVisibility(page, 'visible');
    await expect(tab(page, 'tea')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(a.name, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(CHOOSER_H1, { exact: true })).toHaveCount(0);
  });
});
