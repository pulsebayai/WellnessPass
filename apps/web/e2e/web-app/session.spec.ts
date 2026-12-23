// 14 pw-web S9 (single: PIN/auth/session): the browser session. Maestro `session-restore` on web (spec T7) plus
// AC-5 (session in localStorage under the supabase-js key, no session cookie, no token in a URL: the guard fixture
// fails on any request URL with a JWT or access_token), ux §2 (Sign out is local, lands on Sign in with the phone field
// empty; other open tabs follow a session change at once), UX-AC-W9 (reload keeps the session; back after sign-out
// shows Sign in with no flash of the previous screen; /checkin/<slug> signed out = Sign in in place).
// Data (spec T9): the fixture member (…0001) only signs in and reads. pin-login paced per IP (pinLoginBudget).
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { pinLoginBudget } from '../test-utils/admin-db';
import {
  CHECKIN_INFO,
  FIXTURE_PIN,
  MEMBER_HELLO,
  PHONES,
  SIGN_IN_TITLE,
  authKeys,
  installFlashProbe,
  phoneInput,
  pinInput,
  seenSince,
  sessionCookieNames,
  signInInfo,
  signOutButton,
  storedSessionLooksValid,
  submitSignIn,
} from './test-utils/signin';

const hello = (page: Page) => page.getByText(MEMBER_HELLO, { exact: true });

async function signInMember(page: Page): Promise<void> {
  await expect(phoneInput(page)).toBeVisible();
  const r = await submitSignIn(page, PHONES.member, FIXTURE_PIN, 'click');
  expect(r.status(), 'pin-login 200 for the fixture member').toBe(200);
  await expect(hello(page)).toBeVisible({ timeout: 20_000 });
}

test.describe('web session (S9; Maestro session-restore; AC-5; ux §2; UX-AC-W9)', () => {
  test.beforeAll(async () => {
    // Per project: reload 1 + sign-out 1 + two tabs 2 + W9 1.
    await pinLoginBudget.prepare(5);
  });

  test('reload keeps the session (W9): wallet again, no Sign in; one supabase-js key, no session cookie', async ({ page, context }) => {
    await page.goto('/');
    await signInMember(page);
    expect(await authKeys(page)).toHaveLength(1);
    expect(await storedSessionLooksValid(page)).toBe(true);
    expect(await sessionCookieNames(context), 'the web app sets no session cookie (spec §6.2)').toEqual([]);

    await page.reload();
    await expect(hello(page)).toBeVisible({ timeout: 20_000 });
    await expect(phoneInput(page)).toHaveCount(0);
    expect(await authKeys(page)).toHaveLength(1);
    const url = new URL(page.url());
    expect(url.pathname + url.search + url.hash).toBe('/');
  });

  test('Sign out (local) → Sign in with empty fields and the Sign in title; session key gone', async ({ page }) => {
    await page.goto('/');
    await signInMember(page);
    await signOutButton(page).click();
    await expect(phoneInput(page)).toBeVisible({ timeout: 10_000 });
    await expect(phoneInput(page)).toHaveValue('');
    await expect(pinInput(page)).toHaveValue('');
    await expect(hello(page)).toHaveCount(0);
    await expect(page).toHaveTitle(SIGN_IN_TITLE);
    await expect.poll(() => authKeys(page), { message: 'auth key removed from localStorage' }).toEqual([]);

    // Still signed out after a reload (nothing left to restore).
    await page.reload();
    await expect(phoneInput(page)).toBeVisible();
    await expect(hello(page)).toHaveCount(0);
  });

  test('two tabs follow each other: sign-in in one shows the wallet in the other; sign-out in one shows Sign in in both', async ({ page, context }) => {
    await page.goto('/');
    await expect(phoneInput(page)).toBeVisible();
    const other = await context.newPage();
    await other.goto('/');
    await expect(phoneInput(other)).toBeVisible();

    await signInMember(page);
    await expect(hello(other), 'the other tab follows the sign-in without a reload').toBeVisible({ timeout: 10_000 });

    await signOutButton(other).click();
    await expect(phoneInput(other)).toBeVisible({ timeout: 10_000 });
    await expect(phoneInput(page), 'the first tab follows the sign-out').toBeVisible({ timeout: 10_000 });
    await expect(hello(page)).toHaveCount(0);
    await expect(hello(other)).toHaveCount(0);
    await expect.poll(() => authKeys(page)).toEqual([]);
    await other.close();
  });

  test('UX-AC-W9: back after sign-out shows Sign in with no flash of the signed-in screens', async ({ page, context }) => {
    await installFlashProbe(context, [MEMBER_HELLO, 'CHECK IN AT']);
    // History: / (sign in → wallet) → /checkin/e2e-center (Confirm, read only) → / (wallet) → Sign out.
    await page.goto('/');
    await signInMember(page);
    await page.goto('/checkin/e2e-center');
    await expect(page.getByText('CHECK IN AT', { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.goto('/');
    await expect(hello(page)).toBeVisible({ timeout: 20_000 });
    await signOutButton(page).click();
    await expect(phoneInput(page)).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => authKeys(page)).toEqual([]);

    // Back to the check-in route: Sign in in place, never Confirm.
    const t1 = Date.now();
    await page.goBack();
    expect(new URL(page.url()).pathname).toBe('/checkin/e2e-center');
    await expect(signInInfo(page)).toHaveText(CHECKIN_INFO);
    await expect(phoneInput(page)).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(await seenSince(page, t1), 'no flash of Confirm or the wallet after back').toEqual([]);

    // Back again to the first entry: Sign in, never the wallet.
    const t2 = Date.now();
    await page.goBack();
    expect(new URL(page.url()).pathname).toBe('/');
    await expect(phoneInput(page)).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(await seenSince(page, t2), 'no flash of the wallet after back').toEqual([]);
    expect(await authKeys(page)).toEqual([]);
  });
});
