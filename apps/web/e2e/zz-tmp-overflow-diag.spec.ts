// TEMPORARY (12 S7 tester fix, removed in the next test: commit): log-only overflow diagnostic at 320 px / 200 % text
// for every console page, as the fixture platform admin …0004 (read-only page visits, local stack only). Never fails.
import { test } from '@playwright/test';
import { storageFor } from './helpers';
import { isLocalStack } from './test-utils/local-sql';
import { overflowCulprits } from './test-utils/platform-admins';

const PAGES = ['/console', '/console/centers', '/console/staff', '/console/members', '/console/audit', '/console/queue', '/console/settings', '/console/menu', '/console/poster', '/console/platform-admins'];

test.describe('TMP 12 S7 overflow diagnostic (log only)', () => {
  test.use({ storageState: storageFor('pa') });
  test('console pages at 320 px / 200 %: overflow and the overflowing elements', async ({ page }) => {
    test.skip(!isLocalStack(), 'local stack only');
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 320, height: 900 });
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      for (const fs of ['100%', '200%']) {
        await page.evaluate((f) => { document.documentElement.style.fontSize = f; }, fs);
        const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        const c = o > 0 ? await overflowCulprits(page) : '';
        const centers = await page.locator('header select option').count();
        console.log(`OVERFLOW-DIAG ${path} font=${fs} url=${new URL(page.url()).pathname} centers=${centers} overflow=${o} ${c}`);
      }
    }
  });
});
