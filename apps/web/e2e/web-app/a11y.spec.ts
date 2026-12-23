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
// Red at the test commit: page titles (wallet, visit, not found, /scan), one h1 (wallet has two: "Hello, …" and
// "History at …"; not found and /scan have none), the wallet's Refresh/hint missing. Copy typed from ux.md.
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, fixtureUserId, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember, type CheckInMember } from '../test-utils/checkin';
import { PHONES, RING, focusRing, phoneInput } from './test-utils/signin';
import {
  TITLES,
  hero,
  hint,
  reflowProblems,
  refreshButton,
  signIn,
  signInFixtureMember,
  smallTargets,
  visibleH1Count,
} from './test-utils/member';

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
    // Per project: wallet 2 + visit 1 (+ desktop focus 1).
    await pinLoginBudget.prepare(4);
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
    await signIn(page, member.user.local, `Hello, ${member.user.name}`);
    await expect(page).toHaveURL(/\/visit\?/, { timeout: 20_000 });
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
});
