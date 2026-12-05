// 02 step 23 — web Staff actions, center admin (AC-26 Staff part, AC-33, AC-34; UX-AC-10/11/13/14/26 first half,
// UX-AC-12 remove/reset reasons; spec UX §0, §4a, §4b, §10). Writes go through Next server actions that call
// console-admin server-to-server (A-35/A-36).
// CA …0003 ("E2E Admin", center_admin at "E2E Center") reuses auth.setup's storageState (0 pin-login calls).
// One paced pin-login call: UX-AC-11's existing account proves its own PIN still signs in (T-2).
// Data (spec Test strategy §5, docs/test-data.md): every person this file adds, removes or resets is a throwaway
// +91 90000 5xxxx account named `E2E Tmp …`, deleted in afterAll (admin-db) and by global-teardown (run ledger); their
// role rows at "E2E Center" go with them. Fixture users, roles and PINs are never changed. Every case needs the
// service key (local and hosted dev only): without it (staging) nothing could be cleaned up, so the cases skip.
// Not @smoke: writes data.
import { expect, test, type Page, type Request } from '@playwright/test';
import { STORAGE } from './global-setup';
import { formAlert, PHONES, signInPaced, storageFor } from './helpers';
import { isOurRequest } from './test-utils/requests';
import {
  activeAssignments,
  assignRole,
  auditRowsFor,
  createThrowawayUser,
  deleteThrowawayUsers,
  fixtureCenterId,
  fixtureUserId,
  hasServiceKey,
  mustChangePin,
  pinLoginBudget,
  runId,
  throwawayPhone,
  trackUserByPhone,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for throwaway people and DB checks (local and dev only)';
const CENTER = 'E2E Center';
const REASON_COPY = 'Enter a reason (at least 3 characters).';
const HAND_OVER = "Hand over this temporary PIN in person. It won't be shown again. They must change it at first sign-in.";
const EXISTING = 'Existing Wellness Pass account, they keep their current PIN.';
const REMOVE_BODY = 'They lose access here at once. Their account and other centers are not affected.';
const RESET_BODY = 'Their current PIN stops working and they are signed out. They sign in with a new temporary PIN and must change it.';
const LOCKOUT_CLEARED = 'Any lockout is cleared.';
const MANAGED = 'Managed by platform admin';
const REJECTED = 'This console is for center admins.';
/** A full fixture or throwaway number, spaced or not (UX-AC-13). */
const FULL_PHONE = /90000\s?\d{5}/;
/** Six digits rendered one by one ("4 8 2 9 1 7"): the one-time PIN panel's format. */
const SPACED_PIN = /\b\d \d \d \d \d \d\b/;

test.use({ storageState: storageFor('ca') });

// ---------- names ----------

let seq = 0;
/** `E2E Tmp <runId> staff <n>`; the random part survives a worker restart. */
function tmpPerson(): string {
  seq += 1;
  return `E2E Tmp ${runId()} staff ${Math.floor(Math.random() * 9000) + 1000}${seq}`;
}

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.getByRole('dialog');
const row = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });
const addStaffButton = (page: Page) => main(page).getByRole('button', { name: '+ Add staff' });

/** Staff page of the CA's only center, with its "+ Add staff" action (spec UX §4b). */
async function openStaff(page: Page) {
  await page.goto('/console/staff');
  await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
  await expect(page.getByText(`Center: ${CENTER}`, { exact: true })).toBeVisible();
  await expect(addStaffButton(page)).toBeVisible();
}

/** Records every non-GET/HEAD request (server actions are POSTs) until stop(). */
function watchMutations(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

/** Opens "+ Add staff", fills name and phone (local 10 digits), keeps the suggested PIN. Returns the PIN. */
async function fillAddStaff(page: Page, name: string, local: string): Promise<string> {
  await addStaffButton(page).click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: `Add staff at ${CENTER}` })).toBeVisible();
  await d.getByLabel('Full name').fill(name);
  await d.getByLabel('Phone').fill(local);
  const pinField = d.getByLabel('Temporary PIN');
  await expect(pinField, 'temporary PIN prefilled by suggestPin()').toHaveValue(/^\d{6}$/);
  return pinField.inputValue();
}

/** Row action → confirm dialog; a 2-character reason is refused with no request sent (UX-AC-12), then the valid one. */
async function confirmRowAction(
  page: Page,
  o: { name: string; trigger: RegExp; heading: string; body: string; submit: string; reason: string },
) {
  await row(page, o.name).getByRole('button', { name: o.trigger }).click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: o.heading })).toBeVisible();
  await expect(d).toContainText(o.body);
  const reason = d.getByLabel('Reason');
  await expect(reason).toHaveAttribute('maxlength', '200');
  const watch = watchMutations(page);
  try {
    await reason.fill('ab');
    await d.getByRole('button', { name: o.submit, exact: true }).click();
    await expect(d.getByText(REASON_COPY, { exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    expect(watch.seen, 'no request sent for a 2-character reason').toEqual([]);
  } finally {
    watch.stop();
  }
  await reason.fill(o.reason);
  return d;
}

/** Page HTML (server response + live DOM) and RSC payload of /console/staff must hold no full number (AC-34). */
async function expectNoFullPhoneOnStaffPage(page: Page, when: string) {
  const res = await page.goto('/console/staff');
  expect(res?.status(), `${when}: status`).toBe(200);
  await expect(addStaffButton(page)).toBeVisible();
  const html = (await res!.text()) + (await page.content());
  expect(html.match(FULL_PHONE), `${when}: HTML holds no full phone`).toBeNull();
  const rsc = await page.request.get('/console/staff', { headers: { RSC: '1' } });
  const payload = await rsc.text();
  expect(payload.match(FULL_PHONE), `${when}: RSC payload holds no full phone`).toBeNull();
}

test.describe('Staff actions: center admin …0003 at E2E Center (storageState)', () => {
  test.beforeAll(async () => {
    // UX-AC-11: the existing account signs in once.
    await pinLoginBudget.prepare(1);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deleteThrowawayUsers();
  });

  test('UX-AC-10: add a new phone → one-time PIN panel with hand-over text; after Done the PIN is nowhere in the DOM', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const name = tmpPerson();
    const phone = throwawayPhone();
    await openStaff(page);
    const pin = await fillAddStaff(page, name, phone.slice(3));
    const spaced = pin.split('').join(' ');
    const d = dialog(page);
    try {
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(d.getByRole('heading', { name: `${name} can now sign in.` })).toBeVisible();
      await expect(d).toContainText(spaced);
      await expect(d).toContainText(HAND_OVER);
      await expect(d).toContainText(`+91 •••••• ${phone.slice(-4)}`);
      await d.getByRole('button', { name: 'Done' }).click();
      await expect(d).toHaveCount(0);
    } finally {
      await trackUserByPhone(phone);
    }

    await expect(row(page, name), 'new staff row').toHaveCount(1);
    await expect(row(page, name)).toContainText(/!\s*Must set PIN/);
    for (const when of ['after Done', 'after reload']) {
      if (when === 'after reload') await page.reload();
      await expect(row(page, name)).toHaveCount(1);
      const html = await page.content();
      expect(html.includes(pin), `${when}: PIN not in the DOM (AC-33)`).toBe(false);
      expect(html.includes(spaced), `${when}: spaced PIN not in the DOM`).toBe(false);
      expect(html.includes(HAND_OVER), `${when}: the panel does not come back`).toBe(false);
    }

    const userId = await trackUserByPhone(phone);
    expect(userId, 'account created').not.toBeNull();
    expect(await activeAssignments(userId!)).toEqual([{ id: expect.any(String), role: 'staff', center_id: centerId }]);
    expect(await mustChangePin(userId!), 'temporary PIN pending').toBe(true);
    const audit = await auditRowsFor(userId!);
    expect(audit.map((a) => [a.action, a.actor_id, a.actor_role, a.center_id])).toEqual([
      ['account.created', await fixtureUserId(PHONES.admin), 'center_admin', centerId],
    ]);
  });

  test('UX-AC-11: existing phone → "Existing Wellness Pass account, they keep their current PIN.", no PIN shown; their PIN still signs in', async ({ page, browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const existing = await createThrowawayUser(); // member-only account with the fixture PIN
    await openStaff(page);
    // A different typed name and the suggested PIN are both discarded for an existing account.
    const typedName = tmpPerson();
    const typedPin = await fillAddStaff(page, typedName, existing.local);
    const d = dialog(page);
    await d.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(d.getByRole('heading', { name: EXISTING })).toBeVisible();
    await expect(d).not.toContainText(typedPin);
    await expect(d).not.toContainText(typedPin.split('').join(' '));
    expect((await d.textContent()) ?? '', 'no spaced PIN in the panel').not.toMatch(SPACED_PIN);
    await expect(d).not.toContainText('can now sign in');
    await expect(d).not.toContainText(HAND_OVER);
    await d.getByRole('button', { name: 'Done' }).click();
    await expect(d).toHaveCount(0);

    // Listed under their own name, not the typed one; their PIN is not pending.
    await expect(row(page, existing.name), 'listed under the account name').toHaveCount(1);
    await expect(row(page, existing.name)).toContainText(/●\s*Active/);
    await expect(row(page, typedName), 'typed name discarded').toHaveCount(0);
    expect((await page.content()).includes(typedPin), 'typed PIN not in the DOM').toBe(false);

    const assignments = await activeAssignments(existing.id);
    expect(assignments).toEqual([{ id: expect.any(String), role: 'staff', center_id: centerId }]);
    expect(await mustChangePin(existing.id), 'PIN unchanged, nothing pending').toBe(false);
    expect(await auditRowsFor(existing.id), 'no account.created for an existing account').toEqual([]);
    const audit = await auditRowsFor(assignments[0]!.id);
    expect(audit.map((a) => [a.action, a.actor_role, a.center_id])).toEqual([['role.assigned', 'center_admin', centerId]]);

    // Their existing PIN still signs in (1 paced call): a correct PIN for a staff-only account reaches the admission
    // check and gets the console rejection, never "Phone or PIN is incorrect." or a PIN change.
    const context = await browser.newContext({ storageState: STORAGE });
    try {
      const other = await context.newPage();
      const outcome = await signInPaced(other, existing.local, pinLoginBudget);
      expect(outcome).toBe('alert');
      await expect(formAlert(other)).toHaveText(REJECTED);
      await expect(other.getByText('Set a new PIN')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('remove with reason → row gone, toast "<name> removed from E2E Center."', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const person = await createThrowawayUser();
    const assignmentId = await assignRole(person.id, 'staff', centerId);
    await openStaff(page);
    await expect(row(page, person.name)).toHaveCount(1);

    const d = await confirmRowAction(page, {
      name: person.name,
      trigger: /^Remove/,
      heading: `Remove ${person.name} from ${CENTER}?`,
      body: REMOVE_BODY,
      submit: 'Remove',
      reason: 'E2E left the center',
    });
    await d.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByText(`${person.name} removed from ${CENTER}.`, { exact: true })).toBeVisible();
    await expect(d).toHaveCount(0);
    await expect(row(page, person.name), 'row gone').toHaveCount(0);
    await page.reload();
    await expect(addStaffButton(page)).toBeVisible();
    await expect(row(page, person.name), 'still gone after reload').toHaveCount(0);

    expect(await activeAssignments(person.id)).toEqual([]);
    const audit = await auditRowsFor(assignmentId);
    expect(audit.map((a) => [a.action, a.actor_role, a.center_id, a.reason])).toEqual([
      ['role.removed', 'center_admin', centerId, 'E2E left the center'],
    ]);
  });

  test('reset PIN with reason → panel with the new PIN + "Any lockout is cleared.", row "! Must set PIN" (UX-AC-26 first half)', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const person = await createThrowawayUser();
    await assignRole(person.id, 'staff', centerId);
    await openStaff(page);
    await expect(row(page, person.name)).toContainText(/●\s*Active/);

    const d = await confirmRowAction(page, {
      name: person.name,
      trigger: /^Reset PIN/,
      heading: `Reset PIN for ${person.name}?`,
      body: RESET_BODY,
      submit: 'Reset PIN',
      reason: 'E2E forgot PIN',
    });
    const pinField = d.getByLabel('Temporary PIN');
    await expect(pinField, 'temporary PIN prefilled by suggestPin()').toHaveValue(/^\d{6}$/);
    const pin = await pinField.inputValue();
    const spaced = pin.split('').join(' ');
    await d.getByRole('button', { name: 'Reset PIN', exact: true }).click();
    await expect(d.getByRole('heading', { name: `New temporary PIN for ${person.name}` })).toBeVisible();
    await expect(d).toContainText(spaced);
    await expect(d).toContainText(LOCKOUT_CLEARED);
    await d.getByRole('button', { name: 'Done' }).click();
    await expect(d).toHaveCount(0);

    await expect(row(page, person.name)).toContainText(/!\s*Must set PIN/);
    await page.reload();
    await expect(row(page, person.name), 'flag persists after reload').toContainText(/!\s*Must set PIN/);
    const html = await page.content();
    expect(html.includes(pin), 'PIN not in the DOM after Done (AC-33)').toBe(false);
    expect(html.includes(spaced), 'spaced PIN not in the DOM after Done').toBe(false);

    expect(await mustChangePin(person.id)).toBe(true);
    const audit = await auditRowsFor(person.id);
    expect(audit.map((a) => [a.action, a.actor_role, a.center_id, a.reason])).toEqual([
      ['account.pin_reset', 'center_admin', centerId, 'E2E forgot PIN'],
    ]);
  });

  test('CA sees "Managed by platform admin" on center admin rows and "You" on own row, no actions there; staff rows have actions', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const otherAdmin = await createThrowawayUser();
    await assignRole(otherAdmin.id, 'center_admin', centerId);
    const staff = await createThrowawayUser();
    await assignRole(staff.id, 'staff', centerId);
    await openStaff(page);

    const managed = row(page, otherAdmin.name);
    await expect(managed).toHaveCount(1);
    await expect(managed).toContainText('Center admin');
    await expect(managed).toContainText(MANAGED);
    await expect(managed.getByRole('button'), 'no actions on a center admin row').toHaveCount(0);

    const own = main(page).getByRole('row').filter({ hasText: 'E2E Admin' });
    await expect(own).toHaveCount(1);
    await expect(own.getByText('You', { exact: true })).toBeVisible();
    await expect(own.getByRole('button'), 'no actions on own row').toHaveCount(0);

    const staffRow = row(page, staff.name);
    await expect(staffRow).not.toContainText(MANAGED);
    await expect(staffRow.getByRole('button', { name: /^Reset PIN/ })).toBeVisible();
    await expect(staffRow.getByRole('button', { name: /^Remove/ })).toBeVisible();
  });

  test('UX-AC-14: double click on Add → exactly 1 assignment and 1 audit row', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const name = tmpPerson();
    const phone = throwawayPhone();
    await openStaff(page);
    await fillAddStaff(page, name, phone.slice(3));
    const d = dialog(page);
    try {
      // The DB counts are the proof (a second request reusing the dialog's idempotency key is also "one mutation").
      await d.getByRole('button', { name: 'Add', exact: true }).dblclick();
      await expect(d.getByRole('heading', { name: `${name} can now sign in.` })).toBeVisible();
      // Let a stray second submit reach the server before counting.
      await page.waitForTimeout(1_500);
    } finally {
      await trackUserByPhone(phone);
    }
    await d.getByRole('button', { name: 'Done' }).click();
    await expect(row(page, name)).toHaveCount(1);

    const userId = await trackUserByPhone(phone);
    expect(userId, 'account created').not.toBeNull();
    expect(await activeAssignments(userId!), 'exactly 1 assignment').toEqual([
      { id: expect.any(String), role: 'staff', center_id: centerId },
    ]);
    expect((await auditRowsFor(userId!)).map((a) => a.action), 'exactly 1 audit row').toEqual(['account.created']);
  });

  test('UX-AC-13: Staff list, panel and toast: page HTML and RSC payload contain no full number', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const name = tmpPerson();
    const phone = throwawayPhone();
    await openStaff(page);
    await expectNoFullPhoneOnStaffPage(page, 'before add');

    await fillAddStaff(page, name, phone.slice(3));
    const d = dialog(page);
    try {
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(d.getByRole('heading', { name: `${name} can now sign in.` })).toBeVisible();
      expect((await page.content()).match(FULL_PHONE), 'panel open: no full phone in the DOM').toBeNull();
      await d.getByRole('button', { name: 'Done' }).click();
      await expect(d).toHaveCount(0);
    } finally {
      await trackUserByPhone(phone);
    }
    await expect(row(page, name)).toContainText(`+91 •••••• ${phone.slice(-4)}`);
    expect((await page.content()).match(FULL_PHONE), 'list after Done: no full phone in the DOM').toBeNull();
    await expectNoFullPhoneOnStaffPage(page, 'with the new row');

    const r = await confirmRowAction(page, {
      name,
      trigger: /^Remove/,
      heading: `Remove ${name} from ${CENTER}?`,
      body: REMOVE_BODY,
      submit: 'Remove',
      reason: 'E2E cleanup',
    });
    await r.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByText(`${name} removed from ${CENTER}.`, { exact: true })).toBeVisible();
    expect((await page.content()).match(FULL_PHONE), 'toast shown: no full phone in the DOM').toBeNull();
  });
});
