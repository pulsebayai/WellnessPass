// Review S4: every Supabase session cookie the app sets is httpOnly + SameSite=Lax (Secure on https).
import { expect, test } from '@playwright/test';
import { PHONES, signIn } from './helpers';

test('session cookies are httpOnly and SameSite=Lax, including after a proxy refresh', async ({ page, context, baseURL }) => {
  await signIn(page, PHONES.admin);
  await expect(page).toHaveURL(/\/console$/);
  await page.goto('/console'); // passes through proxy.ts, which may rewrite cookies
  const sb = (await context.cookies()).filter((c) => c.name.startsWith('sb-'));
  expect(sb.length).toBeGreaterThan(0);
  for (const c of sb) {
    expect(c.httpOnly, `${c.name} httpOnly`).toBe(true);
    expect(c.sameSite, `${c.name} sameSite`).toBe('Lax');
    if (baseURL?.startsWith('https://')) expect(c.secure, `${c.name} secure`).toBe(true);
  }
});
