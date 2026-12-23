// 14 pw-web S9 (single: PIN/auth/session): forced PIN change on the web app. Maestro `pin-change` on web (spec T7):
// a temporary PIN leads to "Set a new PIN" (SetPinScreen unchanged, ux §2) with the web autofill attributes on both
// PIN fields (spec §6.6), Enter submits through the same `ready` rule (ux §0.3), a valid PIN signs in to home; from
// the signed-out /checkin/<slug> the change ends on that route (spec §5: the current route is the return target).
// Data (spec T9): throwaway +91 90000 5xxxx accounts with no membership (createThrowawayUser: PIN = the fixture PIN;
// flagPinChange makes it the temporary PIN), deleted in afterAll and by global-teardown; service key needed (local +
// dev). Fixture users and PINs are never changed. pin-login and pin-change are paced per IP.
import { isValidPin } from '@wp/domain';
import { test, expect } from './test-utils/guard';
import {
  createThrowawayUser,
  deleteThrowawayUsers,
  flagPinChange,
  hasServiceKey,
  mustChangePin,
  pinChangeBudget,
  pinLoginBudget,
  type ThrowawayUser,
} from '../test-utils/admin-db';
import {
  CHECKIN_INFO,
  FIXTURE_PIN,
  SIGN_IN_TITLE,
  authKeys,
  countPosts,
  phoneInput,
  signInInfo,
  signOutButton,
  submitNewPin,
  submitSignIn,
} from './test-utils/signin';

const NEEDS_KEY = 'needs a service key for throwaway accounts with a temporary PIN (local stack and hosted dev only)';
const SET_PIN = 'Set a new PIN';

/** A PIN that passes isValidPin and differs from the temporary (fixture) PIN. */
function freshPin(): string {
  for (;;) {
    const p = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
    if (isValidPin(p) && p !== FIXTURE_PIN) return p;
  }
}

async function temporaryPinUser(): Promise<ThrowawayUser> {
  const user = await createThrowawayUser();
  await flagPinChange(user.id); // the fixture PIN it was created with is now its temporary PIN
  return user;
}

test.describe('web forced PIN change (S9; Maestro pin-change; spec §5, §6.6; ux §0.3, §2)', () => {
  test.beforeAll(async () => {
    await pinLoginBudget.prepare(2);
    await pinChangeBudget.prepare(2);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deleteThrowawayUsers();
  });

  test('temporary PIN → Set a new PIN (title, autofill attributes, no <form>); Enter before both fields are ready sends nothing; Enter in Confirm saves → home', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await temporaryPinUser();
    await page.goto('/');
    const r = await submitSignIn(page, user.local, FIXTURE_PIN, 'click');
    expect(r.status(), 'pin-login answers pin_change_required').toBe(403);
    await expect(page.getByRole('heading', { name: SET_PIN })).toBeVisible();
    await expect(page).toHaveTitle(SIGN_IN_TITLE);
    await expect(page.locator('form')).toHaveCount(0);
    expect(await authKeys(page), 'no session for a temporary PIN').toEqual([]);

    for (const id of ['new-pin-input', 'confirm-pin-input']) {
      const field = page.getByTestId(id);
      expect(await field.evaluate((e) => e.tagName), id).toBe('INPUT');
      await expect(field, id).toHaveAttribute('type', 'password');
      await expect(field, id).toHaveAttribute('autocomplete', 'new-password');
      await expect(field, id).toHaveAttribute('inputmode', 'numeric');
      await expect(field, id).toHaveAttribute('maxlength', '6');
    }

    const posts = countPosts(page, 'pin-change');
    const valid = freshPin();
    await page.getByTestId('new-pin-input').fill(valid);
    await page.getByTestId('new-pin-input').press('Enter');
    await page.waitForTimeout(1_000);
    expect(posts.n, 'Enter while Confirm is empty is a no-op').toBe(0);
    await expect(page.getByRole('heading', { name: SET_PIN })).toBeVisible();

    const saved = await submitNewPin(page, valid, 'enter-confirm');
    expect(saved.status(), 'pin-change saves and mints the session').toBe(200);
    await expect(page.getByText(`Hello, ${user.name}`, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('heading', { name: SET_PIN })).toHaveCount(0);
    expect(posts.n, 'one Enter = one pin-change call').toBe(1);
    expect(await mustChangePin(user.id)).toBe(false);
    expect(await authKeys(page)).toHaveLength(1);
    expect(new URL(page.url()).pathname).toBe('/');

    // The new PIN works after a sign-out; the session key goes with the sign-out.
    await signOutButton(page).click();
    await expect(phoneInput(page)).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => authKeys(page)).toEqual([]);
  });

  test('from the signed-out /checkin/e2e-center: "Sign in to check in." → Set a new PIN → saved → stays on /checkin/e2e-center', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await temporaryPinUser();
    await page.goto('/checkin/e2e-center');
    await expect(signInInfo(page)).toHaveText(CHECKIN_INFO);
    const r = await submitSignIn(page, user.local, FIXTURE_PIN, 'click');
    expect(r.status()).toBe(403);
    await expect(page.getByRole('heading', { name: SET_PIN })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/checkin/e2e-center');

    const saved = await submitNewPin(page, freshPin(), 'click');
    expect(saved.status()).toBe(200);
    // No membership (5xxxx never gets one): Confirm's existing blocked screen, on the same route.
    await expect(page.getByText("You're not a member at this center", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('heading', { name: SET_PIN })).toHaveCount(0);
    await expect(phoneInput(page)).toHaveCount(0);
    const url = new URL(page.url());
    expect(url.pathname, 'the current route is the return target (no ?next)').toBe('/checkin/e2e-center');
    expect(url.search + url.hash).toBe('');
    expect(await mustChangePin(user.id)).toBe(false);
  });
});
