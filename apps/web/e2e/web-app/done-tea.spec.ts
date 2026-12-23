// 14 pw-web S12: the member's "Done with tea" on the web app (Maestro `member-done-tea` member half, spec T7; 05 UX §3,
// D-04 as amended by D-70: the member's Done with tea works from `served` only).
//   - while the tea is queued there is no "Done with tea";
//   - a pool staff account takes the tea through Start → Ready → Served (real `queue-action` start/step, D-70);
//   - the member's "Refresh" (ux §0.4) shows "Done with tea" (≥ 48 px, its 05 accessible name); one press sends exactly
//     one `queue-action` `tea_done` from the browser with the web-app Origin, answered with ACAO (AC-3 browser proof);
//   - afterwards: tea completed, shake queued (unlocked), visit active (admin-db); the button is gone, no error line;
//   - page title "Your visit · Wellness Pass" throughout (ux §0.9).
// Data (spec T9): a fresh member-pool account (+91 90000 6xxxx–9xxxx, never deleted) checked in once through the real
// `member-checkin` at a throwaway centre e2e-tmp-<runId>-<n>, and a fresh pool staff account with a `staff` role there
// (no membership, so D-41 never applies); the centre is deactivated in afterAll / global-teardown. Never a fixture
// wallet. Service key only (local stack and hosted dev); skipped elsewhere.
// Expected green on arrival (S11 status screen + S4 CORS); it is S12's parity proof for `member-done-tea`.
import { randomUUID } from 'node:crypto';
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, fixtureUserId, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember } from '../test-utils/checkin';
import { freshPoolStaff, postQueueAction } from '../test-utils/queue-action';
import { PHONES } from './test-utils/signin';
import { TITLES, refreshButton, signInToVisit } from './test-utils/member';
import { DONE_WITH_TEA, isLocalStack, isQueueActionPost, ordersOf, recordPosts } from './test-utils/checkin';

const NEEDS_KEY = 'needs a service key for a pool check-in and pool staff (local stack and hosted dev only)';
const DONE_NAME = 'Done with tea, your shake then joins the shake queue';

test.describe('web Done with tea (S12; Maestro member-done-tea, spec T7; 05 UX §3)', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(1);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('tea served by staff → Refresh shows "Done with tea" → one tea_done from the browser → tea completed, shake queued', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await checkinCenter();
    const member = await freshCheckInMember({ center, actorId, credits: 2 });
    const accepted = await checkIn(member);
    const staff = await freshPoolStaff(center);

    await page.goto('/');
    await signInToVisit(page, member.user.local, center.id);
    await expect(page.getByText(`YOUR VISIT AT ${center.name.toUpperCase()}`)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveTitle(TITLES.visit);
    await expect(page.getByRole('button', { name: DONE_NAME }), 'no Done with tea while the tea is queued').toHaveCount(0);

    // Staff: Start (pick-up, FIFO first) → Ready → Served, all by the owner (D-70).
    const tea = (await ordersOf(accepted.visitId)).find((o) => o.kind === 'tea');
    expect(tea?.state).toBe('queued');
    const steps: Record<string, unknown>[] = [
      { action: 'start', orderId: tea!.id },
      { action: 'step', orderId: tea!.id, expectedState: 'preparing' },
      { action: 'step', orderId: tea!.id, expectedState: 'ready' },
    ];
    for (const s of steps) {
      const a = await postQueueAction(staff, { ...s, idempotencyKey: randomUUID() });
      expect(a.status, `staff ${String(s.action)} ${String(s.expectedState ?? '')}: ${String(a.body?.code ?? '')}`).toBe(200);
    }
    expect((await ordersOf(accepted.visitId)).find((o) => o.kind === 'tea')?.state).toBe('served');

    await refreshButton(page).click();
    const done = page.getByRole('button', { name: DONE_NAME });
    await expect(done).toBeVisible({ timeout: 20_000 });
    await expect(done).toHaveText(DONE_WITH_TEA);
    const box = await done.boundingBox();
    expect(box && box.width >= 47.5 && box.height >= 47.5, `Done with tea ≥ 48 px (got ${box?.width}×${box?.height})`).toBe(true);

    const posts = recordPosts(page, isQueueActionPost);
    await done.click();
    await expect(done).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByText("We couldn't update your tea. Ask at the counter.")).toHaveCount(0);
    await expect.poll(() => posts.list.filter((p) => p.status !== undefined).length, { timeout: 10_000 }).toBe(1);
    expect(posts.list.length, 'exactly one queue-action call').toBe(1);
    const sent = posts.list[0]!;
    expect(sent.body.action).toBe('tea_done');
    expect(sent.body.visitId).toBe(accepted.visitId);
    expect(Object.keys(sent.body).sort()).toEqual(['action', 'idempotencyKey', 'visitId']);
    expect(sent.status).toBe(200);
    const origin = new URL(page.url()).origin;
    expect(sent.origin, 'Origin = the web-app origin').toBe(origin);
    if (isLocalStack()) expect([origin, '*']).toContain(sent.acao);
    else expect(sent.acao, 'ACAO = the exact web-app origin').toBe(origin);

    const orders = await ordersOf(accepted.visitId);
    expect(orders.find((o) => o.kind === 'tea')?.state, 'tea completed').toBe('completed');
    expect(orders.find((o) => o.kind === 'shake')?.state, 'shake unlocked into the queue').toBe('queued');
    await expect(page.getByText(`YOUR VISIT AT ${center.name.toUpperCase()}`)).toBeVisible();
    await expect(page).toHaveTitle(TITLES.visit);
  });
});
