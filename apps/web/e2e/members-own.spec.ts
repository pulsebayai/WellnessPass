// 03 batch W2, step A13 — own membership (UX-AC-33; AC-18; D-41, owner Q2; spec UX §0 "Own membership", §3).
// A pool account (+91 90000 6xxxx–9xxxx, "E2E Tmp Member …") is center admin at a throwaway center and is attached
// there as a member by the fixture platform admin …0004 (self-attach is not needed: another admin attaches it).
// It signs in through the console (1 paced pin-login call) and views its own membership: "You" on the roster row and
// the h1, the exact own-membership line, and none of the six write controls nor Void. A second pool member at the
// same center, viewed by the same admin, shows those controls (so their absence on the own membership is not vacuous).
// Set-up entries go through the real SQL functions (actor …0004); nothing is deleted (D-38); fixture wallets are
// never written. The forced-call half of UX-AC-33 (`forbidden`, nothing written) is proven by pg 0019 and fn
// console-admin-members (AC map), not here: the console renders no control to force.
// Needs the service key (local and dev only); skips on staging. Not @smoke: writes data.
// Red at the test commit: the roster "You" tag exists (A11), then /console/members/<id> is a 404 (no detail page).
import { expect, test, type Page } from '@playwright/test';
import { STORAGE } from './global-setup';
import { PHONES, signInPaced } from './helpers';
import {
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureUserId,
  hasServiceKey,
  ledgerOf,
  membershipState,
  pinLoginBudget,
  recordPoolGrant,
  runId,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for pool members, throwaway centers and DB checks (local and dev only)';
const SELF_LINE = 'This is your own membership. Another admin must record your credits or change your status or name.';
const RESET_NOT_ALLOWED = "To reset this member's PIN, ask a platform admin.";
/** The six member write controls of spec UX §3 (D-41: hidden, not disabled, on one's own membership). */
const WRITE_CONTROLS = ['Record subscription', 'Add opening balance', 'Edit name', 'Pause membership', 'Resume membership', 'Reset PIN'];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const main = (page: Page) => page.getByRole('main');
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const rosterRow = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });
const historyTable = (page: Page) =>
  main(page).getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Change' }) });

async function openDetail(page: Page, membershipId: string, name: string) {
  const path = `/console/members/${membershipId}`;
  const res = await page.goto(path);
  expect(res?.status(), `${path} status`).toBe(200);
  await expect(h1(page)).toContainText(new RegExp(`^\\s*${esc(name)}`));
}

test.describe('Own membership: pool center admin signed in through the console', () => {
  test.beforeAll(async () => {
    await pinLoginBudget.prepare(1);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-33 You on row and h1, own line, no write controls', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const center = await createThrowawayCenter();
    const admin = await createPoolMember({ role: 'center_admin', centerId: center.id });
    const own = await attachPoolMember({ user: admin, center, actorId: paId });
    const otherUser = await createPoolMember();
    const other = await attachPoolMember({ user: otherUser, center, actorId: paId });
    // Live grants on both wallets, so a Void button would show on any membership that is not the viewer's own.
    // No opening balance on either: "Add opening balance" would show for both.
    await recordPoolGrant({ membershipId: own, credits: 5, orderId: `E2E-ORDER-${runId()}-own-${Math.floor(Math.random() * 9000) + 1000}`, actorId: paId });
    await recordPoolGrant({ membershipId: other, credits: 7, orderId: `E2E-ORDER-${runId()}-other-${Math.floor(Math.random() * 9000) + 1000}`, actorId: paId });

    const context = await browser.newContext({ storageState: STORAGE });
    try {
      const page = await context.newPage();
      expect(await signInPaced(page, admin.local, pinLoginBudget), 'pool center admin signs in to the console').toBe('console');

      // roster: "You" on the own row only
      const roster = await page.goto('/console/members');
      expect(roster?.status(), '/console/members status').toBe(200);
      await expect(rosterRow(page, admin.name)).toHaveCount(1);
      await expect(rosterRow(page, admin.name).getByText('You', { exact: true }), 'own row tagged "You"').toBeVisible();
      await expect(rosterRow(page, otherUser.name)).toHaveCount(1);
      await expect(rosterRow(page, otherUser.name).getByText('You', { exact: true })).toHaveCount(0);

      // own detail: "You" in the h1, the exact own line, no write control, no Void, no reset line
      await openDetail(page, own, admin.name);
      await expect(h1(page).getByText('You', { exact: true }), 'h1 carries the "You" tag').toBeVisible();
      await expect(main(page).getByText(SELF_LINE, { exact: true })).toBeVisible();
      await expect(main(page).getByText(`Balance at ${center.name}`, { exact: true }), 'detail rendered (balance card)').toBeVisible();
      await expect(main(page).getByText(/^\s*5 credits\s*$/)).toBeVisible();
      await expect(historyTable(page), 'history rendered').toContainText('+5');
      for (const name of WRITE_CONTROLS) {
        await expect(main(page).getByRole('button', { name, exact: true }), `no "${name}" control`).toHaveCount(0);
        await expect(main(page).getByRole('link', { name, exact: true }), `no "${name}" link`).toHaveCount(0);
      }
      await expect(main(page).getByRole('button', { name: /Void/ }), 'no Void').toHaveCount(0);
      await expect(historyTable(page).getByRole('button'), 'no history action').toHaveCount(0);
      await expect(main(page).getByText(RESET_NOT_ALLOWED), 'no reset line on one\'s own membership').toHaveCount(0);

      // another member at the same center, same viewer: the controls are there (guards the checks above)
      await openDetail(page, other, otherUser.name);
      await expect(h1(page).getByText('You', { exact: true })).toHaveCount(0);
      await expect(main(page).getByText(SELF_LINE, { exact: true })).toHaveCount(0);
      for (const name of ['Record subscription', 'Add opening balance', 'Edit name', 'Pause membership']) {
        await expect(main(page).getByRole('button', { name, exact: true }), `"${name}" offered for another member`).toBeVisible();
      }
      await expect(historyTable(page).getByRole('button', { name: /Void/ }), 'Void offered for another member').toHaveCount(1);
    } finally {
      await context.close();
    }

    // nothing was written to the own membership by viewing it
    expect((await ledgerOf(own)).map((e) => [e.entry_type, e.quantity])).toEqual([['grant', 5]]);
    expect((await membershipState(own)).status).toBe('active');
  });
});
