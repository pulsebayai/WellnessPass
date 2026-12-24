// 14-B pw-web B2 (batch W-STAFF; 11 ux §2b/§2f, D-04 as amended by D-70; Maestro parity `member-done-tea` staff half,
// `staff-queue` Post-serve part): the Post-serve tab on the web app.
//   - a served tea leaves the Tea tab and is counted on the Post-serve tab ("Post-serve, 1 tea waiting for Tea done");
//   - staff "Tea done" from the Post-serve card (one click) completes the tea and unlocks the shake (admin-db);
//   - member-done-tea: the member's own "Done with tea" (real queue-action `tea_done` with the member's session) removes
//     the Post-serve row on the staff page by polling (no staff click), and the badge goes to 0; tap total for the staff
//     side = maestro-taps member-done-tea (B0: 7 = 6 state changes + 1 switch);
//   - empty Post-serve shows its empty-state copy.
// Expected green on arrival (14-A shims run the 11-B screens); it is B2's parity proof for Post-serve.
// Data: pool staff + pool members at fresh throwaway centres; visits ended in `finally` (cancel without refund).
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import {
  MAESTRO_TAPS,
  action,
  card,
  checkedInMember,
  counted,
  endVisits,
  expectPrimary,
  ordersByKind,
  platformAdminId,
  poolStaffAt,
  postServeAction,
  postServeCard,
  signInToQueue,
  staffAction,
  staffCenter,
  tab,
  tokenSpoken,
  visitStatus,
} from './test-utils/staff';

const NEEDS_KEY = 'needs a service key for pool staff and a pool check-in (local stack and hosted dev only)';
const EMPTY = 'No teas waiting for Tea done. Members usually tap Done with tea themselves.';

test.describe('web staff Post-serve (14-B B2; Maestro member-done-tea, staff-queue Post-serve) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(3);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('Post-serve: empty state; served tea counted; staff Tea done (1 click) completes the tea and unlocks the shake @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const { visitId, tokenNo } = await checkedInMember(center, actorId);
      await signInToQueue(page, staff, center.name);
      await tab(page, 'postserve').click();
      await expect(page.getByText(EMPTY, { exact: true })).toBeVisible({ timeout: 15_000 });
      await tab(page, 'tea').click();
      for (const next of ['Mark ready', 'Mark served'] as const) {
        await action(page, 'tea', tokenNo).click();
        await expectPrimary(page, 'tea', tokenNo, next);
      }
      await action(page, 'tea', tokenNo).click();
      await expect(card(page, 'tea', tokenNo)).toHaveCount(0, { timeout: 15_000 });
      await expect(tab(page, 'postserve')).toHaveAccessibleName('Post-serve, 1 tea waiting for Tea done', { timeout: 10_000 });
      await tab(page, 'postserve').click();
      await expect(postServeCard(page, tokenNo)).toBeVisible({ timeout: 15_000 });
      const done = postServeAction(page, tokenNo);
      await expect(done).toHaveAccessibleName(`Tea done, token ${tokenSpoken(tokenNo)}`);
      await expect(done).toHaveText(/Tea done/);
      const box = await done.boundingBox();
      expect(box && box.height >= 55.5, `queue action ≥ 56 px high (ux §0.2; got ${box?.height})`).toBe(true);
      await done.click();
      await expect(postServeCard(page, tokenNo)).toHaveCount(0, { timeout: 15_000 });
      await expect(tab(page, 'postserve')).toHaveAccessibleName('Post-serve, 0 teas waiting for Tea done', { timeout: 10_000 });
      const o = await ordersByKind(visitId);
      expect(o.tea.state, 'tea completed').toBe('completed');
      expect(o.shake.state, 'shake unlocked').toBe('queued');
      expect((await visitStatus(visitId)).status).toBe('active');
    } finally {
      await endVisits(center, staff);
    }
  });

  test('parity member-done-tea: the member\'s Done with tea removes the Post-serve row by polling; staff clicks = 7 (6 + 1 switch) @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const { member, visitId, tokenNo } = await checkedInMember(center, actorId);
      await signInToQueue(page, staff, center.name);
      const c = counted(page);
      await expectPrimary(page, 'tea', tokenNo, 'Start preparing');
      c.start();
      for (const next of ['Mark ready', 'Mark served'] as const) {
        await c.click(action(page, 'tea', tokenNo), 'state', `tea → ${next}`);
        await expectPrimary(page, 'tea', tokenNo, next);
      }
      await c.click(action(page, 'tea', tokenNo), 'state', 'tea served');
      await expect(card(page, 'tea', tokenNo)).toHaveCount(0, { timeout: 15_000 });
      await expect(tab(page, 'postserve')).toHaveAccessibleName('Post-serve, 1 tea waiting for Tea done', { timeout: 10_000 });
      // The member taps Done with tea in their own app (0 staff clicks).
      await staffAction(member.user, { action: 'tea_done', visitId });
      await expect(tab(page, 'postserve'), 'the poll removes the row (≤ interval + 1 s; 6 s as Maestro)').toHaveAccessibleName('Post-serve, 0 teas waiting for Tea done', { timeout: 6_000 });
      await c.click(tab(page, 'shake'), 'switch', 'Shake tab');
      await expectPrimary(page, 'shake', tokenNo, 'Start preparing');
      for (const next of ['Mark ready', 'Mark served'] as const) {
        await c.click(action(page, 'shake', tokenNo), 'state', `shake → ${next}`);
        await expectPrimary(page, 'shake', tokenNo, next);
      }
      await c.click(action(page, 'shake', tokenNo), 'state', 'shake served');
      await expect(card(page, 'shake', tokenNo)).toHaveCount(0, { timeout: 15_000 });
      c.end();
      expect(c.n).toBe(MAESTRO_TAPS.memberDoneTea.total);
      expect(c.split()).toEqual({ state: MAESTRO_TAPS.memberDoneTea.stateChanges, switch: MAESTRO_TAPS.memberDoneTea.switches });
      await expect.poll(() => visitStatus(visitId), { timeout: 10_000 }).toEqual({ status: 'completed', end_reason: 'served' });
    } finally {
      await endVisits(center, staff);
    }
  });
});
