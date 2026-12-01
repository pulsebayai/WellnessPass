// 02 step 12 — console admission and the access-changed notice (AC-24, AC-4 (b), AC-11, UX-AC-6; plan P-4 ruling).
// Admission: an active platform_admin, or an active center_admin at an active center; everyone else sees
// "This console is for center admins." and gets no sb- / wp_active_center cookie. Lost admission while signed in
// (role removed, PIN reset, must_change_pin flagged, only center deactivated) → /login?notice=access_changed with
// role=status "Your access changed. Please sign in again." and no session or wp_active_center cookie left.
// Data: throwaway users (+91 90000 5xxxx, "E2E Tmp <n>") and centers e2e-tmp-<runId>-<n> via test-utils/admin-db
// (local stack and hosted dev only; skipped without a service key). Fixture roles and PINs are never changed.
// Per-IP budget (T-2): 8 paced pin-login calls; the platform admin reuses auth.setup's storageState (0 calls).
// Not @smoke: signs in and writes data. Later steps add the shell, picker and stale-center cases to this file.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { formAlert, PHONES, signInPaced, storageFor } from './helpers';
import {
  assignRole,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  flagPinChange,
  hasServiceKey,
  pinLoginBudget,
  resetPin,
  revokeRole,
  setCenterActive,
  type ThrowawayCenter,
  type ThrowawayUser,
} from './test-utils/admin-db';

const REJECTED = 'This console is for center admins.';
const NOTICE = 'Your access changed. Please sign in again.';
const ACCESS_CHANGED_URL = /\/login\?notice=access_changed$/;
const NEEDS_KEY = 'needs a service key for throwaway users and centers (local and dev only)';

async function sbCookies(context: BrowserContext) {
  return (await context.cookies()).filter((c) => /^sb-/.test(c.name));
}
async function activeCenterCookies(context: BrowserContext) {
  return (await context.cookies()).filter((c) => c.name === 'wp_active_center');
}

async function expectRejectedWithoutCookies(page: Page, context: BrowserContext) {
  await expect(formAlert(page)).toHaveText(REJECTED);
  await expect(page).toHaveURL(/\/login$/);
  expect(await sbCookies(context), 'no sb- cookie').toEqual([]);
  expect(await activeCenterCookies(context), 'no wp_active_center cookie').toEqual([]);
}

async function expectSignedOutWithNotice(page: Page, context: BrowserContext) {
  await expect(page).toHaveURL(ACCESS_CHANGED_URL);
  await expect(page.getByRole('status').filter({ hasText: NOTICE })).toHaveText(NOTICE);
  expect(await sbCookies(context), 'no sb- cookie remains').toEqual([]);
  expect(await activeCenterCookies(context), 'no wp_active_center cookie remains').toEqual([]);
}

type SignedInAdmin = { center: ThrowawayCenter; user: ThrowawayUser; assignmentId: string };

/** Throwaway center admin (assignment only, no legacy app_role) at a fresh active center, signed in via the form. */
async function signedInCenterAdmin(page: Page): Promise<SignedInAdmin> {
  const center = await createThrowawayCenter();
  const user = await createThrowawayUser();
  const assignmentId = await assignRole(user.id, 'center_admin', center.id);
  await signInPaced(page, user.local, pinLoginBudget);
  await expect(page, 'the center admin is admitted after sign-in').toHaveURL(/\/console$/);
  return { center, user, assignmentId };
}

test.describe('console admission and access changed (AC-24, UX-AC-6)', () => {
  test.beforeAll(async () => {
    // admitted 1 + role removed 1 + PIN reset 1 + flagged 1 + center deactivated 1 + staff 1 + member 1 + inactive-only admin 1
    await pinLoginBudget.prepare(8);
  });

  test.afterAll(async () => {
    if (!hasServiceKey()) return;
    await deleteThrowawayUsers();
    await deactivateThrowawayCenters();
  });

  // ---------- the notice on /login ----------

  test('/login?notice=access_changed shows "Your access changed. Please sign in again." with role=status', async ({ page }) => {
    await page.goto('/login?notice=access_changed');
    await expect(page.getByRole('status').filter({ hasText: NOTICE })).toHaveText(NOTICE);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  });

  test('/login?notice=<other value> shows nothing', async ({ page }) => {
    await page.goto('/login?notice=e2e-other-value');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByText(NOTICE)).toHaveCount(0);
    // The query value is a fixed token, never echoed into the page.
    await expect(page.locator('body')).not.toContainText('e2e-other-value', { useInnerText: true });
  });

  // ---------- admission at sign-in ----------

  test('center admin by assignment only (no app_role) is admitted and gets wp_active_center', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center } = await signedInCenterAdmin(page);
    expect((await sbCookies(context)).length, 'session cookie written').toBeGreaterThan(0);
    const active = await activeCenterCookies(context);
    expect(active.map((c) => c.value), 'wp_active_center = the only eligible center').toEqual([center.id]);
  });

  test('staff (…0002) is rejected, no sb- / wp_active_center cookie', async ({ page, context }) => {
    await signInPaced(page, PHONES.staff, pinLoginBudget);
    await expectRejectedWithoutCookies(page, context);
  });

  test('member (…0001) is rejected, no cookie', async ({ page, context }) => {
    await signInPaced(page, PHONES.member, pinLoginBudget);
    await expectRejectedWithoutCookies(page, context);
  });

  test('admin only of an inactive center is rejected, no cookie', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    const user = await createThrowawayUser();
    await assignRole(user.id, 'center_admin', center.id);
    await setCenterActive(center.id, false);
    await signInPaced(page, user.local, pinLoginBudget);
    await expectRejectedWithoutCookies(page, context);
  });

  // ---------- admission lost while signed in ----------

  test('UX-AC-6: center admin whose role is removed, opening /console → /login?notice=access_changed, no sb- or wp_active_center cookie', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { assignmentId } = await signedInCenterAdmin(page);
    await revokeRole(assignmentId);
    await page.goto('/console');
    await expectSignedOutWithNotice(page, context);
  });

  test('UX-AC-6: center admin whose PIN is reset via admin_reset_pin, opening /console → same', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, user } = await signedInCenterAdmin(page);
    await resetPin({ centerId: center.id, userId: user.id });
    await page.goto('/console');
    await expectSignedOutWithNotice(page, context);
  });

  test('AC-24: center admin flagged must_change_pin after sign-in, opening /console → same', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { user } = await signedInCenterAdmin(page);
    await flagPinChange(user.id);
    await page.goto('/console');
    await expectSignedOutWithNotice(page, context);
  });

  test('AC-24: center admin whose only center is deactivated, opening /console → same', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center } = await signedInCenterAdmin(page);
    await setCenterActive(center.id, false);
    await page.goto('/console');
    await expectSignedOutWithNotice(page, context);
  });
});

test.describe('platform admin admission (storageState from auth.setup)', () => {
  test.use({ storageState: storageFor('pa') });

  test('platform admin (…0004) is admitted', async ({ page }) => {
    await page.goto('/console');
    await expect(page).toHaveURL(/\/console$/);
    await expect(page.getByText(REJECTED)).toHaveCount(0);
  });
});
