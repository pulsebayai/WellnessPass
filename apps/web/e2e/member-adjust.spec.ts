// 07 member detail: credit adjustment (AC-9, UX-AC-1..10). Built up across steps:
//   part 1 (A1, this part; characterization, spec Test strategy §2, plan A1 tester annotation (ii)): record the exact
//     member-detail action-row button list and the history header list at the 07 plan HEAD, so A10 can assert "the
//     same + Adjust credits after Record subscription" and that 07-A adds no history column. The button assertion
//     removes any "Adjust credits" button first, so this case is green on today's code and stays green after A10.
//   part 2 (A10): the Adjust dialog, "Give back 1 credit…" and the server action (appended below by A10).
// Part 1 is read-only: fixture CA …0003 via auth.setup's storageState opens …0001's E2E Center membership from the
// roster (the same path as console-token.spec.ts part 1); nothing is clicked that writes; no pin-login call; no
// service key needed. Not @smoke (it needs the setup project's storageState).
// Fixture state relied on (scripts/seed-fixtures.ts, never written by tests): …0001 at E2E Center is active, has a
// live opening balance (10), holds no staff/admin role anywhere, so the CA sees Record subscription, Edit name,
// Pause membership and Reset PIN (no "Add opening balance").
// Button text = each button's textContent, whitespace-collapsed and trimmed (Reset PIN carries a visually hidden
// " for <name>", 03 members-reset.spec.ts).
import { expect, test, type Page } from '@playwright/test';
import { storageFor } from './helpers';

/** Member-detail action row for …0001 at E2E Center as CA …0003 (MemberActions at 07 plan HEAD 9c247b3). */
const ACTION_ROW_06 = ['Record subscription', 'Edit name', 'Pause membership', 'Reset PIN for E2E Member'] as const;
/** History headers (= HEADERS_05 of console-token.spec.ts part 2). */
const HEADERS_05 = ['Date', 'Entry', 'Token', 'Change', 'Reference', 'By', 'Action'] as const;

const main = (page: Page) => page.getByRole('main');
const historyTable = (page: Page) =>
  main(page).getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Change' }) });

const norm = (t: string) => t.replace(/\s+/g, ' ').trim();

async function historyHeaders(page: Page): Promise<string[]> {
  return (await historyTable(page).getByRole('columnheader').allTextContents()).map(norm);
}

/** Buttons of the action row = the element that directly holds "Record subscription". */
async function actionRowButtons(page: Page): Promise<string[]> {
  const record = main(page).getByRole('button', { name: 'Record subscription', exact: true });
  await expect(record, 'one "Record subscription" button').toHaveCount(1);
  const row = record.locator('xpath=..');
  return (await row.getByRole('button').allTextContents()).map(norm);
}

test.describe('07 characterization', () => {
  test.use({ storageState: storageFor('ca') });

  test('char-07: member detail buttons and history headers', async ({ page }) => {
    const roster = await page.goto('/console/members');
    expect(roster?.status(), '/console/members status').toBe(200);
    await main(page).getByRole('row').filter({ hasText: 'E2E Member' }).getByRole('link', { name: /E2E Member/ }).click();
    await expect(page).toHaveURL(/\/console\/members\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('E2E Member');
    await expect(historyTable(page), 'one history table').toHaveCount(1);

    const buttons = await actionRowButtons(page);
    expect(buttons.filter((b) => b !== 'Adjust credits'), 'action-row buttons minus "Adjust credits" = the recorded baseline')
      .toEqual([...ACTION_ROW_06]);
    expect(buttons.filter((b) => b === 'Adjust credits').length, 'at most one "Adjust credits" button').toBeLessThanOrEqual(1);

    expect(await historyHeaders(page), 'history headers = HEADERS_05 exactly (07-A adds no column)').toEqual([...HEADERS_05]);
  });
});
