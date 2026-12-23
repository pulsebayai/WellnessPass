// 14 pw-web S11 (batch W-MEMBER-A): offline and recovery on the web app. Maestro `member-wallet-offline` and `offline`
// on web (spec T7) with `context.setOffline` (the browser fires `offline` / `online`; useOnline.web.ts follows
// navigator.onLine, spec §3.4). ux §0.8: the "No connection" banner and the wallet's offline card are reused unchanged;
// no number from an earlier read stays on screen while offline (03 owner cut); back online the wallet reads again by
// itself (reconnect = one re-read, D-53/A-48). Not tested on web: a cold start while offline (no service worker, ux §1:
// the browser's own error page shows).
// Data (spec T9): the fixture member (…0001) signs in and reads only. pin-login paced per IP (pinLoginBudget).
// S11 addendum (R12): offline, the "No connection" banner's "!" sits under aria-hidden="true" (red until R12).
// Expected at the test commit: these cases may already pass (the shim exists since S6); they pin the member half of
// AC-12/§0.8 for the batch. The web Refresh button must not bring numbers back while offline (asserted only if shown).
import { test, expect } from './test-utils/guard';
import { pinLoginBudget } from '../test-utils/admin-db';
import { signOutButton } from './test-utils/signin';
import { TITLES, glyphProbe, hero, refreshButton, signInFixtureMember } from './test-utils/member';

const OFFLINE_CARD = "You're offline. Your credits at E2E Center show again when you're back online.";

test.describe('web offline (S11; Maestro member-wallet-offline, offline; ux §0.8)', () => {
  test.beforeAll(async () => {
    await pinLoginBudget.prepare(2);
  });

  test('wallet: offline → "No connection" banner, offline card, Try again, Sign out, no balance or history; online → wallet again by itself', async ({ page, context }) => {
    await signInFixtureMember(page);
    await expect(page.getByText(/^Carried over from your old card/).first()).toBeVisible({ timeout: 20_000 });

    await context.setOffline(true);
    await expect(page.getByText('No connection', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(OFFLINE_CARD, { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Try again' }).first()).toBeVisible();
    await expect(signOutButton(page)).toBeVisible();
    await expect(hero(page, '10 shakes left at E2E Center')).toHaveCount(0);
    await expect(page.getByText('History at E2E Center', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/^Carried over from your old card/)).toHaveCount(0);
    await expect(page).toHaveTitle(TITLES.home);
    // R12 (S11 addendum): the banner's "!" (and every other glyph shown offline) is hidden from assistive tech.
    const g = await glyphProbe(page);
    expect(g.exposed, 'offline wallet: glyphs exposed (R12)').toEqual([]);
    expect(g.hidden.some((h) => h.startsWith('!')), 'non-vacuity: the banner "!"').toBe(true);

    // A web Refresh while offline (if the button is shown) must not bring old numbers back.
    if (await refreshButton(page).isVisible()) {
      await refreshButton(page).click();
      await page.waitForTimeout(1_000);
      await expect(hero(page, '10 shakes left at E2E Center')).toHaveCount(0);
      await expect(page.getByText(OFFLINE_CARD, { exact: true })).toBeVisible();
    }

    await context.setOffline(false);
    await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(OFFLINE_CARD, { exact: true })).toHaveCount(0);
    await expect(page.getByText('No connection', { exact: true })).toHaveCount(0);
    await expect(page.getByText('History at E2E Center', { exact: true })).toBeVisible();
  });

  test('offline then a second change of mind: offline → online → offline shows the banner again; online recovers again', async ({ page, context }) => {
    await signInFixtureMember(page);
    for (let i = 0; i < 2; i++) {
      await context.setOffline(true);
      await expect(page.getByText('No connection', { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(hero(page, '10 shakes left at E2E Center')).toHaveCount(0);
      await context.setOffline(false);
      await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('No connection', { exact: true })).toHaveCount(0);
    }
  });
});
