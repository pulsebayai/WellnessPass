// AC-13: read-only smoke, safe for prod. Never writes data, never signs in.
import { expect, test } from '@playwright/test';
import { collectConsoleErrors } from './helpers';

test('@smoke app is up and /login renders without console errors', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  const res = await page.goto('/login');
  expect(res?.status()).toBeLessThan(400);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('@smoke signed-out /console redirects to /login', async ({ page }) => {
  await page.goto('/console');
  await expect(page).toHaveURL(/\/login/);
});

test('@smoke security headers are present', async ({ request }) => {
  const res = await request.get('/login');
  const h = res.headers();
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['strict-transport-security']).toMatch(/max-age=\d+/);
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBeTruthy();
});

test('@smoke auth service health responds', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.get(`${url}/auth/v1/health`, { headers: { apikey: key! } });
  expect(res.status()).toBe(200);
});

// 03 step A15 (spec Test strategy → Smoke): read-only, no sign-in, safe for prod (`--grep @smoke --no-deps`).
test('@smoke signed-out /console/members redirects to /login', async ({ page }) => {
  await page.goto('/console/members');
  await expect(page).toHaveURL(/\/login/);
});

test('@smoke anon REST on member_roster, my_memberships, ledger_history → 401 / 42501, no rows', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  for (const view of ['member_roster', 'my_memberships', 'ledger_history']) {
    const res = await request.get(`${url}/rest/v1/${view}?select=*&limit=1`, { headers: { apikey: key! } });
    const body = await res.text();
    expect(res.status(), `${view}: status`).toBe(401);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      // not JSON: checked below
    }
    expect(Array.isArray(parsed), `${view}: no rows returned`).toBe(false);
    expect((parsed as { code?: string } | null)?.code, `${view}: permission denied (42501)`).toBe('42501');
  }
});

// 04 step A14 (spec Test strategy §1 → Smoke; plan H-5): read-only, no sign-in, safe for prod (`--grep @smoke --no-deps`).
// Red at the test commit: /c/smoke-check → 404 (no landing yet). The /c/BAD_ 404 is paired with the 200 case (it holds
// before the page exists).
test('@smoke /c/smoke-check renders, /c/BAD_ 404', async ({ page, request }) => {
  const res = await page.goto('/c/smoke-check');
  expect(res?.status(), '/c/smoke-check status').toBe(200);
  expect(new URL(page.url()).pathname, 'no redirect to sign-in').toBe('/c/smoke-check');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Wellness Pass');
  await expect(page.getByText('To check in, open the Wellness Pass app and tap Check in.')).toBeVisible();
  const bad = await request.get('/c/BAD_');
  expect(bad.status(), '/c/BAD_ status').toBe(404);
});
