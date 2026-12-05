// 03 A1 characterization (spec Test strategy §2; plan step A1). Expected GREEN on current code: locks in the 02 copy of
// the Add staff / Add center admin dialogs and the person-detail Reset PIN consequence before 03 changes nearby code
// (A11 adds the `member` variant of AddPersonDialog with a consent box; A14 adds a sentence to the staff Reset PIN
// dialog). The Reset PIN text is asserted with toContainText (never exact), so A14's added sentence keeps it green.
// Read-only: every dialog is opened and cancelled; nothing is submitted. CA …0003 ("E2E Admin", center_admin at
// "E2E Center") and PA …0004 reuse auth.setup's storageState (0 pin-login calls). Fixture data only (docs/test-data.md):
// E2E Center, E2E Staff (…00002). No service key needed. Not @smoke (needs the setup project's signed-in state).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { storageFor } from './helpers';

const CENTER = 'E2E Center';
const PIN_HELP = "Hand this over in person. They must change it at first sign-in. It doesn't expire.";
const RESET_BODY_02 = 'Their current PIN stops working and they are signed out. They sign in with a new temporary PIN and must change it.';

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.getByRole('dialog');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The 02 Add-person form: Full name, +91 Phone, prefilled Temporary PIN + "New suggestion", helper, Add/Cancel, no consent box. */
async function expectAddPersonForm(d: Locator) {
  await expect(d.getByLabel('Full name')).toBeVisible();
  await expect(d.getByLabel('Full name')).toHaveValue('');
  await expect(d.getByLabel('Phone')).toBeVisible();
  await expect(d.getByLabel('Phone')).toHaveAttribute('type', 'tel');
  await expect(d).toContainText('+91');
  const pin = d.getByLabel('Temporary PIN');
  await expect(pin, 'temporary PIN prefilled by suggestPin()').toHaveValue(/^\d{6}$/);
  await expect(pin).toHaveAttribute('maxlength', '6');
  await expect(d.getByRole('button', { name: 'New suggestion', exact: true })).toBeVisible();
  await expect(d.getByText(PIN_HELP, { exact: true }), 'Temporary PIN helper copy').toBeVisible();
  await expect(pin, 'helper is the PIN field description').toHaveAccessibleDescription(PIN_HELP);
  await expect(d.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
  await expect(d.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await expect(d.getByRole('checkbox'), 'no consent checkbox in the staff / center admin variant').toHaveCount(0);
  await expect(d).not.toContainText(/privacy notice/i);
}

test.describe('char: Add staff / Reset PIN (center admin …0003, storageState)', () => {
  test.use({ storageState: storageFor('ca') });

  test('char: Add staff dialog – title, fields, helper copy, no consent checkbox', async ({ page }) => {
    await page.goto('/console/staff');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expect(page.getByText(`Center: ${CENTER}`, { exact: true })).toBeVisible();
    await main(page).getByRole('button', { name: '+ Add staff', exact: true }).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: `Add staff at ${CENTER}`, exact: true })).toBeVisible();
    await expectAddPersonForm(d);
    await d.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(d).toHaveCount(0);
  });

  test('char: person detail Reset PIN consequence contains the 02 text', async ({ page }) => {
    await page.goto('/console/staff');
    await expect(page.getByText(`Center: ${CENTER}`, { exact: true })).toBeVisible();
    await main(page)
      .getByRole('row')
      .filter({ hasText: 'E2E Staff' })
      .getByRole('link', { name: new RegExp(`${esc('E2E Staff')}$`) })
      .click();
    await expect(page).toHaveURL(/\/console\/people\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: 'E2E Staff', exact: true })).toBeVisible();
    await main(page).getByRole('button', { name: 'Reset PIN for E2E Staff', exact: true }).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: 'Reset PIN for E2E Staff?', exact: true })).toBeVisible();
    await expect(d).toContainText(RESET_BODY_02);
    await expect(d.getByLabel('Reason')).toBeVisible();
    await expect(d.getByLabel('Temporary PIN')).toHaveValue(/^\d{6}$/);
    await d.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(d).toHaveCount(0);
  });
});

test.describe('char: Add center admin (platform admin …0004, storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test('char: Add center admin dialog (PA) – same', async ({ page }) => {
    await page.goto('/console/centers/e2e-center');
    await expect(page.getByRole('heading', { level: 1, name: CENTER, exact: true })).toBeVisible();
    await main(page).getByRole('button', { name: '+ Add center admin', exact: true }).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: 'Add center admin', exact: true })).toBeVisible();
    await expectAddPersonForm(d);
    await d.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(d).toHaveCount(0);
  });
});
