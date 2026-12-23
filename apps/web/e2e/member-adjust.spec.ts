// 07 member detail: credit adjustment (AC-9, UX-AC-1..10). Built up across steps:
//   part 1 (A1, this part; characterization, spec Test strategy §2, plan A1 tester annotation (ii)): record the exact
//     member-detail action-row button list and the history header list at the 07 plan HEAD, so A10 can assert "the
//     same + Adjust credits after Record subscription" and that 07-A adds no history column. The button assertion
//     removes any "Adjust credits" button first, so this case is green on today's code and stays green after A10.
//   part 2 (A10): the Adjust dialog, "Give back 1 credit…" and the server action (appended below by A10; its own
//     header sits above it).
// Part 1 is read-only: fixture CA …0003 via auth.setup's storageState opens …0001's E2E Center membership from the
// roster (the same path as console-token.spec.ts part 1); nothing is clicked that writes; no pin-login call; no
// service key needed. Not @smoke (it needs the setup project's storageState).
// Fixture state relied on (scripts/seed-fixtures.ts, never written by tests): …0001 at E2E Center is active, has a
// live opening balance (10), holds no staff/admin role anywhere, so the CA sees Record subscription, Edit name,
// Pause membership and Reset PIN (no "Add opening balance").
// Button text = each button's textContent, whitespace-collapsed and trimmed (Reset PIN carries a visually hidden
// " for <name>", 03 members-reset.spec.ts).
import { formatToken } from '@wp/domain';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page, type Request, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { STORAGE } from './global-setup';
import { PHONES, signInPaced, storageFor } from './helpers';
import {
  adminDb,
  assignRole,
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureCenterId,
  fixtureUserId,
  hasServiceKey,
  pinLoginBudget,
  recordPoolGrant,
  revokeRole,
  runId,
  setCenterActive,
  type ThrowawayUser,
} from './test-utils/admin-db';
import { checkIn, checkinCenter, fixtureWallets, freshCheckInMember, type CheckInCenter, type CheckInMember } from './test-utils/checkin';
import { freshPoolStaff, postQueueAction } from './test-utils/queue-action';
import { isOurRequest } from './test-utils/requests';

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


// ============================================================================================================
// Part 2 (A10; AC-9, AC-9a console half, UX-AC-1 … UX-AC-10; spec UX §1a–§1g, copy deck "adjust.*", API "Adjust dialog:
// code → copy"; D-30, D-41). Expected first result: RED in CI `web e2e` on the first assertion of every test, the guard
// `button "Adjust credits"` ("07 adjust not built") or, for the row tests, `button "Give back 1 credit…"` on the
// eligible debit row ("07 give back not built"); nothing else fails first. Part 1 above stays green.
// Viewers:
// - fixture platform admin …0004 (auth.setup storageState, 0 pin-login calls), wp_active_center = a throwaway center
//   X e2e-tmp-<runId>-<n> with the test-owned menu (shared by the block) or its own center (center_inactive case);
// - a pool center admin (+91 90000 6xxxx–9xxxx, never deleted, D-38) with a "home" throwaway center, signed in once
//   through the console (1 paced pin-login), for `forbidden` mid-dialog (role revoked at the member's center, home kept,
//   so admission holds and SQL answers) and for the own-membership case (D-41);
// - fixture center admin …0003 at E2E Center, read-only (UX-AC-1: the button is there; nothing is clicked).
// Members: fresh pool accounts attached at the throwaway center by …0004 with their own grant (helpers checkin.ts);
// visits through the real `member-checkin`; served / cancelled / refunded through the real `queue-action` by a pool
// staff account (helpers queue-action.ts). Fixture wallets are never written (closing check 10/5/3). Reasons carry the
// run marker "E2E adjust <runId>". Needs the service key (local + dev); skips on staging. Not @smoke: writes data.
// UX-AC-9 uses real server conditions, never server doubles (server actions call console-admin from the server; tester
// annotation A10): would_go_negative (a check-in debits after the dialog opened), center_inactive as the platform admin
// (center deactivated mid-dialog), forbidden (center-admin role revoked mid-dialog → the permission copy, or the
// access-changed page), already_refunded (stale page: staff refund after load, UX-AC-8). The other codes' copy is
// covered by vt adjustment.test.ts (A8).
// Server actions are observed as POSTs carrying a `Next-Action` header; their serialized arguments carry the
// idempotency key and the explicit centerId (D-30, UX-AC-10).
// Testability IDs (tester list, builder adds; Adjust dialog on member detail): `adjust-preview` (the polite live-region
// <p> holding "Balance now: … → after: …" / "… You can remove at most …"), `adjust-summary` (the step-2 <dl>),
// `adjust-linked-visit` (the read-only "Visit: Token … · … · Shake −1" text element, plain text only).
// ============================================================================================================

const NEEDS_KEY = 'needs a service key for throwaway centers, pool accounts, check-ins and queue actions (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const MINUS = '−';
const GIVE_BACK = 'Give back 1 credit…';
const FORBIDDEN = "You don't have permission to do this. Reload the page to see your current access.";
const SELF_LINE = 'This is your own membership. Another admin must record your credits or change your status or name.';
const GENERIC = 'Something went wrong. Try again.';

const credits = (n: number) => `${n} ${n === 1 ? 'credit' : 'credits'}`;
const COPY = {
  title: (name: string) => `Adjust credits for ${name}`,
  consequence: (center: string, name: string) =>
    `Adds or removes credits at ${center} to correct the balance. ${name} sees the change in their history, but not the reason.`,
  preview: (b: number, a: number, center: string) => `Balance now: ${b} → after: ${a} credits at ${center}.`,
  overWarning: (name: string, b: number, center: string) => `${name} has ${b} credits at ${center}. You can remove at most ${b}.`,
  overError: (b: number) => `You can remove at most ${b} credits. The balance can't go below 0.`,
  fix: (k: number) => `Fix ${k} fields to continue.`,
  chooseDirection: 'Choose add or remove.',
  quantity: 'Enter a whole number from 1 to 100.',
  reason: 'Enter a reason (at least 3 characters).',
  check: 'Check the change',
  undo: "This can't be undone. To reverse it, make another adjustment.",
  primaryAdd: (n: number) => `Add ${credits(n)}`,
  primaryRemove: (n: number) => `Remove ${credits(n)}`,
  toastAdd: (n: number, name: string) => `${credits(n)} added for ${name} (adjustment).`,
  toastRemove: (n: number, name: string) => `${credits(n)} removed for ${name} (adjustment).`,
  toastLinked: (name: string, token: string) => `1 credit given back for ${name}, token ${token}.`,
  linkedVisit: (token: string, date: string) => `Visit: Token ${token} · ${date} · Shake ${MINUS}1`,
  negative: (n: number, name: string, center: string, b: number) =>
    `You can't remove ${n} credits: ${name}'s balance at ${center} is now ${b}. The balance has been refreshed.`,
  alreadyReturned: (token: string) => `Token ${token} already had its credit given back (refund or adjustment). Nothing was changed.`,
  inactivePa: (center: string) => `${center} is inactive. Reactivate it before changing members.`,
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const spaced = (token: string) => token.split('').join(' ');
const rid = () => runId();

// ---------- locators ----------

const dialog = (page: Page) => page.locator('dialog[open]');
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const adjustButton = (page: Page) => page.getByRole('button', { name: 'Adjust credits', exact: true });
const historyRows = (page: Page) => historyTable(page).getByRole('row').filter({ has: page.getByRole('cell') });
/** The history row whose Entry cell is `label` and whose Token cell reads "token 0 1 2". */
const rowFor = (page: Page, label: string, token: string) =>
  historyRows(page)
    .filter({ has: page.getByRole('cell', { name: label, exact: true }) })
    .filter({ has: page.getByRole('cell', { name: `token ${spaced(token)}`, exact: true }) });
const giveBackIn = (scope: Locator) => scope.getByRole('button', { name: new RegExp(`^${esc(GIVE_BACK)}`) });
const preview = (d: Locator) => d.getByTestId('adjust-preview');
const summary = (d: Locator) => d.getByTestId('adjust-summary');
const toastExact = (page: Page, text: string) =>
  page.locator('[role="status"]').filter({ hasText: new RegExp(`^\\s*${esc(text)}\\s*$`) });
const radio = (d: Locator, name: 'Add credits' | 'Remove credits') => d.getByRole('radio', { name, exact: true });

// ---------- guards (plan A10: the first assertion of every test) ----------

async function guard(page: Page) {
  await expect(adjustButton(page), '07 adjust not built').toBeVisible();
}

async function guardGiveBack(row: Locator) {
  await expect(giveBackIn(row), '07 give back not built').toBeVisible();
}

// ---------- helpers ----------

async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

/** Navigates only (no assertion), so the guard stays the first assertion of each test. */
async function gotoDetail(page: Page, membershipId: string) {
  await page.goto(`/console/members/${membershipId}`);
}

async function expectBalance(page: Page, n: number) {
  await expect(main(page).getByText(new RegExp(`^\\s*${n} credits?\\s*$`)), `balance card reads ${credits(n)}`).toBeVisible();
}

/** Opens the top-button dialog and checks its title. */
async function openAdjust(page: Page, name: string): Promise<Locator> {
  await adjustButton(page).click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: COPY.title(name), exact: true })).toBeVisible();
  return d;
}

/** Step 1 values (top button). */
async function fillStep1(d: Locator, o: { direction?: 'Add credits' | 'Remove credits'; quantity?: string; reason?: string }) {
  if (o.direction) await radio(d, o.direction).check();
  if (o.quantity !== undefined) await d.getByLabel('Credits', { exact: true }).fill(o.quantity);
  if (o.reason !== undefined) await d.getByLabel('Reason', { exact: true }).fill(o.reason);
}

async function toStep2(d: Locator) {
  await button(d, 'Review change').click();
  await expect(d.getByRole('heading', { name: COPY.check, exact: true }), 'step 2 "Check the change"').toBeVisible();
}

/** Arguments of one server-action POST (React's encodeReply JSON `[{…}]`; regex fallback). */
function sentArgs(post: string | null): Record<string, unknown> {
  if (!post) return {};
  try {
    const v = JSON.parse(post) as unknown;
    const o = Array.isArray(v) ? v[0] : v;
    if (o && typeof o === 'object') return o as Record<string, unknown>;
  } catch {
    // not JSON: fall back to the fields we need
  }
  const out: Record<string, unknown> = {};
  for (const k of ['idempotencyKey', 'centerId', 'membershipId', 'visitId', 'reason']) {
    const m = new RegExp(`"${k}":(null|"([^"]*)")`).exec(post);
    if (m) out[k] = m[2] ?? null;
  }
  const q = /"quantity":(-?\d+)/.exec(post);
  if (q) out.quantity = Number(q[1]);
  return out;
}

const isAction = (r: Request) => r.method() === 'POST' && Boolean(r.headers()['next-action']);

/** Records every non-GET request to our app or Supabase until stop() ("nothing sent"). */
function watchMutations(page: Page) {
  const seen: string[] = [];
  const on = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', on);
  return { seen, stop: () => page.off('request', on) };
}

/**
 * Routes every server action under /console: records its arguments, aborts the first `abort` of them (no answer) and
 * holds the rest back by `delayMs` (busy label observable).
 */
async function routeActions(page: Page, o: { abort?: number; delayMs?: number } = {}) {
  const sent: Record<string, unknown>[] = [];
  let aborted = 0;
  const matcher = (u: URL) => u.pathname.startsWith('/console');
  const handler = async (route: Route) => {
    const r = route.request();
    if (isAction(r)) {
      sent.push(sentArgs(r.postData()));
      if (aborted < (o.abort ?? 0)) {
        aborted += 1;
        await route.abort('failed');
        return;
      }
      if (o.delayMs) await new Promise((res) => setTimeout(res, o.delayMs));
    }
    try {
      await route.continue();
    } catch {
      // page closed while held back
    }
  };
  await page.route(matcher, handler);
  return { sent, stop: () => page.unroute(matcher, handler) };
}

/** Ledger rows of one membership with their visit link (service role; read-only). */
async function ledgerWithVisit(membershipId: string): Promise<{ entry_type: string; quantity: number; visit_id: string | null }[]> {
  const { data, error } = await adminDb()
    .from('credit_ledger')
    .select('entry_type, quantity, visit_id, created_at, id')
    .eq('membership_id', membershipId)
    .order('created_at')
    .order('id');
  if (error) throw new Error(`member-adjust: read credit_ledger failed: ${error.message}`);
  return (data ?? []).map((r) => ({ entry_type: String(r.entry_type), quantity: Number(r.quantity), visit_id: r.visit_id == null ? null : String(r.visit_id) }));
}
const adjustments = async (membershipId: string) => (await ledgerWithVisit(membershipId)).filter((e) => e.entry_type === 'adjustment');

async function orderOf(visitId: string, kind: 'tea' | 'shake'): Promise<string> {
  const { data, error } = await adminDb().from('orders').select('id').eq('visit_id', visitId).eq('kind', kind).single();
  if (error || !data) throw new Error(`member-adjust: read ${kind} order failed: ${error?.message ?? 'no row'}`);
  return String(data.id);
}

async function queueAction(staff: ThrowawayUser, body: Record<string, unknown>, what: string) {
  const a = await postQueueAction(staff, { idempotencyKey: randomUUID(), ...body });
  if (a.status !== 200 || a.body?.ok !== true || a.body?.noop === true) {
    throw new Error(`member-adjust: ${what} → ${a.status} ${String(a.body?.code ?? (a.body ? 'noop' : 'non-JSON body'))}`);
  }
}

/**
 * Tea queued → preparing → ready → served → completed, shake queued → preparing → ready → served: the visit ends
 * `completed`. 11 A5 (U-2): `start` leaves queued, `step` the rest; one staff walks it (it holds one open token at a time).
 */
async function serveVisit(staff: ThrowawayUser, visitId: string) {
  const steps: ['tea' | 'shake', string][] = [
    ['tea', 'queued'],
    ['tea', 'preparing'],
    ['tea', 'ready'],
    ['tea', 'served'],
    ['shake', 'queued'],
    ['shake', 'preparing'],
    ['shake', 'ready'],
  ];
  for (const [kind, expectedState] of steps) {
    const orderId = await orderOf(visitId, kind);
    const body = expectedState === 'queued' ? { action: 'start', orderId } : { action: 'step', orderId, expectedState };
    await queueAction(staff, body, `${String(body.action)} ${kind} from ${expectedState}`);
  }
}

const cancelNoRefund = (staff: ThrowawayUser, visitId: string) =>
  queueAction(staff, { action: 'cancel', visitId, reason: 'E2E member left', refund: false }, 'cancel without refund');
const cancelAndRefund = (staff: ThrowawayUser, visitId: string) =>
  queueAction(staff, { action: 'cancel', visitId, reason: 'E2E member left', refund: true }, 'cancel with refund');
const refundVisit = (staff: ThrowawayUser, visitId: string) =>
  queueAction(staff, { action: 'refund', visitId, reason: 'E2E member left' }, 'refund');

/** History row cells: Entry, Token, Change (visible + sr), Reference, By. */
async function expectHistoryRow(
  row: Locator,
  o: { entry: string; token: string | null; change: string; sr: string; reference: string; by: string },
  what: string,
) {
  const cells = row.getByRole('cell');
  await expect(cells.nth(1), `${what}: Entry`).toHaveText(o.entry);
  if (o.token === null) await expect(cells.nth(2), `${what}: Token empty`).toHaveText('');
  else {
    await expect(cells.nth(2).locator('[aria-hidden="true"]'), `${what}: Token`).toHaveText(o.token);
    await expect(cells.nth(2), `${what}: Token read as digits`).toContainText(`token ${spaced(o.token)}`);
  }
  await expect(cells.nth(3).locator('[aria-hidden="true"]'), `${what}: Change`).toHaveText(o.change);
  await expect(cells.nth(3), `${what}: Change for screen readers`).toContainText(o.sr);
  await expect(cells.nth(4), `${what}: Reference`).toHaveText(o.reference);
  await expect(cells.nth(5), `${what}: By`).toHaveText(o.by);
}

// ---------- shared world of the platform-admin block ----------

type World = { x: CheckInCenter; paId: string; paName: string; staff: ThrowawayUser };
let worldP: Promise<World> | null = null;
function world(): Promise<World> {
  worldP ??= (async () => {
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const p = await adminDb().from('profiles').select('display_name').eq('id', paId).single();
    if (p.error || !p.data) throw new Error(`member-adjust: read PA profile failed: ${p.error?.message ?? 'no row'}`);
    const x = await checkinCenter();
    const staff = await freshPoolStaff(x);
    return { x, paId, paName: String(p.data.display_name), staff };
  })().catch((e) => {
    worldP = null;
    throw e;
  });
  return worldP;
}

async function memberAt(w: World, n: number): Promise<CheckInMember> {
  return freshCheckInMember({ center: w.x, actorId: w.paId, credits: n });
}

// ======================= platform admin …0004 at throwaway center X =======================

test.describe('07 adjust dialog: platform admin …0004 at a throwaway center (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-1 (platform admin): "Adjust credits" directly after "Record subscription"', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const m = await memberAt(w, 2);
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const buttons = await actionRowButtons(page);
    expect(buttons.indexOf('Adjust credits'), '"Adjust credits" right after "Record subscription"').toBe(buttons.indexOf('Record subscription') + 1);
    expect(buttons.filter((b) => b === 'Adjust credits'), 'one "Adjust credits" button').toHaveLength(1);
  });

  test('UX-AC-2: "Review change" with nothing filled → Fix 3 fields, field errors, focus on "Add credits", nothing sent; 101 and 2.5 refused', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const m = await memberAt(w, 3);
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const d = await openAdjust(page, m.user.name);
    await expect(d.getByText(COPY.consequence(w.x.name, m.user.name), { exact: true }), 'consequence line').toBeVisible();
    await expect(radio(d, 'Add credits'), 'no default direction').not.toBeChecked();
    await expect(radio(d, 'Remove credits'), 'no default direction').not.toBeChecked();

    const watch = watchMutations(page);
    try {
      await button(d, 'Review change').click();
      await expect(d.getByText(COPY.fix(3)), '"Fix 3 fields to continue."').toBeVisible();
      for (const copy of [COPY.chooseDirection, COPY.quantity, COPY.reason]) await expect(d.getByText(copy), copy).toBeVisible();
      await expect(radio(d, 'Add credits'), 'focus on the first invalid field').toBeFocused();

      await fillStep1(d, { direction: 'Add credits', reason: `E2E adjust ${rid()} limits` });
      for (const q of ['101', '2.5']) {
        await fillStep1(d, { quantity: q });
        await button(d, 'Review change').click();
        await expect(d.getByText(COPY.quantity), `credits "${q}" refused`).toBeVisible();
        await expect(d.getByRole('heading', { name: COPY.check }), `still step 1 after "${q}"`).toHaveCount(0);
      }
      await page.waitForTimeout(300);
      expect(watch.seen, 'nothing sent in step 1').toEqual([]);
    } finally {
      watch.stop();
    }
    expect(await adjustments(m.membershipId), 'nothing written').toEqual([]);
  });

  test('UX-AC-3: balance 3, "Remove credits" 5 → live warning, "Review change" refuses under Credits, nothing sent', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const m = await memberAt(w, 3);
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const d = await openAdjust(page, m.user.name);
    const watch = watchMutations(page);
    try {
      await fillStep1(d, { direction: 'Remove credits', quantity: '5' });
      await expect(preview(d), 'live warning').toHaveText(new RegExp(`^\\s*!?\\s*${esc(COPY.overWarning(m.user.name, 3, w.x.name))}\\s*$`));
      await fillStep1(d, { reason: `E2E adjust ${rid()} too many` });
      await button(d, 'Review change').click();
      await expect(d.getByText(COPY.overError(3)), 'error under Credits').toBeVisible();
      await expect(d.getByLabel('Credits', { exact: true }), 'error linked to Credits').toHaveAccessibleDescription(new RegExp(esc(COPY.overError(3))));
      await expect(d.getByRole('heading', { name: COPY.check }), 'still step 1').toHaveCount(0);
      await page.waitForTimeout(300);
      expect(watch.seen, 'nothing sent').toEqual([]);
    } finally {
      watch.stop();
    }
  });

  test('UX-AC-4 / UX-AC-5 / AC-9: add 2 → check step (nothing sent), Back keeps values, one request (double click), "Adding…", toast, balance 5, newest row', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const m = await memberAt(w, 3);
    const reason = `E2E adjust ${rid()}: shake served twice on 9 Dec`;
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    await expectBalance(page, 3);
    const d = await openAdjust(page, m.user.name);
    await fillStep1(d, { direction: 'Add credits', quantity: '2', reason });
    await expect(preview(d), 'live preview').toHaveText(COPY.preview(3, 5, w.x.name));

    // UX-AC-4: the check step sends nothing
    const watch = watchMutations(page);
    try {
      await toStep2(d);
      await expect(summary(d), 'Change').toContainText('+2 credits');
      await expect(summary(d), 'Reason').toContainText(reason);
      await expect(summary(d), 'Balance').toContainText(`3 → 5 credits at ${w.x.name}`);
      await expect(d.getByText(COPY.undo, { exact: true })).toBeVisible();
      await expect(button(d, COPY.primaryAdd(2)), 'primary "Add 2 credits"').toBeVisible();
      await page.waitForTimeout(300);
      expect(watch.seen, 'no request before the primary is pressed').toEqual([]);
      await button(d, 'Back').click();
      await expect(button(d, 'Review change'), 'back on step 1').toBeVisible();
      await expect(radio(d, 'Add credits'), 'direction kept').toBeChecked();
      await expect(d.getByLabel('Credits', { exact: true }), 'credits kept').toHaveValue('2');
      await expect(d.getByLabel('Reason', { exact: true }), 'reason kept').toHaveValue(reason);
      expect(watch.seen, 'still nothing sent').toEqual([]);
    } finally {
      watch.stop();
    }

    // UX-AC-5: exactly one request, busy label, toast, refreshed page
    await toStep2(d);
    const routed = await routeActions(page, { delayMs: 1_500 });
    try {
      await button(d, COPY.primaryAdd(2)).dblclick();
      await expect(button(d, 'Adding…'), 'busy "Adding…"').toBeVisible();
      await expect(button(d, 'Adding…'), 'disabled while busy').toBeDisabled();
      await expect(toastExact(page, COPY.toastAdd(2, m.user.name))).toHaveCount(1, { timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(routed.sent.length, 'exactly one server action request').toBe(1);
      expect(routed.sent[0], 'AC-9: explicit centerId, membership, quantity, visitId null').toMatchObject({
        centerId: w.x.id,
        membershipId: m.membershipId,
        quantity: 2,
        visitId: null,
      });
    } finally {
      await routed.stop();
    }
    await expect(dialog(page), 'dialog closed').toHaveCount(0);
    await expectBalance(page, 5);
    await expectHistoryRow(
      historyRows(page).first(),
      { entry: 'Adjustment', token: null, change: '+2', sr: '2 credits added', reference: reason, by: w.paName },
      'newest row',
    );
    expect(await adjustments(m.membershipId), 'exactly one adjustment +2, no visit').toEqual([{ entry_type: 'adjustment', quantity: 2, visit_id: null }]);
  });

  test('UX-AC-6: remove 1 → danger primary "Remove 1 credit", toast, "−1" row read as "1 credit removed"', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const m = await memberAt(w, 3);
    const reason = `E2E adjust ${rid()}: paper card showed 1 fewer`;
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const d = await openAdjust(page, m.user.name);
    await fillStep1(d, { direction: 'Remove credits', quantity: '1', reason });
    await expect(preview(d)).toHaveText(COPY.preview(3, 2, w.x.name));
    await toStep2(d);
    await expect(summary(d), 'Change').toContainText(`${MINUS}1 credit`);
    const primary = button(d, COPY.primaryRemove(1));
    await expect(primary, 'primary "Remove 1 credit"').toBeVisible();
    await expect(primary, 'danger style (#f7e8df)').toHaveCSS('background-color', 'rgb(247, 232, 223)');
    await primary.click();
    await expect(toastExact(page, COPY.toastRemove(1, m.user.name))).toHaveCount(1, { timeout: 30_000 });
    await expectBalance(page, 2);
    await expectHistoryRow(
      historyRows(page).first(),
      { entry: 'Adjustment', token: null, change: `${MINUS}1`, sr: '1 credit removed', reference: reason, by: w.paName },
      'newest row',
    );
    expect(await adjustments(m.membershipId)).toEqual([{ entry_type: 'adjustment', quantity: -1, visit_id: null }]);
  });

  test('AC-9 / D-30: the send names the page\'s center even after wp_active_center names another center', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const m = await memberAt(w, 2);
    const e2eCenter = await fixtureCenterId('e2e-center');
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const d = await openAdjust(page, m.user.name);
    await fillStep1(d, { direction: 'Add credits', quantity: '1', reason: `E2E adjust ${rid()} d30` });
    await toStep2(d);
    // The active center changes behind the open dialog (another tab): the dialog still names X.
    await setActiveCenterCookie(context, e2eCenter);
    const routed = await routeActions(page);
    try {
      await button(d, COPY.primaryAdd(1)).click();
      await expect(toastExact(page, COPY.toastAdd(1, m.user.name))).toHaveCount(1, { timeout: 30_000 });
      expect(routed.sent.length, 'one server action').toBe(1);
      expect(routed.sent[0]!.centerId, 'centerId = the center the page was rendered for').toBe(w.x.id);
      expect(routed.sent[0]!.centerId, 'never the cookie center').not.toBe(e2eCenter);
    } finally {
      await routed.stop();
    }
    expect(await adjustments(m.membershipId), 'written on the X membership').toEqual([{ entry_type: 'adjustment', quantity: 1, visit_id: null }]);
  });

  test('UX-AC-7 / AC-9a: served visit → "Give back 1 credit…" opens linked mode; +1 linked; button gone; focus on the history h2', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    const m = await memberAt(w, 2);
    const v = await checkIn(m);
    await serveVisit(w.staff, v.visitId);
    const token = formatToken(v.tokenNo);
    const reason = `E2E adjust ${rid()}: shake served but spilled`;
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    const debit = rowFor(page, 'Shake', token);
    await guardGiveBack(debit);
    await expect(giveBackIn(debit), 'accessible name carries the token').toHaveAccessibleName(`${GIVE_BACK} for token ${spaced(token)}`);
    await expectBalance(page, 1);
    const date = (await debit.getByRole('cell').first().innerText()).trim();

    await giveBackIn(debit).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: COPY.title(m.user.name), exact: true })).toBeVisible();
    await expect(d.getByTestId('adjust-linked-visit'), 'visit summary').toHaveText(COPY.linkedVisit(token, date));
    await expect(d.getByRole('radio'), 'no direction input').toHaveCount(0);
    await expect(d.getByRole('textbox', { name: 'Credits' }), 'no credits input').toHaveCount(0);
    await expect(d.getByText('Add 1 credit', { exact: true }), 'fixed "Add 1 credit" text').toBeVisible();
    await expect(d.getByLabel('Reason', { exact: true }), 'focus on Reason').toBeFocused();
    await expect(preview(d)).toHaveText(COPY.preview(1, 2, w.x.name));

    await d.getByLabel('Reason', { exact: true }).fill(reason);
    await toStep2(d);
    await expect(summary(d), 'Visit row').toContainText(`Token ${token}`);
    await expect(summary(d), 'Change').toContainText('+1 credit');
    await expect(summary(d), 'Balance').toContainText(`1 → 2 credits at ${w.x.name}`);
    const routed = await routeActions(page);
    try {
      await button(d, 'Add 1 credit').click();
      await expect(toastExact(page, COPY.toastLinked(m.user.name, token))).toHaveCount(1, { timeout: 30_000 });
      expect(routed.sent[0], 'linked send').toMatchObject({ centerId: w.x.id, membershipId: m.membershipId, quantity: 1, visitId: v.visitId });
    } finally {
      await routed.stop();
    }
    await expect(dialog(page)).toHaveCount(0);
    await expectBalance(page, 2);
    await expectHistoryRow(
      rowFor(page, 'Adjustment', token),
      { entry: 'Adjustment', token, change: '+1', sr: '1 credit added', reference: reason, by: w.paName },
      'linked adjustment row',
    );
    await expect(giveBackIn(rowFor(page, 'Shake', token)), 'the debit row no longer offers it').toHaveCount(0);
    await expect(page.getByRole('heading', { level: 2, name: `History at ${w.x.name}` }), 'focus on the history h2').toBeFocused();
    expect(await adjustments(m.membershipId)).toEqual([{ entry_type: 'adjustment', quantity: 1, visit_id: v.visitId }]);
  });

  test('UX-AC-8 / UX-AC-9 already_refunded: refunded and active visits offer nothing; stale page → "already had its credit given back", page refreshed', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    const m = await memberAt(w, 3);
    const a = await checkIn(m);
    await cancelNoRefund(w.staff, a.visitId);
    const b = await checkIn(m);
    await cancelAndRefund(w.staff, b.visitId);
    const c = await checkIn(m);
    const [ta, tb, tc] = [a, b, c].map((v) => formatToken(v.tokenNo)) as [string, string, string];
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guardGiveBack(rowFor(page, 'Shake', ta));
    await expect(rowFor(page, 'Refund', tb), 'refund row of B').toHaveCount(1);
    await expect(giveBackIn(rowFor(page, 'Shake', tb)), 'refunded visit: no button').toHaveCount(0);
    await expect(rowFor(page, 'Shake', tc), 'debit row of the active visit').toHaveCount(1);
    await expect(giveBackIn(rowFor(page, 'Shake', tc)), 'active visit: no button').toHaveCount(0);

    // Stale page: staff refund A after the page loaded.
    await giveBackIn(rowFor(page, 'Shake', ta)).click();
    const d = dialog(page);
    await expect(d.getByTestId('adjust-linked-visit')).toContainText(`Token ${ta}`);
    await refundVisit(w.staff, a.visitId);
    await d.getByLabel('Reason', { exact: true }).fill(`E2E adjust ${rid()} stale`);
    await toStep2(d);
    await button(d, 'Add 1 credit').click();
    await expect(d.getByRole('alert').filter({ hasText: COPY.alreadyReturned(ta) }), 'already-returned copy').toHaveCount(1, { timeout: 30_000 });
    await expect(rowFor(page, 'Refund', ta), 'page refreshed behind the dialog: refund row of A').toHaveCount(1);
    await expect(giveBackIn(rowFor(page, 'Shake', ta)), 'page refreshed: A no longer offers it').toHaveCount(0);
    expect(await adjustments(m.membershipId), 'nothing written').toEqual([]);
  });

  test('UX-AC-9 would_go_negative (real): a check-in debits after the dialog opened → copy with the refreshed balance, back on step 1', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    const m = await memberAt(w, 3);
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const d = await openAdjust(page, m.user.name);
    await fillStep1(d, { direction: 'Remove credits', quantity: '3', reason: `E2E adjust ${rid()} below zero` });
    await toStep2(d);
    await expect(button(d, COPY.primaryRemove(3))).toBeVisible();
    await checkIn(m); // balance 3 → 2 behind the open dialog
    await button(d, COPY.primaryRemove(3)).click();
    await expect(d.getByRole('alert').filter({ hasText: COPY.negative(3, m.user.name, w.x.name, 2) }), 'would_go_negative copy').toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(button(d, 'Review change'), 'dialog back on step 1').toBeVisible();
    await expect(preview(d), 'refreshed preview').toHaveText(new RegExp(`^\\s*!?\\s*${esc(COPY.overWarning(m.user.name, 2, w.x.name))}\\s*$`));
    await expectBalance(page, 2);
    expect(await adjustments(m.membershipId), 'nothing written').toEqual([]);
  });

  test('UX-AC-9 center_inactive (platform admin, real): center deactivated mid-dialog → "… is inactive. Reactivate it before changing members."', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const y = await checkinCenter();
    const m = await freshCheckInMember({ center: y, actorId: w.paId, credits: 2 });
    await setActiveCenterCookie(context, y.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const d = await openAdjust(page, m.user.name);
    await fillStep1(d, { direction: 'Add credits', quantity: '1', reason: `E2E adjust ${rid()} inactive` });
    await toStep2(d);
    await setCenterActive(y.id, false);
    await button(d, COPY.primaryAdd(1)).click();
    await expect(d.getByRole('alert').filter({ hasText: COPY.inactivePa(y.name) }), 'platform-admin inactive copy').toHaveCount(1, { timeout: 30_000 });
    await expect(d, 'dialog stays open').toBeVisible();
    expect(await adjustments(m.membershipId), 'nothing written').toEqual([]);
  });

  test('UX-AC-10: no answer → the retry with unchanged values sends the same key; Back + a changed value sends a new key', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const m = await memberAt(w, 3);
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const d = await openAdjust(page, m.user.name);
    await fillStep1(d, { direction: 'Add credits', quantity: '1', reason: `E2E adjust ${rid()} retry` });
    await toStep2(d);
    const routed = await routeActions(page, { abort: 2 });
    try {
      await button(d, COPY.primaryAdd(1)).click();
      await expect(d.getByRole('alert').filter({ hasText: GENERIC }), 'no answer → generic copy').toHaveCount(1, { timeout: 30_000 });
      await expect(button(d, COPY.primaryAdd(1)), 'primary enabled again').toBeEnabled();
      await button(d, COPY.primaryAdd(1)).click();
      await expect.poll(() => routed.sent.length, { message: 'second send' }).toBe(2);
      await expect(button(d, COPY.primaryAdd(1)), 'primary enabled again after the second loss').toBeEnabled({ timeout: 30_000 });
      const [k1, k2] = routed.sent.map((s) => s.idempotencyKey);
      expect(k1, 'a UUID key').toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect(k2, 'same key after no answer, values unchanged').toBe(k1);

      await button(d, 'Back').click();
      await fillStep1(d, { quantity: '2' });
      await toStep2(d);
      await button(d, COPY.primaryAdd(2)).click();
      await expect(toastExact(page, COPY.toastAdd(2, m.user.name))).toHaveCount(1, { timeout: 30_000 });
      expect(routed.sent.length, 'three sends').toBe(3);
      expect(routed.sent[2]!.idempotencyKey, 'a changed value → a new key').not.toBe(k1);
      expect(routed.sent[2]!.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    } finally {
      await routed.stop();
    }
    expect(await adjustments(m.membershipId), 'only the answered send wrote').toEqual([{ entry_type: 'adjustment', quantity: 2, visit_id: null }]);
  });

  // A12b (owner ruling 13 Dec 14:03 IST, reviewer #6; spec ec54e2d Reliability, API client contract (D-48), UX-AC-10
  // new case): after a definite refusal, the unchanged retry sends a NEW key, so the server never replays the stored
  // refusal. Real condition: the platform admin's own throwaway center is deactivated mid-dialog (center_inactive),
  // then reactivated; the retry with the same values must write. Expected RED today: the retry carries the same key
  // (`nextKey` keeps it while the values are unchanged).
  test('UX-AC-10 (A12b #6): after a refusal (center_inactive), the unchanged retry sends a NEW key and writes once', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(150_000);
    const w = await world();
    const y = await checkinCenter();
    const m = await freshCheckInMember({ center: y, actorId: w.paId, credits: 2 });
    await setActiveCenterCookie(context, y.id);
    await gotoDetail(page, m.membershipId);
    await guard(page);
    const d = await openAdjust(page, m.user.name);
    await fillStep1(d, { direction: 'Add credits', quantity: '1', reason: `E2E adjust ${rid()} refusal retry` });
    await toStep2(d);
    const routed = await routeActions(page);
    try {
      await setCenterActive(y.id, false);
      await button(d, COPY.primaryAdd(1)).click();
      await expect(d.getByRole('alert').filter({ hasText: COPY.inactivePa(y.name) }), 'refusal: center_inactive').toHaveCount(1, { timeout: 30_000 });
      await setCenterActive(y.id, true);
      await expect(button(d, COPY.primaryAdd(1)), 'primary enabled again').toBeEnabled();
      await button(d, COPY.primaryAdd(1)).click();
      await expect.poll(() => routed.sent.length, { message: 'second send' }).toBe(2);
      const [s1, s2] = routed.sent as [Record<string, unknown>, Record<string, unknown>];
      expect(s1.idempotencyKey, 'a UUID key').toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect({ ...s2, idempotencyKey: null }, 'the retry sends unchanged values').toEqual({ ...s1, idempotencyKey: null });
      expect(s2.idempotencyKey, 'a definite answer (center_inactive) → the retry sends a NEW key').not.toBe(s1.idempotencyKey);
      await expect(toastExact(page, COPY.toastAdd(1, m.user.name)), 'the retry is a new request: it writes').toHaveCount(1, { timeout: 30_000 });
    } finally {
      await routed.stop();
      await setCenterActive(y.id, true);
    }
    expect(await adjustments(m.membershipId), 'exactly one adjustment written').toEqual([{ entry_type: 'adjustment', quantity: 1, visit_id: null }]);
  });

  // A12b (owner ruling 13 Dec 14:03 IST, reviewer #7; spec UX §1c, UX-AC-7/8): linked mode, the refresh after
  // `already_refunded` removed the opener row button; closing the dialog by Cancel or by Esc moves focus to the history
  // h2 `#history-heading`. Expected RED today: focus lands on <body> (the dialog moves it to the h2 only after success).
  test('UX-AC-8 (A12b #7): linked, already_refunded removed the row button → Cancel, and Esc, move focus to the history h2', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    const m = await memberAt(w, 3);
    const a = await checkIn(m);
    await cancelNoRefund(w.staff, a.visitId);
    const b = await checkIn(m);
    await cancelNoRefund(w.staff, b.visitId);
    await setActiveCenterCookie(context, w.x.id);
    await gotoDetail(page, m.membershipId);
    const historyH2 = page.locator('#history-heading');

    for (const [visit, close] of [
      [a, 'Cancel'],
      [b, 'Escape'],
    ] as const) {
      const token = formatToken(visit.tokenNo);
      await guardGiveBack(rowFor(page, 'Shake', token));
      await giveBackIn(rowFor(page, 'Shake', token)).click();
      const d = dialog(page);
      await expect(d.getByTestId('adjust-linked-visit')).toContainText(`Token ${token}`);
      await refundVisit(w.staff, visit.visitId); // stale page: staff refund after load
      await d.getByLabel('Reason', { exact: true }).fill(`E2E adjust ${rid()} stale focus`);
      await toStep2(d);
      await button(d, 'Add 1 credit').click();
      await expect(d.getByRole('alert').filter({ hasText: COPY.alreadyReturned(token) }), `${close}: already-returned copy`).toHaveCount(1, { timeout: 30_000 });
      await expect(giveBackIn(rowFor(page, 'Shake', token)), `${close}: page refreshed, the opener row button is gone`).toHaveCount(0);
      if (close === 'Cancel') await button(d, 'Cancel').click();
      else await page.keyboard.press('Escape');
      await expect(dialog(page), `${close}: dialog closed`).toHaveCount(0);
      await expect(historyH2, `${close}: focus on the history h2 (#history-heading), not <body>`).toBeFocused();
      await expect(historyH2).toHaveText(`History at ${w.x.name}`);
    }
    expect(await adjustments(m.membershipId), 'nothing written').toEqual([]);
  });
});

// ======================= pool center admin, signed in through the console =======================

test.describe('07 adjust dialog: pool center admin (forbidden mid-dialog, own membership)', () => {
  let paId: string;
  let ca: ThrowawayUser;
  let caState: string;

  test.beforeAll(async ({ browser }) => {
    if (!hasServiceKey()) return;
    await pinLoginBudget.prepare(1);
    paId = await fixtureUserId(PHONES.platformAdmin);
    const home = await createThrowawayCenter();
    ca = await createPoolMember({ role: 'center_admin', centerId: home.id });
    caState = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), `wp-adjust-ca-${runId()}-${Math.floor(Math.random() * 1e6)}.json`);
    const context = await browser.newContext({ storageState: STORAGE });
    try {
      const page = await context.newPage();
      expect(await signInPaced(page, ca.local, pinLoginBudget), 'pool center admin signs in to the console').toBe('console');
      await context.storageState({ path: caState });
    } finally {
      await context.close();
    }
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  async function caPage(browser: Browser, centerId: string) {
    const context = await browser.newContext({ storageState: caState });
    await setActiveCenterCookie(context, centerId);
    return { context, page: await context.newPage() };
  }

  test('UX-AC-9 forbidden (real): center-admin role revoked mid-dialog → permission copy + "Reload" (or access changed), nothing written', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const x = await createThrowawayCenter();
    const roleId = await assignRole(ca.id, 'center_admin', x.id);
    const user = await createPoolMember();
    const membershipId = await attachPoolMember({ user, center: x, actorId: paId });
    await recordPoolGrant({ membershipId, credits: 2, orderId: `E2E-ADJ-${rid()}-${Math.floor(Math.random() * 9000) + 1000}`, actorId: paId });
    const { context, page } = await caPage(browser, x.id);
    try {
      await gotoDetail(page, membershipId);
      await guard(page);
      const d = await openAdjust(page, user.name);
      await fillStep1(d, { direction: 'Add credits', quantity: '1', reason: `E2E adjust ${rid()} revoked` });
      await toStep2(d);
      await revokeRole(roleId);
      await button(d, COPY.primaryAdd(1)).click();
      const outcome = await Promise.race([
        page.waitForURL(/\/console\/access-changed/, { timeout: 30_000 }).then(() => 'access-changed' as const, () => 'timeout' as const),
        d.getByRole('alert').filter({ hasText: FORBIDDEN }).waitFor({ timeout: 30_000 }).then(() => 'alert' as const, () => 'timeout' as const),
      ]);
      expect(outcome, 'permission copy or the access-changed page').not.toBe('timeout');
      if (outcome === 'alert') await expect(button(d, 'Reload'), '"Reload" offered').toBeVisible();
    } finally {
      await context.close();
    }
    expect(await adjustments(membershipId), 'nothing written').toEqual([]);
  });

  test('UX-AC-1 own membership (D-41): no "Adjust credits", no "Give back 1 credit…", the self line; another member shows the button', async ({ browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const x = await checkinCenter();
    await assignRole(ca.id, 'center_admin', x.id);
    const staff = await freshPoolStaff(x);
    const own = await attachPoolMember({ user: ca, center: x, actorId: paId });
    await recordPoolGrant({ membershipId: own, credits: 2, orderId: `E2E-ADJ-${rid()}-own-${Math.floor(Math.random() * 9000) + 1000}`, actorId: paId });
    const v = await checkIn({ user: ca, membershipId: own, center: x });
    await cancelNoRefund(staff, v.visitId); // a cancelled visit with its debit: eligible on anyone else's membership
    const other = await freshCheckInMember({ center: x, actorId: paId, credits: 2 });
    const { context, page } = await caPage(browser, x.id);
    try {
      await gotoDetail(page, other.membershipId);
      await guard(page);
      await gotoDetail(page, own);
      await expect(page.getByRole('heading', { level: 1 })).toContainText(ca.name);
      await expect(main(page).getByText(SELF_LINE, { exact: true }), 'self line').toBeVisible();
      await expect(adjustButton(page), 'no "Adjust credits" on one\'s own membership').toHaveCount(0);
      await expect(rowFor(page, 'Shake', formatToken(v.tokenNo)), 'the cancelled visit\'s debit row is shown').toHaveCount(1);
      await expect(giveBackIn(main(page)), 'no "Give back 1 credit…" on any row').toHaveCount(0);
    } finally {
      await context.close();
    }
    expect(await adjustments(own), 'nothing written').toEqual([]);
  });
});

// ======================= fixture center admin …0003 at E2E Center (read-only) =======================

test.describe('07 adjust dialog: center admin …0003 at E2E Center (storageState, read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-1 (center admin): "Adjust credits" directly after "Record subscription" (nothing clicked)', async ({ page }) => {
    await page.goto('/console/members');
    await main(page).getByRole('row').filter({ hasText: 'E2E Member' }).getByRole('link', { name: /E2E Member/ }).click();
    await guard(page);
    const buttons = await actionRowButtons(page);
    expect(buttons.indexOf('Adjust credits'), '"Adjust credits" right after "Record subscription"').toBe(buttons.indexOf('Record subscription') + 1);
  });
});

// ======================= closing check =======================

test.describe('07 adjust: fixture wallets', () => {
  test('fixture wallets 10/5/3 unchanged', async () => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    expect(await fixtureWallets()).toEqual({ memberA: 10, memberB: 5, staffA: 3 });
  });
});
