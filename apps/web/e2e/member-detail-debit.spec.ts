// 04 step A14 (AC-15 console side, D-03; plan Proof of done "member-detail-debit"; batch W1b). After a member's
// accepted check-in, the console member detail shows the debit as a "Shake" row with a true-minus −1 and a balance one
// lower. 05 A18 (owner-approved contract change #14, AC-23; 04 R-4 closed): the debit row now shows the visit's token
// in the "Token" column (the 04 version asserted that no token was shown).
// Console: fixture PA …0004 via auth.setup's storageState (0 pin-login calls), wp_active_center = a throwaway center
// e2e-tmp-<runId>-<n> with a test-owned placeholder menu (H-3), deactivated in afterAll. Tester choice (orchestrator,
// 6 Dec; replaces the plan's "CA …0003 at E2E Center"): no pool membership is added to the fixture E2E Center, so
// hosted dev's E2E Center roster does not grow by one never-deleted member per run (D-38).
// Member: one fresh member-pool account (+91 90000 6xxxx–9xxxx) attached there by …0004 with its own grant of 2
// (H-1, H-2), checked in through the real `member-checkin` with its own minted session. Fixture accounts are never
// checked in; the file ends with "fixture wallets 10/5/3 unchanged". Needs the service key (local + dev); skips on
// staging. Not @smoke: writes data.
// Expected first result (plan A14): GREEN on A9 code — it cannot pass without `member-checkin` and the 04 schema.
import { formatToken } from '@wp/domain';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { PHONES, storageFor } from './helpers';
import { deactivateThrowawayCenters, fixtureUserId, hasServiceKey, ledgerOf } from './test-utils/admin-db';
import { checkIn, checkinCenter, fixtureWallets, freshCheckInMember } from './test-utils/checkin';

const NEEDS_KEY = 'needs a service key for throwaway centers, pool members, grants and the check-in session (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const MINUS = '−';

const main = (page: Page) => page.getByRole('main');
const historyTable = (page: Page) =>
  main(page).getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Change' }) });
const historyRows = (page: Page) => historyTable(page).getByRole('row').filter({ has: page.getByRole('cell') });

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
}

async function expectBalance(page: Page, center: string, n: number) {
  await expect(main(page).getByText(`Balance at ${center}`, { exact: true })).toBeVisible();
  await expect(main(page).getByText(new RegExp(`^\\s*${n} credits?\\s*$`)), `balance ${n}`).toBeVisible();
}

test.describe('Member detail after a check-in: platform admin …0004 at a throwaway center (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test(`after the pool member's check-in the console shows "Shake" −1, balance 1 lower, and its token`, async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await checkinCenter();
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const m = await freshCheckInMember({ center, actorId, credits: 2 });
    await setActiveCenterCookie(context, center.id);

    await openDetail(page, m.membershipId, m.user.name);
    await expectBalance(page, center.name, 2);
    await expect(historyRows(page).filter({ hasText: 'Shake' }), 'no Shake row before the check-in').toHaveCount(0);

    const accepted = await checkIn(m);
    expect(accepted.balance, 'member-checkin balance = 2 − 1').toBe(1);
    const debits = (await ledgerOf(m.membershipId)).filter((e) => e.entry_type === 'debit');
    expect(debits.map((e) => e.quantity), 'exactly one −1 debit in the ledger').toEqual([-1]);

    await openDetail(page, m.membershipId, m.user.name);
    await expectBalance(page, center.name, 1);
    const shake = historyRows(page).filter({ hasText: 'Shake' });
    await expect(shake, 'one Shake row').toHaveCount(1);
    await expect(shake, 'true minus −1').toContainText(`${MINUS}1`);
    await expect(shake.getByText('1 credit removed'), 'screen-reader change text').toHaveCount(1);
    await expect(historyRows(page).first(), 'newest first: the debit is the top row').toContainText('Shake');

    // 05 (#14, AC-23): the console shows the visit's token on the debit row, in one "Token" column.
    await expect(shake, 'debit row carries the visit token').toContainText(formatToken(accepted.tokenNo));
    await expect(main(page).getByRole('columnheader', { name: 'Token', exact: true }), 'one "Token" column').toHaveCount(1);
    await expect(shake.getByRole('cell', { name: `token ${formatToken(accepted.tokenNo).split('').join(' ')}`, exact: true }), 'token cell read as "token 0 1 2"').toHaveCount(1);
  });

  test('fixture wallets 10/5/3 unchanged', async () => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    expect(await fixtureWallets()).toEqual({ memberA: 10, memberB: 5, staffA: 3 });
  });
});
