// 02 step 24 — person detail `/console/people/<assignmentId>` (UX-AC-22, AC-34 detail part, AC-26 "person detail";
// spec UX §4c, API → Reads "Person detail"). The only console surface that renders a full phone number.
// Reads: RLS (`role_assignments` + `profiles` + `auth_pins`), plus the page requires the assignment's center to be the
// server-side active center; 0 rows, a revoked row or another center → "This person isn't on your staff list.", no phone.
// CA …0003 ("E2E Admin", center_admin at "E2E Center") and PA …0004 reuse auth.setup's storageState (0 pin-login calls).
// Data (docs/test-data.md): case 1 only reads the fixture "E2E Staff" (…00002). Cases 2 and 3 create throwaway
// +91 90000 5xxxx people (`E2E Tmp …`) and one center `e2e-tmp-<runId>-<n>` via admin-db; people are deleted and the
// center deactivated in afterAll (and by global-teardown's run ledger). Fixture roles and PINs are never changed.
// Cases 2 and 3 need the service key (local and hosted dev only) and skip without it (staging).
// Not @smoke: cases 2 and 3 write data.
import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { PHONES, storageFor } from './helpers';
import {
  activeAssignments,
  assignRole,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  fixtureCenterId,
  fixtureUserId,
  hasServiceKey,
  revokeRole,
} from './test-utils/admin-db';

const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const NEEDS_KEY = 'needs a service key for throwaway people and assignment ids (local and dev only)';
const CENTER = 'E2E Center';
const NOT_VISIBLE = "This person isn't on your staff list.";
/** A full fixture or throwaway number, spaced or not (AC-34). */
const FULL_PHONE = /90000\s?\d{5}/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "+919000000002" → "+91 90000 00002" (spec UX §4c). */
const spacedPhone = (e164: string) => `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`;

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const row = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });
/** The name link in a person's row (its accessible name may be "<name>" or "Open <name>"). */
const nameLink = (page: Page, name: string) => row(page, name).getByRole('link', { name: new RegExp(`${esc(name)}$`) });
const centerLabel = (page: Page, name: string) => page.getByText(`Center: ${name}`, { exact: true });

/** Replaces wp_active_center (path /console, as the app writes it) with a value of the test's choosing. */
async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

/** Person detail of a person this viewer may see: h1 name, full phone as a tel: link, role, status, back link. */
async function expectPersonDetail(page: Page, o: { name: string; phoneE164: string; role: string; status: RegExp }) {
  await expect(h1(page, o.name), 'h1 is the person name').toBeVisible();
  const m = main(page);
  const phone = m.getByRole('link', { name: spacedPhone(o.phoneE164), exact: true });
  await expect(phone, `full phone ${spacedPhone(o.phoneE164)}`).toBeVisible();
  await expect(phone).toHaveAttribute('href', new RegExp(`^tel:(\\+91)?${o.phoneE164.slice(3)}$`));
  await expect(m).toContainText('Phone');
  await expect(m).toContainText(o.role);
  await expect(m).toContainText(o.status);
  await expect(m).toContainText('Added');
  await expect(m.getByRole('link', { name: 'Staff', exact: true }), 'back link "Staff"').toBeVisible();
}

/** "Not visible" state: the copy + back link, and no full number in the HTML response, live DOM or RSC payload. */
async function expectNotVisible(page: Page, assignmentId: string, variant: string) {
  const path = `/console/people/${assignmentId}`;
  const res = await page.goto(path);
  expect(res, `${variant}: response`).not.toBeNull();
  await expect(main(page).getByText(NOT_VISIBLE, { exact: true }), `${variant}: "${NOT_VISIBLE}"`).toBeVisible();
  await expect(main(page).getByRole('link', { name: 'Staff', exact: true }), `${variant}: back link "Staff"`).toBeVisible();
  const html = (await res!.text()) + (await page.content());
  expect(html.match(FULL_PHONE), `${variant}: HTML holds no full phone`).toBeNull();
  const rsc = await page.request.get(path, { headers: { RSC: '1' } });
  expect((await rsc.text()).match(FULL_PHONE), `${variant}: RSC payload holds no full phone`).toBeNull();
}

test.describe('Person detail: center admin …0003 at E2E Center (storageState)', () => {
  test.use({ storageState: storageFor('ca') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deleteThrowawayUsers();
  });

  test('UX-AC-22: CA opens a staff name → full phone "+91 90000 00002", role "Staff at E2E Center", status badge', async ({ page }) => {
    await page.goto('/console/staff');
    await expect(h1(page, 'Staff')).toBeVisible();
    await expect(centerLabel(page, CENTER)).toBeVisible();
    // The list itself stays masked (AC-34); only the detail view shows the number.
    await expect(row(page, 'E2E Staff')).toContainText('+91 •••••• 0002');

    await nameLink(page, 'E2E Staff').click();
    await expect(page).toHaveURL(new RegExp(`/console/people/(${UUID})$`));
    const assignmentId = new URL(page.url()).pathname.split('/').pop()!;
    if (hasServiceKey()) {
      const [staff] = await activeAssignments(await fixtureUserId(PHONES.staff));
      expect(assignmentId, 'URL holds the fixture staff assignment id').toBe(staff!.id);
    }
    await expectPersonDetail(page, { name: 'E2E Staff', phoneE164: `+91${PHONES.staff}`, role: `Staff at ${CENTER}`, status: /●\s*Active/ });

    // A reload renders the same server-side view (no client-only state).
    await page.reload();
    await expectPersonDetail(page, { name: 'E2E Staff', phoneE164: `+91${PHONES.staff}`, role: `Staff at ${CENTER}`, status: /●\s*Active/ });
  });

  test(`other-center, removed or guessed assignment id → "${NOT_VISIBLE}" and no full phone in the HTML`, async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');

    // (a) Another center: the fixture "E2E Staff B" (…00005) at E2E Center B, where the CA holds no role.
    const [otherCenter] = await activeAssignments(await fixtureUserId(PHONES.staffB));
    expect(otherCenter?.center_id).toBe(await fixtureCenterId('e2e-center-b'));
    await expectNotVisible(page, otherCenter!.id, 'other center');

    // (b) Removed: visible while active (proves the id and the viewer are right), not visible once revoked.
    const person = await createThrowawayUser();
    const assignmentId = await assignRole(person.id, 'staff', centerId);
    await page.goto(`/console/people/${assignmentId}`);
    await expectPersonDetail(page, { name: person.name, phoneE164: person.phoneE164, role: `Staff at ${CENTER}`, status: /●\s*Active/ });
    await revokeRole(assignmentId);
    await expectNotVisible(page, assignmentId, 'removed');

    // (c) Guessed: a well-formed id that matches no assignment.
    await expectNotVisible(page, randomUUID(), 'guessed');
  });
});

test.describe('Person detail: platform admin …0004 (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (hasServiceKey()) {
      await deleteThrowawayUsers();
      await deactivateThrowawayCenters();
    }
  });

  test("PA opening a person from another center's detail switches the active center first", async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const other = await createThrowawayCenter();
    const admin = await createThrowawayUser();
    const assignmentId = await assignRole(admin.id, 'center_admin', other.id);

    // Start with E2E Center active.
    await setActiveCenterCookie(context, await fixtureCenterId('e2e-center'));
    await page.goto('/console/staff');
    await expect(centerLabel(page, CENTER)).toBeVisible();

    // The page requires the assignment's center to be the active one (API → Reads): opened directly, not visible.
    await expectNotVisible(page, assignmentId, 'PA, other center active');
    await expect(centerLabel(page, CENTER), 'a direct open does not switch the center').toBeVisible();

    // From the other center's detail, the name link sets that center active, then opens the person.
    await page.goto(`/console/centers/${other.slug}`);
    await expect(h1(page, other.name)).toBeVisible();
    await nameLink(page, admin.name).click();
    await expect(page).toHaveURL(new RegExp(`/console/people/${assignmentId}$`));
    await expectPersonDetail(page, { name: admin.name, phoneE164: admin.phoneE164, role: `Center admin at ${other.name}`, status: /●\s*Active/ });
    await expect(centerLabel(page, other.name), 'shell shows the switched center').toBeVisible();
    const cookie = (await context.cookies()).filter((c) => c.name === 'wp_active_center').map((c) => c.value);
    expect(cookie, 'wp_active_center = the person’s center').toEqual([other.id]);

    // The switch persists: Staff now lists the other center.
    await page.goto('/console/staff');
    await expect(centerLabel(page, other.name)).toBeVisible();
    await expect(row(page, admin.name)).toHaveCount(1);
  });
});
