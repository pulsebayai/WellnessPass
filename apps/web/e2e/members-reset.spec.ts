// 03 step A14 — Reset PIN for members + the generic staff sentence (UX-AC-15 reset half, UX-AC-17, UX-AC-18; AC-26;
// spec UX §8 "Reset PIN", §12 `member.reset.notAllowed`, `reset.member`, `reset.staff.generic`; O-2, owner Q1/Q4).
// Member detail (UX-AC-15/17): the viewer is a pool account (+91 90000 6xxxx–9xxxx) that is center admin at a
// throwaway center A and signs in through the console once per worker (1 paced pin-login call in beforeAll; its
// session is kept in a storageState file outside test-results/). A center admin, not the platform admin, is needed:
// O-2 lets a platform admin reset everyone, so only a center admin sees the "ask a platform admin" line.
// Members are pool accounts attached at A by the fixture platform admin …0004 through the real SQL function; the one
// that is also staff gets a staff role at a second throwaway center B. Pause set-up goes through
// admin_set_membership_status (actor …0004). Nothing is deleted (D-38); fixture wallets are never written.
// Staff surfaces (UX-AC-18): the fixture "E2E Staff" …0002 (staff and member at E2E Center) is only read by the fixture
// center admin …0003 (storageState, 0 pin-login calls); a throwaway +91 90000 5xxxx staff (never a member) at A is
// read by the pool center admin and deleted in afterAll / global-teardown.
// Every Reset PIN dialog is opened and cancelled: no reset is submitted, nothing is sent (checked per dialog).
// Needs the service key (local and dev only); skips on staging. Not @smoke: creates data.
// Red at the test commit: member detail renders no Reset PIN button and no "ask a platform admin" line; the staff
// Reset PIN dialog has the 02 consequence only (no generic sentence).
import { expect, test, type Browser, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';
import { STORAGE } from './global-setup';
import { PHONES, signInPaced, storageFor } from './helpers';
import { isOurRequest } from './test-utils/requests';
import {
  assignRole,
  attachPoolMember,
  auditRowsFor,
  createPoolMember,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  fixtureUserId,
  hasServiceKey,
  membershipState,
  mustChangePin,
  pinLoginBudget,
  runId,
  setPoolMembershipStatus,
  type ThrowawayCenter,
  type ThrowawayUser,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for pool members, throwaway centers and DB checks (local and dev only)';
/** spec UX §12 `reset.member` (member detail). */
const RESET_MEMBER =
  'Their current PIN stops working and they are signed out. They use one PIN at all their centers, so the new temporary PIN works everywhere they sign in. They must change it at first sign-in.';
/** spec UX §12 `member.reset.notAllowed` (owner Q1). */
const RESET_NOT_ALLOWED = "To reset this member's PIN, ask a platform admin.";
/** 02 staff consequence (staff.spec RESET_BODY, characterization-03 RESET_BODY_02): stays, A14 only adds a sentence. */
const RESET_STAFF_02 = 'Their current PIN stops working and they are signed out. They sign in with a new temporary PIN and must change it.';
/** spec UX §12 `reset.staff.generic` (always, owner cut). */
const RESET_STAFF_GENERIC = 'If they are also a member somewhere, this PIN is used there too.';
/** The intent's wording, explicitly not used (spec UX §8, UX-AC-18). */
const OLD_SENTENCE = 'This PIN is also used for their member account.';
const FIXTURE_CENTER = 'E2E Center';
const FIXTURE_STAFF = 'E2E Staff';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.getByRole('dialog');
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
/** "Reset PIN" trigger; its accessible name may carry a visually hidden " for <name>" (02 row pattern). */
const resetTrigger = (scope: Locator) => scope.getByRole('button', { name: /^Reset PIN\b/ });
const row = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });
const nameLink = (page: Page, name: string) => row(page, name).getByRole('link', { name: new RegExp(`${esc(name)}$`) });
const toast = (page: Page, text: string) => page.getByText(text, { exact: true });

/** Records every non-GET/HEAD request (server actions are POSTs) until stop(). */
function watchMutations(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

/** Member detail of a membership the viewer may see: 200, h1 starts with the per-center display name. */
async function openMemberDetail(page: Page, membershipId: string, name: string) {
  const p = `/console/members/${membershipId}`;
  const res = await page.goto(p);
  expect(res?.status(), `${p} status`).toBe(200);
  await expect(h1(page), 'h1 = per-membership display name').toContainText(new RegExp(`^\\s*${esc(name)}`));
  // The page rendered its actions (guards the absence checks below against an unrendered page).
  await expect(button(main(page), 'Record subscription'), 'member actions rendered').toBeVisible();
}

/**
 * Opens the Reset PIN dialog from `trigger`, checks its title, Reason and prefilled Temporary PIN, runs `check`,
 * then cancels. No request may be sent while it is open (dialogs are cancelled, spec Test strategy UX-17/18).
 */
async function openAndCancelReset(page: Page, trigger: Locator, name: string, check: (d: Locator) => Promise<void>) {
  const watch = watchMutations(page);
  try {
    await trigger.click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: `Reset PIN for ${name}?`, exact: true })).toBeVisible();
    await expect(d.getByLabel('Reason')).toBeVisible();
    await expect(d.getByLabel('Temporary PIN'), 'temporary PIN prefilled by suggestPin()').toHaveValue(/^\d{6}$/);
    await check(d);
    await button(d, 'Cancel').click();
    await expect(d).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(watch.seen, 'opening and cancelling the Reset PIN dialog sends nothing').toEqual([]);
  } finally {
    watch.stop();
  }
}

/** The member variant of the dialog (spec UX §8): member consequence only, never the staff texts. */
async function expectMemberConsequence(d: Locator) {
  await expect(d).toContainText(RESET_MEMBER);
  await expect(d, 'not the 02 staff consequence').not.toContainText(RESET_STAFF_02);
  await expect(d, 'not the staff generic sentence').not.toContainText(RESET_STAFF_GENERIC);
  await expect(d).not.toContainText(OLD_SENTENCE);
}

/** The staff variant of the dialog (UX-AC-18): 02 consequence + exactly the generic sentence, never the old one. */
async function expectStaffConsequence(d: Locator) {
  await expect(d).toContainText(RESET_STAFF_02);
  await expect(d, 'generic sentence, always (owner cut)').toContainText(RESET_STAFF_GENERIC);
  await expect(d, 'never the intent wording').not.toContainText(OLD_SENTENCE);
  await expect(d, 'not the member consequence').not.toContainText('They use one PIN at all their centers');
}

/** Nothing was reset: no pending PIN change and no account.pin_reset audit row for the user. */
async function expectNotReset(userId: string) {
  expect(await mustChangePin(userId), 'no reset was stored').toBe(false);
  expect((await auditRowsFor(userId)).filter((a) => a.action === 'account.pin_reset'), 'no reset audit row').toEqual([]);
}

// ======================= member detail: pool center admin at throwaway center A =======================

test.describe('Reset PIN: pool center admin of a throwaway center, signed in through the console', () => {
  let centerA: ThrowawayCenter;
  let centerB: ThrowawayCenter;
  let paId: string;
  let caState: string;

  test.beforeAll(async ({ browser }) => {
    if (!hasServiceKey()) return;
    await pinLoginBudget.prepare(1);
    paId = await fixtureUserId(PHONES.platformAdmin);
    centerA = await createThrowawayCenter();
    centerB = await createThrowawayCenter();
    const admin = await createPoolMember({ role: 'center_admin', centerId: centerA.id });
    caState = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), `wp-reset-ca-${runId()}-${Math.floor(Math.random() * 1e6)}.json`);
    const context = await browser.newContext({ storageState: STORAGE });
    try {
      const page = await context.newPage();
      expect(await signInPaced(page, admin.local, pinLoginBudget), 'pool center admin signs in to the console').toBe('console');
      await context.storageState({ path: caState });
    } finally {
      await context.close();
    }
  });

  test.afterAll(async () => {
    if (!hasServiceKey()) return;
    await deleteThrowawayUsers();
    await deactivateThrowawayCenters();
  });

  /** A page signed in as the pool center admin of A (shared session from beforeAll). */
  async function caPage(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext({ storageState: caState });
    return { context, page: await context.newPage() };
  }

  /** A fresh pool account attached at A by …0004 (display name = account name). */
  async function memberAtA(): Promise<{ user: ThrowawayUser; membershipId: string }> {
    const user = await createPoolMember();
    const membershipId = await attachPoolMember({ user, center: centerA, actorId: paId });
    return { user, membershipId };
  }

  test('UX-AC-17 member no role (active) → Reset PIN + member consequence', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const m = await memberAtA();
    const { context, page } = await caPage(browser);
    try {
      await openMemberDetail(page, m.membershipId, m.user.name);
      await expect(main(page)).toContainText(/●\s*Active/);
      await expect(resetTrigger(main(page)), '"Reset PIN" offered (no role anywhere, AC-26)').toHaveCount(1);
      await expect(main(page).getByText(RESET_NOT_ALLOWED), 'no "ask a platform admin" line').toHaveCount(0);
      await openAndCancelReset(page, resetTrigger(main(page)), m.user.name, expectMemberConsequence);
    } finally {
      await context.close();
    }
    await expectNotReset(m.user.id);
  });

  test('UX-AC-17 member no role (paused) → same', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const m = await memberAtA();
    await setPoolMembershipStatus({ membershipId: m.membershipId, status: 'paused', reason: 'E2E reset while paused', actorId: paId });
    expect((await membershipState(m.membershipId)).status).toBe('paused');
    const { context, page } = await caPage(browser);
    try {
      await openMemberDetail(page, m.membershipId, m.user.name);
      await expect(main(page)).toContainText(/‖\s*Paused/);
      await expect(resetTrigger(main(page)), '"Reset PIN" offered for a paused membership (owner Q4)').toHaveCount(1);
      await expect(main(page).getByText(RESET_NOT_ALLOWED)).toHaveCount(0);
      await openAndCancelReset(page, resetTrigger(main(page)), m.user.name, expectMemberConsequence);
    } finally {
      await context.close();
    }
    await expectNotReset(m.user.id);
  });

  test('UX-AC-15 Reset PIN stays while paused', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const m = await memberAtA();
    const { context, page } = await caPage(browser);
    try {
      await openMemberDetail(page, m.membershipId, m.user.name);
      await expect(resetTrigger(main(page)), 'Reset PIN before the pause').toHaveCount(1);

      await button(main(page), 'Pause membership').click();
      const d = dialog(page);
      await expect(d.getByRole('heading', { name: `Pause ${m.user.name}'s membership at ${centerA.name}?`, exact: true })).toBeVisible();
      await d.getByLabel('Reason', { exact: true }).fill('E2E pause before reset');
      await button(d, 'Pause membership').click();
      await expect(toast(page, `${m.user.name}'s membership is paused.`)).toBeVisible();
      await expect(d).toHaveCount(0);
      await expect(main(page)).toContainText(/‖\s*Paused/);
      expect((await membershipState(m.membershipId)).status).toBe('paused');

      await expect(resetTrigger(main(page)), 'Reset PIN stays while paused (UX-AC-15, owner Q4)').toHaveCount(1);
      await expect(main(page).getByText(RESET_NOT_ALLOWED)).toHaveCount(0);
      await openAndCancelReset(page, resetTrigger(main(page)), m.user.name, expectMemberConsequence);

      await page.reload();
      await expect(main(page)).toContainText(/‖\s*Paused/);
      await expect(resetTrigger(main(page)), 'still offered after reload').toHaveCount(1);
    } finally {
      await context.close();
    }
    await expectNotReset(m.user.id);
  });

  test('UX-AC-17 member also staff elsewhere → no button, exact ask-a-platform-admin text, no center/role/name', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const m = await memberAtA();
    await assignRole(m.user.id, 'staff', centerB.id);
    const { context, page } = await caPage(browser);
    try {
      await openMemberDetail(page, m.membershipId, m.user.name);
      await expect(resetTrigger(main(page)), 'no Reset PIN (staff at another center, O-2)').toHaveCount(0);
      await expect(main(page).getByRole('link', { name: /Reset PIN/ })).toHaveCount(0);
      const line = main(page).getByText(RESET_NOT_ALLOWED, { exact: true });
      await expect(line, 'exact owner-Q1 line').toHaveCount(1);
      await expect(line).toBeVisible();
      // Nothing about the other center, the role or where it is held (owner Q1: one bit, no center, no name).
      for (const text of [centerB.name, centerB.slug]) {
        await expect(main(page), `"${text}" not shown`).not.toContainText(text);
      }
      await expect(main(page), 'no role named').not.toContainText(/\bstaff\b/i);
      const html = await page.content();
      expect(html.includes(centerB.name), 'other center name not in the HTML').toBe(false);
      expect(html.includes(centerB.id), 'other center id not in the HTML').toBe(false);
    } finally {
      await context.close();
    }
    await expectNotReset(m.user.id);
  });

  /** A throwaway +91 90000 5xxxx staff at A (never a member; deleted in afterAll / global-teardown). */
  async function staffAtA(): Promise<ThrowawayUser> {
    const staff = await createThrowawayUser();
    await assignRole(staff.id, 'staff', centerA.id);
    return staff;
  }

  /** Staff page of the viewer's center, with the person's row present. */
  async function openStaffRow(page: Page, name: string, centerName: string) {
    await page.goto('/console/staff');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expect(page.getByText(`Center: ${centerName}`, { exact: true })).toBeVisible();
    await expect(row(page, name)).toHaveCount(1);
  }

  /** Person detail reached from the Staff row's name link. */
  async function openPersonDetail(page: Page, name: string, centerName: string) {
    await openStaffRow(page, name, centerName);
    await nameLink(page, name).click();
    await expect(page).toHaveURL(/\/console\/people\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
  }

  test('UX-AC-18 Staff page reset dialog: generic sentence (…0002 and a 5xxxx staff), never the old sentence', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    // …0002 "E2E Staff": staff and member at E2E Center, read by the fixture center admin …0003 (read-only).
    const fixture = await browser.newContext({ storageState: storageFor('ca') });
    try {
      const page = await fixture.newPage();
      await openStaffRow(page, FIXTURE_STAFF, FIXTURE_CENTER);
      await openAndCancelReset(page, resetTrigger(row(page, FIXTURE_STAFF)), FIXTURE_STAFF, expectStaffConsequence);
    } finally {
      await fixture.close();
    }
    // A 5xxxx staff who is a member nowhere, read by the pool center admin of A: the same sentence (no membership read).
    const staff = await staffAtA();
    const { context, page } = await caPage(browser);
    try {
      await openStaffRow(page, staff.name, centerA.name);
      await openAndCancelReset(page, resetTrigger(row(page, staff.name)), staff.name, expectStaffConsequence);
    } finally {
      await context.close();
    }
    await expectNotReset(staff.id);
  });

  test('UX-AC-18 person detail: same', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const fixture = await browser.newContext({ storageState: storageFor('ca') });
    try {
      const page = await fixture.newPage();
      await openPersonDetail(page, FIXTURE_STAFF, FIXTURE_CENTER);
      await openAndCancelReset(page, resetTrigger(main(page)), FIXTURE_STAFF, expectStaffConsequence);
    } finally {
      await fixture.close();
    }
    const staff = await staffAtA();
    const { context, page } = await caPage(browser);
    try {
      await openPersonDetail(page, staff.name, centerA.name);
      await openAndCancelReset(page, resetTrigger(main(page)), staff.name, expectStaffConsequence);
    } finally {
      await context.close();
    }
    await expectNotReset(staff.id);
  });
});
