// 04 step A14 (AC-19, UX-AC-26; spec UX §10 "Landing /c/<slug>", Test strategy §1 rows 19 + 26; plan batch W1).
// The center QR encodes https://<web domain>/c/<slug> (D-47). A phone camera that opens it gets one static page,
// identical for every valid slug (no center name, no DB read, no existence oracle), with no sign-in and no member data;
// an invalid slug format is a 404. Signed out (only the Vercel bypass cookie). Read-only: no data written, no
// pin-login call. Not @smoke (smoke.spec.ts has its own read-only landing case).
// Red at the test commit: /c/e2e-center → 404 (the route does not exist yet). The /c/BAD_slug → 404 assertion holds
// before the page exists too, so it lives in the same test as the 200 case and is never the test's only proof.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const H1 = 'Wellness Pass';
const BODY = 'To check in, open the Wellness Pass app and tap Check in.';
const CAMERA_NOTE = /Scanning this code with your phone camera doesn['’]t check you in\./;

async function landing(page: Page, slug: string): Promise<string> {
  const path = `/c/${slug}`;
  const res = await page.goto(path);
  expect(res?.status(), `${path} status`).toBe(200);
  expect(new URL(page.url()).pathname, `${path}: no redirect (no sign-in)`).toBe(path);
  await expect(page.getByRole('heading', { level: 1 }), `${path}: h1`).toHaveText(H1);
  await expect(page.getByText(BODY), `${path}: instruction`).toBeVisible();
  await expect(page.getByText(CAMERA_NOTE), `${path}: camera note`).toBeVisible();
  // No sign-in, no member data, no order, no center name (R-4: identical page for every slug).
  await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  await expect(page.getByLabel('PIN')).toHaveCount(0);
  const text = await page.locator('body').innerText();
  expect(text, `${path}: no center name`).not.toMatch(/E2E Center/);
  expect(text, `${path}: no phone`).not.toMatch(/90000|\+91/);
  expect(text, `${path}: no member name`).not.toMatch(/E2E (Tmp )?Member/);
  expect(text, `${path}: no balance or token`).not.toMatch(/\bcredits?\b|\bbalance\b|\btoken\b/i);
  expect(text, `${path}: no order controls`).not.toMatch(/Place order|Choose your tea/);
  return text;
}

test('/c/e2e-center and /c/valid-unknown → 200, identical body, h1 "Wellness Pass", "To check in, open the Wellness Pass app and tap Check in.", no sign-in redirect, no member data, axe 0 serious/critical', async ({
  page,
}) => {
  const known = await landing(page, 'e2e-center');
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => v.id), 'axe serious/critical violations').toEqual([]);

  const unknown = await landing(page, 'valid-unknown');
  expect(unknown, 'identical body for a known and an unknown slug (no existence oracle)').toBe(known);

  // '/c/BAD_slug → 404' (same test as the 200 case: Next already 404s before the page exists).
  const bad404 = await page.goto('/c/BAD_slug');
  expect(bad404?.status(), '/c/BAD_slug status').toBe(404);
});
