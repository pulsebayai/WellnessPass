// 02 step 32 — reachable console error copy through the real dialogs (UX-AC-25; UX-AC-16 web; spec UX §10, A-9 (1)).
// Each reachable code is driven through its real dialog, so a missing errorCopy() context field or a wrong location
// fails here: the exact §10 copy, the "!" icon (FieldError), at the §10 location (under its field, linked by
// aria-describedby and aria-invalid, focus moved to it; or in the dialog alert line), one non-empty alert announced in
// the dialog, and values kept (§10 clears only on Set new PIN, covered in pin-change.spec).
// Codes: slug_taken (server), already_assigned with and without the "Remove that role first" suffix (server),
// reason_required (Deactivate, Reactivate, Remove, Reset PIN: client check, nothing sent), weak_pin (Add staff and
// Reset PIN Temporary PIN field: client check, nothing sent), center_inactive (server: the center is deactivated via
// admin-db while the Add dialog is open; platform-admin copy). The center-admin center_inactive copy is not reachable
// from the console (a center admin whose only center is deactivated loses console access first).
// Data (docs/test-data.md): throwaway +91 90000 5xxxx people named `E2E Tmp …` and e2e-tmp-<runId>-<n> centers via
// admin-db; users deleted and centers deactivated in afterAll and by global-teardown. Fixture users, roles and centers
// are never changed (slug_taken only *types* the fixture identifier; nothing is created). Every case except slug_taken
// needs the service key (local + dev) and skips on staging. 0 pin-login / pin-change calls. Not @smoke: may write.
import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { storageFor } from './helpers';
import { isOurRequest } from './test-utils/requests';
import {
  assignRole,
  centerNameExists,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  fixtureCenterId,
  hasServiceKey,
  runId,
  setCenterActive,
  throwawayPhone,
  trackUserByPhone,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for throwaway people and centers (local and dev only)';

// §10 copy.
const SLUG_TAKEN = 'This identifier is already used. Try another.';
const REASON = 'Enter a reason (at least 3 characters).';
const WEAK = 'Choose a less obvious PIN.';
const alreadyAssigned = (center: string, suffix: boolean) =>
  `This person is already staff at ${center}.${suffix ? ' Remove that role first to change it.' : ''}`;
const centerInactivePa = (center: string) => `${center} is inactive. Reactivate it before adding people.`;

// ---------- helpers ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.locator('dialog[open]');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let seq = 0;
const tmpName = (kind: string) => `E2E Tmp ${runId()} ${kind} ${Math.floor(Math.random() * 9000) + 1000}${++seq}`;

/** Records every non-GET/HEAD request (server actions are POSTs) until stop(). */
function watchMutations(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

/** The copy with the "!" icon right before it, as one element (FieldError: icon + text). */
const bang = (scope: Locator, copy: string) => scope.getByText(new RegExp(`^!\\s*${esc(copy)}$`)).first();

/** Exactly one non-empty alert in the dialog (UX-AC-16 summary, or the dialog alert line). */
async function expectOneAlert(d: Locator, contains?: string) {
  const alerts = d.getByRole('alert').filter({ hasText: /\S/ });
  await expect(alerts, 'one non-empty alert announced in the dialog').toHaveCount(1);
  if (contains) await expect(alerts.first()).toContainText(contains);
}

/** Field error (UX-AC-16): "!" + exact copy under the field, aria-describedby + aria-invalid, focus on the field. */
async function expectFieldError(d: Locator, field: Locator, copy: string) {
  const err = bang(d, copy);
  await expect(err, `"!" + "${copy}"`).toBeVisible();
  await expect
    .poll(
      () =>
        field.evaluate((el) =>
          (el.getAttribute('aria-describedby') ?? '')
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' | '),
        ),
      { message: 'error linked by aria-describedby' },
    )
    .toContain(copy);
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field, 'focus moves to the invalid field').toBeFocused();
  const [f, e] = [await field.boundingBox(), await err.boundingBox()];
  expect(f && e && e.y >= f.y + f.height - 1, 'error shown under its field').toBe(true);
  await expectOneAlert(d);
}

/** Dialog alert line: one role="alert" holding "!" + exact copy. */
async function expectDialogAlert(d: Locator, copy: string) {
  await expect(bang(d, copy), `"!" + "${copy}"`).toBeVisible();
  await expectOneAlert(d, copy);
  await expect(d.getByRole('alert').filter({ hasText: /\S/ }).first()).toHaveText(new RegExp(`^!\\s*${esc(copy)}(\\s*Reload)?$`));
}

/** Opens a reason dialog, types a 2-character reason (and optional extra fills), submits; nothing must be sent. */
async function submitShortReason(page: Page, trigger: Locator, heading: string, submit: string, extra?: (d: Locator) => Promise<void>) {
  await trigger.click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  const reason = d.getByLabel('Reason');
  await reason.fill('ab');
  if (extra) await extra(d);
  const watch = watchMutations(page);
  try {
    await d.getByRole('button', { name: submit, exact: true }).click();
    await expectFieldError(d, reason, REASON);
    await expect(reason, 'reason kept').toHaveValue('ab');
    await page.waitForTimeout(500);
    expect(watch.seen, 'nothing sent for a 2-character reason').toEqual([]);
  } finally {
    watch.stop();
  }
  return d;
}

// ---------- platform admin ----------

test.describe('§10 copy in platform-admin dialogs (…0004, storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (!hasServiceKey()) return;
    await deleteThrowawayUsers();
    await deactivateThrowawayCenters();
  });

  test('slug_taken → "!" + copy under Identifier, linked, focused; summary alert; values kept; nothing created', async ({ page }) => {
    const name = tmpName('slug');
    await page.goto('/console/centers');
    await main(page).getByRole('button', { name: '+ New center', exact: true }).click();
    const d = dialog(page);
    await d.getByLabel('Name', { exact: true }).fill(name);
    const identifier = d.getByLabel('Identifier');
    await identifier.fill('e2e-center'); // the seeded fixture identifier: always taken
    await d.getByRole('button', { name: 'Create center', exact: true }).click();
    await expectFieldError(d, identifier, SLUG_TAKEN);
    await expect(d.getByRole('alert').filter({ hasText: /\S/ })).toHaveText('Fix 1 field to continue.');
    await expect(d.getByLabel('Name', { exact: true }), 'name kept').toHaveValue(name);
    await expect(identifier, 'identifier kept').toHaveValue('e2e-center');
    if (hasServiceKey()) expect(await centerNameExists(name), 'nothing created').toBe(false);
  });

  test('already_assigned, different role → "This person is already staff at <center>. Remove that role first to change it." in the dialog alert', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    const user = await createThrowawayUser();
    await assignRole(user.id, 'staff', center.id);
    await page.goto(`/console/centers/${center.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: center.name, exact: true })).toBeVisible();
    await main(page).getByRole('button', { name: '+ Add center admin', exact: true }).click();
    const d = dialog(page);
    const typed = tmpName('admin');
    await d.getByLabel('Full name').fill(typed);
    await d.getByLabel('Phone').fill(user.local);
    const pin = await d.getByLabel('Temporary PIN').inputValue();
    await d.getByRole('button', { name: 'Add', exact: true }).click();
    await expectDialogAlert(d, alreadyAssigned(center.name, true));
    await expect(d.getByLabel('Full name'), 'values kept').toHaveValue(typed);
    await expect(d.getByLabel('Phone')).toHaveValue(user.local);
    await expect(d.getByLabel('Temporary PIN')).toHaveValue(pin);
  });

  test('center_inactive (deactivated via admin-db while Add is open) → "<center> is inactive. Reactivate it before adding people." in the dialog alert', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    const phone = throwawayPhone();
    const typed = tmpName('admin');
    await page.goto(`/console/centers/${center.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: center.name, exact: true })).toBeVisible();
    await main(page).getByRole('button', { name: '+ Add center admin', exact: true }).click();
    const d = dialog(page);
    await d.getByLabel('Full name').fill(typed);
    await d.getByLabel('Phone').fill(phone.slice(3));
    const pin = await d.getByLabel('Temporary PIN').inputValue();
    await setCenterActive(center.id, false);
    try {
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await expectDialogAlert(d, centerInactivePa(center.name));
      await expect(d.getByLabel('Full name'), 'values kept').toHaveValue(typed);
      await expect(d.getByLabel('Phone')).toHaveValue(phone.slice(3));
      await expect(d.getByLabel('Temporary PIN')).toHaveValue(pin);
    } finally {
      expect(await trackUserByPhone(phone), 'no account created at an inactive center').toBeNull();
    }
  });

  test('reason_required on Deactivate → "!" + copy under Reason, linked, focused; one alert; nothing sent', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    await page.goto(`/console/centers/${center.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: center.name, exact: true })).toBeVisible();
    await submitShortReason(
      page,
      main(page).getByRole('button', { name: 'Deactivate center', exact: true }),
      `Deactivate ${center.name}?`,
      'Deactivate center',
    );
  });

  test('reason_required on Reactivate → "!" + copy under Reason, linked, focused; one alert; nothing sent', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    await setCenterActive(center.id, false);
    await page.goto(`/console/centers/${center.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: center.name, exact: true })).toBeVisible();
    await submitShortReason(
      page,
      main(page).getByRole('button', { name: 'Reactivate center', exact: true }),
      `Reactivate ${center.name}?`,
      'Reactivate center',
    );
  });
});

// ---------- center admin ----------

test.describe('§10 copy in center-admin dialogs (…0003 at E2E Center, storageState)', () => {
  test.use({ storageState: storageFor('ca') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deleteThrowawayUsers();
  });

  async function staffWithRow(page: Page) {
    const user = await createThrowawayUser();
    await assignRole(user.id, 'staff', await fixtureCenterId('e2e-center'));
    await page.goto('/console/staff');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    return user;
  }

  test('already_assigned, same role → "This person is already staff at E2E Center." (no suffix) in the dialog alert; values kept', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await staffWithRow(page);
    await main(page).getByRole('button', { name: '+ Add staff', exact: true }).click();
    const d = dialog(page);
    const typed = tmpName('staff');
    await d.getByLabel('Full name').fill(typed);
    await d.getByLabel('Phone').fill(user.local);
    const pin = await d.getByLabel('Temporary PIN').inputValue();
    await d.getByRole('button', { name: 'Add', exact: true }).click();
    await expectDialogAlert(d, alreadyAssigned('E2E Center', false));
    await expect(d.getByLabel('Full name'), 'values kept').toHaveValue(typed);
    await expect(d.getByLabel('Phone')).toHaveValue(user.local);
    await expect(d.getByLabel('Temporary PIN')).toHaveValue(pin);
  });

  test('weak_pin on Add staff → "!" + "Choose a less obvious PIN." under Temporary PIN, linked, focused; summary; values kept; nothing sent', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const phone = throwawayPhone();
    const typed = tmpName('staff');
    await page.goto('/console/staff');
    await main(page).getByRole('button', { name: '+ Add staff', exact: true }).click();
    const d = dialog(page);
    await d.getByLabel('Full name').fill(typed);
    await d.getByLabel('Phone').fill(phone.slice(3));
    const pinField = d.getByLabel('Temporary PIN');
    await pinField.fill('123456');
    const watch = watchMutations(page);
    try {
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await expectFieldError(d, pinField, WEAK);
      await expect(d.getByRole('alert').filter({ hasText: /\S/ })).toHaveText('Fix 1 field to continue.');
      await expect(pinField, 'temporary PIN kept (§10 clears only on Set new PIN)').toHaveValue('123456');
      await expect(d.getByLabel('Full name')).toHaveValue(typed);
      await expect(d.getByLabel('Phone')).toHaveValue(phone.slice(3));
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent for a weak PIN').toEqual([]);
    } finally {
      watch.stop();
      await trackUserByPhone(phone);
    }
  });

  test('weak_pin on Reset PIN → "!" + "Choose a less obvious PIN." under Temporary PIN, linked, focused; one alert; nothing sent', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await staffWithRow(page);
    await main(page).getByRole('button', { name: `Reset PIN for ${user.name}`, exact: true }).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: `Reset PIN for ${user.name}?`, exact: true })).toBeVisible();
    await d.getByLabel('Reason').fill('E2E weak PIN check');
    const pinField = d.getByLabel('Temporary PIN');
    await pinField.fill('123456');
    const watch = watchMutations(page);
    try {
      await d.getByRole('button', { name: 'Reset PIN', exact: true }).click();
      await expectFieldError(d, pinField, WEAK);
      await expect(pinField, 'temporary PIN kept').toHaveValue('123456');
      await expect(d.getByLabel('Reason'), 'reason kept').toHaveValue('E2E weak PIN check');
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent for a weak PIN').toEqual([]);
    } finally {
      watch.stop();
    }
  });

  test('reason_required on Remove → "!" + copy under Reason, linked, focused; one alert; nothing sent', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await staffWithRow(page);
    await submitShortReason(
      page,
      main(page).getByRole('button', { name: `Remove ${user.name}`, exact: true }),
      `Remove ${user.name} from E2E Center?`,
      'Remove',
    );
  });

  test('reason_required on Reset PIN → "!" + copy under Reason, linked, focused; one alert; nothing sent', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await staffWithRow(page);
    await submitShortReason(
      page,
      main(page).getByRole('button', { name: `Reset PIN for ${user.name}`, exact: true }),
      `Reset PIN for ${user.name}?`,
      'Reset PIN',
    );
  });
});
