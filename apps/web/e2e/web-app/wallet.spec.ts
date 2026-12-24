// 14 pw-web S11 (batch W-MEMBER-A): the member wallet on the web app. Maestro `member-wallet` and
// `member-wallet-states` on web (spec T7) plus the web rules: ux §5 / UX-AC-W13 (no in-app scanner: no "Check in"
// button, no "Scan again", the hint card instead; nothing links to /scan), ux §0.4 (a "Refresh" text button in the
// header row instead of pull-to-refresh, ≥ 48 px, accessible name = the wallet's refresh label "Refresh credits"; it
// re-reads), ux §0.9 page title: "Wellness Pass" while signed in, "Sign in · Wellness Pass" while signed out (S9
// verifier carry-forward: the home title depends on the signed-in state, so it never races SignInScreen's title).
// Data (spec T9): the fixture member (…0001) signs in and reads only (wallets 10 at E2E Center, 5 at E2E Center B).
// The Refresh re-read case uses a fresh pool member (+91 90000 6xxxx–9xxxx, never deleted, D-38) at a throwaway centre
// e2e-tmp-<runId>-<n>, attached and granted by the fixture platform admin through the real SQL functions (service key:
// local stack and hosted dev only; skipped elsewhere). pin-login is paced per IP (pinLoginBudget).
// Red at the test commit: no `web-checkin-hint`, no `web-refresh-button`, the "Check in" button is there, and the
// signed-in title is still "Sign in · Wellness Pass" (useWebTitle is set only by SignInScreen today).
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import {
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureUserId,
  hasServiceKey,
  pinLoginBudget,
  recordPoolGrant,
} from '../test-utils/admin-db';
import { PHONES, signOutButton, phoneInput } from './test-utils/signin';
import {
  HINT,
  REFRESH_TEXT,
  TITLES,
  WALLET_REFRESH_LABEL,
  hero,
  hint,
  isRest,
  record,
  refreshButton,
  signIn,
  signInFixtureMember,
} from './test-utils/member';

const NEEDS_KEY = 'needs a service key for pool data (local stack and hosted dev only)';

/** No in-app scanner on web (ux §5, UX-AC-W13): no Check in button, no Scan again, no link to /scan. */
async function expectNoScanner(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: /^Check in\b/ }), 'no "Check in" button on web').toHaveCount(0);
  await expect(page.getByText('Check in', { exact: true }), 'no "Check in" control text on web').toHaveCount(0);
  await expect(page.getByText(/Scan again/), 'no "Scan again" on web').toHaveCount(0);
  await expect(page.locator('a[href$="/scan"], a[href*="/scan?"]'), 'no link to /scan').toHaveCount(0);
}

/** The ux §5 hint card: visible, exact text, a card (not a button or link, not focusable), "i" chip hidden from AT. */
async function expectHint(page: Page): Promise<void> {
  const card = hint(page);
  await expect(card).toBeVisible();
  await expect(card.getByText(HINT, { exact: true })).toBeVisible();
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(card.getByRole('link')).toHaveCount(0);
  const own = await card.evaluate((el) => ({ role: el.getAttribute('role'), tabindex: el.getAttribute('tabindex') }));
  expect(['button', 'link'], 'the hint card is not a control').not.toContain(own.role);
  expect(own.tabindex === null || Number(own.tabindex) < 0, 'the hint card is not focusable').toBe(true);
  const chip = card.getByText('i', { exact: true });
  await expect(chip, 'the "i" chip').toHaveCount(1);
  expect(await chip.evaluate((el) => !!el.closest('[aria-hidden="true"]')), 'the "i" chip is hidden from assistive tech').toBe(true);
}

/** The ux §0.4 Refresh button: text "Refresh", name = the screen's refresh label, ≥ 48 × 48, after Sign out. */
async function expectRefresh(page: Page, label: string): Promise<void> {
  const b = refreshButton(page);
  await expect(b).toBeVisible();
  await expect(b).toHaveText(REFRESH_TEXT);
  await expect(b).toHaveAccessibleName(label);
  await expect(page.getByRole('button', { name: label, exact: true })).toHaveCount(1);
  const box = await b.boundingBox();
  expect(box && box.width >= 47.5 && box.height >= 47.5, `Refresh target ≥ 48 px (got ${box?.width}×${box?.height})`).toBe(true);
}

test.describe('web wallet (S11; Maestro member-wallet, member-wallet-states; ux §0.4, §0.9, §5; UX-AC-W13)', () => {
  test.beforeAll(async () => {
    // Per project: fixture 1 + title cycle 2 + switch 1 + refresh 1 + pool 1.
    await pinLoginBudget.prepare(6);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('fixture member: wallet at E2E Center, the hint card, no "Check in" / "Scan again", nothing opens /scan @hosted', async ({ page }) => {
    const visited: string[] = [];
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) visited.push(new URL(f.url()).pathname);
    });
    await signInFixtureMember(page);
    await expect(page.getByText('E2E Center', { exact: true })).toBeVisible();
    await expect(page.getByText('Credits are kept separately at each center.')).toBeVisible();
    await expect(page.getByText('History at E2E Center', { exact: true })).toBeVisible();
    await expectHint(page);
    await expectNoScanner(page);
    expect(visited.filter((p) => p.startsWith('/scan')), 'the wallet never opens /scan').toEqual([]);
  });

  test('page title follows the signed-in state: Sign in → "Wellness Pass" → Sign out → Sign in title → again "Wellness Pass"; reload keeps it', async ({ page }) => {
    await page.goto('/');
    await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveTitle(TITLES.signIn);

    await signIn(page, PHONES.member, 'Hello, E2E Member');
    await expect(page).toHaveTitle(TITLES.home);
    await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible({ timeout: 20_000 });
    // Settled: no later effect puts a Sign in title back on the wallet.
    await page.waitForTimeout(1_500);
    await expect(page).toHaveTitle(TITLES.home);

    await signOutButton(page).click();
    await expect(phoneInput(page)).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveTitle(TITLES.signIn);
    await page.waitForTimeout(1_500);
    await expect(page).toHaveTitle(TITLES.signIn);

    await signIn(page, PHONES.member, 'Hello, E2E Member');
    await expect(page).toHaveTitle(TITLES.home);

    await page.reload();
    await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveTitle(TITLES.home);
    const title = await page.title();
    expect(title, 'no name, phone, balance or centre in the title (ux §0.9, §0.11)').not.toMatch(/E2E|9000|\d/);
  });

  test('centre switch: Change center → E2E Center B (5), hint still shown, choice kept after a reload', async ({ page }) => {
    await signInFixtureMember(page);
    await page.getByRole('button', { name: 'Change center, current E2E Center', exact: true }).click();
    await expect(page.getByText('Choose a center', { exact: true })).toBeVisible();
    await expect(
      page.getByText("Each center keeps its own credits. Switching shows that center's balance and history. Nothing moves between centers."),
    ).toBeVisible();
    await page.getByRole('radio', { name: /^E2E Center B(, [^,]+)?, Active$/ }).click();
    await expect(hero(page, '5 shakes left at E2E Center B')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Choose a center', { exact: true })).toBeHidden();
    await expect(page.getByText('History at E2E Center B', { exact: true })).toBeVisible();
    await expect(hero(page, '10 shakes left at E2E Center')).toHaveCount(0);
    await expectHint(page);
    await expectNoScanner(page);

    await page.reload();
    await expect(hero(page, '5 shakes left at E2E Center B')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Change center, current E2E Center B', exact: true })).toBeVisible();
    await expect(page).toHaveTitle(TITLES.home);
  });

  test('Refresh (ux §0.4): "Refresh" in the header row after Sign out, name "Refresh credits", ≥ 48 px; a click re-reads', async ({ page }) => {
    await signInFixtureMember(page);
    await expectRefresh(page, WALLET_REFRESH_LABEL);
    // Last child of the header row: it follows Sign out in document order, inside the same row.
    const order = await page.evaluate(() => {
      const r = document.querySelector('[data-testid="web-refresh-button"]');
      const s = document.querySelector('[data-testid="signout-button"]');
      if (!r || !s) return 'missing';
      if (r.parentElement !== s.parentElement) return 'different rows';
      return s.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING ? 'after' : 'before';
    });
    expect(order, 'Refresh is the last child of the wallet header row, after Sign out').toBe('after');
    const last = await page.evaluate(() => {
      const r = document.querySelector('[data-testid="web-refresh-button"]');
      return !!r && r.parentElement?.lastElementChild === r;
    });
    expect(last, 'Refresh is the header row’s last child').toBe(true);

    await page.waitForTimeout(1_000); // let the start reads finish
    const reads = record(page, isRest);
    await refreshButton(page).click();
    await expect
      .poll(() => reads.list.map((r) => r.path.replace(/^.*\/rest\/v1\//, '')), { message: 'Refresh re-reads my_memberships' })
      .toContain('my_memberships');
    await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible({ timeout: 20_000 });
    await expect(signOutButton(page)).toBeVisible();
  });

  test('Refresh shows server changes without pull-to-refresh: No center yet → attached (0) → granted (7)', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await createThrowawayCenter();
    const user = await createPoolMember();

    await page.goto('/');
    await signIn(page, user.local, `Hello, ${user.name}`);
    await expect(page.getByText('No center yet', { exact: true })).toBeVisible();
    await expect(page.getByText('Your center admin will add you to a center.')).toBeVisible();
    await expect(page).toHaveTitle(TITLES.home);
    await expect(refreshButton(page)).toBeVisible();

    const membershipId = await attachPoolMember({ user, center, actorId });
    await refreshButton(page).click();
    await expect(hero(page, `0 shakes left at ${center.name}`)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('No center yet', { exact: true })).toHaveCount(0);
    await expect(page.getByText(`Ask ${center.name} to add credits when you buy your next plan.`)).toBeVisible();
    await expectHint(page);
    await expectNoScanner(page);

    await recordPoolGrant({ membershipId, credits: 7, orderId: `E2E-WEB-${Date.now().toString(36).toUpperCase()}`, actorId });
    await refreshButton(page).click();
    await expect(hero(page, `7 shakes left at ${center.name}`)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(`Ask ${center.name} to add credits`, { exact: false })).toHaveCount(0);
  });
});
