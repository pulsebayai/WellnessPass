// 02 step 22 — web Centers screens, platform admin (AC-26 PA part, AC-2/AC-5 UI side; UX-AC-9, UX-AC-12 center
// part, UX-AC-21; spec UX §3a–§3c, §4a "Add center admin", §10 copy). Writes go through Next server actions that call
// console-admin server-to-server (plan step 22, A-35/A-36: the browser never calls console-admin itself).
// PA …0004 reuses auth.setup's storageState (0 pin-login calls). One paced pin-login call: UX-AC-21's throwaway
// center admin signs in after reactivation (T-2).
// Data (spec Test strategy §5): centers are created through the console (the behaviour under test) with name
// `E2E Tmp <runId> <n>` / identifier `e2e-tmp-<runId>-<n>`; the literal "E2E Center Two" only on a local stack
// (names are unique forever, so hosted runs never use it). Created centers are deactivated in afterAll (service key:
// admin-db + global-teardown ledger; no key, i.e. staging: through the console), never deleted. People use
// +91 90000 5xxxx numbers and are deleted by admin-db / global-teardown. Fixture roles and PINs are never changed.
// Not @smoke: writes data.
import { expect, test, type Page, type Request } from '@playwright/test';
import { STORAGE } from './global-setup';
import { PHONES, signInPaced, storageFor } from './helpers';
import { isOurRequest } from './test-utils/requests';
import {
  activeAssignments,
  assignRole,
  auditRowsFor,
  centerNameExists,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  fixtureUserId,
  hasServiceKey,
  mustChangePin,
  pinLoginBudget,
  runId,
  throwawayPhone,
  trackCenterBySlug,
  trackUserByPhone,
} from './test-utils/admin-db';

const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE_URL);
const NEEDS_KEY = 'needs a service key for throwaway users and DB checks (local and dev only)';
const REASON_COPY = 'Enter a reason (at least 3 characters).';
const SLUG_TAKEN_COPY = 'This identifier is already used. Try another.';
const SLUG_HELPER = "Used in the center QR and TV link. Can't be changed later.";
const INACTIVE_TEXT = "This center is inactive. Its staff and admins can't use it.";

test.use({ storageState: storageFor('pa') });

// ---------- names ----------

let seq = 0;
/** `E2E Tmp <runId> <n>` and its expected identifier `e2e-tmp-<runId>-<n>` (runId is lowercase base36). */
function tmpName(): { name: string; slug: string } {
  seq += 1;
  // Random part: the worker restarts after a failed test and its counter starts again at 1.
  const n = `${Math.floor(Math.random() * 9000) + 1000}${seq}`;
  return { name: `E2E Tmp ${runId()} ${n}`, slug: `e2e-tmp-${runId()}-${n}` };
}

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.getByRole('dialog');
const centerRow = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const newCenterButton = (page: Page) => main(page).getByRole('button', { name: '+ New center' });

// ---------- request watch: "no request sent" (UX-AC-12) ----------

/** Records every non-GET/HEAD request the page sends (server actions are POSTs) until stop(). */
function watchMutations(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

// ---------- cleanup bookkeeping ----------

/** Identifiers of every center this file created through the console. */
const createdSlugs: string[] = [];

async function track(slug: string) {
  createdSlugs.push(slug);
  if (hasServiceKey()) await trackCenterBySlug(slug);
}

/** Opens New center, types the name, keeps the suggested identifier, creates; asserts the toast. Returns the identifier. */
async function createCenterViaUi(page: Page, name: string): Promise<string> {
  await page.goto('/console/centers');
  await expect(h1(page, 'Centers')).toBeVisible();
  await newCenterButton(page).click();
  const d = dialog(page);
  await expect(d).toBeVisible();
  await d.getByLabel('Name', { exact: true }).fill(name);
  const identifier = d.getByLabel('Identifier');
  await expect(identifier).not.toHaveValue('');
  const slug = await identifier.inputValue();
  await d.getByRole('button', { name: 'Create center' }).click();
  await expect(page.getByText(`${name} created.`, { exact: true })).toBeVisible();
  await track(slug);
  return slug;
}

async function openDetail(page: Page, slug: string, name: string) {
  await page.goto(`/console/centers/${slug}`);
  await expect(h1(page, name)).toBeVisible();
}

/** Deactivate / Reactivate through the confirm dialog with a valid reason; asserts the toast. */
async function confirmWithReason(page: Page, kind: 'Deactivate' | 'Reactivate', name: string, reason: string) {
  await main(page).getByRole('button', { name: `${kind} center` }).click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: `${kind} ${name}?` })).toBeVisible();
  await d.getByLabel('Reason').fill(reason);
  await d.getByRole('button', { name: `${kind} center` }).click();
  await expect(page.getByText(`${name} ${kind === 'Deactivate' ? 'deactivated' : 'reactivated'}.`, { exact: true })).toBeVisible();
  await expect(d).toHaveCount(0);
}

test.describe('Centers screens: platform admin …0004 (storageState)', () => {
  test.beforeAll(async () => {
    // UX-AC-21: the reactivated center's admin signs in once.
    await pinLoginBudget.prepare(1);
  });

  test.afterAll(async ({ browser }) => {
    if (hasServiceKey()) {
      await deleteThrowawayUsers();
      await deactivateThrowawayCenters();
      return;
    }
    // No service key (staging): deactivate what this file created through the console itself.
    const context = await browser.newContext({ storageState: storageFor('pa') });
    const page = await context.newPage();
    try {
      for (const slug of createdSlugs.splice(0)) {
        await page.goto(`/console/centers/${slug}`);
        const deactivate = main(page).getByRole('button', { name: 'Deactivate center' });
        if (!(await deactivate.isVisible())) continue;
        await deactivate.click();
        await dialog(page).getByLabel('Reason').fill('E2E cleanup');
        await dialog(page).getByRole('button', { name: 'Deactivate center' }).click();
        await expect(dialog(page)).toHaveCount(0);
      }
    } finally {
      await context.close();
    }
  });

  test('UX-AC-9: identifier suggests e2e-center-two while typing "E2E Center Two" (hosted: e2e-tmp-<runId>-<n>)', async ({ page }) => {
    await page.goto('/console/centers');
    await expect(h1(page, 'Centers')).toBeVisible();
    await newCenterButton(page).click();
    const d = dialog(page);
    await expect(d).toBeVisible();
    await expect(d).toContainText(SLUG_HELPER);
    await expect(d.getByLabel('Location')).toBeVisible();
    await expect(d.getByLabel('Timezone')).toContainText('Asia/Kolkata (India)');

    const nameField = d.getByLabel('Name', { exact: true });
    const identifier = d.getByLabel('Identifier');
    // Local stack: the literal spec name. Hosted: names are unique forever, so the run-suffixed one.
    const t = tmpName();
    const [first, rest, expectedFirst, expected] = LOCAL
      ? ['E2E Center', ' Two', 'e2e-center', 'e2e-center-two']
      : ['E2E Tmp', t.name.slice('E2E Tmp'.length), 'e2e-tmp', t.slug];

    await nameField.pressSequentially(first);
    await expect(identifier, 'suggested while typing (first words)').toHaveValue(expectedFirst);
    await nameField.pressSequentially(rest);
    await expect(identifier, 'suggested while typing (full name)').toHaveValue(expected);
    await expect(identifier, 'the suggestion stays editable').toBeEditable();

    await d.getByRole('button', { name: 'Cancel' }).click();
    await expect(d).toHaveCount(0);
    if (!LOCAL && hasServiceKey()) expect(await centerNameExists(t.name), 'Cancel creates nothing').toBe(false);
  });

  test('taken identifier → "This identifier is already used. Try another." under Identifier; values kept, nothing created', async ({ page }) => {
    const { name } = tmpName();
    await page.goto('/console/centers');
    await newCenterButton(page).click();
    const d = dialog(page);
    await d.getByLabel('Name', { exact: true }).fill(name);
    // The seeded fixture center's identifier exists on every non-prod target.
    await d.getByLabel('Identifier').fill('e2e-center');
    await d.getByRole('button', { name: 'Create center' }).click();
    await expect(d.getByText(SLUG_TAKEN_COPY, { exact: true })).toBeVisible();
    await expect(d, 'dialog stays open').toBeVisible();
    await expect(d.getByLabel('Name', { exact: true }), 'name kept').toHaveValue(name);
    await expect(d.getByLabel('Identifier'), 'identifier kept').toHaveValue('e2e-center');
    await expect(page.getByText(`${name} created.`)).toHaveCount(0);
    if (hasServiceKey()) expect(await centerNameExists(name), 'nothing written').toBe(false);
    await d.getByRole('button', { name: 'Cancel' }).click();
    await page.goto('/console/centers');
    await expect(centerRow(page, name)).toHaveCount(0);
  });

  test('create → toast "<name> created.", row "● Active" in the list (UX-AC-9 success, AC-1 UI)', async ({ page }) => {
    // Local: the spec's literal name, unless an earlier local run already used it (names are never reused).
    const literal = LOCAL && hasServiceKey() && !(await centerNameExists('E2E Center Two'));
    const { name } = literal ? { name: 'E2E Center Two' } : tmpName();
    const slug = await createCenterViaUi(page, name);
    expect(slug, 'identifier as suggested').toBe(literal ? 'e2e-center-two' : `e2e-tmp-${runId()}-${name.split(' ').pop()}`);

    await expect(dialog(page), 'dialog closes on success').toHaveCount(0);
    const row = centerRow(page, name);
    await expect(row, 'list refreshed with the new row').toHaveCount(1);
    await expect(row).toContainText(/●\s*Active/);
    await expect(row).toContainText(slug);
    await expect(row.getByRole('link', { name: `Open ${name}` })).toBeVisible();

    if (hasServiceKey()) {
      const c = await trackCenterBySlug(slug);
      expect(c.isActive).toBe(true);
      const audit = await auditRowsFor(c.id);
      expect(audit.map((a) => [a.action, a.actor_id, a.actor_role, a.reason])).toEqual([
        ['center.created', await fixtureUserId(PHONES.platformAdmin), 'platform_admin', null],
      ]);
    }
  });

  test('UX-AC-12: empty or 2-character reason → "Enter a reason (at least 3 characters)." and no request sent; maxLength 200', async ({ page }) => {
    const { name } = tmpName();
    const slug = await createCenterViaUi(page, name);
    await openDetail(page, slug, name);
    await main(page).getByRole('button', { name: 'Deactivate center' }).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: `Deactivate ${name}?` })).toBeVisible();
    await expect(d).toContainText("Its center admins and staff lose access at once. Nothing is deleted. Members' data stays.");
    const reason = d.getByLabel('Reason');
    await expect(reason).toHaveAttribute('maxlength', '200');

    const watch = watchMutations(page);
    try {
      for (const value of ['', 'ab', '  ab  ']) {
        await reason.fill(value);
        await d.getByRole('button', { name: 'Deactivate center' }).click();
        await expect(d.getByText(REASON_COPY, { exact: true }), `reason ${JSON.stringify(value)}`).toBeVisible();
        await expect(d, 'dialog stays open').toBeVisible();
      }
      // Give a stray submit time to leave the browser before counting.
      await page.waitForTimeout(500);
      expect(watch.seen, 'no request sent for an invalid reason').toEqual([]);
    } finally {
      watch.stop();
    }

    await d.getByRole('button', { name: 'Cancel' }).click();
    await expect(d).toHaveCount(0);
    await page.reload();
    await expect(h1(page, name)).toBeVisible();
    await expect(main(page)).toContainText(/●\s*Active/);
    if (hasServiceKey()) {
      const c = await trackCenterBySlug(slug);
      expect(c.isActive, 'still active').toBe(true);
      expect((await auditRowsFor(c.id)).map((a) => a.action), 'no deactivation audited').toEqual(['center.created']);
    }
  });

  test('deactivate with reason → toast "<name> deactivated.", badge "○ Inactive" on detail and list (AC-2)', async ({ page }) => {
    const { name } = tmpName();
    const slug = await createCenterViaUi(page, name);
    await openDetail(page, slug, name);
    await confirmWithReason(page, 'Deactivate', name, 'E2E pilot ended');

    await expect(main(page)).toContainText(/○\s*Inactive/);
    await expect(main(page)).toContainText(INACTIVE_TEXT);
    await page.goto('/console/centers?show=inactive');
    await expect(centerRow(page, name)).toContainText(/○\s*Inactive/);

    if (hasServiceKey()) {
      const c = await trackCenterBySlug(slug);
      expect(c.isActive).toBe(false);
      const audit = await auditRowsFor(c.id);
      expect(audit.map((a) => [a.action, a.actor_role, a.center_id, a.reason])).toEqual([
        ['center.created', 'platform_admin', c.id, null],
        ['center.deactivated', 'platform_admin', c.id, 'E2E pilot ended'],
      ]);
    }
  });

  test('UX-AC-21: inactive detail shows only "Reactivate center"; reactivate → "● Active"; its center admin uses the console again without re-adding', async ({ page, browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { name } = tmpName();
    const slug = await createCenterViaUi(page, name);
    const center = await trackCenterBySlug(slug);
    const admin = await createThrowawayUser();
    const assignmentId = await assignRole(admin.id, 'center_admin', center.id);

    await openDetail(page, slug, name);
    await expect(main(page).getByRole('row').filter({ hasText: admin.name }), 'admin listed').toHaveCount(1);
    await confirmWithReason(page, 'Deactivate', name, 'E2E pause');

    // Inactive: the only action is Reactivate; add / reset / remove and Deactivate are gone.
    await page.reload();
    await expect(h1(page, name)).toBeVisible();
    await expect(main(page)).toContainText(/○\s*Inactive/);
    await expect(main(page)).toContainText(INACTIVE_TEXT);
    await expect(main(page).getByRole('button', { name: 'Reactivate center' })).toBeVisible();
    await expect(main(page).getByRole('button', { name: 'Deactivate center' })).toHaveCount(0);
    await expect(main(page).getByRole('button', { name: /Add center admin/ })).toHaveCount(0);
    await expect(main(page).getByRole('button', { name: /Reset PIN/ })).toHaveCount(0);
    await expect(main(page).getByRole('button', { name: /Remove/ })).toHaveCount(0);
    await expect(main(page).getByRole('row').filter({ hasText: admin.name }), 'admin table kept, read-only').toHaveCount(1);

    // Reactivate: reason rule (UX-AC-12) first, then a valid reason.
    await main(page).getByRole('button', { name: 'Reactivate center' }).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: `Reactivate ${name}?` })).toBeVisible();
    await expect(d).toContainText('Its existing center admins and staff get access again at once. No one is re-added.');
    await expect(d.getByLabel('Reason')).toHaveAttribute('maxlength', '200');
    const watch = watchMutations(page);
    try {
      await d.getByLabel('Reason').fill('ok');
      await d.getByRole('button', { name: 'Reactivate center' }).click();
      await expect(d.getByText(REASON_COPY, { exact: true })).toBeVisible();
      await page.waitForTimeout(500);
      expect(watch.seen, 'no request sent for a 2-character reason').toEqual([]);
    } finally {
      watch.stop();
    }
    await d.getByLabel('Reason').fill('E2E pilot resumes');
    await d.getByRole('button', { name: 'Reactivate center' }).click();
    await expect(page.getByText(`${name} reactivated.`, { exact: true })).toBeVisible();
    await expect(d).toHaveCount(0);
    await expect(main(page)).toContainText(/●\s*Active/);
    await expect(main(page).getByRole('button', { name: 'Deactivate center' }), 'actions return').toBeVisible();
    await expect(main(page)).not.toContainText(INACTIVE_TEXT);

    // Nobody was re-added: the same single assignment is still the admin's only one.
    expect(await activeAssignments(admin.id)).toEqual([{ id: assignmentId, role: 'center_admin', center_id: center.id }]);
    const audit = await auditRowsFor(center.id);
    expect(audit.map((a) => [a.action, a.reason])).toEqual([
      ['center.created', null],
      ['center.deactivated', 'E2E pause'],
      ['center.reactivated', 'E2E pilot resumes'],
    ]);

    // The existing center admin is admitted again (1 paced pin-login call), and never sees a reactivate control.
    const context = await browser.newContext({ storageState: STORAGE });
    try {
      const caPage = await context.newPage();
      await signInPaced(caPage, admin.local, pinLoginBudget);
      await expect(caPage, 'admitted after reactivation').toHaveURL(/\/console$/);
      await expect(caPage.getByText(`Center: ${name}`, { exact: true })).toBeVisible();
      await caPage.goto(`/console/centers/${slug}`);
      await expect(caPage).toHaveURL(/\/console$/);
      await expect(caPage.getByRole('button', { name: 'Reactivate center' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('add center admin from center detail → one-time PIN panel, admin row with masked phone; account pending its PIN change', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { name } = tmpName();
    const slug = await createCenterViaUi(page, name);
    const center = await trackCenterBySlug(slug);
    await openDetail(page, slug, name);
    await expect(main(page)).toContainText('No center admin yet. Add one so they can set up staff.');

    const person = `E2E Tmp ${runId()} admin ${seq}`;
    const phone = throwawayPhone();
    await main(page).getByRole('button', { name: '+ Add center admin' }).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: 'Add center admin' })).toBeVisible();
    await d.getByLabel('Full name').fill(person);
    await d.getByLabel('Phone').fill(phone.slice(3));
    const pinField = d.getByLabel('Temporary PIN');
    await expect(pinField, 'temporary PIN prefilled by suggestPin()').toHaveValue(/^\d{6}$/);
    const pin = await pinField.inputValue();
    try {
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(d.getByText(`${person} can now sign in.`)).toBeVisible();
      await expect(d).toContainText(pin.split('').join(' '));
      await expect(d).toContainText(`+91 •••••• ${phone.slice(-4)}`);
      await d.getByRole('button', { name: 'Done' }).click();
      await expect(d).toHaveCount(0);
    } finally {
      // Registered for deletion even when an assertion above fails.
      await trackUserByPhone(phone);
    }

    const row = main(page).getByRole('row').filter({ hasText: person });
    await expect(row, 'listed under Center admins').toHaveCount(1);
    await expect(row).toContainText(`+91 •••••• ${phone.slice(-4)}`);
    const html = await page.content();
    expect(html.includes(phone.slice(3)), 'no full phone on center detail (AC-34)').toBe(false);
    expect(html.includes(pin), 'PIN gone from the DOM after Done (AC-33)').toBe(false);

    const userId = await trackUserByPhone(phone);
    expect(userId, 'account created').not.toBeNull();
    expect(await activeAssignments(userId!)).toEqual([{ id: expect.any(String), role: 'center_admin', center_id: center.id }]);
    expect(await mustChangePin(userId!), 'temporary PIN pending').toBe(true);
    const audit = await auditRowsFor(userId!);
    expect(audit.map((a) => [a.action, a.actor_role, a.center_id])).toEqual([['account.created', 'platform_admin', center.id]]);
  });
});
