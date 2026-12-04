// 02 step 12 — console admission and the access-changed notice (AC-24, AC-4 (b), AC-11, UX-AC-6; plan P-4 ruling).
// Admission: an active platform_admin, or an active center_admin at an active center; everyone else sees
// "This console is for center admins." and gets no sb- / wp_active_center cookie. Lost admission while signed in
// (role removed, PIN reset, must_change_pin flagged, only center deactivated) → /login?notice=access_changed with
// role=status "Your access changed. Please sign in again." and no session or wp_active_center cookie left.
// Data: throwaway users (+91 90000 5xxxx, "E2E Tmp <n>") and centers e2e-tmp-<runId>-<n> via test-utils/admin-db
// (local stack and hosted dev only; skipped without a service key). Fixture roles and PINs are never changed.
// Per-IP budget (T-2): 8 paced pin-login calls; the platform admin reuses auth.setup's storageState (0 calls).
// Not @smoke: signs in and writes data.
// Step 13 adds the shell / picker / landing block (AC-25, AC-26 part, AC-34 from first render, UX-AC-4/5, A-4, P-7):
// 2 more paced pin-login calls (throwaway CAs with two centers); CA …0003 and PA …0004 reuse auth.setup's state.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { formAlert, PHONES, signInPaced, storageFor } from './helpers';
import {
  activeCenterIds,
  assignRole,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  fixtureCenterId,
  fixtureUserId,
  flagPinChange,
  hasServiceKey,
  pinLoginBudget,
  resetPin,
  revokeRole,
  setCenterActive,
  setCentersActive,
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

// ======================= step 13: shell, picker, landing (read-only lists, P-7) =======================

const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE_URL);
const STALE = /is no longer available to you\./;
const FULL_PHONE = /90000\s?\d{5}/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Replaces wp_active_center (path /console, as the app writes it) with a value of the test's choosing. */
async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

const centerLabel = (page: Page, name: string) => page.getByText(`Center: ${name}`, { exact: true });
const picker = (page: Page) => page.getByLabel('Active center');
const nav = (page: Page) => page.getByRole('navigation');
const staffRow = (page: Page, name: string) => page.getByRole('main').getByRole('row').filter({ hasText: name });

/** Throwaway center admin of two fresh centers (sorted by name), each with one throwaway staff member; signed in (1 paced call). */
async function signedInTwoCenterAdmin(page: Page) {
  const [first, second] = [await createThrowawayCenter(), await createThrowawayCenter()].sort(byName) as [ThrowawayCenter, ThrowawayCenter];
  const admin = await createThrowawayUser();
  const setUp = async (c: ThrowawayCenter) => {
    const assignmentId = await assignRole(admin.id, 'center_admin', c.id);
    const staff = await createThrowawayUser();
    await assignRole(staff.id, 'staff', c.id);
    return { center: c, assignmentId, staff };
  };
  const a = await setUp(first);
  const b = await setUp(second);
  await signInPaced(page, admin.local, pinLoginBudget);
  await expect(page, 'the two-center admin is admitted after sign-in').toHaveURL(/\/console$/);
  return { a, b };
}

test.describe('console shell and active center: center admin …0003 (storageState)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-4: CA with one center: static "Center: E2E Center", no Active center select', async ({ page }) => {
    for (const path of ['/console', '/console/staff']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true }), `${path} h1`).toBeVisible();
      await expect(centerLabel(page, 'E2E Center'), `${path} static center label`).toBeVisible();
      await expect(picker(page), `${path} has no picker`).toHaveCount(0);
      await expect(nav(page).getByRole('link', { name: 'Staff', exact: true }), `${path} Staff nav`).toBeVisible();
      await expect(nav(page).getByRole('link', { name: 'Centers' }), `${path} no Centers nav for a CA`).toHaveCount(0);
    }
    await expect(page.getByText('Wellness Pass').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  });

  test("AC-25: tampered wp_active_center (B's id for a CA at A) falls back to A and shows no B staff", async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    await setActiveCenterCookie(context, await fixtureCenterId('e2e-center-b'));
    await page.goto('/console');
    await expect(page).toHaveURL(/\/console$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expect(centerLabel(page, 'E2E Center')).toBeVisible();
    await expect(staffRow(page, 'E2E Staff').first(), 'A staff listed').toBeVisible();
    // Grants nothing: neither B's staff nor B's name reaches the page.
    await expect(page.getByText('E2E Staff B')).toHaveCount(0);
    await expect(page.getByText('E2E Center B')).toHaveCount(0);
  });

  test('AC-26 (part): CA opening /console/centers is redirected to /console', async ({ page }) => {
    await page.goto('/console/centers');
    await expect(page).toHaveURL(/\/console$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
  });

  test('AC-34 / P-7: Staff list masks phones: "+91 •••••• 0002" shown; page HTML and RSC payload contain no full number', async ({ page }) => {
    for (const path of ['/console', '/console/staff']) {
      const res = await page.goto(path);
      expect(res?.status(), `${path} status`).toBe(200);
      await expect(staffRow(page, 'E2E Staff').first(), `${path} staff row`).toContainText('+91 •••••• 0002');
      const html = (await res!.text()) + (await page.content());
      expect(html, `${path} HTML holds the masked phone`).toContain('•••••• 0002');
      expect(html.match(FULL_PHONE), `${path} HTML holds no full phone`).toBeNull();
      const rsc = await page.request.get(path, { headers: { RSC: '1' } });
      const payload = await rsc.text();
      expect(payload, `${path} RSC payload holds the masked phone`).toContain('•••••• 0002');
      expect(payload.match(FULL_PHONE), `${path} RSC payload holds no full phone`).toBeNull();
    }
  });
});

test.describe('console shell and active center: throwaway center admins (2 paced sign-ins)', () => {
  test.beforeAll(async () => {
    // two-center switch 1 + two-center stale 1
    await pinLoginBudget.prepare(2);
  });

  test.afterAll(async () => {
    if (!hasServiceKey()) return;
    await deleteThrowawayUsers();
    await deactivateThrowawayCenters();
  });

  test('UX-AC-4: CA with a second admin center: select "Active center", switching updates label and Staff list', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { a, b } = await signedInTwoCenterAdmin(page);
    const [first, second, staff] = [a.center, b.center, [a.staff, b.staff] as const];

    await expect(picker(page)).toBeVisible();
    await expect(picker(page).locator('option')).toHaveText([first.name, second.name]);
    await expect(centerLabel(page, first.name)).toBeVisible();
    await expect(staffRow(page, staff[0].name)).toHaveCount(1);
    await expect(staffRow(page, staff[1].name)).toHaveCount(0);

    await picker(page).selectOption({ label: second.name });
    // After server confirmation: label, list and the preference cookie follow the choice.
    await expect(centerLabel(page, second.name)).toBeVisible();
    await expect(staffRow(page, staff[1].name)).toHaveCount(1);
    await expect(staffRow(page, staff[0].name)).toHaveCount(0);
    await expect.poll(async () => (await activeCenterCookies(context)).map((c) => c.value)).toEqual([second.id]);

    // The choice survives a reload and holds on another console page.
    await page.goto('/console/staff');
    await expect(centerLabel(page, second.name)).toBeVisible();
    await expect(staffRow(page, staff[1].name)).toHaveCount(1);

    // switchCenter writes only ids the user is eligible for (verifier note, step 11): a forged option is ignored.
    const forged = await fixtureCenterId('e2e-center-b');
    await picker(page).evaluate((el, id) => {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = 'E2E forged';
      el.appendChild(o);
    }, forged);
    await picker(page).selectOption(forged);
    await page.waitForLoadState('networkidle');
    expect((await activeCenterCookies(context)).map((c) => c.value), 'forged id never stored').not.toContain(forged);
    await page.goto('/console');
    await expect(centerLabel(page, second.name)).toBeVisible();
    await expect(page.getByText('E2E Staff B')).toHaveCount(0);
  });

  test('A-4: CA whose role at the active center is removed falls back to the other center with the stale banner', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { a, b } = await signedInTwoCenterAdmin(page);
    const [first, second, staff] = [a.center, b.center, [a.staff, b.staff] as const];
    await setActiveCenterCookie(context, second.id);
    await page.goto('/console');
    await expect(centerLabel(page, second.name)).toBeVisible();
    await expect(page.getByText(STALE), 'no banner while the cookie is eligible').toHaveCount(0);

    await revokeRole(b.assignmentId);
    await page.goto('/console');
    await expect(page).toHaveURL(/\/console$/);
    await expect(centerLabel(page, first.name)).toBeVisible();
    // The removed center's name is not readable through RLS any more; the banner must name the fallback.
    await expect(page.getByText(STALE)).toHaveText(new RegExp(`is no longer available to you\\. Showing ${esc(first.name)}\\.$`));
    await expect(staffRow(page, staff[1].name)).toHaveCount(0);
    await expect(staffRow(page, staff[0].name)).toHaveCount(1);
  });
});

test.describe('console shell and active center: platform admin …0004 (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (!hasServiceKey()) return;
    await deleteThrowawayUsers();
    await deactivateThrowawayCenters();
  });

  test('PA sees Centers and Staff nav', async ({ page }) => {
    await page.goto('/console');
    await expect(nav(page).getByRole('link', { name: 'Centers', exact: true })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Staff', exact: true })).toBeVisible();
    await page.goto('/console/centers');
    await expect(page).toHaveURL(/\/console\/centers$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Centers', exact: true })).toBeVisible();
    await expect(page.getByRole('main').getByRole('row').filter({ hasText: 'E2E Center B' })).toHaveCount(1);
  });

  test('A-4: stale cookie shows "<name> is no longer available to you. Showing <other>."; no banner without a cookie', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    // No cookie → first eligible center, no banner.
    await context.clearCookies({ name: 'wp_active_center' });
    await page.goto('/console');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expect(page.getByText(/^Center: .+/).first()).toBeVisible();
    await expect(page.getByText(STALE), 'no banner without a cookie').toHaveCount(0);

    const gone = await createThrowawayCenter();
    await setActiveCenterCookie(context, gone.id);
    await page.goto('/console');
    await expect(centerLabel(page, gone.name)).toBeVisible();
    await expect(page.getByText(STALE)).toHaveCount(0);

    await setCenterActive(gone.id, false);
    await page.goto('/console');
    const banner = page.getByText(STALE);
    await expect(banner).toHaveText(new RegExp(`^${esc(gone.name)} is no longer available to you\\. Showing .+\\.$`));
    const other = /Showing (.+)\.$/.exec((await banner.textContent())?.trim() ?? '')?.[1] ?? '';
    expect(other, 'fallback center named').not.toBe('');
    expect(other).not.toBe(gone.name);
    await expect(centerLabel(page, other), 'label names the fallback center').toBeVisible();
  });

  test('UX-AC-26 (list part): flagged throwaway staff shows "! Must set PIN" (text + icon); others "● Active"', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    const flagged = await createThrowawayUser();
    const settled = await createThrowawayUser();
    await assignRole(flagged.id, 'staff', center.id);
    await assignRole(settled.id, 'staff', center.id);
    await flagPinChange(flagged.id);

    await setActiveCenterCookie(context, center.id);
    await page.goto('/console/staff');
    await expect(centerLabel(page, center.name)).toBeVisible();
    await expect(staffRow(page, flagged.name)).toContainText(/!\s*Must set PIN/);
    await expect(staffRow(page, settled.name)).toContainText(/●\s*Active/);
    await expect(staffRow(page, settled.name)).not.toContainText('Must set PIN');
    await expect(staffRow(page, flagged.name)).toContainText(`+91 •••••• ${flagged.phoneE164.slice(-4)}`);
  });

  test('UX-AC-5: PA with 0 active centers → Centers, "No centers yet", Staff nav disabled "Create a center first"', async ({ page, context }) => {
    test.skip(!LOCAL, 'local stack only: deactivates every active center (spec Test strategy §6)');
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const restore = await activeCenterIds();
    // A leftover cookie must not produce a stale banner when there is no fallback center (verifier note, step 11).
    await setActiveCenterCookie(context, await fixtureCenterId('e2e-center'));
    try {
      await setCentersActive(restore, false);
      await page.goto('/console');
      await expect(page).toHaveURL(/\/console$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Centers', exact: true })).toBeVisible();
      await expect(page.getByText('No centers yet', { exact: true })).toBeVisible();
      await expect(nav(page).getByRole('link', { name: /Staff/ })).toHaveCount(0);
      await expect(nav(page).locator('[aria-disabled="true"]').filter({ hasText: 'Staff' })).toContainText('Create a center first');
      await expect(nav(page).getByRole('link', { name: 'Centers', exact: true })).toBeVisible();
      await expect(picker(page)).toHaveCount(0);
      await expect(page.getByText(STALE)).toHaveCount(0);
    } finally {
      await setCentersActive(restore, true);
    }
  });
});

// ======================= step 17r: stale-center naming rule (UX-AC-28, designer §2, A-30) =======================
// A center admin never sees the old center's name, even when RLS lets them read it (here: a staff role there).
// Fixture CA …0003 (storageState, 0 pin-login calls) gets a throwaway staff role at a throwaway center, revoked in
// `finally` so the fixture's roles are back to seeded state; the center is deactivated in afterAll.
test.describe('stale-center naming: center admin …0003 with a staff role elsewhere (UX-AC-28)', () => {
  test.use({ storageState: storageFor('ca') });

  test.afterAll(async () => {
    if (!hasServiceKey()) return;
    await deactivateThrowawayCenters();
  });

  test('UX-AC-28: CA at E2E Center, staff at throwaway B, cookie = B → exact no-name banner; B\'s name absent', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const b = await createThrowawayCenter();
    const caId = await fixtureUserId(PHONES.admin);
    const staffAtB = await assignRole(caId, 'staff', b.id);
    try {
      await setActiveCenterCookie(context, b.id);
      await page.goto('/console');
      await expect(page).toHaveURL(/\/console$/);
      await expect(centerLabel(page, 'E2E Center')).toBeVisible();
      const banner = page.getByRole('status').filter({ hasText: STALE });
      await expect(banner).toHaveText('The center you were viewing is no longer available to you. Showing E2E Center.');
      await expect(page.getByText(b.name), "B's name appears nowhere").toHaveCount(0);
      await expect(page.locator('body'), 'raw cookie id never rendered').not.toContainText(b.id);
    } finally {
      await revokeRole(staffAtB);
    }
  });
});

// ======================= 03 A11: Members nav entry (UX-AC-1; spec UX §1) =======================
// Red at the test commit: Members is still a "soon" entry (no link). Fixture CA …0003 via storageState (0 pin-login
// calls); the 0-centers case deactivates every center and restores exactly those (local stack only, as UX-AC-5).
test.describe('03 Members nav: center admin …0003 (storageState)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-1 CA sees Members link', async ({ page }) => {
    await page.goto('/console');
    const link = nav(page).getByRole('link', { name: 'Members', exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', '/console/members');
    await expect(nav(page).locator('[aria-disabled="true"]').filter({ hasText: 'Members' })).toHaveCount(0);
    await link.click();
    await expect(page).toHaveURL(/\/console\/members$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Members', exact: true })).toBeVisible();
  });
});

test.describe('03 Members nav: platform admin …0004 (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test('PA with 0 centers: Members disabled', async ({ page }) => {
    test.skip(!LOCAL, 'local stack only: deactivates every active center (spec Test strategy §6)');
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const restore = await activeCenterIds();
    try {
      await setCentersActive(restore, false);
      await page.goto('/console');
      await expect(page.getByRole('heading', { level: 1, name: 'Centers', exact: true })).toBeVisible();
      await expect(nav(page).getByRole('link', { name: /Members/ })).toHaveCount(0);
      await expect(nav(page).locator('[aria-disabled="true"]').filter({ hasText: 'Members' })).toContainText('Create a center first');
      await expect(nav(page).locator('[aria-disabled="true"]').filter({ hasText: 'Members' })).not.toContainText('soon');
    } finally {
      await setCentersActive(restore, true);
    }
  });
});
