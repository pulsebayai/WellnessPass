// 14-B pw-web B2 (batch W-STAFF; 11 ux §2d/§2l, D-70 takeover; ux §0.3, UX-AC-W3; Maestro parity `staff-takeover`):
// taking over a colleague's token on the web app.
//   - parity: a colleague (pool staff, real queue-action `start`) holds token A; under "All" the card shows
//     "With <colleague>" and "Take over token 0 1 2 from <colleague>"; Take over + confirm = exactly 2 clicks
//     (maestro-taps staff-takeover, B0: 2); then "Token 012 is yours now.", the owner line "You took this over", the
//     primary is this phone's next step, and the order's owner is this staff account (admin-db);
//   - UX-AC-W3: the take-over sheet opened from the keyboard is a dialog: focus on its title, Tab and Shift+Tab stay
//     inside it, Esc = "Keep with <colleague>" (no takeover request, owner unchanged), focus returns to "Take over".
// Expected green on arrival (14-A S10 dialog behaviour + 11-B screens); recorded, not a red.
// Data: two pool staff + one pool member at a fresh throwaway centre; the visit is ended in `finally` (no refund).
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { isQueueActionPost, recordPosts } from './test-utils/checkin';
import {
  MAESTRO_TAPS,
  action,
  checkedInMember,
  counted,
  endVisits,
  expectDialog,
  expectPrimary,
  filter,
  ordersByKind,
  platformAdminId,
  poolStaffAt,
  signInToQueue,
  staffAction,
  staffCenter,
  tokenSpoken,
  tokenText,
} from './test-utils/staff';
import type { Page } from '@playwright/test';

const NEEDS_KEY = 'needs a service key for pool staff and a pool check-in (local stack and hosted dev only)';

async function setup(page: Page) {
  const actorId = await platformAdminId();
  const center = await staffCenter();
  const me = await poolStaffAt([center]);
  const colleague = await poolStaffAt([center]);
  const a = await checkedInMember(center, actorId);
  const tea = (await ordersByKind(a.visitId)).tea;
  await staffAction(colleague, { action: 'start', orderId: tea.id });
  await signInToQueue(page, me, center.name);
  await filter(page, 'all').click();
  const takeOver = page.getByTestId(`queue-takeover-tea-${tokenText(a.tokenNo)}`);
  await expect(takeOver).toBeVisible({ timeout: 15_000 });
  return { center, me, colleague, a, tea, takeOver };
}

test.describe('web staff takeover (14-B B2; Maestro staff-takeover; UX-AC-W3) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(3);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('parity staff-takeover: Take over + confirm = 2 clicks; "yours now"; owner = this account @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, me, colleague, a, tea, takeOver } = await setup(page);
    try {
      const owner = page.getByTestId(`queue-owner-tea-${tokenText(a.tokenNo)}`);
      await expect(owner).toHaveText(/^With .+/);
      await expect(takeOver).toHaveAccessibleName(new RegExp(`^Take over token ${tokenSpoken(a.tokenNo)} from .+$`));
      await expect(takeOver).toBeEnabled();
      await expect(action(page, 'tea', a.tokenNo), 'no primary on a colleague\'s token').toHaveCount(0);

      const c = counted(page);
      c.start();
      await c.click(takeOver, 'state', 'Take over');
      await expect(page.getByTestId('takeover-title')).toHaveText(new RegExp(`^Take over token ${tokenText(a.tokenNo)} from .+\\?$`), { timeout: 10_000 });
      await c.click(page.getByTestId('takeover-confirm'), 'state', 'confirm');
      await expect(page.getByText(`Token ${tokenText(a.tokenNo)} is yours now.`, { exact: true })).toBeVisible({ timeout: 15_000 });
      c.end();
      expect(c.n, 'takeover = 2 clicks with confirm (UX-AC-8)').toBe(MAESTRO_TAPS.staffTakeover);
      await expectPrimary(page, 'tea', a.tokenNo, 'Mark ready');
      await expect(owner).toHaveText('You took this over');
      await expect(page.getByTestId('takeover-title')).toHaveCount(0);
      await expect.poll(async () => (await ordersByKind(a.visitId)).tea.owner_id, { message: 'owner = this account' }).toBe(me.id);
      expect((await ordersByKind(a.visitId)).tea.id).toBe(tea.id);
      expect(colleague.id).not.toBe(me.id);
    } finally {
      await endVisits(center, me);
    }
  });

  test('UX-AC-W3: the take-over sheet is a dialog (title focus, Tab kept inside, Esc = Keep, focus back on Take over), no request on Esc', async ({ page }, info) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.skip(info.project.name === 'web-app-webkit', 'WebKit skips buttons on Tab by default; the dialog behaviour is covered in Chromium and desktop');
    const { center, me, colleague, a, takeOver } = await setup(page);
    try {
      const posts = recordPosts(page, isQueueActionPost);
      await takeOver.focus();
      await page.keyboard.press('Enter');
      const title = page.getByTestId('takeover-title');
      await expect(title).toBeVisible({ timeout: 10_000 });
      const titleText = (await title.textContent())!.trim();
      await expectDialog(page, { titleText, trigger: takeOver });
      expect(posts.list.length, 'Esc sends no takeover').toBe(0);
      expect((await ordersByKind(a.visitId)).tea.owner_id, 'owner unchanged').toBe(colleague.id);
    } finally {
      await endVisits(center, me);
    }
  });
});
