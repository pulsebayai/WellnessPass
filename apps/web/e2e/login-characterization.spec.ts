// 02 step 1 — characterization of 01's web sign-in (expected GREEN on 01 code; spec Test strategy §7).
// AC-24 (staff rejected before any cookie) and the locked message. Not @smoke: signs in and writes data.
// Every sign-in goes through the shared pin-login pacer (plan T-2); a 429 fails naming the bucket.
import { expect, test, type Page } from '@playwright/test';
import { FIXTURE_PIN, formAlert, PHONES, signIn } from './helpers';
import { createThrowawayUser, deleteThrowawayUsers, hasServiceKey, pinLoginBudget } from './test-utils/admin-db';

const WRONG_PIN = '907316';
const RATE_LIMITED = 'Too many attempts. Please wait a minute and try again.';

/** One paced pin-login call through the console form; returns the form alert text. */
async function pacedSignIn(page: Page, phone: string, pin: string): Promise<string> {
  await pinLoginBudget.take();
  await signIn(page, phone, pin);
  await expect(formAlert(page)).toBeVisible();
  const text = (await formAlert(page).textContent())?.trim() ?? '';
  if (text === RATE_LIMITED) throw pinLoginBudget.rateLimited(`sign-in as ${phone.slice(-4)}`);
  return text;
}

test.describe('web sign-in (01 characterization)', () => {
  test.beforeAll(async () => {
    await pinLoginBudget.prepare(7); // staff 1 + locked case 6
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deleteThrowawayUsers();
  });

  test('staff is rejected with the console message and gets no sb- cookie', async ({ page, context }) => {
    const text = await pacedSignIn(page, PHONES.staff, FIXTURE_PIN);
    expect(text).toBe('This console is for center admins.');
    await expect(page).toHaveURL(/\/login$/);
    const sb = (await context.cookies()).filter((c) => /^sb-/.test(c.name));
    expect(sb).toEqual([]);
  });

  test('five wrong PINs, then the locked message', async ({ page }) => {
    test.skip(!hasServiceKey(), 'needs a service key for a throwaway user (local and dev only)');
    const user = await createThrowawayUser();
    for (let i = 1; i <= 5; i++) {
      const text = await pacedSignIn(page, user.local, WRONG_PIN);
      expect(text, `wrong PIN attempt ${i}`).toBe('Phone or PIN is incorrect.');
    }
    // Even the correct PIN is refused while locked.
    const locked = await pacedSignIn(page, user.local, FIXTURE_PIN);
    expect(locked).toMatch(/Too many attempts\. Try again in \d+ min/);
    await expect(page).toHaveURL(/\/login$/);
  });
});
