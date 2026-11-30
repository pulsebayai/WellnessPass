// AC-10 (web): no serious/critical axe violations on the sign-in page; errors are announced.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { formAlert, PHONES, signIn } from './helpers';

test('@smoke /login has no serious or critical axe violations', async ({ page }) => {
  await page.goto('/login');
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => v.id)).toEqual([]);
});

test('error message uses role=alert so screen readers announce it', async ({ page }) => {
  await signIn(page, PHONES.staff, '907316');
  await expect(formAlert(page)).toBeVisible();
});
