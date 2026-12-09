// 05 console token column (AC-23, UX-AC-21; 04 R-4). Built up across steps:
//   part 1 (A2, this part; characterization, spec Test strategy §2, tester A-1): record the exact 04 member-detail
//     history header list, so A18 can assert "the same plus Token" and nothing else. The assertion removes any
//     "Token" header first, so this case is green on 04 code and stays green after A18.
//   part 2 (A18): Token sits right after the entry-type column; debit/refund rows show formatToken (placeholder below).
// Part 1 is read-only: fixture CA …0003 via auth.setup's storageState opens …0001's E2E Center membership from the
// roster (the same path as member-detail.spec.ts UX-AC-8); nothing is clicked that writes; no pin-login call;
// no service key needed. Not @smoke (it needs the setup project's storageState).
// Header text = each columnheader's textContent, trimmed; the last header holds only visually hidden "Action".
// Note for A18 (tester, A2): the 04 entry-type column is headed "Entry", not "Type" (plan A18 says "after Type").
import { expect, test, type Page } from '@playwright/test';
import { storageFor } from './helpers';

/** The 04 member-detail history headers, in order (LedgerHistoryTable at 05 plan HEAD ae11c64). */
const HEADERS_04 = ['Date', 'Entry', 'Change', 'Reference', 'By', 'Action'] as const;

const main = (page: Page) => page.getByRole('main');
const historyTable = (page: Page) =>
  main(page).getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Change' }) });

async function historyHeaders(page: Page): Promise<string[]> {
  const heads = historyTable(page).getByRole('columnheader');
  return (await heads.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
}

test.describe('Console token column, part 1 (A2): center admin …0003 at E2E Center (storageState, read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  test('member detail history headers, with any "Token" header removed, equal the 04 list', async ({ page }) => {
    const roster = await page.goto('/console/members');
    expect(roster?.status(), '/console/members status').toBe(200);
    await main(page).getByRole('row').filter({ hasText: 'E2E Member' }).getByRole('link', { name: /E2E Member/ }).click();
    await expect(page).toHaveURL(/\/console\/members\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('E2E Member');
    await expect(historyTable(page), 'one history table').toHaveCount(1);

    const headers = await historyHeaders(page);
    expect(headers.filter((h) => h !== 'Token'), 'history headers minus "Token" = HEADERS_04').toEqual([...HEADERS_04]);
    expect(headers.filter((h) => h === 'Token').length, 'at most one "Token" header').toBeLessThanOrEqual(1);
  });
});

// ============================================================================================================
// PLACEHOLDER — part 2 (A18, tester; not written yet): H-2/H-3 throwaway center as PA (04 D-4 pattern);
//   after a pool member's check-in the header list = HEADERS_04 with "Token" inserted after the entry-type column;
//   debit row shows formatToken(tokenNo), grant rows an empty cell; after a cancel with refund (pw helper
//   apps/web/e2e/test-utils/queue-action.ts, A-6) the refund row shows the same token.
// ============================================================================================================
