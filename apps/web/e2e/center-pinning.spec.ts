// 02 step 32b (A-43) — "+ Add staff" and "Reset PIN" act at the center the dialog was opened for, never at another
// center. Before A-43, addPerson (staff) and resetPin (center admin) used the server-side active center, which falls
// back to the first eligible center when the cookie's center is no longer eligible: a dialog opened for X wrote at
// another center and reported success. Now both send the dialog's center; SQL (admin_check_assign / admin_reset_pin)
// decides: center_inactive (platform admin, inactive center) or forbidden (center admin without the role there), with
// the spec §10 copy in the dialog alert line, and nothing written anywhere.
// T1 PA, X deactivated while Add staff is open · T2 two-center CA, role at X revoked while Add staff is open · T3 same,
// Reset PIN open · T4 guards: PA add at X and CA reset at X still succeed.
// Data (docs/test-data.md): throwaway +91 90000 5xxxx people named `E2E Tmp …` and e2e-tmp-<runId>-<n> centers via
// admin-db; users deleted and centers deactivated in afterAll and by global-teardown. The throwaway CA's extra role at
// the fixture "E2E Center" goes with the user. Fixture users, roles and PINs are never changed. Every case needs the
// service key (local + dev) and skips on staging. pin-login: 3 paced calls (T2, T3, T4-CA). Not @smoke: writes data.
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { STORAGE } from './global-setup';
import { PHONES, signInPaced, storageFor } from './helpers';
import {
  activeAssignments,
  adminDb,
  assignRole,
  auditRowsFor,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  fixtureCenterId,
  fixtureUserId,
  hasServiceKey,
  mustChangePin,
  pinLoginBudget,
  revokeRole,
  runId,
  setCenterActive,
  throwawayPhone,
  trackUserByPhone,
  type ThrowawayCenter,
  type ThrowawayUser,
} from './test-utils/admin-db';

const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const NEEDS_KEY = 'needs a service key for throwaway people, centers and DB checks (local and dev only)';

// §10 copy.
const FORBIDDEN = "You don't have permission to do this. Reload the page to see your current access.";
const centerInactivePa = (center: string) => `${center} is inactive. Reactivate it before adding people.`;

// ---------- helpers ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.locator('dialog[open]');
const row = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let seq = 0;
const tmpName = (kind: string) => `E2E Tmp ${runId()} ${kind} ${Math.floor(Math.random() * 9000) + 1000}${++seq}`;

/** Replaces wp_active_center (path /console, as the app writes it) with the given center id. */
async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

/** Staff page with `center` as the active center ("Center: <name>" in the shell). */
async function openStaffAt(page: Page, center: { id: string; name: string }) {
  await setActiveCenterCookie(page.context(), center.id);
  await page.goto('/console/staff');
  await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
  await expect(page.getByText(`Center: ${center.name}`, { exact: true }), `active center is ${center.name}`).toBeVisible();
}

/** Opens "+ Add staff" for `centerName`, fills a new throwaway person, keeps the suggested PIN. */
async function openAddStaff(page: Page, centerName: string, name: string, phoneE164: string): Promise<Locator> {
  await main(page).getByRole('button', { name: '+ Add staff', exact: true }).click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: `Add staff at ${centerName}`, exact: true })).toBeVisible();
  await d.getByLabel('Full name').fill(name);
  await d.getByLabel('Phone').fill(phoneE164.slice(3));
  await expect(d.getByLabel('Temporary PIN')).toHaveValue(/^\d{6}$/);
  return d;
}

/** Opens "Reset PIN" on `person`'s row and fills a valid reason (the suggested PIN is kept). */
async function openResetPin(page: Page, person: string, reason: string): Promise<Locator> {
  await row(page, person).getByRole('button', { name: `Reset PIN for ${person}`, exact: true }).click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: `Reset PIN for ${person}?`, exact: true })).toBeVisible();
  await d.getByLabel('Reason').fill(reason);
  await expect(d.getByLabel('Temporary PIN')).toHaveValue(/^\d{6}$/);
  return d;
}

/** Dialog alert line: exactly one non-empty role="alert" in the dialog, holding "!" + the exact copy (+ "Reload"). */
async function expectDialogAlert(d: Locator, copy: string) {
  const alerts = d.getByRole('alert').filter({ hasText: /\S/ });
  await expect(alerts, `dialog alert "${copy}"`).toHaveCount(1);
  await expect(alerts.first()).toHaveText(new RegExp(`^!\\s*${esc(copy)}(\\s*Reload)?$`));
}

/** No success panel: neither the add nor the reset one-time PIN panel appeared. */
async function expectNoSuccessPanel(page: Page) {
  await expect(page.getByText(/can now sign in\.$/), 'no "can now sign in." panel').toHaveCount(0);
  await expect(page.getByText(/^New temporary PIN for /), 'no "New temporary PIN" panel').toHaveCount(0);
  await expect(page.getByText('Existing Wellness Pass account, they keep their current PIN.'), 'no existing-account panel').toHaveCount(0);
}

/** Highest audit_events id right now (service role); rows after it are this case's. */
async function auditWatermark(): Promise<number> {
  const { data, error } = await adminDb().from('audit_events').select('id').order('id', { ascending: false }).limit(1);
  if (error) throw new Error(`audit watermark failed: ${error.message}`);
  return data?.length ? Number(data[0]!.id) : 0;
}

/** Audit rows written by `actorId` after the watermark: [action, center_id]. */
async function auditByActorSince(actorId: string, since: number): Promise<[string, string | null][]> {
  const { data, error } = await adminDb()
    .from('audit_events')
    .select('action, center_id')
    .eq('actor_id', actorId)
    .gt('id', since)
    .order('id');
  if (error) throw new Error(`audit read failed: ${error.message}`);
  return (data ?? []).map((r) => [String(r.action), r.center_id ? String(r.center_id) : null]);
}

/**
 * Throwaway center admin at the fixture "E2E Center" and at a fresh throwaway center X (sorted after "E2E Center", so
 * the old fallback target is E2E Center), signed in through the form (1 paced pin-login call) in a fresh context
 * with X as the active center.
 */
async function signedInTwoCenterAdmin(browser: Browser) {
  const fixtureCenter = await fixtureCenterId('e2e-center');
  const x = await createThrowawayCenter();
  const admin = await createThrowawayUser();
  await assignRole(admin.id, 'center_admin', fixtureCenter);
  const xRole = await assignRole(admin.id, 'center_admin', x.id);
  const context = await browser.newContext({ storageState: STORAGE });
  const page = await context.newPage();
  const outcome = await signInPaced(page, admin.local, pinLoginBudget);
  expect(outcome, 'two-center admin signs in').toBe('console');
  await expect(page).toHaveURL(/\/console(\/.*)?$/);
  return { context, page, admin, x, xRole, fixtureCenter };
}

/** Throwaway staff member at both X and the fixture E2E Center. */
async function staffAtBoth(x: ThrowawayCenter, fixtureCenter: string): Promise<ThrowawayUser> {
  const person = await createThrowawayUser();
  await assignRole(person.id, 'staff', x.id);
  await assignRole(person.id, 'staff', fixtureCenter);
  return person;
}

test.afterAll(async () => {
  if (!hasServiceKey()) return;
  await deleteThrowawayUsers();
  await deactivateThrowawayCenters();
});

// ---------- platform admin ----------

test.describe('Add staff pins the dialog center: platform admin …0004 (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test('T1: X deactivated while Add staff is open → "<X> is inactive. Reactivate it before adding people."; no account, role or audit row anywhere', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const pa = await fixtureUserId(PHONES.platformAdmin);
    const x = await createThrowawayCenter();
    const phone = throwawayPhone();
    const name = tmpName('staff');
    await openStaffAt(page, x);
    const d = await openAddStaff(page, x.name, name, phone);
    const since = await auditWatermark();
    await setCenterActive(x.id, false);
    let userId: string | null = null;
    try {
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(
        d.getByRole('alert').filter({ hasText: /\S/ }).or(d.getByText(/can now sign in\.$/)).first(),
        'the server answered',
      ).toBeVisible();
      await expectNoSuccessPanel(page);
      await expectDialogAlert(d, centerInactivePa(x.name));
      await expect(d.getByLabel('Full name'), 'values kept').toHaveValue(name);
    } finally {
      userId = await trackUserByPhone(phone);
    }
    const where = userId ? await activeAssignments(userId) : [];
    expect(userId, `no account created for the phone (got roles ${JSON.stringify(where)})`).toBeNull();
    expect(await auditByActorSince(pa, since), 'no audit row by the platform admin').toEqual([]);
  });

  test('T4 [guard]: X active → Add staff at X succeeds; the one assignment and the audit row are at X', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const pa = await fixtureUserId(PHONES.platformAdmin);
    const x = await createThrowawayCenter();
    const phone = throwawayPhone();
    const name = tmpName('staff');
    await openStaffAt(page, x);
    const d = await openAddStaff(page, x.name, name, phone);
    const since = await auditWatermark();
    let userId: string | null = null;
    try {
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(d.getByRole('heading', { name: `${name} can now sign in.` })).toBeVisible();
      await d.getByRole('button', { name: 'Done' }).click();
    } finally {
      userId = await trackUserByPhone(phone);
    }
    expect(userId, 'account created').not.toBeNull();
    expect(await activeAssignments(userId!)).toEqual([{ id: expect.any(String), role: 'staff', center_id: x.id }]);
    expect(await auditByActorSince(pa, since)).toEqual([['account.created', x.id]]);
    await expect(row(page, name), 'listed at X').toHaveCount(1);
  });
});

// ---------- center admin with two centers ----------

test.describe('Add staff / Reset PIN pin the dialog center: throwaway center admin at E2E Center + X (signed in)', () => {
  test.beforeAll(async () => {
    // T2 1 + T3 1 + T4-CA 1
    await pinLoginBudget.prepare(3);
  });

  test('T2: CA role at X revoked while Add staff is open → forbidden copy; no account, role or audit row anywhere', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const s = await signedInTwoCenterAdmin(browser);
    try {
      const phone = throwawayPhone();
      const name = tmpName('staff');
      await openStaffAt(s.page, s.x);
      const d = await openAddStaff(s.page, s.x.name, name, phone);
      const since = await auditWatermark();
      await revokeRole(s.xRole);
      let userId: string | null = null;
      try {
        await d.getByRole('button', { name: 'Add', exact: true }).click();
        await expect(
          d.getByRole('alert').filter({ hasText: /\S/ }).or(d.getByText(/can now sign in\.$/)).first(),
          'the server answered',
        ).toBeVisible();
        await expectNoSuccessPanel(s.page);
        await expectDialogAlert(d, FORBIDDEN);
        await expect(d.getByRole('button', { name: 'Reload', exact: true }), '"Reload" offered').toBeVisible();
      } finally {
        userId = await trackUserByPhone(phone);
      }
      const where = userId ? await activeAssignments(userId) : [];
      expect(userId, `no account created for the phone (got roles ${JSON.stringify(where)})`).toBeNull();
      expect(await auditByActorSince(s.admin.id, since), 'no audit row by the center admin').toEqual([]);
    } finally {
      await s.context.close();
    }
  });

  test('T3: CA role at X revoked while Reset PIN is open (target staff at X and E2E Center) → forbidden copy; PIN untouched, no account.pin_reset', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const s = await signedInTwoCenterAdmin(browser);
    try {
      const person = await staffAtBoth(s.x, s.fixtureCenter);
      await openStaffAt(s.page, s.x);
      await expect(row(s.page, person.name)).toHaveCount(1);
      const d = await openResetPin(s.page, person.name, 'E2E pinning check');
      const since = await auditWatermark();
      await revokeRole(s.xRole);
      // The server action's answer (a POST), not the UI: a wrong-center reset refreshes the list to that center and
      // can unmount the row's dialog (and its panel) before any UI check sees it.
      const answered = s.page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname.startsWith('/console'));
      await d.getByRole('button', { name: 'Reset PIN', exact: true }).click();
      await answered;
      // DB first (soft), so the red names the wrong-center write even when the dialog is already gone.
      expect.soft(await mustChangePin(person.id), 'target PIN unchanged: nothing pending').toBe(false);
      expect
        .soft(
          (await auditRowsFor(person.id)).filter((a) => a.action === 'account.pin_reset').map((a) => a.center_id),
          'no account.pin_reset row for the target (at any center)',
        )
        .toEqual([]);
      expect.soft(await auditByActorSince(s.admin.id, since), 'no audit row by the center admin').toEqual([]);
      await expectNoSuccessPanel(s.page);
      await expectDialogAlert(d, FORBIDDEN);
    } finally {
      await s.context.close();
    }
  });

  test('T4 [guard]: CA reset at the active center X succeeds; the audit row is at X', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const s = await signedInTwoCenterAdmin(browser);
    try {
      const person = await staffAtBoth(s.x, s.fixtureCenter);
      await openStaffAt(s.page, s.x);
      const d = await openResetPin(s.page, person.name, 'E2E pinning guard');
      await d.getByRole('button', { name: 'Reset PIN', exact: true }).click();
      await expect(d.getByRole('heading', { name: `New temporary PIN for ${person.name}` })).toBeVisible();
      await d.getByRole('button', { name: 'Done' }).click();
      expect(await mustChangePin(person.id)).toBe(true);
      expect((await auditRowsFor(person.id)).map((a) => [a.action, a.actor_role, a.center_id, a.reason])).toEqual([
        ['account.pin_reset', 'center_admin', s.x.id, 'E2E pinning guard'],
      ]);
    } finally {
      await s.context.close();
    }
  });
});
