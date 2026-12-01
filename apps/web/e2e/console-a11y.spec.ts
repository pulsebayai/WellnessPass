// 02 step 13 — console accessibility, milestone A part (UX-AC-18 A; spec Test strategy UX-15–18).
// Each page: its heading is asserted first (so axe never scans an error or a redirect), then axe reports 0
// serious/critical violations. Status badges carry text + icon, never colour alone (spec UX §0).
// CA …0003 / PA …0004 reuse auth.setup's storageState: 0 pin-login calls. Not @smoke (needs fixture sessions).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { storageFor } from './helpers';

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

const row = (page: Page, name: string) => page.getByRole('main').getByRole('row').filter({ hasText: name });

test.describe('center admin pages', () => {
  test.use({ storageState: storageFor('ca') });

  test('/console (Staff landing) has no serious or critical axe violations', async ({ page }) => {
    await page.goto('/console');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  });

  test('/console/staff has no serious or critical axe violations; status badges carry text + icon', async ({ page }) => {
    await page.goto('/console/staff');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expect(row(page, 'E2E Staff').first()).toContainText(/●\s*Active/);
    await expectNoSeriousAxeViolations(page);
  });
});

test.describe('platform admin pages', () => {
  test.use({ storageState: storageFor('pa') });

  test('/console/centers (PA) has no serious or critical axe violations; status badges carry text + icon', async ({ page }) => {
    await page.goto('/console/centers');
    await expect(page.getByRole('heading', { level: 1, name: 'Centers', exact: true })).toBeVisible();
    await expect(row(page, 'E2E Center B')).toContainText(/●\s*Active/);
    await expectNoSeriousAxeViolations(page);
  });
});

test('/login?notice=access_changed has no serious or critical axe violations', async ({ page }) => {
  await page.goto('/login?notice=access_changed');
  await expect(page.getByRole('status').filter({ hasText: 'Your access changed. Please sign in again.' })).toBeVisible();
  await expectNoSeriousAxeViolations(page);
});
