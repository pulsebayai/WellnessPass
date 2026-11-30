// AC-6: web admin sign-in; members/staff rejected without a session cookie.
import { expect, test } from '@playwright/test';
import { PHONES, signIn } from './helpers';

test('admin signs in and sees the console shell', async ({ page }) => {
  await signIn(page, PHONES.admin);
  await expect(page).toHaveURL(/\/console$/);
  await expect(page.getByRole('heading', { name: 'Console' })).toBeVisible();
  await expect(page.getByText('Nothing here yet')).toBeVisible();
});

test('member is rejected and gets no session cookie', async ({ page, context }) => {
  await signIn(page, PHONES.member);
  await expect(page.getByRole('alert')).toHaveText('This console is for center admins.');
  await expect(page).toHaveURL(/\/login$/);
  const cookies = await context.cookies();
  expect(cookies.filter((c) => c.name.startsWith('sb-'))).toEqual([]);
});

test('wrong PIN shows the generic error', async ({ page }) => {
  await signIn(page, PHONES.staff, '907316');
  await expect(page.getByRole('alert')).toHaveText('Phone or PIN is incorrect.');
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
