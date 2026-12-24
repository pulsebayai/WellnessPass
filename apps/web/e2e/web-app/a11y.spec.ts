// 14 pw-web S11 (batch W-MEMBER-A): accessibility of the member read screens on the web app. AC-13 + UX-AC-W4/W5/W6:
//   - axe: 0 serious or critical violations on Sign in, the wallet, the visit status, not found, `/scan`;
//   - every visible button, link, radio and input is ≥ 48 × 48 CSS px (ux §0.2);
//   - exactly one visible h1 per screen and the ux §0.9 page title (react-native-web renders accessibilityRole
//     "header" as h1, so a second header on a screen is a second h1);
//   - reflow (UX-AC-W6): at a 320 CSS px wide layout (= a 640 px window at 200 % zoom, WCAG 1.4.10) no horizontal
//     scrolling and no text cut off or pushed off-screen;
//   - visible focus (ux §0.3, UX-AC-W5): keyboard focus on the screen's controls shows the 2 px solid #245c48 ring
//     (@desktop, Chromium: WebKit skips buttons on Tab by default).
// Data (spec T9): the fixture member (…0001) signs in and reads only; the visit status uses one pool member checked in
// once at a throwaway centre (test-utils/checkin.ts; service key: local stack and hosted dev only, skipped elsewhere).
// S11 addendum (rulings R10, R12; spec §3.12): decorative glyphs (●, ○, ◐, ✓, ✕, ‖, !, i, ›) and the visit clock
// "Now …" sit under aria-hidden="true" wherever the screens show them; with the centre switcher open the page keeps one
// h1 ("Hello, …") and the sheet title "Choose a center" is an h2; "History at …" is an h2; the switcher's radio dots
// are hidden. Red at the addendum commit: every glyph exposed (react-native-web drops accessibilityElementsHidden),
// "History at …"/"Choose a center" render as h1.
// Red at the test commit: page titles (wallet, visit, not found, /scan), one h1 (wallet has two: "Hello, …" and
// "History at …"; not found and /scan have none), the wallet's Refresh/hint missing. Copy typed from ux.md.
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, fixtureUserId, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember, type CheckInMember } from '../test-utils/checkin';
import { PHONES, RING, countPosts, focusRing, phoneInput, pinInput, signInButton } from './test-utils/signin';
import {
  TITLES,
  hero,
  hint,
  reflowProblems,
  refreshButton,
  glyphProbe,
  hiddenFromAt,
  signInToVisit,
  signInFixtureMember,
  smallTargets,
  visibleH1Count,
} from './test-utils/member';
import * as staffUtils from './test-utils/staff';

const NEEDS_KEY = 'needs a service key for a pool check-in (local stack and hosted dev only)';

async function axe(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s)`);
}

/** axe, targets, one h1 and the title for the screen on display. */
async function checkScreen(page: Page, screen: string, title: string): Promise<void> {
  expect(await axe(page), `${screen}: axe serious/critical violations (AC-13, UX-AC-W4)`).toEqual([]);
  expect(await smallTargets(page), `${screen}: targets below 48 × 48 CSS px`).toEqual([]);
  expect(await visibleH1Count(page), `${screen}: exactly one h1 (UX-AC-W4)`).toBe(1);
  await expect(page, `${screen}: page title (ux §0.9)`).toHaveTitle(title);
}

/** Reflow at a 320 CSS px wide layout. */
async function checkReflow(page: Page, screen: string): Promise<void> {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(500);
  expect(await reflowProblems(page), `${screen}: reflow at 320 CSS px (UX-AC-W6)`).toEqual([]);
}

test.describe('web accessibility, member read screens (S11; AC-13; UX-AC-W4, W5, W6)', () => {
  test.beforeAll(async () => {
    // Per project: wallet 2 + visit 1 + R10/R12 wallet 1 + R12 visit 1 (+ desktop focus 1).
    await pinLoginBudget.prepare(6);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('Sign in: axe, 48 px targets, one h1, title; reflow at 320 px', async ({ page }) => {
    await page.goto('/');
    await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
    await checkScreen(page, 'Sign in', TITLES.signIn);
    await checkReflow(page, 'Sign in');
  });

  test('wallet (fixture member): axe, 48 px targets, one h1, title "Wellness Pass"; reflow at 320 px', async ({ page }) => {
    await signInFixtureMember(page);
    await expect(hint(page)).toBeVisible();
    await expect(refreshButton(page)).toBeVisible();
    await checkScreen(page, 'Wallet', TITLES.home);
    await checkReflow(page, 'Wallet');
    await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible();
  });

  test('visit status (pool member, active visit): axe, 48 px targets, one h1, title "Your visit · Wellness Pass"; reflow at 320 px', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await checkinCenter();
    const member: CheckInMember = await freshCheckInMember({ center, actorId, credits: 2 });
    await checkIn(member);
    await page.goto('/');
    await signInToVisit(page, member.user.local, center.id);
    await expect(page.getByText(`YOUR VISIT AT ${center.name.toUpperCase()}`)).toBeVisible({ timeout: 20_000 });
    await expect(refreshButton(page)).toBeVisible();
    await checkScreen(page, 'Visit status', TITLES.visit);
    await checkReflow(page, 'Visit status');
  });

  test('not found: axe, 48 px targets, one h1, title "Not found · Wellness Pass"; reflow at 320 px', async ({ page }) => {
    await page.goto('/nope');
    await expect(page.getByTestId('not-found-screen')).toBeVisible({ timeout: 20_000 });
    await checkScreen(page, 'Not found', TITLES.notFound);
    await checkReflow(page, 'Not found');
  });

  test('/scan on web: axe, 48 px targets, one h1, title "Check in · Wellness Pass"; reflow at 320 px', async ({ page }) => {
    await page.goto('/scan');
    await expect(page.getByTestId('scan-web')).toBeVisible({ timeout: 20_000 });
    await checkScreen(page, '/scan', TITLES.checkIn);
    await checkReflow(page, '/scan');
  });

  test('@desktop focus ring (ux §0.3): Tab reaches the wallet Refresh and the /scan "Back to home", each with the 2 px green ring', async ({ page }, info) => {
    test.skip(info.project.name !== 'web-app-desktop', 'keyboard walk runs in the desktop project only');
    await signInFixtureMember(page);
    let found = false;
    for (let i = 0; i < 25 && !found; i++) {
      await page.keyboard.press('Tab');
      found = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'web-refresh-button');
    }
    expect(found, 'Tab reaches the wallet Refresh button').toBe(true);
    expect(await focusRing(page), 'Refresh: visible focus ring').toEqual(RING);

    await page.goto('/scan');
    await expect(page.getByTestId('scan-web')).toBeVisible({ timeout: 20_000 });
    let back = false;
    for (let i = 0; i < 10 && !back; i++) {
      await page.keyboard.press('Tab');
      back = await page.evaluate(() => (document.activeElement?.textContent ?? '').trim() === 'Back to home');
    }
    expect(back, 'Tab reaches "Back to home" on /scan').toBe(true);
    expect(await focusRing(page), '/scan Back to home: visible focus ring').toEqual(RING);
  });

  test('R12 Sign in: the error "!" (malformed phone, no pin-login request) and the /checkin info "i" are hidden', async ({ page }) => {
    const posts = countPosts(page, 'pin-login');
    await page.goto('/');
    await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
    await phoneInput(page).fill('1234567890'); // ten digits, not an Indian mobile: refused on the client
    await pinInput(page).fill('123456');
    await signInButton(page).click();
    await expect(page.getByText('Phone or PIN is incorrect.', { exact: true })).toBeVisible();
    expect(posts.n, 'no pin-login request for a malformed phone').toBe(0);
    let g = await glyphProbe(page);
    expect(g.exposed, 'Sign in: decorative glyphs exposed to assistive tech (R12)').toEqual([]);
    expect(g.hidden.length, 'non-vacuity: the error "!" was seen').toBeGreaterThanOrEqual(1);

    await page.goto('/checkin/e2e-center');
    await expect(page.getByTestId('signin-info')).toHaveText('Sign in to check in.', { timeout: 20_000 });
    g = await glyphProbe(page);
    expect(g.exposed, 'Sign in (/checkin): glyphs exposed (R12)').toEqual([]);
    expect(g.hidden.length, 'non-vacuity: the info "i" was seen').toBeGreaterThanOrEqual(1);
  });

  test('R10/R12 wallet: glyphs hidden; "History at …" is h2; switcher open → one h1, "Choose a center" h2, radio dots hidden', async ({ page }) => {
    await signInFixtureMember(page);
    let g = await glyphProbe(page);
    expect(g.exposed, 'wallet: glyphs exposed (R12)').toEqual([]);
    expect(g.hidden.length, 'non-vacuity: status "●" and the hint "i"').toBeGreaterThanOrEqual(2);
    await expect(page.locator('h2:visible', { hasText: 'History at E2E Center' }), '"History at …" is an h2 (R10)').toHaveCount(1);
    await expect(page.locator('h1:visible', { hasText: 'History at' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Change center, current E2E Center', exact: true }).click();
    await expect(page.getByText('Choose a center', { exact: true })).toBeVisible();
    expect(await visibleH1Count(page), 'switcher open: still exactly one h1 (R10)').toBe(1);
    await expect(page.locator('h2:visible', { hasText: 'Choose a center' }), 'the sheet title is an h2 (R10)').toHaveCount(1);
    const radios = page.getByRole('radio');
    expect(await radios.count(), 'two centres').toBe(2);
    for (let i = 0; i < 2; i++) {
      const dotHidden = await radios.nth(i).evaluate((el) => {
        const dot = el.firstElementChild;
        return !!dot && !!dot.closest('[aria-hidden="true"]');
      });
      expect(dotHidden, `radio ${i}: its dot is hidden from assistive tech (R12)`).toBe(true);
    }
    g = await glyphProbe(page);
    expect(g.exposed, 'switcher: glyphs exposed (R12)').toEqual([]);
  });

  test('R12 visit status: state-pill glyphs and the ticking clock hidden; back on the wallet the row chevron "›" hidden', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await checkinCenter();
    const member: CheckInMember = await freshCheckInMember({ center, actorId, credits: 2 });
    await checkIn(member);
    await page.goto('/');
    await signInToVisit(page, member.user.local, center.id);
    await expect(page.getByText(`YOUR VISIT AT ${center.name.toUpperCase()}`)).toBeVisible({ timeout: 20_000 });
    expect(await hiddenFromAt(page, 'visit-card-clock-tea'), 'the tea card clock "Now …" is hidden (R12)').toBe(true);
    expect(await hiddenFromAt(page, 'visit-card-clock-shake'), 'the shake card clock "Now …" is hidden (R12)').toBe(true);
    let g = await glyphProbe(page);
    expect(g.exposed, 'visit status: glyphs exposed (R12)').toEqual([]);
    expect(g.hidden.length, 'non-vacuity: the two state pills').toBeGreaterThanOrEqual(2);

    await page.getByRole('button', { name: 'Back to home' }).click();
    await expect(page.getByRole('button', { name: /^View your order, token / })).toBeVisible({ timeout: 20_000 });
    g = await glyphProbe(page);
    expect(g.exposed, 'wallet with an active visit: glyphs exposed (R12)').toEqual([]);
    expect(g.hidden.some((h) => h.startsWith('›')), 'non-vacuity: the row chevron "›"').toBe(true);
  });
});

// 14 S15c (fast-lane batch W-S15C; ruling R36; spec T6 "S15 ruling tests"): on `/scan` the "Back to home" control is
// exposed as a button (`accessibilityRole="button"` on its Pressable) and takes the browser to `/`.
// Red at the test commit: react-native-web renders the Pressable without a role, so no button by that name exists.
test('R36 /scan: "Back to home" is a button and goes to /', async ({ page }) => {
  await page.goto('/scan');
  await expect(page.getByTestId('scan-web')).toBeVisible({ timeout: 20_000 });
  const back = page.getByRole('button', { name: 'Back to home' });
  await expect(back).toBeVisible({ timeout: 10_000 });
  await back.click();
  await expect.poll(() => new URL(page.url()).pathname, { message: 'Back to home → /' }).toBe('/');
});

// 14-B B2 (batch W-STAFF; plan-14B "Tests" row a11y.spec.ts; AC-13, UX-AC-W4/W6; rulings R12/R24, R19, R20, R25),
// appended (cases above unchanged). Staff screens: the centre chooser, the Queue on each counter tab, and the More and
// guest sheets: axe 0 serious/critical, targets ≥ 48 CSS px, the §0.9 titles, decorative glyphs hidden (R12/R12B:
// status line "●"/"!", staff pills, guest tag, chooser "i" and radio dots), and the Queue reflows at 320 CSS px.
// Tagged @desktop, so these run in all three projects (owner 24 Dec: R27 vetoed, all three browser sizes kept).
// Not asserted on the Queue: "exactly one h1" (the 11-B Queue renders the centre name and each list heading as
// headers; recorded in the B2 tester handoff for the planner/designer, outside B2's Files that change).
// Red at the B2 test commit (expected): chooser and filter radios without aria-checked (axe aria-required-attr), the
// Queue title, exposed glyphs (R12B sites not yet spread).
// Data: pool staff (staff role, no membership) at fresh throwaway centres; one pool member checked in where a card is
// needed; visits ended in `finally` (cancel without refund). Service key only (local stack and hosted dev).

test.describe('web accessibility, staff screens (14-B B2; AC-13; UX-AC-W4, W6; R12/R24) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });
  const S = staffUtils;
  const NEEDS_STAFF_KEY = 'needs a service key for pool staff at throwaway centres (local stack and hosted dev only)';

  /**
   * axe for the staff screens: serious/critical violations with their node targets and HTML (so a red names the
   * element). One narrow, named exception, logged on every run and recorded in the B2 tester handoff for an owner /
   * designer ruling (11-B label copy, outside B2's Files that change): `label-content-name-mismatch` on the Tea and
   * Shake counter tabs only (visible "Tea · 1" vs name "Tea counter, 1 token", WCAG 2.5.3). Any other node of that rule,
   * and every other rule, still fails.
   * Second named exception (red run 51553814482, recorded for an architect ruling; react-native-web 0.21.4
   * `exports/Modal/ModalContent.js` renders `aria-modal="true"` with `role` null on a modal that is not the active one,
   * outside B2's Files that change): `aria-allowed-attr` on a role-less element whose only offending attribute is
   * `aria-modal`, while a sheet is open. Logged the same way.
   */
  async function axeStaff(page: Page, where: string): Promise<string[]> {
    const results = await new AxeBuilder({ page }).analyze();
    const out: string[] = [];
    for (const v of results.violations) {
      if (v.impact !== 'serious' && v.impact !== 'critical') continue;
      for (const n of v.nodes) {
        const target = n.target.map(String).join(' ');
        const html = n.html.replace(/\s+/g, ' ').slice(0, 160);
        if (v.id === 'label-content-name-mismatch' && /data-testid="queue-tab-(tea|shake)"/.test(n.html)) {
          console.log(`[14-B B2 recorded exception] ${where}: ${v.id} on ${target}`);
          continue;
        }
        const opening = n.html.slice(0, n.html.indexOf('>') + 1);
        if (v.id === 'aria-allowed-attr' && /\baria-modal="true"/.test(opening) && !/\brole=/.test(opening) && /aria-modal/.test(n.failureSummary ?? '') && !/aria-(?!modal)[a-z]+=/.test(n.failureSummary ?? '')) {
          console.log(`[14-B B2 recorded exception] ${where}: ${v.id} (role-less aria-modal) on ${target}`);
          continue;
        }
        out.push(`${v.id} (${v.impact}) ${target} :: ${html} :: ${n.failureSummary?.replace(/\s+/g, ' ').slice(0, 160) ?? ''}`);
      }
    }
    return out;
  }

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(4);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('centre chooser: axe, 48 px targets, one h1, title "Wellness Pass"; glyphs and radio dots hidden; reflow at 320 px', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_STAFF_KEY);
    const a = await S.staffCenter();
    const b = await S.staffCenter();
    const staff = await S.poolStaffAt([a, b]);
    await S.signInToChooser(page, staff);
    expect(await axeStaff(page, 'chooser'), 'Centre chooser: axe serious/critical violations (AC-13, UX-AC-W4)').toEqual([]);
    expect(await smallTargets(page), 'Centre chooser: targets below 48 × 48 CSS px').toEqual([]);
    expect(await visibleH1Count(page), 'Centre chooser: exactly one h1 (UX-AC-W4)').toBe(1);
    await expect(page, 'Centre chooser: page title (ux §0.9)').toHaveTitle(S.STAFF_TITLES.home);
    const g = await glyphProbe(page);
    expect(g.exposed, 'chooser: glyphs exposed (R12)').toEqual([]);
    const radios = page.getByRole('radio');
    expect(await radios.count()).toBe(2);
    for (let i = 0; i < 2; i++) {
      const dotHidden = await radios.nth(i).evaluate((el) => {
        const dot = el.firstElementChild;
        return !!dot && !!dot.closest('[aria-hidden="true"]');
      });
      expect(dotHidden, `chooser radio ${i}: its dot is hidden from assistive tech (R24 R12B)`).toBe(true);
    }
    await checkReflow(page, 'Centre chooser');
  });

  test('Queue, each counter tab: axe 0 serious/critical, 48 px targets, title "Queue · Wellness Pass", glyphs hidden; reflow at 320 px', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_STAFF_KEY);
    const actorId = await S.platformAdminId();
    const center = await S.staffCenter();
    const staff = await S.poolStaffAt([center]);
    try {
      const { tokenNo } = await S.checkedInMember(center, actorId);
      await S.signInToQueue(page, staff, center.name);
      await S.expectPrimary(page, 'tea', tokenNo, 'Start preparing');
      for (const k of ['tea', 'shake', 'postserve'] as const) {
        await S.tab(page, k).click();
        await page.waitForTimeout(500);
        expect(await axeStaff(page, `Queue (${k})`), `Queue (${k}): axe serious/critical violations (AC-13, UX-AC-W4)`).toEqual([]);
        expect(await smallTargets(page), `Queue (${k}): targets below 48 × 48 CSS px`).toEqual([]);
        await expect(page, `Queue (${k}): page title (ux §0.9, R25)`).toHaveTitle(S.STAFF_TITLES.queue);
        const g = await glyphProbe(page);
        expect(g.exposed, `Queue (${k}): decorative glyphs exposed (R12/R12B)`).toEqual([]);
        expect(g.hidden.length, `Queue (${k}): non-vacuity (status line "●", pills)`).toBeGreaterThanOrEqual(1);
      }
      await S.tab(page, 'tea').click();
      await checkReflow(page, 'Queue');
    } finally {
      await S.endVisits(center, staff);
    }
  });

  test('sheets: More and Add a guest: axe 0 serious/critical and 48 px targets with the sheet open', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_STAFF_KEY);
    const center = await S.staffCenter({ rich: true });
    const staff = await S.poolStaffAt([center]);
    try {
      await S.signInToQueue(page, staff, center.name);
      await page.getByRole('button', { name: 'More options', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Not served (refunds)', exact: true })).toBeVisible({ timeout: 10_000 });
      expect(await axeStaff(page, 'More sheet'), 'More sheet: axe').toEqual([]);
      expect(await smallTargets(page), 'More sheet: targets').toEqual([]);
      await page.keyboard.press('Escape');
      await page.getByTestId('queue-add-guest').click();
      await expect(page.getByText('Add a guest', { exact: true })).toBeVisible({ timeout: 10_000 });
      expect(await axeStaff(page, 'guest sheet'), 'guest sheet: axe').toEqual([]);
      expect(await smallTargets(page), 'guest sheet: targets').toEqual([]);
      const g = await glyphProbe(page);
      expect(g.exposed, 'guest sheet: glyphs exposed').toEqual([]);
    } finally {
      await S.endVisits(center, staff);
    }
  });

  test('take-over sheet: axe 0 serious/critical and 48 px targets with the sheet open; its "!" line hidden when shown', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_STAFF_KEY);
    const actorId = await S.platformAdminId();
    const center = await S.staffCenter();
    const me = await S.poolStaffAt([center]);
    const colleague = await S.poolStaffAt([center]);
    try {
      const a = await S.checkedInMember(center, actorId);
      await S.staffAction(colleague, { action: 'start', orderId: (await S.ordersByKind(a.visitId)).tea.id });
      await S.signInToQueue(page, me, center.name);
      await S.filter(page, 'all').click();
      const take = page.getByTestId(`queue-takeover-tea-${S.tokenText(a.tokenNo)}`);
      await expect(take).toBeVisible({ timeout: 15_000 });
      await take.click();
      await expect(page.getByTestId('takeover-title')).toBeVisible({ timeout: 10_000 });
      expect(await axeStaff(page, 'take-over sheet'), 'take-over sheet: axe').toEqual([]);
      expect(await smallTargets(page), 'take-over sheet: targets').toEqual([]);
      const g = await glyphProbe(page);
      expect(g.exposed, 'take-over sheet: glyphs exposed').toEqual([]);
      await page.getByTestId('takeover-keep').click();
    } finally {
      await S.endVisits(center, me);
    }
  });
  // 14-B B2 ruling R45 (F-5, builder red 51565256382: axe `aria-dialog-name` on the guest sheet): every sheet's dialog
  // is named by its title (`BottomSheet` Modal `accessibilityLabel={title}` → `aria-label` on `div[role="dialog"]`),
  // and with the named dialog open axe finds nothing serious/critical (named exceptions R43/R44 only, logged).
  // Red until R45: no dialog has an accessible name, so the role/name wait times out.
  for (const sheet of ['More', 'Add a guest'] as const) {
    test(`R45: the "${sheet}" sheet is a dialog named "${sheet}"; axe 0 serious/critical with it open`, async ({ page }) => {
      test.skip(!hasServiceKey(), NEEDS_STAFF_KEY);
      const center = await S.staffCenter({ rich: true });
      const staff = await S.poolStaffAt([center]);
      try {
        await S.signInToQueue(page, staff, center.name);
        if (sheet === 'More') await page.getByRole('button', { name: 'More options', exact: true }).click();
        else await page.getByTestId('queue-add-guest').click();
        await expect(page.getByRole('dialog', { name: sheet, exact: true }), `the ${sheet} dialog has its title as its name (R45)`).toBeVisible({ timeout: 10_000 });
        if (sheet === 'Add a guest') await expect(page.getByRole('radio', { name: 'Ginger', exact: true })).toBeVisible({ timeout: 10_000 });
        expect(await axeStaff(page, `R45 ${sheet} dialog`), `${sheet} dialog: axe serious/critical violations`).toEqual([]);
      } finally {
        await S.endVisits(center, staff);
      }
    });
  }
  // 14-B B3 (plan-14B B3 "a11y.spec.ts appended (Not served, cancel sheet)"; AC-13, UX-AC-W4/W6; R12/R12B for
  // CancelSheet and NotServedScreen). Red at the B3 test commit (expected): Not served title is not "Not served ·
  // Wellness Pass"; the "✓" of "✓ Refunded" (NotServedScreen R12B) and the cancel sheet's "☐" (CancelSheet R12) are
  // exposed. Also expected to fail at the test commit and recorded for a ruling (finding F-6, not satisfiable by the B3
  // rows as written): axe `aria-required-attr` (critical) in the cancel and refund sheets, because the ReasonPicker
  // radios and the CancelSheet refund checkbox use `accessibilityState.checked`, which react-native-web 0.21.4 drops
  // (F-a), so no `aria-checked` reaches the DOM. No exception is added for it here.
  // Data: pool staff + pool members at a fresh throwaway centre; refunds only through the real queue-action.
  test('Not served: axe 0 serious/critical, 48 px targets, one h1, title "Not served · Wellness Pass", "✓ Refunded" glyph hidden; reflow at 320 px @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_STAFF_KEY);
    const actorId = await S.platformAdminId();
    const center = await S.staffCenter();
    const staff = await S.poolStaffAt([center]);
    try {
      const refunded = await S.checkedInMember(center, actorId);
      await S.staffAction(staff, { action: 'cancel', visitId: refunded.visitId, reason: 'E2E web a11y refunded', refund: true });
      const open = await S.checkedInMember(center, actorId);
      await S.staffAction(staff, { action: 'cancel', visitId: open.visitId, reason: 'E2E web a11y not served', refund: false });
      await S.signInToQueue(page, staff, center.name);
      await S.openNotServed(page, center.name);
      await expect(S.notServedRefunded(page, refunded.visitId)).toHaveText('Refunded', { timeout: 20_000 });
      await expect(S.notServedRow(page, open.visitId)).toBeVisible();
      expect(await axeStaff(page, 'Not served'), 'Not served: axe serious/critical violations (AC-13, UX-AC-W4)').toEqual([]);
      expect(await smallTargets(page), 'Not served: targets below 48 × 48 CSS px').toEqual([]);
      expect(await visibleH1Count(page), 'Not served: exactly one h1 (UX-AC-W4)').toBe(1);
      await expect(page, 'Not served: page title (ux §0.9)').toHaveTitle(S.STAFF_TITLES.notServed);
      const g = await glyphProbe(page);
      expect(g.exposed, 'Not served: decorative glyphs exposed (R12B, NotServedScreen)').toEqual([]);
      expect(g.hidden.length, 'Not served: non-vacuity ("✓" of ✓ Refunded)').toBeGreaterThanOrEqual(1);
      await checkReflow(page, 'Not served');
    } finally {
      await S.endVisits(center, staff);
    }
  });

  test('cancel and refund sheets: dialog named by the title; axe 0 serious/critical and 48 px targets with each open; the "☐" box hidden (R12)', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_STAFF_KEY);
    const actorId = await S.platformAdminId();
    const center = await S.staffCenter();
    const staff = await S.poolStaffAt([center]);
    try {
      const a = await S.checkedInMember(center, actorId);
      const b = await S.checkedInMember(center, actorId);
      await S.staffAction(staff, { action: 'cancel', visitId: b.visitId, reason: 'E2E web a11y not served', refund: false });
      await S.signInToQueue(page, staff, center.name);
      await S.expectPrimary(page, 'tea', a.tokenNo, 'Start preparing');
      await S.openCancelSheet(page, 'tea', a.tokenNo);
      await expect(page.getByRole('dialog', { name: `Cancel token ${S.tokenText(a.tokenNo)}?`, exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole('checkbox', { name: /Refund 1 credit to / })).toBeVisible();
      const problems: string[] = [];
      problems.push(...(await axeStaff(page, 'cancel sheet')).map((x) => `cancel sheet: ${x}`));
      problems.push(...(await smallTargets(page)).map((x) => `cancel sheet target: ${x}`));
      const box = await S.glyphHidden(page, '☐');
      if (box.exposed !== 0 || box.hidden !== 1) problems.push(`cancel sheet: "☐" exposed ${box.exposed}, hidden ${box.hidden} (want 0 / 1, R12)`);
      const g = await glyphProbe(page);
      problems.push(...g.exposed.map((x) => `cancel sheet glyph exposed: ${x}`));
      await page.getByRole('button', { name: 'Keep visit', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

      await S.openNotServed(page, center.name);
      await page.getByRole('button', { name: `Refund 1 credit, token ${S.tokenSpoken(b.tokenNo)}`, exact: true }).click();
      await expect(page.getByRole('dialog', { name: `Refund token ${S.tokenText(b.tokenNo)}?`, exact: true })).toBeVisible({ timeout: 10_000 });
      problems.push(...(await axeStaff(page, 'refund sheet')).map((x) => `refund sheet: ${x}`));
      problems.push(...(await smallTargets(page)).map((x) => `refund sheet target: ${x}`));
      problems.push(...(await glyphProbe(page)).exposed.map((x) => `refund sheet glyph exposed: ${x}`));
      await page.getByRole('button', { name: 'Keep as is', exact: true }).click();
      expect(problems, 'cancel / refund sheets: axe serious/critical, targets, hidden glyphs').toEqual([]);
    } finally {
      await S.endVisits(center, staff);
    }
  });
});
