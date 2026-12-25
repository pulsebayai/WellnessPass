// 14-B pw-web B2 (batch W-STAFF; plan-14B rulings R19, R21, R23, R25; spec §3.12, OD-5 laptop; ux §0.2–§0.4, §0.9, §4;
// Maestro parity `staff-queue`, `staff-counter-switch`, `staff-fifo`): the staff Queue on the web app.
//   - parity: one visit Start → Ready → Served (tea), Post-serve Tea done, Start → Ready → Served (shake) in exactly
//     the clicks maestro-taps.test.sh counts for staff-queue (B0: 9 = 7 state changes + 2 tab switches); the same
//     visit by keyboard takes the same 9 activations (Enter on each action, one arrow key per counter switch);
//   - FIFO and My queue / All (staff-fifo); the counter switch keeps the served tea on Post-serve (staff-counter-switch);
//   - R21: "Refresh" (name "Refresh queue", ≥ 48 px) in a web-only row right after the header; one re-read per click;
//   - R25: page title "Queue · Wellness Pass" while the Queue shows (ux §0.9), never a name or token;
//   - R19: the counter tab bar is a tablist: Left/Right select with wrap-around and move focus, Space selects (no page
//     scroll), `aria-selected` on the selected tab only, exactly one tab in the Tab order;
//   - R20: My queue / All is a radiogroup: arrows select, `aria-checked`, one radio in the Tab order;
//   - R23: the two hidden counter lists carry `inert`, and Tab never focuses anything inside them (UX-AC-W2);
//   - "laptop" (OD-5, R21): at 1366 × 768 the column is 600 px and centred, the tab bar sits inside the column at the
//     viewport bottom, header + Refresh row + status line + filter + list heading + tab bar ≤ 384 px, no horizontal
//     scroll at 100 % and at 200 % zoom (683 CSS px), every queue action and tab reachable by Tab with the focus ring.
// Red at the B2 test commit (expected): no Refresh on the Queue, title "Wellness Pass", arrow keys inert on the tab bar
// and the filter, no `aria-selected`/`aria-checked`, no `inert`, focus reaches the hidden lists, laptop budget (no
// Refresh row). Green on arrival (expected, recorded): the click parity, FIFO, counter switch, reflow.
// Data: fresh pool staff (staff role, no membership) and pool members at a fresh throwaway centre per test; every
// visit started is ended in `finally` (cancel without refund). Service key only (local stack and hosted dev).
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { RING, focusRing } from './test-utils/signin';
import { reflowProblems } from './test-utils/member';
import {
  COLUMN_PX,
  LAPTOP,
  MAESTRO_TAPS,
  QUEUE_REFRESH_LABEL,
  STAFF_TITLES,
  action,
  card,
  checkedInMember,
  counted,
  endVisits,
  expectDialog,
  expectPrimary,
  filter,
  focusOn,
  focusedInfo,
  isStaffQueueRead,
  ordersByKind,
  platformAdminId,
  poolStaffAt,
  postServeAction,
  postServeCard,
  queueRefresh,
  signInToQueue,
  staffAction,
  staffCenter,
  tab,
  tabWalk,
  tokenSpoken,
  tokenText,
  visitStatus,
} from './test-utils/staff';
import type { Page } from '@playwright/test';

const NEEDS_KEY = 'needs a service key for pool staff and a pool check-in (local stack and hosted dev only)';
const IN_LINE = 'In line. Start the oldest token first.';

/** A fresh centre, pool staff there, one checked-in member, the staff signed in on the Queue. */
async function queueWithOneVisit(page: Page, o: { rich?: boolean } = {}) {
  const actorId = await platformAdminId();
  const center = await staffCenter(o);
  const staff = await poolStaffAt([center]);
  const v = await checkedInMember(center, actorId);
  await signInToQueue(page, staff, center.name);
  return { actorId, center, staff, ...v };
}

test.describe('web staff Queue (14-B B2; Maestro staff-queue, staff-counter-switch, staff-fifo; R19–R25) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    // Per project: one sign-in per test (≤ 10 here + 3 laptop).
    await pinLoginBudget.prepare(14);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('parity staff-queue: 9 clicks (7 state changes + 2 tab switches) take one visit to completed @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, staff, visitId, tokenNo } = await queueWithOneVisit(page);
    try {
      const c = counted(page);
      await expectPrimary(page, 'tea', tokenNo, 'Start preparing');
      c.start();
      await c.click(action(page, 'tea', tokenNo), 'state', 'tea start');
      await expectPrimary(page, 'tea', tokenNo, 'Mark ready');
      await c.click(action(page, 'tea', tokenNo), 'state', 'tea ready');
      await expectPrimary(page, 'tea', tokenNo, 'Mark served');
      await c.click(action(page, 'tea', tokenNo), 'state', 'tea served');
      await expect(card(page, 'tea', tokenNo), 'the served tea leaves the Tea tab (11 ux §2b)').toHaveCount(0, { timeout: 15_000 });
      await expect(tab(page, 'postserve')).toHaveAccessibleName('Post-serve, 1 tea waiting for Tea done', { timeout: 10_000 });
      await c.click(tab(page, 'postserve'), 'switch', 'Post-serve tab');
      await expect(postServeAction(page, tokenNo)).toHaveAccessibleName(`Tea done, token ${tokenSpoken(tokenNo)}`, { timeout: 15_000 });
      await c.click(postServeAction(page, tokenNo), 'state', 'Tea done');
      await expect(postServeCard(page, tokenNo)).toHaveCount(0, { timeout: 15_000 });
      await c.click(tab(page, 'shake'), 'switch', 'Shake tab');
      await expectPrimary(page, 'shake', tokenNo, 'Start preparing');
      await c.click(action(page, 'shake', tokenNo), 'state', 'shake start');
      await expectPrimary(page, 'shake', tokenNo, 'Mark ready');
      await c.click(action(page, 'shake', tokenNo), 'state', 'shake ready');
      await expectPrimary(page, 'shake', tokenNo, 'Mark served');
      await c.click(action(page, 'shake', tokenNo), 'state', 'shake served');
      await expect(card(page, 'shake', tokenNo)).toHaveCount(0, { timeout: 15_000 });
      c.end();
      expect(c.n, `clicks per visit = maestro-taps staff-queue total (${c.log.map((x) => x.what).join(' | ')})`).toBe(MAESTRO_TAPS.staffQueue.total);
      expect(c.split()).toEqual({ state: MAESTRO_TAPS.staffQueue.stateChanges, switch: MAESTRO_TAPS.staffQueue.switches });
      await expect.poll(() => visitStatus(visitId), { message: 'the visit ends completed / served', timeout: 10_000 }).toEqual({ status: 'completed', end_reason: 'served' });
    } finally {
      await endVisits(center, staff);
    }
  });

  test('keyboard: the same visit takes the same 9 activations (Enter on each action, one arrow key per counter switch) @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, staff, visitId, tokenNo } = await queueWithOneVisit(page);
    try {
      const c = counted(page);
      await expectPrimary(page, 'tea', tokenNo, 'Start preparing');
      c.start();
      for (const next of ['Mark ready', 'Mark served'] as const) {
        await focusOn(action(page, 'tea', tokenNo));
        await c.press('Enter', 'state', `tea → ${next}`);
        await expectPrimary(page, 'tea', tokenNo, next);
      }
      await focusOn(action(page, 'tea', tokenNo));
      await c.press('Enter', 'state', 'tea served');
      await expect(card(page, 'tea', tokenNo)).toHaveCount(0, { timeout: 15_000 });
      // Tea → Post-serve: one ArrowLeft (wrap-around; order Tea, Shake, Post-serve), R19.
      await focusOn(tab(page, 'tea'));
      await c.press('ArrowLeft', 'switch', 'Tea → Post-serve');
      await expect(tab(page, 'postserve'), 'ArrowLeft selects Post-serve (R19 wrap)').toHaveAttribute('aria-selected', 'true');
      await expect(tab(page, 'postserve'), 'focus follows the selected tab').toBeFocused();
      await expect(postServeAction(page, tokenNo)).toBeVisible({ timeout: 15_000 });
      await focusOn(postServeAction(page, tokenNo));
      await c.press('Enter', 'state', 'Tea done');
      await expect(postServeCard(page, tokenNo)).toHaveCount(0, { timeout: 15_000 });
      // Post-serve → Shake: one ArrowLeft.
      await focusOn(tab(page, 'postserve'));
      await c.press('ArrowLeft', 'switch', 'Post-serve → Shake');
      await expect(tab(page, 'shake')).toHaveAttribute('aria-selected', 'true');
      await expectPrimary(page, 'shake', tokenNo, 'Start preparing');
      for (const next of ['Mark ready', 'Mark served'] as const) {
        await focusOn(action(page, 'shake', tokenNo));
        await c.press('Enter', 'state', `shake → ${next}`);
        await expectPrimary(page, 'shake', tokenNo, next);
      }
      await focusOn(action(page, 'shake', tokenNo));
      await c.press('Enter', 'state', 'shake served');
      await expect(card(page, 'shake', tokenNo)).toHaveCount(0, { timeout: 15_000 });
      c.end();
      expect(c.n, 'keyboard activations per visit = the click count').toBe(MAESTRO_TAPS.staffQueue.total);
      expect(c.split()).toEqual({ state: MAESTRO_TAPS.staffQueue.stateChanges, switch: MAESTRO_TAPS.staffQueue.switches });
      await expect.poll(() => visitStatus(visitId), { timeout: 10_000 }).toEqual({ status: 'completed', end_reason: 'served' });
    } finally {
      await endVisits(center, staff);
    }
  });

  test('parity staff-fifo: only the oldest token offers Start; My queue / All show a colleague\'s token; Finish first @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    const colleague = await poolStaffAt([center]);
    try {
      const a = await checkedInMember(center, actorId);
      const b = await checkedInMember(center, actorId);
      const cc = await checkedInMember(center, actorId);
      await signInToQueue(page, staff, center.name);
      await expect(filter(page, 'mine'), 'My queue is the default').toBeVisible();
      await expectPrimary(page, 'tea', a.tokenNo, 'Start preparing');
      await expect(action(page, 'tea', b.tokenNo), 'no Start on a newer token').toHaveCount(0);
      await expect(action(page, 'tea', cc.tokenNo)).toHaveCount(0);
      await expect(page.getByText(IN_LINE, { exact: true }).first()).toBeVisible();

      // A colleague picks up A (real queue-action start); B becomes FIFO-first for this phone.
      const tea = (await ordersByKind(a.visitId)).tea;
      await staffAction(colleague, { action: 'start', orderId: tea.id });
      await expectPrimary(page, 'tea', b.tokenNo, 'Start preparing');
      await action(page, 'tea', b.tokenNo).click();
      await expectPrimary(page, 'tea', b.tokenNo, 'Mark ready');
      await expect(page.getByTestId(`queue-owner-tea-${tokenText(b.tokenNo)}`)).toHaveText('You started this');
      await expect(action(page, 'tea', cc.tokenNo)).toHaveAccessibleName(`Finish token ${tokenText(b.tokenNo)} first, token ${tokenSpoken(cc.tokenNo)}`);
      await expect(action(page, 'tea', cc.tokenNo)).toBeDisabled();

      await filter(page, 'all').click();
      await expect(page.getByTestId(`queue-owner-tea-${tokenText(a.tokenNo)}`)).toHaveText(/^With /, { timeout: 10_000 });
      await expect(action(page, 'tea', a.tokenNo), 'no action on a colleague\'s token').toHaveCount(0);
      await filter(page, 'mine').click();
      await expect(card(page, 'tea', a.tokenNo), 'My queue hides a colleague\'s token').toHaveCount(0, { timeout: 10_000 });
    } finally {
      await endVisits(center, staff);
    }
  });

  test('parity staff-counter-switch: the served tea is counted on Post-serve; the Shake tab shows the unlocked shake @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, staff, member, visitId, tokenNo } = await queueWithOneVisit(page);
    try {
      for (const next of ['Mark ready', 'Mark served'] as const) {
        await action(page, 'tea', tokenNo).click();
        await expectPrimary(page, 'tea', tokenNo, next);
      }
      await action(page, 'tea', tokenNo).click();
      await expect(tab(page, 'postserve')).toHaveAccessibleName('Post-serve, 1 tea waiting for Tea done', { timeout: 15_000 });
      // The member's own Done with tea (05 UX §3; real queue-action tea_done with the member's session).
      await staffAction(member.user, { action: 'tea_done', visitId });
      await expect(tab(page, 'postserve')).toHaveAccessibleName('Post-serve, 0 teas waiting for Tea done', { timeout: 10_000 });
      await tab(page, 'shake').click();
      await expectPrimary(page, 'shake', tokenNo, 'Start preparing');
    } finally {
      await endVisits(center, staff);
    }
  });

  test('R21 Refresh: "Refresh", name "Refresh queue", ≥ 48 px, in its own row right after the header; a click re-reads the queue', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, staff } = await queueWithOneVisit(page);
    try {
      const r = queueRefresh(page);
      await expect(r, 'one Refresh on the Queue (ux §0.4)').toHaveCount(1);
      await expect(r).toHaveText('Refresh');
      await expect(r).toHaveAccessibleName(QUEUE_REFRESH_LABEL);
      const box = await r.boundingBox();
      expect(box && box.width >= 47.5 && box.height >= 47.5, `Refresh ≥ 48 px (got ${box?.width}×${box?.height})`).toBe(true);
      const placement = await page.evaluate(() => {
        const refresh = document.querySelector('[data-testid="web-refresh-button"]');
        const more = document.querySelector('[aria-label="More options"]');
        const tabs = document.querySelector('[data-testid="queue-tab-tea"]');
        if (!refresh || !more || !tabs) return 'missing element';
        if (more.parentElement && more.parentElement.contains(refresh)) return 'inside the header row (R21: its own row)';
        if (!(more.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING)) return 'before the header';
        if (!(refresh.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING)) return 'after the tab bar';
        const hb = more.getBoundingClientRect();
        const rb = refresh.getBoundingClientRect();
        if (rb.top < hb.bottom - 1) return 'not below the header buttons';
        return 'ok';
      });
      expect(placement, 'Refresh sits in a row after the header (R21)').toBe('ok');
      // Right-aligned in the column.
      const col = await page.evaluate(() => {
        const t = document.querySelector('[data-testid="queue-tab-tea"]')?.parentElement?.getBoundingClientRect();
        return t ? { left: t.left, right: t.right } : null;
      });
      expect(col && box && box.x + box.width > (col.left + col.right) / 2, 'Refresh is right-aligned (right half of the column)').toBe(true);

      // A click right after a poll (interval ≥ 1 s): the click's read is the one that starts within 600 ms.
      const reads: number[] = [];
      page.on('request', (q) => {
        if (isStaffQueueRead(q)) reads.push(Date.now());
      });
      await expect.poll(() => reads.length, { message: 'the Queue polls', timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      const last = reads.length;
      await expect.poll(() => reads.length, { timeout: 10_000 }).toBeGreaterThan(last);
      const at = Date.now();
      await r.click();
      await expect.poll(() => reads.filter((t) => t >= at && t - at <= 600).length, { message: 'Refresh reads staff_queue at once', timeout: 3_000 }).toBeGreaterThanOrEqual(1);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('R25 title: "Queue · Wellness Pass" while the Queue shows; no name, token or centre in it', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, staff } = await queueWithOneVisit(page);
    try {
      await expect(page, 'ux §0.9 Queue title').toHaveTitle(STAFF_TITLES.queue, { timeout: 10_000 });
      await page.waitForTimeout(1_500);
      await expect(page, 'still the Queue title 1.5 s later (index must not overwrite it)').toHaveTitle(STAFF_TITLES.queue);
      expect(await page.title()).not.toMatch(/\d|E2E|e2e-tmp/);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('R19 counter tab bar: tablist; Left/Right select with wrap and move focus; Space selects without scrolling; aria-selected; one tab stop', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, staff, member, visitId, tokenNo } = await queueWithOneVisit(page);
    try {
      // B2 red-run fix (51565256382, R42–R45 note): a freshly checked-in shake is `locked` and the Shake list shows
      // queued/in-progress shakes only, so the tea is taken through by the real queue-action (staff Start → Ready →
      // Served, the member's Done with tea) first: the shake is then queued and is the Shake tab's content below.
      const o = await ordersByKind(visitId);
      await staffAction(staff, { action: 'start', orderId: o.tea.id });
      await staffAction(staff, { action: 'step', orderId: o.tea.id, expectedState: 'preparing' });
      await staffAction(staff, { action: 'step', orderId: o.tea.id, expectedState: 'ready' });
      await staffAction(member.user, { action: 'tea_done', visitId });
      await expect(tab(page, 'shake'), 'the poll shows the queued shake on the Shake badge').toHaveAccessibleName('Shake counter, 1 token', { timeout: 15_000 });
      await expect(page.getByRole('tablist')).toHaveCount(1);
      const sel = () =>
        page.evaluate(() => ['tea', 'shake', 'postserve'].map((k) => document.querySelector(`[data-testid="queue-tab-${k}"]`)?.getAttribute('aria-selected') ?? null));
      const tabIdx = () =>
        page.evaluate(() => ['tea', 'shake', 'postserve'].map((k) => document.querySelector(`[data-testid="queue-tab-${k}"]`)?.getAttribute('tabindex') ?? null));
      expect(await sel(), 'aria-selected on the Tea tab only (R19, F-a)').toEqual(['true', 'false', 'false']);
      expect(await tabIdx(), 'only the selected tab is in the Tab order').toEqual(['0', '-1', '-1']);

      await tab(page, 'tea').focus();
      await page.keyboard.press('ArrowRight');
      await expect(tab(page, 'shake'), 'ArrowRight selects Shake').toHaveAttribute('aria-selected', 'true');
      await expect(tab(page, 'shake'), 'focus follows').toBeFocused();
      expect(await tabIdx()).toEqual(['-1', '0', '-1']);
      await expect(action(page, 'shake', tokenNo).or(card(page, 'shake', tokenNo)).first()).toBeVisible();
      await page.keyboard.press('ArrowRight');
      await expect(tab(page, 'postserve')).toHaveAttribute('aria-selected', 'true');
      await expect(tab(page, 'postserve')).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(tab(page, 'tea'), 'ArrowRight wraps to Tea').toHaveAttribute('aria-selected', 'true');
      await expect(tab(page, 'tea')).toBeFocused();
      await page.keyboard.press('ArrowLeft');
      await expect(tab(page, 'postserve'), 'ArrowLeft wraps to Post-serve').toHaveAttribute('aria-selected', 'true');
      expect(await sel()).toEqual(['false', 'false', 'true']);

      // Up/Down do not switch counters (R19: page keys untouched).
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowDown');
      expect(await sel(), 'Up/Down leave the selection').toEqual(['false', 'false', 'true']);

      // Space on a focused, unselected tab selects it; the page does not scroll.
      await tab(page, 'tea').focus();
      const y0 = await page.evaluate(() => window.scrollY);
      await page.keyboard.press(' ');
      await expect(tab(page, 'tea'), 'Space selects the focused tab (R19)').toHaveAttribute('aria-selected', 'true');
      expect(await page.evaluate(() => window.scrollY), 'Space does not scroll the page').toBe(y0);
      // Enter on a focused tab still selects it once (react-native-web presses on Enter, F-c).
      await tab(page, 'shake').focus();
      await page.keyboard.press('Enter');
      await expect(tab(page, 'shake')).toHaveAttribute('aria-selected', 'true');
      expect(await sel()).toEqual(['false', 'true', 'false']);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('R20 My queue / All: radiogroup "Show"; arrows select and move focus; aria-checked; one radio in the Tab order', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, staff } = await queueWithOneVisit(page);
    try {
      const group = page.getByRole('radiogroup', { name: 'Show', exact: true });
      await expect(group).toHaveCount(1);
      await expect(filter(page, 'mine'), 'My queue checked (aria-checked, R15/R20)').toHaveAttribute('aria-checked', 'true');
      await expect(filter(page, 'all')).toHaveAttribute('aria-checked', 'false');
      await expect(filter(page, 'mine')).toHaveAttribute('tabindex', '0');
      await expect(filter(page, 'all')).toHaveAttribute('tabindex', '-1');
      await filter(page, 'mine').focus();
      await page.keyboard.press('ArrowRight');
      await expect(filter(page, 'all'), 'ArrowRight selects All').toHaveAttribute('aria-checked', 'true');
      await expect(filter(page, 'all')).toBeFocused();
      await expect(filter(page, 'mine')).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('ArrowLeft');
      await expect(filter(page, 'mine'), 'ArrowLeft selects My queue').toHaveAttribute('aria-checked', 'true');
      await expect(filter(page, 'mine')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(filter(page, 'all'), 'ArrowDown also moves (radio group)').toHaveAttribute('aria-checked', 'true');
    } finally {
      await endVisits(center, staff);
    }
  });

  test('R23 hidden counter lists: exactly the two hidden lists are inert, following the tab; Tab never focuses inside one', async ({ page }, info) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { center, staff, tokenNo } = await queueWithOneVisit(page);
    try {
      // The member's tea card (Start preparing + More) sits in the Tea list; with the Shake tab shown that list is
      // hidden (opacity 0) but still in the DOM: its buttons must not be reachable (UX-AC-W2).
      await expectPrimary(page, 'tea', tokenNo, 'Start preparing');
      const inertInfo = () =>
        page.evaluate(() => {
          const els = Array.from(document.querySelectorAll('[inert]'));
          return { n: els.length, teaInert: els.some((e) => !!e.querySelector('[data-testid^="queue-card-tea-"]')) };
        });
      expect(await inertInfo(), 'Tea shown: two hidden lists (Shake, Post-serve) are inert, the Tea list is not').toEqual({ n: 2, teaInert: false });
      await tab(page, 'shake').click();
      await expect.poll(inertInfo, { message: 'Shake shown: Tea and Post-serve inert' }).toEqual({ n: 2, teaInert: true });
      await tab(page, 'postserve').click();
      await expect.poll(inertInfo, { message: 'Post-serve shown: Tea and Shake inert' }).toEqual({ n: 2, teaInert: true });
      await tab(page, 'shake').click();
      await expect.poll(inertInfo).toEqual({ n: 2, teaInert: true });

      test.skip(info.project.name === 'web-app-webkit', 'WebKit skips buttons on Tab by default; the inert attribute is checked above');
      await page.locator('body').click({ position: { x: 2, y: 2 } });
      const walk = await tabWalk(page, 40);
      expect(walk.problems, 'UX-AC-W2: no focused element hidden (opacity 0 list), inert or under the tab bar').toEqual([]);
      expect(walk.seen.some((x) => x.testId === 'queue-tab-shake'), 'non-vacuity: Tab reached the selected Shake tab').toBe(true);
      const hiddenTea = [`queue-action-tea-${tokenText(tokenNo)}`, `queue-more-tea-${tokenText(tokenNo)}`];
      expect(walk.seen.filter((x) => hiddenTea.includes(x.testId ?? '')).map((x) => x.testId), 'the hidden Tea card\'s buttons are never focused').toEqual([]);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('UX-AC-W3: the More sheet is a dialog (title focus, Tab kept inside, Esc closes, focus back on "More options")', async ({ page }, info) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.skip(info.project.name === 'web-app-webkit', 'WebKit skips buttons on Tab by default');
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    await signInToQueue(page, staff, center.name);
    const more = page.getByRole('button', { name: 'More options', exact: true });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Not served (refunds)', exact: true })).toBeVisible({ timeout: 10_000 });
    await expectDialog(page, { titleText: 'More', trigger: more, tabs: 4 });
  });

  test.describe('laptop (OD-5; R21; ux §0.2, §4)', () => {
    test.use({ viewport: LAPTOP });

    test('1366 × 768: 600 px column centred; tab bar inside it at the viewport bottom; header..heading + tab bar ≤ 384 px', async ({ page }) => {
      test.skip(!hasServiceKey(), NEEDS_KEY);
      const { center, staff } = await queueWithOneVisit(page);
      try {
        await expect(queueRefresh(page), 'the Refresh row is part of the budget (R21)').toBeVisible();
        const m = await page.evaluate(() => {
          const bar = document.querySelector('[role="tablist"]')!.getBoundingClientRect();
          const more = document.querySelector('[aria-label="More options"]')!;
          const header = more.parentElement!.getBoundingClientRect();
          const refresh = document.querySelector('[data-testid="web-refresh-button"]')!.getBoundingClientRect();
          const show = document.querySelector('[role="radiogroup"]')!.getBoundingClientRect();
          const h = Array.from(document.querySelectorAll('h1')).find((e) => (e.textContent ?? '').trim() === 'Tea queue');
          const heading = h ? h.getBoundingClientRect() : null;
          return {
            vw: document.documentElement.clientWidth,
            vh: window.innerHeight,
            bar: { left: bar.left, right: bar.right, top: bar.top, bottom: bar.bottom, height: bar.height },
            headerTop: header.top,
            refreshBottom: refresh.bottom,
            showBottom: show.bottom,
            headingBottom: heading ? heading.bottom : null,
          };
        });
        expect(Math.round(m.bar.right - m.bar.left), 'tab bar width = the 600 px column').toBe(COLUMN_PX);
        expect(Math.abs(m.bar.left - (m.vw - m.bar.right)), 'column centred (equal margins)').toBeLessThanOrEqual(1);
        expect(Math.abs(m.bar.bottom - m.vh), 'tab bar at the viewport bottom').toBeLessThanOrEqual(1);
        expect(m.headingBottom, 'the Tea list heading is on screen').not.toBeNull();
        const used = m.headingBottom! - m.headerTop + m.bar.height;
        expect(used, `header + Refresh row + status + filter + heading + tab bar ≤ 50 % of 768 (got ${Math.round(used)} px)`).toBeLessThanOrEqual(LAPTOP.height / 2);
        expect(m.refreshBottom).toBeLessThanOrEqual(m.headingBottom!);
        expect(m.showBottom).toBeLessThanOrEqual(m.headingBottom!);
      } finally {
        await endVisits(center, staff);
      }
    });

    test('no horizontal scroll at 100 % (1366 px) and at 200 % zoom (683 CSS px)', async ({ page }) => {
      test.skip(!hasServiceKey(), NEEDS_KEY);
      const { center, staff } = await queueWithOneVisit(page);
      try {
        expect(await reflowProblems(page), 'reflow at 1366 px').toEqual([]);
        await page.setViewportSize({ width: 683, height: 384 });
        await page.waitForTimeout(500);
        expect(await reflowProblems(page), 'reflow at 683 CSS px (200 % zoom)').toEqual([]);
        await expect(tab(page, 'tea')).toBeVisible();
      } finally {
        await endVisits(center, staff);
      }
    });

    test('keyboard: every queue action and the selected tab are reachable by Tab with the focus ring; nothing focused is hidden', async ({ page }, info) => {
      test.skip(!hasServiceKey(), NEEDS_KEY);
      test.skip(info.project.name === 'web-app-webkit', 'WebKit skips buttons on Tab by default');
      const { center, staff, tokenNo } = await queueWithOneVisit(page);
      try {
        await page.locator('body').click({ position: { x: 2, y: 2 } });
        const walk = await tabWalk(page, 40);
        const ids = walk.seen.map((s) => s.testId);
        expect(ids, 'Add guest reachable').toContain('queue-add-guest');
        expect(ids, 'Refresh reachable').toContain('web-refresh-button');
        expect(ids, 'the tea action reachable').toContain(`queue-action-tea-${tokenText(tokenNo)}`);
        expect(ids, 'the selected tab reachable').toContain('queue-tab-tea');
        expect(ids.filter((x) => x === 'queue-tab-shake' || x === 'queue-tab-postserve'), 'unselected tabs are not Tab stops (R19)').toEqual([]);
        expect(walk.problems, 'UX-AC-W2: no focused element hidden or under the tab bar').toEqual([]);
        await action(page, 'tea', tokenNo).focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        expect((await focusedInfo(page)).testId).toBe(`queue-action-tea-${tokenText(tokenNo)}`);
        expect(await focusRing(page), 'tea action: visible focus ring (ux §0.3)').toEqual(RING);
      } finally {
        await endVisits(center, staff);
      }
    });
  });
});
