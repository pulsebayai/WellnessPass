// 03 batch W2 — member detail (A12, read: UX-AC-8 + history states) and member dialogs (A13, write: UX-AC-9, 10, 12,
// 13, 15, 16; spec UX §3, §5–§8, §11, §12; AC-6, 7, 10–13; D-27, D-30, D-38, D-41).
// Read cases: fixture CA …0003 ("E2E Admin" at E2E Center) via auth.setup's storageState reads …0001's E2E Center
// membership (read-only fixture wallet: opening balance 10, actor …0003). Nothing is clicked that writes.
// Pool cases (history states and every write): fixture PA …0004 via storageState with wp_active_center set to a
// throwaway center e2e-tmp-<runId>-<n>; every membership belongs to a member-pool account (+91 90000 6xxxx–9xxxx,
// "E2E Tmp Member …"), never deleted (D-38); fixture wallets are never written (AC-29). Set-up entries go through the
// real SQL functions (admin-db recordPoolGrant / recordPoolOpeningBalance / voidPoolEntry, actor …0004).
// Cases that need the service key skip without it (staging); the "not visible" guessed-id case runs everywhere.
// Not @smoke: writes data. No pin-login call.
// Red at the test commit: /console/members/<id> does not exist (404), so every case fails on its first detail
// expectation ("…/console/members/<id> status" 404, or the not-visible h1 missing).
import { expect, test, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { PHONES, storageFor } from './helpers';
import { isOurRequest } from './test-utils/requests';
import {
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureCenterId,
  fixtureUserId,
  hasServiceKey,
  ledgerOf,
  membershipState,
  membershipsOf,
  recordPoolGrant,
  recordPoolOpeningBalance,
  runId,
  voidPoolEntry,
  type ThrowawayCenter,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for pool members, throwaway centers and DB checks (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const CENTER = 'E2E Center';
const FULL_PHONE = /90000\s?\d{5}/;
const NOT_VISIBLE = "This member isn't on your member list.";
const HISTORY_EMPTY = 'No credits recorded yet. Record their subscription or add an opening balance from the paper register.';
const ZERO_HELPER = 'No credits left. Record their next subscription when they buy one.';
const FOOTER = 'Balance = sum of all entries.';
const GRANT_QTY = 'Enter a whole number from 1 to 100.';
const OB_QTY = 'Enter a whole number from 1 to 200.';
const REASON_REQUIRED = 'Enter a reason (at least 3 characters).';
const VOIDED_TAG = /Voided \d{1,2} [A-Z][a-z]{2,3}/;
const MINUS = '−';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "+919000000001" → "+91 90000 00001" (spec UX §3, as 02 person detail). */
const spacedPhone = (e164: string) => `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`;
const credits = (n: number) => `${n} credits`;
/**
 * Owner change #14: an order ID matched whole, so `…-1` never matches inside `…-10`. Every test order ID ends in a digit
 * and table cells concatenate without a separator ("…-1Platform admin"), so the end boundary is "no further digit".
 */
const exactOrder = (id: string, prefix = '') => new RegExp(`${esc(prefix)}${esc(id)}(?!\\d)`);

let seq = 0;
/** Run-scoped order ID (spec Test strategy → Fixtures): `E2E-ORDER-<runId>-<n>`; passes the A-13 pattern check. */
function orderId(): string {
  seq += 1;
  return `E2E-ORDER-${runId()}-${Math.floor(Math.random() * 9000) + 1000}${seq}`;
}

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.getByRole('dialog');
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const historyTable = (page: Page) =>
  main(page).getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Change' }) });
/** History data rows (header row holds columnheaders, not cells), newest first. */
const historyRows = (page: Page) => historyTable(page).getByRole('row').filter({ has: page.getByRole('cell') });
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const rosterRow = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });

/** Replaces wp_active_center (path /console, as the app writes it); the PA is eligible for every active center. */
async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

/** Member detail of a membership the viewer may see: 200, h1 starts with the display name, back link "Members". */
async function openDetail(page: Page, membershipId: string, name: string, query = '') {
  const path = `/console/members/${membershipId}${query}`;
  const res = await page.goto(path);
  expect(res?.status(), `${path} status`).toBe(200);
  await expect(h1(page), 'h1 = per-membership display name').toContainText(new RegExp(`^\\s*${esc(name)}`));
  await expect(main(page).getByRole('link', { name: 'Members', exact: true }), 'back link "Members"').toBeVisible();
  return res!;
}

/** Balance card: "Balance at <center>" and "<n> credits" (spec UX §3). */
async function expectBalance(page: Page, center: string, n: number) {
  await expect(main(page).getByText(`Balance at ${center}`, { exact: true })).toBeVisible();
  await expect(main(page).getByText(new RegExp(`^\\s*${n} credits\\s*$`)), `balance ${credits(n)}`).toBeVisible();
}

/**
 * Signed visible quantity of every listed history row (Change column), e.g. [+30, −30, +12]. Visually hidden text
 * ("30 credits added", 1×1 px) is skipped so it cannot merge with the visible "+30".
 */
async function listedChanges(page: Page): Promise<number[]> {
  return historyTable(page).evaluate((table) => {
    const t = table as HTMLTableElement;
    const heads = [...t.querySelectorAll('th')];
    const idx = heads.findIndex((th) => (th.textContent ?? '').trim().startsWith('Change'));
    if (idx < 0) throw new Error('no Change column');
    const out: number[] = [];
    for (const tr of [...t.querySelectorAll('tr')]) {
      if (!tr.querySelector('td')) continue;
      const cell = tr.children[idx];
      if (!cell) throw new Error('row without a Change cell');
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const parts: string[] = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const r = n.parentElement?.getBoundingClientRect();
        if (r && r.width <= 1 && r.height <= 1) continue;
        parts.push(n.textContent ?? '');
      }
      const m = parts.join(' ').match(/([+−-])\s*(\d+)/);
      if (!m) throw new Error(`no signed quantity in "${parts.join(' ')}"`);
      out.push((m[1] === '+' ? 1 : -1) * Number(m[2]));
    }
    return out;
  });
}

/** Opens a member action from the page and returns its dialog (heading checked). */
async function openAction(page: Page, trigger: string, title: string): Promise<Locator> {
  await button(main(page), trigger).click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: title, exact: true })).toBeVisible();
  return d;
}

/** Records every non-GET/HEAD request (server actions are POSTs) until stop(). */
function watchMutations(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

const toast = (page: Page, text: string) => page.getByText(text, { exact: true });

type PoolMembership = { membershipId: string; name: string; userId: string };

/** A fresh pool account attached as a member at `center` by the fixture PA (display name = account name). */
async function poolMemberAt(center: ThrowawayCenter, displayName?: string): Promise<PoolMembership> {
  const user = await createPoolMember();
  const name = displayName ?? user.name;
  const membershipId = await attachPoolMember({ user, center, actorId: await fixtureUserId(PHONES.platformAdmin), displayName: name });
  return { membershipId, name, userId: user.id };
}

// ======================= A12 read: fixture center admin …0003 at E2E Center =======================

test.describe('Member detail (read): center admin …0003 at E2E Center (storageState, read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-8 …0001 detail: full phone, consent line, Active, 10 credits = row sum, Opening balance +10', async ({ page }) => {
    // From the roster name link (works without the key); with the key the id is checked against the seed.
    const roster = await page.goto('/console/members');
    expect(roster?.status(), '/console/members status').toBe(200);
    await rosterRow(page, 'E2E Member').getByRole('link', { name: /E2E Member/ }).click();
    await expect(page).toHaveURL(/\/console\/members\/[0-9a-f-]{36}$/);
    const membershipId = new URL(page.url()).pathname.split('/').pop()!;
    if (hasServiceKey()) {
      const centerId = await fixtureCenterId('e2e-center');
      const seeded = (await membershipsOf(await fixtureUserId(PHONES.member))).find((m) => m.center_id === centerId);
      expect(membershipId, '…0001 E2E Center membership (seed)').toBe(seeded?.id);
    }

    await openDetail(page, membershipId, 'E2E Member');
    const m = main(page);
    const phone = m.getByRole('link', { name: spacedPhone(`+91${PHONES.member}`), exact: true });
    await expect(phone, 'full phone (detail is a full-phone surface, D-27)').toBeVisible();
    await expect(phone).toHaveAttribute('href', new RegExp(`^tel:(\\+91)?${PHONES.member}$`));
    for (const fact of ['Phone', 'Member at', 'Member since', 'Privacy notice', 'Status']) await expect(m).toContainText(fact);
    await expect(m, 'consent line (O-7): actor …0003 reads their own name').toContainText(/Confirmed \d{1,2} [A-Z][a-z]{2,3} \d{4} by E2E Admin/);
    await expect(m).toContainText(/●\s*Active/);
    await expect(m).not.toContainText(/‖\s*Paused/);
    await expectBalance(page, CENTER, 10);
    await expect(m.getByText(`Credits never expire. They can be used only at ${CENTER}.`, { exact: true })).toBeVisible();

    await expect(m.getByRole('heading', { level: 2, name: `History at ${CENTER}` })).toBeVisible();
    const ob = historyRows(page).filter({ hasText: 'Opening balance' });
    await expect(ob, 'one opening balance row').toHaveCount(1);
    await expect(ob).toContainText('+10');
    const changes = await listedChanges(page);
    expect(changes, 'listed entries (fixture wallet: the opening balance only)').toEqual([10]);
    expect(changes.reduce((a, b) => a + b, 0), 'balance = sum of the listed entries').toBe(10);
    await expect(m.getByText(FOOTER, { exact: true })).toBeVisible();
    // the other center's wallet never shows here (5 at E2E Center B)
    await expect(m).not.toContainText('E2E Center B');
    await expect(m).not.toContainText('E2E-FIX-B-0001');
  });

  test('UX-AC-8 B membership id → not on your list, no phone', async ({ page }) => {
    const ids: { id: string; variant: string }[] = [{ id: randomUUID(), variant: 'guessed id' }];
    if (hasServiceKey()) {
      const b = await fixtureCenterId('e2e-center-b');
      const bMembership = (await membershipsOf(await fixtureUserId(PHONES.member))).find((x) => x.center_id === b);
      expect(bMembership, '…0001 is a member at E2E Center B (seed)').toBeDefined();
      ids.unshift({ id: bMembership!.id, variant: '…0001 at E2E Center B' });
    }
    for (const { id, variant } of ids) {
      const path = `/console/members/${id}`;
      const res = await page.goto(path);
      expect(res, `${variant}: response`).not.toBeNull();
      await expect(page.getByRole('heading', { level: 1, name: NOT_VISIBLE, exact: true }), `${variant}: "${NOT_VISIBLE}"`).toBeVisible();
      await expect(main(page).getByRole('link', { name: 'Members', exact: true }), `${variant}: back link`).toBeVisible();
      await expect(main(page)).not.toContainText('Balance at');
      await expect(main(page)).not.toContainText('E2E-FIX-B-0001');
      const html = (await res!.text()) + (await page.content());
      expect(html.match(FULL_PHONE), `${variant}: HTML holds no full phone`).toBeNull();
      const rsc = await page.request.get(path, { headers: { RSC: '1' } });
      expect((await rsc.text()).match(FULL_PHONE), `${variant}: RSC payload holds no full phone`).toBeNull();
    }
  });
});

// ======================= pool members: fixture platform admin …0004 at a throwaway center =======================

test.describe('Member detail and dialogs: platform admin …0004 at a throwaway center (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  let center: ThrowawayCenter;
  let paId: string;

  test.beforeEach(async ({ context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    center = await createThrowawayCenter();
    paId = await fixtureUserId(PHONES.platformAdmin);
    await setActiveCenterCookie(context, center.id);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  // ---------- A12: history states ----------

  test('empty history card (pool member)', async ({ page }) => {
    const m = await poolMemberAt(center);
    await openDetail(page, m.membershipId, m.name);
    await expect(main(page).getByText(HISTORY_EMPTY, { exact: true })).toBeVisible();
    await expectBalance(page, center.name, 0);
    await expect(main(page).getByText(ZERO_HELPER, { exact: true })).toBeVisible();
    await expect(historyRows(page)).toHaveCount(0);
    await expect(button(main(page), 'Show older entries')).toHaveCount(0);
  });

  test('Show older entries (pool member with 51 entries)', async ({ page }) => {
    test.setTimeout(180_000);
    const m = await poolMemberAt(center);
    const batch = Math.floor(Math.random() * 9000) + 1000;
    for (let k = 1; k <= 51; k++) {
      await recordPoolGrant({ membershipId: m.membershipId, credits: 2, orderId: `E2E-HIST-${runId()}-${batch}-${k}`, actorId: paId });
    }
    const written = await ledgerOf(m.membershipId);
    expect(written.length).toBe(51);
    const newest = written[50]!.order_ref!;
    const oldest = written[0]!.order_ref!;

    await openDetail(page, m.membershipId, m.name);
    await expectBalance(page, center.name, 102);
    await expect(historyRows(page), 'first page: newest 50').toHaveCount(50);
    await expect(historyRows(page).first()).toContainText(exactOrder(newest));
    await expect(historyTable(page)).not.toContainText(exactOrder(oldest));
    const more = button(main(page), 'Show older entries');
    await expect(more).toBeVisible();
    await expect(main(page)).not.toContainText('Showing the newest 950 entries.');

    await more.click();
    await expect(page).toHaveURL((u) => new URL(u).searchParams.get('page') === '2');
    await expect(historyRows(page), 'page 2: all 51 (cumulative)').toHaveCount(51);
    await expect(historyRows(page).last()).toContainText(exactOrder(oldest));
    await expect(historyRows(page).first()).toContainText(exactOrder(newest));
    await expect(more, 'end: no button').toHaveCount(0);
    const changes = await listedChanges(page);
    expect(changes.reduce((a, b) => a + b, 0), 'balance = sum of all listed entries').toBe(102);

    // a direct load of ?page=2 shows the same window
    await openDetail(page, m.membershipId, m.name, '?page=2');
    await expect(historyRows(page)).toHaveCount(51);
    await expect(button(main(page), 'Show older entries')).toHaveCount(0);
  });

  // ---------- A13: dialogs ----------

  test('UX-AC-9 credits 0/101/2.5 → error, nothing sent; 30 → toast, balance +30, first row', async ({ page }) => {
    const m = await poolMemberAt(center);
    await recordPoolGrant({ membershipId: m.membershipId, credits: 5, orderId: orderId(), actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    await expectBalance(page, center.name, 5);

    const d = await openAction(page, 'Record subscription', `Record subscription for ${m.name}`);
    const order = orderId();
    const creditsField = d.getByLabel('Credits', { exact: true });
    // 09 AC-16 / ux.md §1 C12 (additive): the credits help reads the combo line and stays the field's
    // aria-describedby target.
    const COMBO_HELP = '1 credit = 1 Tea + Shake Combo. Up to 100 per subscription.';
    const helpId = ((await creditsField.getAttribute('aria-describedby')) ?? '').split(/\s+/).find((x) => x.endsWith('-credits-help'));
    expect(helpId, 'credits field is described by its help line').toBeTruthy();
    await expect(d.locator(`[id="${helpId}"]`)).toHaveText(COMBO_HELP);
    await expect(creditsField).toHaveAccessibleDescription(COMBO_HELP);
    await expect(d.getByText('1 credit = 1 shake.', { exact: false })).toHaveCount(0);
    await d.getByLabel('Order ID', { exact: true }).fill(order);
    const watch = watchMutations(page);
    try {
      for (const v of ['0', '101', '2.5']) {
        await creditsField.fill(v);
        await button(d, 'Record subscription').click();
        await expect(d.getByText(GRANT_QTY).first(), `credits ${v}`).toBeVisible();
        await expect(creditsField).toHaveAccessibleDescription(new RegExp(esc(GRANT_QTY)));
      }
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent for 0, 101, 2.5').toEqual([]);
    } finally {
      watch.stop();
    }
    expect((await ledgerOf(m.membershipId)).length, 'no entry written').toBe(1);

    await creditsField.fill('30');
    await button(d, 'Record subscription').click();
    await expect(toast(page, `30 credits added for ${m.name} (order ${order}).`)).toBeVisible();
    await expect(d).toHaveCount(0);
    await expectBalance(page, center.name, 35);
    const first = historyRows(page).first();
    await expect(first).toContainText('Subscription');
    await expect(first).toContainText('+30');
    await expect(first).toContainText(exactOrder(order, 'Order '));
    await expect(first).not.toContainText('Subscription voided');

    const entries = await ledgerOf(m.membershipId);
    expect(entries.map((e) => [e.entry_type, e.quantity, e.order_ref]).slice(-1)).toEqual([['grant', 30, order]]);
    expect(entries.length).toBe(2);
  });

  test('UX-AC-10 order ID case/space → order_id_taken; after void accepted', async ({ page }) => {
    const m = await poolMemberAt(center);
    const order = orderId();
    const original = await recordPoolGrant({ membershipId: m.membershipId, credits: 5, orderId: order, actorId: paId });
    const retyped = `${order.toLowerCase()} `;
    const trimmed = order.toLowerCase();
    expect(trimmed, 'retyped ID differs in letter case').not.toBe(order);

    await openDetail(page, m.membershipId, m.name);
    let d = await openAction(page, 'Record subscription', `Record subscription for ${m.name}`);
    await d.getByLabel('Credits', { exact: true }).fill('7');
    const orderField = d.getByLabel('Order ID', { exact: true });
    await orderField.fill(retyped);
    await button(d, 'Record subscription').click();
    const taken = `Order ID ${trimmed} is already recorded at ${center.name}. Check the receipt. If the earlier entry was wrong, void it first.`;
    await expect(d.getByText(taken).first()).toBeVisible();
    await expect(orderField, 'error linked to Order ID').toHaveAccessibleDescription(new RegExp(esc(taken)));
    await expect(orderField, 'value kept').toHaveValue(retyped);
    await button(d, 'Cancel').click();
    await expect(d).toHaveCount(0);
    await expectBalance(page, center.name, 5);
    expect((await ledgerOf(m.membershipId)).length, 'balance unchanged: no entry written').toBe(1);

    // void the original (compensating entry), then the same retyped ID is accepted in a fresh dialog
    await voidPoolEntry({ entryId: original, reason: 'E2E wrong order', actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    await expectBalance(page, center.name, 0);
    d = await openAction(page, 'Record subscription', `Record subscription for ${m.name}`);
    await d.getByLabel('Credits', { exact: true }).fill('7');
    await d.getByLabel('Order ID', { exact: true }).fill(retyped);
    await button(d, 'Record subscription').click();
    await expect(toast(page, `7 credits added for ${m.name} (order ${trimmed}).`)).toBeVisible();
    await expect(d).toHaveCount(0);
    await expectBalance(page, center.name, 7);
    const grants = (await ledgerOf(m.membershipId)).filter((e) => e.entry_type === 'grant');
    expect(grants.map((e) => [e.quantity, e.order_ref])).toEqual([
      [5, order],
      [7, trimmed],
    ]);
  });

  test('UX-AC-12 201 → error; after OB button gone; stale tab → opening_balance_exists', async ({ page, context }) => {
    const m = await poolMemberAt(center);
    await openDetail(page, m.membershipId, m.name);
    // a second tab, loaded before the opening balance exists (stale page)
    const stale = await context.newPage();
    await openDetail(stale, m.membershipId, m.name);
    await expect(button(main(stale), 'Add opening balance')).toBeVisible();

    const title = `Add opening balance for ${m.name}`;
    const d = await openAction(page, 'Add opening balance', title);
    const creditsField = d.getByLabel('Credits', { exact: true });
    await d.getByLabel('Reason', { exact: true }).fill('E2E paper register page 12');
    const watch = watchMutations(page);
    try {
      await creditsField.fill('201');
      await button(d, 'Add opening balance').click();
      await expect(d.getByText(OB_QTY).first()).toBeVisible();
      await expect(creditsField).toHaveAccessibleDescription(new RegExp(esc(OB_QTY)));
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent for 201').toEqual([]);
    } finally {
      watch.stop();
    }

    await creditsField.fill('12');
    await button(d, 'Add opening balance').click();
    await expect(toast(page, `Opening balance of 12 credits added for ${m.name}.`)).toBeVisible();
    await expect(d).toHaveCount(0);
    await expect(button(main(page), 'Add opening balance'), 'button gone after a live opening balance').toHaveCount(0);
    await expectBalance(page, center.name, 12);
    await expect(historyRows(page).first()).toContainText('Opening balance');
    await expect(historyRows(page).first()).toContainText('+12');

    // stale tab: the button is still there; the forced second attempt gets opening_balance_exists
    const d2 = await openAction(stale, 'Add opening balance', title);
    await d2.getByLabel('Credits', { exact: true }).fill('5');
    await d2.getByLabel('Reason', { exact: true }).fill('E2E paper register page 13');
    await button(d2, 'Add opening balance').click();
    await expect(d2).toContainText(`${m.name} already has an opening balance at ${center.name}. Void it first to enter a different amount.`);
    await stale.close();

    const obs = (await ledgerOf(m.membershipId)).filter((e) => e.entry_type === 'opening_balance');
    expect(obs.map((e) => e.quantity), 'exactly one live opening balance (12)').toEqual([12]);
  });

  test('UX-AC-13 void dialog summary, no below-zero line, Voided row, void row has no Void', async ({ page }) => {
    const m = await poolMemberAt(center);
    await recordPoolOpeningBalance({ membershipId: m.membershipId, credits: 12, reason: 'E2E paper register page 12', actorId: paId });
    const order = orderId();
    await recordPoolGrant({ membershipId: m.membershipId, credits: 30, orderId: order, actorId: paId });

    await openDetail(page, m.membershipId, m.name);
    await expectBalance(page, center.name, 42);
    const grantRow = historyRows(page).filter({ hasText: exactOrder(order) }).filter({ hasNotText: 'Subscription voided' });
    const obRow = historyRows(page).filter({ hasText: 'Opening balance' });
    await expect(grantRow).toHaveCount(1);
    await expect(obRow.getByRole('button', { name: /Void/ }), 'live opening balance offers Void').toHaveCount(1);

    await grantRow.getByRole('button', { name: exactOrder(order, 'Void subscription ') }).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: 'Void this subscription?', exact: true })).toBeVisible();
    await expect(d).toContainText(exactOrder(order, 'Subscription · order '));
    await expect(d).toContainText('+30 credits');
    await expect(d).toContainText(`Balance now: 42 → after void: 12 credits`);
    await expect(d).toContainText(
      `Removes all 30 credits from ${m.name}'s balance at ${center.name}. The original entry stays in the history, marked as voided. This can't be undone.`,
    );
    await expect(d.getByLabel('Reason', { exact: true })).toBeVisible();
    await expect(button(d, 'Cancel'), 'Cancel focused (destructive)').toBeFocused();
    await expect(d, 'no below-zero pre-check line (owner cut)').not.toContainText('below 0');

    await d.getByLabel('Reason', { exact: true }).fill('E2E wrong amount');
    await button(d, 'Void entry').click();
    await expect(toast(page, `Entry voided. 30 credits removed for ${m.name}.`)).toBeVisible();
    await expect(d).toHaveCount(0);
    await expectBalance(page, center.name, 12);

    const voidRow = historyRows(page).filter({ hasText: 'Subscription voided' });
    await expect(voidRow).toHaveCount(1);
    await expect(voidRow).toContainText(`${MINUS}30`);
    await expect(historyRows(page).first(), 'void row is the newest').toContainText('Subscription voided');
    await expect(voidRow.getByRole('button'), 'a void row has no action').toHaveCount(0);
    await expect(grantRow).toContainText(VOIDED_TAG);
    await expect(grantRow.getByRole('button'), 'a voided original has no Void button').toHaveCount(0);
    await expect(obRow.getByRole('button', { name: /Void/ }), 'opening balance still live').toHaveCount(1);
    expect((await listedChanges(page)).reduce((a, b) => a + b, 0), 'balance = sum of listed entries').toBe(12);

    const entries = await ledgerOf(m.membershipId);
    const grant = entries.find((e) => e.entry_type === 'grant')!;
    const voids = entries.filter((e) => e.entry_type === 'grant_void');
    expect(voids.map((e) => [e.quantity, e.voids_entry_id])).toEqual([[-30, grant.id]]);
  });

  test('UX-AC-15 pause/resume reason errors, badge text+icon, Record subscription while paused', async ({ page }) => {
    const m = await poolMemberAt(center);
    await openDetail(page, m.membershipId, m.name);
    await expect(main(page)).toContainText(/●\s*Active/);

    // Pause: empty and 2-character reasons send nothing
    let d = await openAction(page, 'Pause membership', `Pause ${m.name}'s membership at ${center.name}?`);
    let watch = watchMutations(page);
    try {
      for (const r of ['', 'ab']) {
        await d.getByLabel('Reason', { exact: true }).fill(r);
        await button(d, 'Pause membership').click();
        await expect(d, `pause reason "${r}"`).toContainText(REASON_REQUIRED);
      }
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent for an empty or 2-character reason').toEqual([]);
    } finally {
      watch.stop();
    }
    expect((await membershipState(m.membershipId)).status).toBe('active');
    await d.getByLabel('Reason', { exact: true }).fill('E2E pause test');
    await button(d, 'Pause membership').click();
    await expect(toast(page, `${m.name}'s membership is paused.`)).toBeVisible();
    await expect(d).toHaveCount(0);
    await expect(main(page)).toContainText(/‖\s*Paused/);
    await expect(main(page)).not.toContainText(/●\s*Active/);
    await expect(main(page).getByText(`Paused: they can't order at ${center.name}. You can still record subscriptions.`, { exact: true })).toBeVisible();
    await expect(button(main(page), 'Pause membership')).toHaveCount(0);
    expect((await membershipState(m.membershipId)).status).toBe('paused');

    // while paused: Record subscription stays, with the paused info line
    d = await openAction(page, 'Record subscription', `Record subscription for ${m.name}`);
    await expect(d).toContainText("Their membership is paused. Credits are added, but they can't order until it is resumed.");
    await button(d, 'Cancel').click();
    await expect(d).toHaveCount(0);

    // Resume: same reason rule
    d = await openAction(page, 'Resume membership', `Resume ${m.name}'s membership at ${center.name}?`);
    watch = watchMutations(page);
    try {
      for (const r of ['', 'ab']) {
        await d.getByLabel('Reason', { exact: true }).fill(r);
        await button(d, 'Resume membership').click();
        await expect(d, `resume reason "${r}"`).toContainText(REASON_REQUIRED);
      }
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent for an empty or 2-character reason').toEqual([]);
    } finally {
      watch.stop();
    }
    await d.getByLabel('Reason', { exact: true }).fill('E2E resume test');
    await button(d, 'Resume membership').click();
    await expect(toast(page, `${m.name}'s membership is active again.`)).toBeVisible();
    await expect(d).toHaveCount(0);
    await expect(main(page)).toContainText(/●\s*Active/);
    await expect(main(page)).not.toContainText(/‖\s*Paused/);
    await expect(button(main(page), 'Pause membership')).toBeVisible();
    expect((await membershipState(m.membershipId)).status).toBe('active');
  });

  test('UX-AC-16 rename at one center, other center unchanged', async ({ page, context }) => {
    const other = await createThrowawayCenter();
    const user = await createPoolMember();
    const nameHere = `${user.name} here`;
    const nameThere = `${user.name} there`;
    const here = await attachPoolMember({ user, center, actorId: paId, displayName: nameHere });
    const there = await attachPoolMember({ user, center: other, actorId: paId, displayName: nameThere });
    const renamed = `E2E Tmp Member Renamed ${runId()} ${Math.floor(Math.random() * 9000) + 1000}`;

    await openDetail(page, here, nameHere);
    const d = await openAction(page, 'Edit name', 'Edit name');
    const field = d.getByLabel(`Name at ${center.name}`, { exact: true });
    await expect(field, 'prefilled with the name at this center').toHaveValue(nameHere);
    await field.fill(renamed);
    await button(d, 'Save').click();
    await expect(toast(page, 'Name updated.')).toBeVisible();
    await expect(d).toHaveCount(0);
    await expect(h1(page)).toContainText(renamed);
    await expect(h1(page)).not.toContainText(nameHere);

    const roster = await page.goto('/console/members');
    expect(roster?.status()).toBe(200);
    await expect(rosterRow(page, renamed), 'roster at this center shows the new name').toHaveCount(1);
    await expect(rosterRow(page, nameHere)).toHaveCount(0);

    // the other center keeps the name its admin entered
    await setActiveCenterCookie(context, other.id);
    await openDetail(page, there, nameThere);
    await expect(h1(page)).not.toContainText(renamed);
    const roster2 = await page.goto('/console/members');
    expect(roster2?.status()).toBe(200);
    await expect(rosterRow(page, nameThere)).toHaveCount(1);
    await expect(main(page)).not.toContainText(renamed);

    expect((await membershipState(here)).display_name).toBe(renamed);
    expect((await membershipState(there)).display_name).toBe(nameThere);
  });
});
