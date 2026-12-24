// 14 pw-web S9 (single: PIN/auth/session): sign-in on the web app. Maestro `signin-member` on web (spec T7) plus the web
// rules: autofill attributes (spec §6.6, plan P-6/I-3), Enter submits through the same `ready` rule (ux §0.3), no
// <form> (spec §6.2), page title (ux §0.9), wrong PIN / lockout copy reused verbatim (ux §2), UX-AC-W1 keyboard
// (@desktop), and the signed-out /checkin/<slug> showing Sign in in place with "Sign in to check in." (ux §1, spec §5,
// D-51: the current route is the return target, no ?next).
// Data (spec T9): the fixture member (…0001) only signs in and reads (wallet, Confirm at e2e-center; no check-in).
// Wrong PINs and the lockout use throwaway +91 90000 5xxxx accounts without a membership (service key: local + dev),
// deleted in afterAll and by global-teardown. pin-login is paced per IP (pinLoginBudget).
import { test, expect } from './test-utils/guard';
import { deleteThrowawayUsers, hasServiceKey, createThrowawayUser, pinLoginBudget } from '../test-utils/admin-db';
import {
  AUTH_KEY_RE,
  CHECKIN_INFO,
  FIXTURE_PIN,
  INCORRECT,
  LOCKED_RE,
  MEMBER_HELLO,
  PHONES,
  RING,
  SIGN_IN_TITLE,
  authKeys,
  countPosts,
  focusRing,
  phoneInput,
  pinInput,
  signInButton,
  signInInfo,
  signOutButton,
  storedSessionLooksValid,
  submitSignIn,
} from './test-utils/signin';

const NEEDS_KEY = 'needs a service key for throwaway accounts (local stack and hosted dev only)';
const wrongPin = (right: string) => (right === '135792' ? '246813' : '135792');

test.describe('web sign-in (S9; Maestro signin-member; spec §6.2, §6.6; ux §0.3, §0.9, §1, §2)', () => {
  test.beforeAll(async () => {
    // Per project: member 1 + enter cases 1 + wrong 1 + lockout 7 + checkin 1 + W1 2 (desktop only).
    await pinLoginBudget.prepare(13);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deleteThrowawayUsers();
  });

  test('signed out at /: Sign in, page title, no <form>, no info line', async ({ page }) => {
    await page.goto('/');
    await expect(phoneInput(page)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
    await expect(page).toHaveTitle(SIGN_IN_TITLE);
    // A PIN is never submitted as a form (spec §6.2: form-action 'none' + no form element).
    await expect(page.locator('form')).toHaveCount(0);
    await expect(signInInfo(page)).toHaveCount(0);
    await expect(signInButton(page)).toHaveAttribute('aria-disabled', 'true');
  });

  test('autofill: phone autocomplete="off" inputmode="numeric"; PIN type=password autocomplete="new-password" inputmode="numeric"', async ({ page }) => {
    await page.goto('/');
    const phone = phoneInput(page);
    const pin = pinInput(page);
    await expect(phone).toBeVisible();
    // The testID sits on the <input> itself (react-native-web TextInput).
    expect(await phone.evaluate((e) => e.tagName)).toBe('INPUT');
    expect(await pin.evaluate((e) => e.tagName)).toBe('INPUT');
    await expect(phone).toHaveAttribute('autocomplete', 'off');
    await expect(phone).toHaveAttribute('inputmode', 'numeric');
    await expect(pin).toHaveAttribute('type', 'password');
    await expect(pin).toHaveAttribute('autocomplete', 'new-password');
    await expect(pin).toHaveAttribute('inputmode', 'numeric');
    await expect(pin).toHaveAttribute('maxlength', '6');
  });

  test('fixture member signs in (button) → wallet on /; session in localStorage under the supabase-js key, none in the URL @hosted', async ({ page }) => {
    await page.goto('/');
    const r = await submitSignIn(page, PHONES.member, FIXTURE_PIN, 'click');
    expect(r.status(), 'pin-login answers 200 for the fixture member').toBe(200);
    await expect(page.getByText(MEMBER_HELLO, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(signOutButton(page)).toBeVisible();
    await expect(phoneInput(page)).toHaveCount(0);
    const url = new URL(page.url());
    expect(url.pathname).toBe('/');
    expect(url.search + url.hash, 'no token or param in the URL (AC-5)').toBe('');
    expect(await authKeys(page), 'exactly one supabase-js session key').toHaveLength(1);
    expect(await storedSessionLooksValid(page)).toBe(true);
  });

  test('Enter submits only when ready (ux §0.3): short PIN + Enter sends nothing; Enter in the phone field submits', async ({ page }) => {
    await page.goto('/');
    const posts = countPosts(page, 'pin-login');
    await phoneInput(page).fill(PHONES.member);
    await pinInput(page).fill('123');
    await pinInput(page).press('Enter');
    await phoneInput(page).press('Enter');
    await page.waitForTimeout(1_000);
    expect(posts.n, 'Enter while not ready (PIN < 6 digits) is a no-op').toBe(0);
    await expect(phoneInput(page)).toBeVisible();

    const r = await submitSignIn(page, PHONES.member, FIXTURE_PIN, 'enter-phone');
    expect(r.status()).toBe(200);
    await expect(page.getByText(MEMBER_HELLO, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(posts.n, 'one Enter = one pin-login call').toBe(1);
  });

  test('wrong PIN → "Phone or PIN is incorrect." with "!", PIN cleared, still Sign in, no session', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await createThrowawayUser();
    await page.goto('/');
    const r = await submitSignIn(page, user.local, wrongPin(FIXTURE_PIN), 'click');
    expect(r.status()).toBe(401);
    await expect(page.getByRole('alert').filter({ hasText: INCORRECT })).toBeVisible();
    await expect(page.getByText('!', { exact: true })).toBeAttached();
    await expect(pinInput(page)).toHaveValue('');
    // R9 (spec §3.11, ux §2 W1 amended): focus goes back to the PIN field after the error.
    await expect(pinInput(page)).toBeFocused();
    await expect(phoneInput(page)).toBeVisible();
    expect(await authKeys(page)).toEqual([]);
  });

  test('lockout: wrong PINs 1–5 → incorrect (the 5th sets the lock), 6th → locked copy; the right PIN is refused while locked', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await createThrowawayUser();
    await page.goto('/');
    // pin_attempt(): the 5th consecutive failure sets locked_until and still answers `invalid`; later calls are 423.
    for (let i = 1; i <= 5; i++) {
      const r = await submitSignIn(page, user.local, wrongPin(FIXTURE_PIN), 'click');
      expect(r.status(), `attempt ${i}`).toBe(401);
      await expect(page.getByRole('alert').filter({ hasText: INCORRECT })).toBeVisible();
    }
    const sixth = await submitSignIn(page, user.local, wrongPin(FIXTURE_PIN), 'click');
    expect(sixth.status(), 'locked after 5 failed attempts').toBe(423);
    await expect(page.getByRole('alert').filter({ hasText: LOCKED_RE })).toBeVisible();
    const right = await submitSignIn(page, user.local, FIXTURE_PIN, 'click');
    expect(right.status(), 'the right PIN is refused while locked').toBe(423);
    await expect(page.getByRole('alert').filter({ hasText: LOCKED_RE })).toBeVisible();
    await expect(phoneInput(page)).toBeVisible();
    expect(await authKeys(page)).toEqual([]);
  });

  test('signed-out /checkin/e2e-center: Sign in in place with "Sign in to check in."; after sign-in Confirm on the same route (no ?next)', async ({ page }) => {
    await page.goto('/checkin/e2e-center');
    await expect(signInInfo(page)).toHaveText(CHECKIN_INFO);
    await expect(phoneInput(page)).toBeVisible();
    await expect(page).toHaveTitle(SIGN_IN_TITLE);
    expect(new URL(page.url()).pathname, 'no redirect to /').toBe('/checkin/e2e-center');
    expect(new URL(page.url()).search).toBe('');

    const r = await submitSignIn(page, PHONES.member, FIXTURE_PIN, 'click');
    expect(r.status()).toBe(200);
    await expect(page.getByText('CHECK IN AT', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('E2E Center', { exact: true }).first()).toBeVisible();
    await expect(phoneInput(page)).toHaveCount(0);
    const url = new URL(page.url());
    expect(url.pathname, 'the current route is the return target').toBe('/checkin/e2e-center');
    expect(url.search + url.hash).toBe('');
  });

  test('@desktop UX-AC-W1: Tab → Phone → PIN → Sign in with the 2 px green ring; Enter in the PIN field signs in', async ({ page }, info) => {
    test.skip(info.project.name !== 'web-app-desktop', 'keyboard walk runs on the desktop project (spec T1)');
    await page.goto('/');
    await expect(phoneInput(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(phoneInput(page)).toBeFocused();
    expect(await focusRing(page), 'focus ring on Phone number').toEqual(RING);
    await page.keyboard.type(PHONES.member);
    await page.keyboard.press('Tab');
    await expect(pinInput(page)).toBeFocused();
    expect(await focusRing(page), 'focus ring on PIN').toEqual(RING);
    await page.keyboard.type(FIXTURE_PIN);
    await page.keyboard.press('Tab');
    await expect(signInButton(page)).toBeFocused();
    expect(await focusRing(page), 'focus ring on Sign in').toEqual(RING);
    await page.keyboard.press('Shift+Tab');
    await expect(pinInput(page)).toBeFocused();
    await pinLoginBudget.take();
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/functions/v1/pin-login'),
      { timeout: 15_000 },
    );
    await page.keyboard.press('Enter');
    const r = await answer.catch(() => {
      throw new Error('Enter in the PIN field sent no pin-login request');
    });
    if (r.status() === 429) throw pinLoginBudget.rateLimited('W1 keyboard sign-in');
    await expect(page.getByText(MEMBER_HELLO, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect((await page.evaluate(() => Object.keys(window.localStorage))).filter((k) => AUTH_KEY_RE.test(k))).toHaveLength(1);
  });

  test('@desktop UX-AC-W1 (R9): keyboard wrong PIN + Enter → error, focus back on PIN with the 2 px green ring', async ({ page }, info) => {
    test.skip(info.project.name !== 'web-app-desktop', 'keyboard walk runs on the desktop project (spec T1)');
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await createThrowawayUser();
    await page.goto('/');
    await expect(phoneInput(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(phoneInput(page)).toBeFocused();
    await page.keyboard.type(user.local);
    await page.keyboard.press('Tab');
    await expect(pinInput(page)).toBeFocused();
    await page.keyboard.type(wrongPin(FIXTURE_PIN));
    await pinLoginBudget.take();
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/functions/v1/pin-login'),
      { timeout: 15_000 },
    );
    await page.keyboard.press('Enter');
    const r = await answer.catch(() => {
      throw new Error('Enter in the PIN field sent no pin-login request');
    });
    if (r.status() === 429) throw pinLoginBudget.rateLimited('W1 keyboard wrong PIN');
    expect(r.status()).toBe(401);
    await expect(page.getByRole('alert').filter({ hasText: INCORRECT })).toBeVisible();
    await expect(pinInput(page)).toBeFocused();
    expect(await focusRing(page), 'focus ring on PIN after the error').toEqual(RING);
    await expect(pinInput(page)).toHaveValue('');
  });
});
