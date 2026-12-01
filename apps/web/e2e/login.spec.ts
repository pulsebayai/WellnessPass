// AC-6: web admin sign-in; members/staff rejected without a session cookie.
import { expect, test } from '@playwright/test';
import { formAlert, PHONES, signIn } from './helpers';

test('admin signs in and sees the console shell', async ({ page }) => {
  await signIn(page, PHONES.admin);
  await expect(page).toHaveURL(/\/console$/);
  // 02 approved test change #8 (spec Test strategy §4; plan T-3): the 01 placeholder ("Console" / "Nothing here yet")
  // becomes the Staff landing content for the active center, rendered at /console itself (no redirect).
  await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText('E2E Center', { exact: true }).first()).toBeVisible();
});

test('member is rejected and gets no session cookie', async ({ page, context }) => {
  await signIn(page, PHONES.member);
  await expect(formAlert(page)).toHaveText('This console is for center admins.');
  await expect(page).toHaveURL(/\/login$/);
  const cookies = await context.cookies();
  expect(cookies.filter((c) => c.name.startsWith('sb-'))).toEqual([]);
});

test('wrong PIN shows the generic error', async ({ page }) => {
  await signIn(page, PHONES.staff, '907316');
  await expect(formAlert(page)).toHaveText('Phone or PIN is incorrect.');
});

test('signed-out visit to /console redirects to /login', async ({ page }) => {
  await page.goto('/console');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
});

test('admin can sign out', async ({ page, context }) => {
  await signIn(page, PHONES.admin);
  await expect(page).toHaveURL(/\/console$/);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect((await context.cookies()).filter((c) => c.name.startsWith('sb-') && c.value)).toEqual([]);
});
