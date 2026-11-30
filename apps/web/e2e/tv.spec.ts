// AC-7: TV placeholder is public, shows no personal data, has no console errors.
import { expect, test } from '@playwright/test';
import { collectConsoleErrors } from './helpers';

test('@smoke TV placeholder renders without sign-in and without personal data', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.goto('/tv/demo');
  await expect(page.getByRole('heading', { name: 'Token board' })).toBeVisible();
  await expect(page.getByText('Wellness Pass')).toBeVisible();
  await expect(page.getByTestId('tv-clock')).toHaveText(/^\d{1,2}:\d{2}/);
  const body = await page.locator('body').innerText();
  expect(body).not.toMatch(/(\+91|\b[6-9]\d{9}\b)/);
  expect(errors).toEqual([]);
});
