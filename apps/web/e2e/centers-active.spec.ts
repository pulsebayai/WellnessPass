// 08-A A12: Centers list active by default, the inactive toggle, the result line and the empty state (spec-08a.md
// AC-A18, AC-A19, intent metric 7; UX §4, UX-AC-A28, A29, A30; Test strategy §3 rows A18, A19).
// Viewer: fixture platform admin …0004 (auth.setup storageState, 0 pin-login).
// N (read-only; PR CI and the hosted nightly, where it is intent metric 7): the default list holds only active centers
// and says how many; the toggle shows all centers, active first; `?show=bogus` is the default and never echoed.
// L (ephemeral local stack only, `test.skip(!isLocalStack(), …)` first): a throwaway center deactivated → gone from the
// default list, listed with "○ Inactive" in the inactive view, detail still opens by slug (UX-AC-A29); every center
// deactivated (restored in `finally`, the console-shell.spec.ts UX-AC-5 pattern) → the AC-A19 empty card on
// `/console/centers` and on the `/console` landing (UX-AC-A30).
// Red until A12's code: the "Show inactive centers" link and the `centers-result-line` testID are missing, and the
// default list still shows inactive rows.
// Copy typed from ux-08a.md §4/§7, never imported. Data: throwaway centers `e2e-tmp-<runId>-<n>` only (deactivated in
// afterAll and by global-teardown); no person is created.
import { expect, test, type Page } from '@playwright/test';
import { storageFor } from './helpers';
import {
  activeCenterIds,
  adminDb,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureCenterId,
  hasServiceKey,
  setCenterActive,
  setCentersActive,
} from './test-utils/admin-db';
import { isLocalStack } from './test-utils/local-sql';
import { setActiveCenter } from './test-utils/ops';

const CENTERS = '/console/centers';
const COPY = {
  show: 'Show inactive centers',
  hide: 'Hide inactive centers',
  activeLine: (n: number) => (n === 1 ? 'Showing 1 active center.' : `Showing ${fmt(n)} active centers.`),
  allLine: (n: number) => (n === 1 ? 'Showing 1 center.' : `Showing all ${fmt(n)} centers, active first.`),
  emptyActive: 'No active centers. Create a center, or show inactive centers to reactivate one.',
  noCentersYet: 'No centers yet. Create the first center, then add its center admin.',
};
const fmt = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(n);
const ACTIVE = /●\s*Active/;
const INACTIVE = /○\s*Inactive/;

const main = (page: Page) => page.getByRole('main');
const h1 = (page: Page) => page.getByRole('heading', { level: 1, name: 'Centers', exact: true });
const resultLine = (page: Page) => page.getByTestId('centers-result-line');
const listRows = (page: Page) => main(page).getByRole('table', { name: 'Centers' }).locator('tbody tr');
const centerRow = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });
const toggle = (page: Page, name: string) => main(page).getByRole('link', { name, exact: true });

/** UX §13 8: the result line is plain text: no role="status", no live region on it or any ancestor. */
async function expectPlainResultLine(page: Page): Promise<void> {
  await expect(resultLine(page)).toHaveCount(1);
  await expect(resultLine(page).locator('xpath=ancestor-or-self::*[@role="status" or @role="alert" or @role="log" or @aria-live]'), 'result line: no role="status" / live region (UX §13 8)').toHaveCount(0);
}

async function centerCount(active: boolean | null): Promise<number> {
  let q = adminDb().from('centers').select('id', { count: 'exact', head: true });
  if (active !== null) q = q.eq('is_active', active);
  const { count, error } = await q;
  if (error) throw new Error(`centers-active: count centers failed: ${error.code ?? 'error'}`);
  return count ?? 0;
}

/** Status texts of the list rows, top to bottom. */
async function statuses(page: Page): Promise<('active' | 'inactive')[]> {
  return listRows(page).evaluateAll((trs) => trs.map((tr) => (/○\s*Inactive/.test(tr.textContent ?? '') ? 'inactive' : 'active')));
}

test.use({ storageState: storageFor('pa') });

test.afterAll(async () => {
  if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
});

test.describe('08 centers list (N): active by default, toggle, result line', () => {
  test('AC-A18 / UX-AC-A28 (intent metric 7): default list = active centers only with "Showing {n} active centers."; "Show inactive centers" → ?show=inactive, active first, "Showing all {n} centers, active first.", "Hide inactive centers", focus on the h1; ?show=bogus = default, not echoed', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(CENTERS);
    await expect(h1(page)).toBeVisible();
    await expect(h1(page), 'first load: focus is not moved to the h1 (UX §13 8)').not.toBeFocused();
    await expect(toggle(page, COPY.show), 'toggle link "Show inactive centers" (08 centers toggle not built)').toHaveAttribute('href', `${CENTERS}?show=inactive`);
    await expect(toggle(page, COPY.hide)).toHaveCount(0);
    await expect(listRows(page).filter({ hasText: INACTIVE }), 'no inactive row by default').toHaveCount(0);
    const shown = await listRows(page).count();
    expect(shown, 'the default list has rows').toBeGreaterThan(0);
    await expect(listRows(page).filter({ hasText: ACTIVE }), 'every row "● Active"').toHaveCount(shown);
    if (hasServiceKey()) expect(shown, 'row count = active centers (service-role count)').toBe(await centerCount(true));
    await expect(resultLine(page)).toHaveText(COPY.activeLine(shown));
    await expectPlainResultLine(page);
    expect((await toggle(page, COPY.show).boundingBox())?.height ?? 0, 'toggle ≥ 48 px high').toBeGreaterThanOrEqual(48);

    await toggle(page, COPY.show).click();
    await expect(page).toHaveURL(new RegExp(`${CENTERS}\\?show=inactive$`));
    await expect(h1(page)).toBeFocused();
    await expect(toggle(page, COPY.hide)).toHaveAttribute('href', CENTERS);
    await expect(toggle(page, COPY.show)).toHaveCount(0);
    const all = await listRows(page).count();
    if (hasServiceKey()) expect(all, 'row count = all centers (service-role count)').toBe(await centerCount(null));
    expect(all).toBeGreaterThanOrEqual(shown);
    await expect(resultLine(page)).toHaveText(COPY.allLine(all));
    await expectPlainResultLine(page);
    const st = await statuses(page);
    const firstInactive = st.indexOf('inactive');
    if (firstInactive !== -1) expect(st.slice(firstInactive).every((s) => s === 'inactive'), 'inactive centers after the active ones').toBe(true);

    await toggle(page, COPY.hide).click();
    await expect(page).toHaveURL(new RegExp(`${CENTERS}$`));
    await expect(h1(page)).toBeFocused();
    await expect(resultLine(page)).toHaveText(COPY.activeLine(shown));

    await page.goto(`${CENTERS}?show=inactive`);
    await expect(h1(page)).toBeVisible();
    await expect(resultLine(page)).toHaveText(COPY.allLine(all));
    await expect(h1(page), 'first load of ?show=inactive: focus is not moved to the h1 (UX §13 8)').not.toBeFocused();

    const marker = 'bogus-show-zz9';
    await page.goto(`${CENTERS}?show=${marker}`);
    await expect(h1(page)).toBeVisible();
    await expect(listRows(page).filter({ hasText: INACTIVE }), '?show=bogus → default list').toHaveCount(0);
    await expect(resultLine(page)).toHaveText(COPY.activeLine(shown));
    await expect(toggle(page, COPY.show)).toHaveAttribute('href', `${CENTERS}?show=inactive`);
    // Next 16 puts the request URL into the raw HTML's router state; the rendered page must not echo it (07 A8/A9 rule).
    expect(await main(page).evaluate((el) => el.outerHTML), 'the raw ?show value is not rendered').not.toContain(marker);
    for (const v of ['INACTIVE', 'inactive ', '1']) {
      await page.goto(`${CENTERS}?show=${encodeURIComponent(v)}`);
      await expect(resultLine(page), `?show=${JSON.stringify(v)}: list rendered`).toBeVisible();
      await expect(listRows(page).filter({ hasText: INACTIVE }), `?show=${JSON.stringify(v)} → default`).toHaveCount(0);
    }
  });
});

// R2 N-2 (ux-08a.md §14 1): focus moves to the h1 only when `show` changes while the Centers page stays mounted. An
// arrival from another page (console nav) is a first load: focus is not moved, even when `show` differs from the value
// the previous Centers visit had. The toggle cases above stay unchanged.
test.describe('08 centers list (N): focus on arrival from another page (R2 N-2)', () => {
  test('UX §14 1 / N-2: ?show=inactive → nav "Staff" → nav "Centers": focus is NOT moved to the h1', async ({ page }) => {
    const nav = page.getByRole('navigation', { name: 'Console' });
    await page.goto(`${CENTERS}?show=inactive`);
    await expect(h1(page)).toBeVisible();
    await expect(toggle(page, COPY.hide), 'inactive view rendered').toHaveAttribute('href', CENTERS);
    await page.evaluate(() => {
      (window as unknown as { __wpN2?: number }).__wpN2 = 1;
    });
    await nav.getByRole('link', { name: 'Staff', exact: true }).click();
    await expect(page).toHaveURL(/\/console\/staff$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await nav.getByRole('link', { name: 'Centers', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${CENTERS}$`));
    // Wait for the rendered list (not app/console/loading.tsx), then give a focus effect time to run.
    await expect(toggle(page, COPY.show)).toHaveAttribute('href', `${CENTERS}?show=inactive`);
    await expect(resultLine(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __wpN2?: number }).__wpN2), 'precondition: same document (client navigations, no full load)').toBe(1);
    await expect(h1(page), 'arrival from another page = first load: focus not on the h1').not.toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.id ?? ''), 'activeElement is not the Centers h1').not.toBe('centers-title');
  });
});

test.describe('08 centers list (L): deactivated center, no active centers', () => {
  test('UX-AC-A29: a center just deactivated leaves the default list, is listed "○ Inactive" in the inactive view, and its detail page still opens by slug', async ({ page }) => {
    test.skip(!isLocalStack(), 'local stack only (writes a center)');
    test.skip(!hasServiceKey(), 'needs a service key (local stack)');
    const c = await createThrowawayCenter();
    await page.goto(CENTERS);
    await expect(centerRow(page, c.name), 'active: listed by default').toHaveCount(1);
    await setCenterActive(c.id, false);
    await page.goto(CENTERS);
    await expect(h1(page)).toBeVisible();
    await expect(centerRow(page, c.name), 'inactive: not in the default list').toHaveCount(0);
    await toggle(page, COPY.show).click();
    await expect(centerRow(page, c.name)).toContainText(INACTIVE);
    await page.goto(`${CENTERS}/${c.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: c.name, exact: true })).toBeVisible();
    await expect(main(page)).toContainText(INACTIVE);
  });

  test('AC-A19 / UX-AC-A30: no active center → "No active centers. Create a center, or show inactive centers to reactivate one." + the toggle, on /console/centers and the /console landing; never "No centers yet. Create the first center…"', async ({ page, context }) => {
    test.skip(!isLocalStack(), 'local stack only: deactivates every active center (spec Test strategy §6)');
    test.skip(!hasServiceKey(), 'needs a service key (local stack)');
    test.setTimeout(120_000);
    const restore = await activeCenterIds();
    // A leftover cookie must not produce a stale banner when there is no fallback center (console-shell UX-AC-5).
    await setActiveCenter(context, await fixtureCenterId('e2e-center'));
    try {
      await setCentersActive(restore, false);
      for (const path of [CENTERS, '/console']) {
        await page.goto(path);
        await expect(h1(page), `${path}: Centers`).toBeVisible();
        await expect(main(page).getByText(COPY.emptyActive, { exact: true }), `${path}: AC-A19 empty card`).toBeVisible();
        await expect(main(page).getByText(COPY.noCentersYet), `${path}: not the "no centers yet" card`).toHaveCount(0);
        await expect(toggle(page, COPY.show), `${path}: the toggle targets /console/centers`).toHaveAttribute('href', `${CENTERS}?show=inactive`);
        await expect(main(page).getByRole('table', { name: 'Centers' })).toHaveCount(0);
        await expect(resultLine(page), `${path}: no result line when the list is empty (UX §13 5)`).toHaveCount(0);
      }
      await toggle(page, COPY.show).click();
      await expect(page).toHaveURL(new RegExp(`${CENTERS}\\?show=inactive$`));
      // The client navigation from /console shows app/console/loading.tsx with the new URL first; wait for the rendered
      // list (Hide toggle + result line) before the non-retrying count (run 49772525042: count() read 0 on "Loading…").
      await expect(toggle(page, COPY.hide)).toHaveAttribute('href', CENTERS);
      await expect(resultLine(page)).toBeVisible();
      const all = await listRows(page).count();
      expect(all, 'every center listed, all inactive').toBe(await centerCount(null));
      await expect(listRows(page).filter({ hasText: ACTIVE })).toHaveCount(0);
      await expect(resultLine(page)).toHaveText(COPY.allLine(all));

      // UX §13 5 singular: exactly one active center → "Showing 1 active center." (a throwaway, deactivated again below).
      const one = await createThrowawayCenter();
      await page.goto(CENTERS);
      await expect(h1(page)).toBeVisible();
      await expect(listRows(page)).toHaveCount(1);
      await expect(centerRow(page, one.name)).toContainText(ACTIVE);
      await expect(resultLine(page)).toHaveText('Showing 1 active center.');
      await expectPlainResultLine(page);
      await setCenterActive(one.id, false);
    } finally {
      await setCentersActive(restore, true);
    }
  });
});
