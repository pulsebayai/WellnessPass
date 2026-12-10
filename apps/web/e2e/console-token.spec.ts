// 05 console token column (AC-23, UX-AC-21; 04 R-4). Built up across steps:
//   part 1 (A2, this part; characterization, spec Test strategy §2, tester A-1): record the exact 04 member-detail
//     history header list, so A18 can assert "the same plus Token" and nothing else. The assertion removes any
//     "Token" header first, so this case is green on 04 code and stays green after A18.
//   part 2 (A18): Token sits right after "Entry"; debit and refund rows show formatToken(token_no), other rows nothing.
// Part 1 is read-only: fixture CA …0003 via auth.setup's storageState opens …0001's E2E Center membership from the
// roster (the same path as member-detail.spec.ts UX-AC-8); nothing is clicked that writes; no pin-login call;
// no service key needed. Not @smoke (it needs the setup project's storageState).
// Header text = each columnheader's textContent, trimmed; the last header holds only visually hidden "Action".
// Note for A18 (tester, A2): the 04 entry-type column is headed "Entry", not "Type" (plan A18 now says "after Entry").
// Part 2 writes data (pool member check-in, pool staff cancel + refund) at a throwaway center: see its own header.
import { formatToken } from '@wp/domain';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { PHONES, storageFor } from './helpers';
import { deactivateThrowawayCenters, fixtureUserId, hasServiceKey, ledgerOf } from './test-utils/admin-db';
import { checkIn, checkinCenter, fixtureWallets, freshCheckInMember, type CheckInCenter } from './test-utils/checkin';
import { cancelWithRefund, freshPoolStaff } from './test-utils/queue-action';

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
// Part 2 (A18; AC-23, UX-AC-21, spec UX §6). Expected first result: RED in CI `web e2e` until the builder adds the
// column (no "Token" columnheader; no token cell).
// 04 D-4 / H-2 / H-3 pattern, as member-detail-debit.spec.ts: fixture PA …0004 via storageState (0 pin-login calls),
// wp_active_center = a throwaway center e2e-tmp-<runId>-<n> with a test-owned menu, deactivated in afterAll. Each case
// uses its own fresh member-pool account (+91 90000 6xxxx–9xxxx, never deleted, D-38) attached by …0004 with its own
// grant of 2, checked in through the real `member-checkin`. The refund row is made by a pool staff account at that
// center through the real `queue-action` (`cancel` with `refund:true`; Playwright helper test-utils/queue-action.ts,
// tester A-6), never by a direct insert. Fixture wallets are never written (closing check 10/5/3).
// UI contract (UX §6): header "Token" right after "Entry"; cell = formatToken(visit_token_no) ("012") on `debit`
// and `refund` rows of a visit, empty on every other row; screen readers read the cell as "token 0 1 2".
// Needs the service key (local + dev); skips on staging. Not @smoke: writes data.
// ============================================================================================================

const NEEDS_KEY = 'needs a service key for throwaway centers, pool accounts, grants and sessions (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
/** HEADERS_04 with "Token" right after "Entry" (UX §6; orchestrator wording fix: "Entry", not "Type"). */
const HEADERS_05 = ['Date', 'Entry', 'Token', 'Change', 'Reference', 'By', 'Action'] as const;

const historyRows = (page: Page) => historyTable(page).getByRole('row').filter({ has: page.getByRole('cell') });
/** The data row whose Entry cell is exactly `label` (e.g. "Shake", "Refund"). */
const rowWithEntry = (page: Page, label: string) =>
  historyRows(page).filter({ has: page.getByRole('cell', { name: label, exact: true }) });

/** Replaces wp_active_center (path /console, as the app writes it); the PA is eligible for every active center. */
async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

async function openDetail(page: Page, membershipId: string, name: string) {
  const path = `/console/members/${membershipId}`;
  const res = await page.goto(path);
  expect(res?.status(), `${path} status`).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
  await expect(historyTable(page), 'one history table').toHaveCount(1);
}

/** The Token cell of a data row, found by the "Token" header's index (fails if there is no such header). */
async function tokenCell(page: Page, row: Locator): Promise<Locator> {
  const headers = await historyHeaders(page);
  const idx = headers.indexOf('Token');
  expect(idx, 'a "Token" column header').toBeGreaterThanOrEqual(0);
  return row.locator(':scope > td, :scope > th').nth(idx);
}

/** Visible text of an element: text nodes inside visually hidden (≤ 1×1 px, sr-only) parts are skipped. */
async function visibleText(cell: Locator): Promise<string> {
  return cell.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const r = n.parentElement?.getBoundingClientRect();
      if (r && r.width <= 1 && r.height <= 1) continue;
      parts.push(n.textContent ?? '');
    }
    return parts.join('').replace(/\s+/g, ' ').trim();
  });
}

/** "012" → "token 0 1 2" (UX §6 screen-reader text). */
const spokenToken = (shown: string) => `token ${shown.split('').join(' ')}`;

async function expectTokenCell(page: Page, row: Locator, tokenNo: number, what: string) {
  const shown = formatToken(tokenNo);
  const cell = await tokenCell(page, row);
  expect(await visibleText(cell), `${what}: Token cell shows ${shown}`).toBe(shown);
  await expect(cell, `${what}: Token cell is read as "${spokenToken(shown)}"`).toHaveAccessibleName(spokenToken(shown));
}

async function expectEmptyTokenCell(page: Page, row: Locator, what: string) {
  const cell = await tokenCell(page, row);
  expect(((await cell.textContent()) ?? '').trim(), `${what}: Token cell is empty`).toBe('');
}

let centerPromise: Promise<CheckInCenter> | null = null;
/** One throwaway center per worker for part 2 (tokens 1, 2, 3 … there; each case has its own member). */
const part2Center = () => (centerPromise ??= checkinCenter());

test.describe('Console token column, part 2 (A18): platform admin …0004 at a throwaway center (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('after a pool member\'s check-in, the history headers = HEADERS_04 with "Token" right after "Entry"', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await part2Center();
    const m = await freshCheckInMember({ center, actorId: await fixtureUserId(PHONES.platformAdmin), credits: 2 });
    await checkIn(m);
    await setActiveCenterCookie(context, center.id);

    await openDetail(page, m.membershipId, m.user.name);
    expect(await historyHeaders(page), 'headers = 04 list + "Token" after "Entry"').toEqual([...HEADERS_05]);
    await expect(historyTable(page).getByRole('columnheader', { name: 'Token', exact: true }), 'one "Token" header').toHaveCount(1);
  });

  test('the debit row shows formatToken(tokenNo); the grant row shows an empty Token cell', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await part2Center();
    const m = await freshCheckInMember({ center, actorId: await fixtureUserId(PHONES.platformAdmin), credits: 2 });
    const accepted = await checkIn(m);
    expect(accepted.balance, 'member-checkin balance = 2 − 1').toBe(1);
    await setActiveCenterCookie(context, center.id);

    await openDetail(page, m.membershipId, m.user.name);
    const shake = rowWithEntry(page, 'Shake');
    await expect(shake, 'one Shake (debit) row').toHaveCount(1);
    await expectTokenCell(page, shake, accepted.tokenNo, 'debit row');

    const grants = historyRows(page).filter({ hasNot: page.getByRole('cell', { name: 'Shake', exact: true }) });
    await expect(grants, 'one non-debit row (the grant of 2)').toHaveCount(1);
    await expectEmptyTokenCell(page, grants.first(), 'grant row');
  });

  test('after a staff cancel with refund (queue-action), the refund row shows the same token', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await part2Center();
    const m = await freshCheckInMember({ center, actorId: await fixtureUserId(PHONES.platformAdmin), credits: 2 });
    const accepted = await checkIn(m);
    const staff = await freshPoolStaff(center);
    const answer = await cancelWithRefund({ staff, visitId: accepted.visitId });
    expect(answer.tokenNo, 'queue-action answers for the same visit token').toBe(accepted.tokenNo);
    expect(answer.refundEntryId, 'queue-action wrote a refund entry').toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
    const types = (await ledgerOf(m.membershipId)).map((e) => `${e.entry_type}:${e.quantity}`).sort();
    expect(types, 'ledger = grant +2, debit −1, refund +1').toEqual(['debit:-1', 'grant:2', 'refund:1'].sort());
    await setActiveCenterCookie(context, center.id);

    await openDetail(page, m.membershipId, m.user.name);
    const refund = rowWithEntry(page, 'Refund');
    await expect(refund, 'one Refund row').toHaveCount(1);
    await expectTokenCell(page, refund, accepted.tokenNo, 'refund row');
    await expectTokenCell(page, rowWithEntry(page, 'Shake'), accepted.tokenNo, 'debit row of the same visit');
    const grant = historyRows(page).filter({ hasNot: page.getByRole('cell', { name: /^(Shake|Refund)$/ }) });
    await expect(grant, 'one grant row').toHaveCount(1);
    await expectEmptyTokenCell(page, grant.first(), 'grant row');
  });

  test('fixture wallets 10/5/3 unchanged', async () => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    expect(await fixtureWallets()).toEqual({ memberA: 10, memberB: 5, staffA: 3 });
  });
});
