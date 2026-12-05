// 03 step A15 — errors and offline on the member console (UX-AC-11, UX-AC-19, UX-AC-20; spec UX §0 "Every dialog",
// §2/§3 "Offline", §4–§8, §11, §12; D-20, D-25, D-30, O-2).
// Viewers:
// - fixture platform admin …0004 (auth.setup storageState) with wp_active_center set to a fresh throwaway center
//   e2e-tmp-<runId>-<n> per test (beforeEach). Members are member-pool accounts (+91 90000 6xxxx–9xxxx, never deleted,
//   D-38) attached there through the real SQL function; set-up writes go through the M2 functions (admin-db).
// - a pool account that is center admin of a throwaway "home" center, signed in through the console once in beforeAll
//   (1 paced pin-login; session kept under RUNNER_TEMP, outside test-results/). Each test gives it center_admin at a
//   fresh throwaway center, so revoking or deactivating that one mid-dialog leaves it admitted (home center).
// - fixture center admin …0003 for the read-only roster offline case (nothing opened that writes).
// Fixture wallets are never written. Needs the service key (local and dev) except the …0003 roster case. Not @smoke.
//
// Reachable codes (spec Test strategy UX-11/19/20): consent_required, already_member, invalid_name, invalid_quantity,
// invalid_order_id, order_id_taken, opening_balance_exists, already_voided, no_change, reason_required (client and
// copy), center_inactive (platform admin only) and forbidden (role revoked / center deactivated for a center admin,
// O-2 changed for Reset PIN) mid-dialog. Not reachable end to end, covered by vt errorCopy only: would_go_negative (no
// debits in 03), not_voidable (UI never offers it), not_found (memberships are never deleted, D-38), and the
// center-admin `center_inactive` copy ("{center} is inactive."): SQL answers `forbidden` for a center admin at an
// inactive center (private.user_center_ids keeps active centers only, "inactive centers grant nothing"), and a platform
// admin may reset PINs at an inactive center (D-25), so the member Reset PIN dialog never receives `center_inactive`.
//
// Busy labels: every server action (POST with a Next-Action header) is held back 1.5 s by page.route, so the busy label
// is observable; the DB rows are the proof of "exactly one mutation".
import { expect, test, type Browser, type BrowserContext, type Locator, type Page, type Request, type Route } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';
import { STORAGE } from './global-setup';
import { PHONES, signInPaced, storageFor } from './helpers';
import {
  assignRole,
  attachPoolMember,
  auditRowsFor,
  createPoolMember,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureUserId,
  freshPoolPhone,
  hasServiceKey,
  ledgerOf,
  membershipState,
  membershipsOf,
  mustChangePin,
  pinLoginBudget,
  profileIdByPhone,
  recordPoolGrant,
  recordPoolOpeningBalance,
  revokeRole,
  runId,
  setCenterActive,
  setPoolMembershipStatus,
  voidPoolEntry,
  type ThrowawayCenter,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for pool members, throwaway centers and DB checks (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const CONSENT_LABEL = 'I gave this person the Wellness Pass privacy notice, and they agreed to be added.';
/** 02 §10 `forbidden` (spec §11: also O-2 reset refusal). */
const FORBIDDEN = "You don't have permission to do this. Reload the page to see your current access.";
const REASON_REQUIRED = 'Enter a reason (at least 3 characters).';
const INVALID_NAME = 'Enter their full name (up to 80 characters).';
const GRANT_QTY = 'Enter a whole number from 1 to 100.';
const OB_QTY = 'Enter a whole number from 1 to 200.';
const INVALID_ORDER = 'Enter the order ID from the receipt (up to 64 characters).';
const ALREADY_VOIDED = 'This entry was already voided.';
const VOIDED_TAG = /Voided \d{1,2} [A-Z][a-z]{2,3}/;
/** spec §11 `center_inactive`, platform-admin copy on member surfaces. */
const inactiveCopy = (center: string) => `${center} is inactive. Reactivate it before changing members.`;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rand = () => Math.floor(Math.random() * 9000) + 1000;

let seq = 0;
/** Run-scoped order ID (spec Test strategy → Fixtures); ends in a digit. */
function orderId(): string {
  seq += 1;
  return `E2E-ORDER-${runId()}-${rand()}${seq}`;
}

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
/** The open modal dialog (by element, so it also works while the page behind is inert). */
const dialog = (page: Page) => page.locator('dialog[open]');
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const historyRows = (page: Page) =>
  main(page)
    .getByRole('table')
    .filter({ has: page.getByRole('columnheader', { name: 'Change' }) })
    .getByRole('row')
    .filter({ has: page.getByRole('cell') });
/** The Void trigger of one subscription row (visually hidden "subscription <order ID>"; whole-ID match). */
const voidTrigger = (page: Page, order: string) =>
  main(page).getByRole('button', { name: new RegExp(`^Void subscription ${esc(order)}(?!\\d)`) });
/** The banner by attribute (also while a modal dialog makes the page behind it inert). */
const offlineBanner = (page: Page) => page.locator('[role="status"]').filter({ hasText: 'No connection' });
/** The toast region (role="status", polite) holding exactly `text`. */
const toastExact = (page: Page, text: string) =>
  page.locator('[role="status"]').filter({ hasText: new RegExp(`^\\s*${esc(text)}\\s*$`) });

// ---------- helpers ----------

/** Replaces wp_active_center (path /console, as the app writes it). */
async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

async function gotoRoster(page: Page) {
  const res = await page.goto('/console/members');
  expect(res?.status(), '/console/members status').toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Members', exact: true })).toBeVisible();
}

/** Member detail of a visible membership: 200, h1 starts with the display name, member actions rendered. */
async function openDetail(page: Page, membershipId: string, name: string) {
  const p = `/console/members/${membershipId}`;
  const res = await page.goto(p);
  expect(res?.status(), `${p} status`).toBe(200);
  await expect(page.getByRole('heading', { level: 1 }), 'h1 = display name').toContainText(new RegExp(`^\\s*${esc(name)}`));
  await expect(button(main(page), 'Record subscription'), 'member actions rendered').toBeVisible();
}

/** Clicks `trigger`, waits for the dialog titled `title`, returns it. */
async function openDialog(page: Page, trigger: Locator, title: string): Promise<Locator> {
  await trigger.click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: title, exact: true })).toBeVisible();
  return d;
}

/** Origin of `u`, or null when it is not an http(s) URL. */
function originOf(u: string | undefined): string | null {
  if (!u) return null;
  try {
    const { protocol, origin } = new URL(u);
    return protocol === 'http:' || protocol === 'https:' ? origin : null;
  } catch {
    return null;
  }
}

/**
 * Owner-approved test change #18 (5 Dec, nightly 47470416587): "nothing sent" counts only requests to our app
 * (same origin as the page / WP_BASE_URL, server actions included) and to Supabase (SUPABASE_URL /
 * NEXT_PUBLIC_SUPABASE_URL). An allow-list, so the error-monitoring envelope (hosted Sentry) and any other
 * third-party beacon are ignored while every app or Supabase mutation still counts.
 */
function isOurRequest(url: string, pageUrl: string): boolean {
  const target = originOf(url);
  if (!target) return false;
  const ours = [pageUrl, BASE_URL, process.env.SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL].map(originOf);
  return ours.includes(target);
}

/** Records every non-GET/HEAD request (server actions are POSTs) to our app or Supabase until stop(). */
function watchMutations(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

/** Holds every server action (POST + Next-Action header) back by `delayMs` and counts them, until stop(). */
async function slowServerActions(page: Page, delayMs = 1_500) {
  const sent: string[] = [];
  const matcher = (u: URL) => u.pathname.startsWith('/console');
  const handler = async (route: Route) => {
    const r = route.request();
    if (r.method() === 'POST' && r.headers()['next-action']) {
      sent.push(r.url());
      await new Promise((res) => setTimeout(res, delayMs));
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

/** The busy label shows on the disabled submit while the request is out (spec UX §0 Submitting). */
async function expectBusy(d: Locator, label: string) {
  const b = button(d, label);
  await expect(b, `busy label "${label}"`).toBeVisible();
  await expect(b, `"${label}" disabled while busy`).toBeDisabled();
}

/**
 * An error line: exactly "! <copy>" in one <p> inside `scope` ("!" for errors, spec §11), optionally linked to
 * `field` by aria-describedby.
 */
async function expectError(scope: Locator, copy: string, field?: Locator) {
  const line = scope.locator('p').filter({ hasText: copy });
  await expect(line, `"${copy}" shown once`).toHaveCount(1);
  await expect(line, `"${copy}" carries the "!" icon`).toHaveText(new RegExp(`^\\s*!\\s*${esc(copy)}\\s*$`));
  if (field) await expect(field, `"${copy}" linked to its field`).toHaveAccessibleDescription(new RegExp(esc(copy)));
}

/** A dialog alert line (role="alert" in the dialog) with "! <copy>". */
async function expectAlert(d: Locator, copy: string) {
  const alert = d.getByRole('alert').filter({ hasText: copy });
  await expect(alert, `alert "${copy}"`).toHaveCount(1);
  await expectError(alert, copy);
}

/** An info toast: exactly the copy, no "!" (spec §11: info = role="status", no icon). */
async function expectInfoToast(page: Page, copy: string) {
  await expect(toastExact(page, copy), `info toast "${copy}" (no "!")`).toHaveCount(1);
}

type PoolMembership = { membershipId: string; name: string; userId: string; phoneE164: string };

/** A fresh pool account attached as a member at `center` by the fixture PA (display name = account name). */
async function poolMemberAt(center: ThrowawayCenter, actorId: string): Promise<PoolMembership> {
  const user = await createPoolMember();
  const membershipId = await attachPoolMember({ user, center, actorId });
  return { membershipId, name: user.name, userId: user.id, phoneE164: user.phoneE164 };
}

const auditActions = async (objectId: string) => (await auditRowsFor(objectId)).map((a) => a.action);

// ======================= platform admin …0004 at a throwaway center =======================

test.describe('Member errors: platform admin …0004 at a throwaway center (storageState)', () => {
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

  // ---------- UX-AC-11: double click / double Enter → one mutation, busy label ----------

  test('UX-AC-11 double Enter on Add member → 1 membership, 1 audit row, busy "Adding…"', async ({ page }) => {
    const phone = await freshPoolPhone();
    const name = `E2E Tmp Member ${runId()} ${rand()} dbl`;
    await gotoRoster(page);
    const d = await openDialog(page, button(main(page), '+ Add member'), `Add member at ${center.name}`);
    const nameField = d.getByLabel('Full name', { exact: true });
    await nameField.fill(name);
    await d.getByLabel('Phone', { exact: true }).fill(phone.slice(3));
    await d.getByLabel(CONSENT_LABEL).check();
    const slow = await slowServerActions(page);
    try {
      await nameField.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expectBusy(d, 'Adding…');
      await expect(d.getByRole('heading', { name: `${name} can now sign in.`, exact: true })).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(slow.sent.length, 'exactly one server action request').toBe(1);
    } finally {
      await slow.stop();
    }
    await button(d, 'Done').click();
    await expect(d).toHaveCount(0);

    const userId = await profileIdByPhone(phone);
    expect(userId, 'account created').not.toBeNull();
    const ms = await membershipsOf(userId!);
    expect(ms.map((m) => m.center_id), 'exactly one membership, at this center').toEqual([center.id]);
    expect(await auditActions(ms[0]!.id), 'exactly one audit row').toEqual(['member.created']);
  });

  test('UX-AC-11 double click on Record subscription → 1 grant, 1 audit row, busy "Recording…"', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    const order = orderId();
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, button(main(page), 'Record subscription'), `Record subscription for ${m.name}`);
    await d.getByLabel('Credits', { exact: true }).fill('7');
    await d.getByLabel('Order ID', { exact: true }).fill(order);
    const slow = await slowServerActions(page);
    try {
      await button(d, 'Record subscription').dblclick();
      await expectBusy(d, 'Recording…');
      await expect(toastExact(page, `7 credits added for ${m.name} (order ${order}).`)).toHaveCount(1, { timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(slow.sent.length, 'exactly one server action request').toBe(1);
    } finally {
      await slow.stop();
    }
    const entries = await ledgerOf(m.membershipId);
    expect(entries.map((e) => [e.entry_type, e.quantity, e.order_ref]), 'exactly one grant').toEqual([['grant', 7, order]]);
    expect(await auditActions(entries[0]!.id), 'exactly one audit row').toEqual(['credit.granted']);
  });

  test('UX-AC-11 double Enter on Add opening balance → 1 entry, 1 audit row, busy "Adding…"', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, button(main(page), 'Add opening balance'), `Add opening balance for ${m.name}`);
    const creditsField = d.getByLabel('Credits', { exact: true });
    await creditsField.fill('9');
    await d.getByLabel('Reason', { exact: true }).fill('E2E paper register page 3');
    const slow = await slowServerActions(page);
    try {
      await creditsField.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expectBusy(d, 'Adding…');
      await expect(toastExact(page, `Opening balance of 9 credits added for ${m.name}.`)).toHaveCount(1, { timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(slow.sent.length, 'exactly one server action request').toBe(1);
    } finally {
      await slow.stop();
    }
    const entries = await ledgerOf(m.membershipId);
    expect(entries.map((e) => [e.entry_type, e.quantity]), 'exactly one opening balance').toEqual([['opening_balance', 9]]);
    expect(await auditActions(entries[0]!.id), 'exactly one audit row').toEqual(['credit.opening_balance']);
  });

  test('UX-AC-11 double click on Void entry → 1 void, 1 audit row, busy "Voiding…"', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    const order = orderId();
    await recordPoolGrant({ membershipId: m.membershipId, credits: 6, orderId: order, actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, voidTrigger(page, order), 'Void this subscription?');
    await d.getByLabel('Reason', { exact: true }).fill('E2E double void');
    const slow = await slowServerActions(page);
    try {
      await button(d, 'Void entry').dblclick();
      await expectBusy(d, 'Voiding…');
      await expect(toastExact(page, `Entry voided. 6 credits removed for ${m.name}.`)).toHaveCount(1, { timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(slow.sent.length, 'exactly one server action request').toBe(1);
    } finally {
      await slow.stop();
    }
    const voids = (await ledgerOf(m.membershipId)).filter((e) => e.entry_type === 'grant_void');
    expect(voids.map((e) => e.quantity), 'exactly one void').toEqual([-6]);
    expect(await auditActions(voids[0]!.id), 'exactly one audit row').toEqual(['credit.voided']);
  });

  test('UX-AC-11 double click on Pause membership → 1 status change, 1 audit row, busy "Pausing…"', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, button(main(page), 'Pause membership'), `Pause ${m.name}'s membership at ${center.name}?`);
    await d.getByLabel('Reason', { exact: true }).fill('E2E double pause');
    const slow = await slowServerActions(page);
    try {
      await button(d, 'Pause membership').dblclick();
      await expectBusy(d, 'Pausing…');
      await expect(toastExact(page, `${m.name}'s membership is paused.`)).toHaveCount(1, { timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(slow.sent.length, 'exactly one server action request').toBe(1);
    } finally {
      await slow.stop();
    }
    expect((await membershipState(m.membershipId)).status).toBe('paused');
    expect(await auditActions(m.membershipId), 'attach + exactly one pause').toEqual(['member.attached', 'member.paused']);
  });

  test('UX-AC-11 double Enter on Resume membership → 1 status change, 1 audit row, busy "Resuming…"', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    await setPoolMembershipStatus({ membershipId: m.membershipId, status: 'paused', reason: 'E2E set-up pause', actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, button(main(page), 'Resume membership'), `Resume ${m.name}'s membership at ${center.name}?`);
    await d.getByLabel('Reason', { exact: true }).fill('E2E double resume');
    const confirm = button(d, 'Resume membership');
    const slow = await slowServerActions(page);
    try {
      await confirm.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expectBusy(d, 'Resuming…');
      await expect(toastExact(page, `${m.name}'s membership is active again.`)).toHaveCount(1, { timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(slow.sent.length, 'exactly one server action request').toBe(1);
    } finally {
      await slow.stop();
    }
    expect((await membershipState(m.membershipId)).status).toBe('active');
    expect(await auditActions(m.membershipId), 'attach, set-up pause, exactly one resume').toEqual([
      'member.attached',
      'member.paused',
      'member.resumed',
    ]);
  });

  test('UX-AC-11 double Enter on Edit name → 1 rename, 1 audit row, busy "Saving…"', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    const renamed = `E2E Tmp Member Renamed ${runId()} ${rand()}`;
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, button(main(page), 'Edit name'), 'Edit name');
    const field = d.getByLabel(`Name at ${center.name}`, { exact: true });
    await field.fill(renamed);
    const slow = await slowServerActions(page);
    try {
      await field.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expectBusy(d, 'Saving…');
      await expect(toastExact(page, 'Name updated.')).toHaveCount(1, { timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(slow.sent.length, 'exactly one server action request').toBe(1);
    } finally {
      await slow.stop();
    }
    expect((await membershipState(m.membershipId)).display_name).toBe(renamed);
    expect(await auditActions(m.membershipId), 'attach + exactly one rename').toEqual(['member.attached', 'member.renamed']);
  });

  // ---------- UX-AC-19: each reachable §11 code, exact copy at its location ----------

  test('UX-AC-19 consent_required copy at the consent box ("!"), values kept, nothing sent', async ({ page }) => {
    const phone = await freshPoolPhone();
    const name = `E2E Tmp Member ${runId()} ${rand()} consent`;
    await gotoRoster(page);
    const d = await openDialog(page, button(main(page), '+ Add member'), `Add member at ${center.name}`);
    await d.getByLabel('Full name', { exact: true }).fill(name);
    await d.getByLabel('Phone', { exact: true }).fill(phone.slice(3));
    const pin = await d.getByLabel('Temporary PIN', { exact: true }).inputValue();
    const watch = watchMutations(page);
    try {
      await button(d, 'Add member').click();
      await expectError(d, 'Confirm that you gave the privacy notice.', d.getByLabel(CONSENT_LABEL));
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent').toEqual([]);
    } finally {
      watch.stop();
    }
    await expect(d.getByLabel('Full name', { exact: true }), 'name kept').toHaveValue(name);
    await expect(d.getByLabel('Phone', { exact: true }), 'phone kept').toHaveValue(phone.slice(3));
    await expect(d.getByLabel('Temporary PIN', { exact: true }), 'PIN kept').toHaveValue(pin);
    expect(await profileIdByPhone(phone), 'no account').toBeNull();
  });

  test('UX-AC-19 already_member copy in the Add dialog alert ("!") + Open member, values kept, nothing written', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    const typed = `E2E Tmp Member ${runId()} ${rand()} again`;
    await gotoRoster(page);
    const d = await openDialog(page, button(main(page), '+ Add member'), `Add member at ${center.name}`);
    await d.getByLabel('Full name', { exact: true }).fill(typed);
    await d.getByLabel('Phone', { exact: true }).fill(m.phoneE164.slice(3));
    await d.getByLabel(CONSENT_LABEL).check();
    await button(d, 'Add member').click();
    await expectAlert(d, `This phone already belongs to a member at ${center.name}.`);
    await expect(d.getByRole('link', { name: 'Open member', exact: true })).toHaveAttribute('href', `/console/members/${m.membershipId}`);
    await expect(d.getByLabel('Full name', { exact: true }), 'name kept').toHaveValue(typed);
    await expect(d.getByLabel('Phone', { exact: true }), 'phone kept').toHaveValue(m.phoneE164.slice(3));
    expect((await membershipsOf(m.userId)).map((x) => x.id), 'no second membership').toEqual([m.membershipId]);
    expect(await auditActions(m.membershipId), 'no audit row').toEqual(['member.attached']);
    expect((await membershipState(m.membershipId)).display_name, 'name unchanged').toBe(m.name);
  });

  test('UX-AC-19 invalid_name copy under Full name and under Name at <center> ("!"), values kept, nothing sent', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    await gotoRoster(page);
    let d = await openDialog(page, button(main(page), '+ Add member'), `Add member at ${center.name}`);
    const watch = watchMutations(page);
    try {
      const full = d.getByLabel('Full name', { exact: true });
      await full.fill('A');
      await d.getByLabel('Phone', { exact: true }).fill('9000060000');
      await d.getByLabel(CONSENT_LABEL).check();
      await button(d, 'Add member').click();
      await expectError(d, INVALID_NAME, full);
      await expect(full, 'value kept').toHaveValue('A');
      await button(d, 'Cancel').click();
      await expect(d).toHaveCount(0);

      await openDetail(page, m.membershipId, m.name);
      d = await openDialog(page, button(main(page), 'Edit name'), 'Edit name');
      const field = d.getByLabel(`Name at ${center.name}`, { exact: true });
      await field.fill('B');
      await button(d, 'Save').click();
      await expectError(d, INVALID_NAME, field);
      await expect(field, 'value kept').toHaveValue('B');
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent').toEqual([]);
    } finally {
      watch.stop();
    }
    expect((await membershipState(m.membershipId)).display_name).toBe(m.name);
  });

  test('UX-AC-19 invalid_quantity / invalid_order_id copy under the field ("!"), values kept, nothing sent', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    await openDetail(page, m.membershipId, m.name);
    const watch = watchMutations(page);
    try {
      let d = await openDialog(page, button(main(page), 'Record subscription'), `Record subscription for ${m.name}`);
      const credits = d.getByLabel('Credits', { exact: true });
      const order = d.getByLabel('Order ID', { exact: true });
      await credits.fill('0');
      await order.fill('   ');
      await button(d, 'Record subscription').click();
      await expect(d.getByRole('alert').filter({ hasText: 'Fix 2 fields to continue.' })).toHaveCount(1);
      await expectError(d, GRANT_QTY, credits);
      await expectError(d, INVALID_ORDER, order);
      await expect(credits, 'credits kept').toHaveValue('0');
      await expect(order, 'order ID kept').toHaveValue('   ');
      await expect(credits, 'focus to the first invalid field').toBeFocused();
      await button(d, 'Cancel').click();
      await expect(d).toHaveCount(0);

      d = await openDialog(page, button(main(page), 'Add opening balance'), `Add opening balance for ${m.name}`);
      const obCredits = d.getByLabel('Credits', { exact: true });
      await obCredits.fill('201');
      await d.getByLabel('Reason', { exact: true }).fill('E2E paper register page 4');
      await button(d, 'Add opening balance').click();
      await expectError(d, OB_QTY, obCredits);
      await expect(obCredits, 'credits kept').toHaveValue('201');
      await expect(d.getByLabel('Reason', { exact: true }), 'reason kept').toHaveValue('E2E paper register page 4');
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent').toEqual([]);
    } finally {
      watch.stop();
    }
    expect(await ledgerOf(m.membershipId)).toEqual([]);
  });

  test('UX-AC-19 order_id_taken copy under Order ID ("!"), values kept', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    const order = orderId();
    await recordPoolGrant({ membershipId: m.membershipId, credits: 4, orderId: order, actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, button(main(page), 'Record subscription'), `Record subscription for ${m.name}`);
    const credits = d.getByLabel('Credits', { exact: true });
    const orderField = d.getByLabel('Order ID', { exact: true });
    await credits.fill('8');
    await orderField.fill(order);
    await button(d, 'Record subscription').click();
    await expectError(
      d,
      `Order ID ${order} is already recorded at ${center.name}. Check the receipt. If the earlier entry was wrong, void it first.`,
      orderField,
    );
    await expect(credits, 'credits kept').toHaveValue('8');
    await expect(orderField, 'order ID kept').toHaveValue(order);
    expect((await ledgerOf(m.membershipId)).length, 'nothing written').toBe(1);
  });

  test('UX-AC-19 opening_balance_exists copy in the dialog alert ("!"), values kept, page refreshed behind', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, button(main(page), 'Add opening balance'), `Add opening balance for ${m.name}`);
    await d.getByLabel('Credits', { exact: true }).fill('5');
    await d.getByLabel('Reason', { exact: true }).fill('E2E paper register page 5');
    // another admin adds one while the dialog is open
    await recordPoolOpeningBalance({ membershipId: m.membershipId, credits: 11, reason: 'E2E paper register page 6', actorId: paId });
    await button(d, 'Add opening balance').click();
    await expectAlert(d, `${m.name} already has an opening balance at ${center.name}. Void it first to enter a different amount.`);
    await expect(d.getByLabel('Credits', { exact: true }), 'credits kept').toHaveValue('5');
    await expect(d.getByLabel('Reason', { exact: true }), 'reason kept').toHaveValue('E2E paper register page 5');
    await button(d, 'Cancel').click();
    await expect(d).toHaveCount(0);
    await expect(button(main(page), 'Add opening balance'), 'page refreshed: the button is gone').toHaveCount(0);
    const obs = (await ledgerOf(m.membershipId)).filter((e) => e.entry_type === 'opening_balance');
    expect(obs.map((e) => e.quantity), 'only the other admin\'s opening balance').toEqual([11]);
  });

  test('UX-AC-19 already_voided: info toast (no "!"), dialog closes, history shows the voided tag', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    const order = orderId();
    const entry = await recordPoolGrant({ membershipId: m.membershipId, credits: 3, orderId: order, actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    const d = await openDialog(page, voidTrigger(page, order), 'Void this subscription?');
    await d.getByLabel('Reason', { exact: true }).fill('E2E late void');
    await voidPoolEntry({ entryId: entry, reason: 'E2E voided elsewhere', actorId: paId });
    await button(d, 'Void entry').click();
    await expectInfoToast(page, ALREADY_VOIDED);
    await expect(d, 'dialog closes').toHaveCount(0);
    const original = historyRows(page).filter({ hasText: new RegExp(`${esc(order)}(?!\\d)`) }).filter({ hasNotText: 'Subscription voided' });
    await expect(original, 'history refreshed: the original is tagged').toContainText(VOIDED_TAG);
    expect((await ledgerOf(m.membershipId)).filter((e) => e.entry_type === 'grant_void').length, 'one void only').toBe(1);
  });

  test('UX-AC-19 no_change (pause, resume): info toast (no "!"), page shows the current state', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    await openDetail(page, m.membershipId, m.name);
    let d = await openDialog(page, button(main(page), 'Pause membership'), `Pause ${m.name}'s membership at ${center.name}?`);
    await d.getByLabel('Reason', { exact: true }).fill('E2E pause twice');
    await setPoolMembershipStatus({ membershipId: m.membershipId, status: 'paused', reason: 'E2E paused elsewhere', actorId: paId });
    await button(d, 'Pause membership').click();
    await expectInfoToast(page, `${m.name}'s membership is already paused.`);
    await expect(d).toHaveCount(0);
    await expect(main(page)).toContainText(/‖\s*Paused/);

    d = await openDialog(page, button(main(page), 'Resume membership'), `Resume ${m.name}'s membership at ${center.name}?`);
    await d.getByLabel('Reason', { exact: true }).fill('E2E resume twice');
    await setPoolMembershipStatus({ membershipId: m.membershipId, status: 'active', reason: 'E2E resumed elsewhere', actorId: paId });
    await button(d, 'Resume membership').click();
    await expectInfoToast(page, `${m.name}'s membership is already active.`);
    await expect(d).toHaveCount(0);
    await expect(main(page)).toContainText(/●\s*Active/);
    expect(await auditActions(m.membershipId), 'only the two set-up changes').toEqual(['member.attached', 'member.paused', 'member.resumed']);
  });

  test('UX-AC-19 reason_required copy under Reason ("!") on Void, Opening balance and Pause, values kept, nothing sent', async ({ page }) => {
    const m = await poolMemberAt(center, paId);
    const order = orderId();
    await recordPoolGrant({ membershipId: m.membershipId, credits: 2, orderId: order, actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    const watch = watchMutations(page);
    try {
      let d = await openDialog(page, voidTrigger(page, order), 'Void this subscription?');
      let reason = d.getByLabel('Reason', { exact: true });
      await reason.fill('ab');
      await button(d, 'Void entry').click();
      await expectError(d, REASON_REQUIRED, reason);
      await expect(reason, 'reason kept').toHaveValue('ab');
      await button(d, 'Cancel').click();
      await expect(d).toHaveCount(0);

      d = await openDialog(page, button(main(page), 'Add opening balance'), `Add opening balance for ${m.name}`);
      reason = d.getByLabel('Reason', { exact: true });
      await d.getByLabel('Credits', { exact: true }).fill('6');
      await reason.fill('ab');
      await button(d, 'Add opening balance').click();
      await expectError(d, REASON_REQUIRED, reason);
      await expect(d.getByLabel('Credits', { exact: true }), 'credits kept').toHaveValue('6');
      await button(d, 'Cancel').click();
      await expect(d).toHaveCount(0);

      d = await openDialog(page, button(main(page), 'Pause membership'), `Pause ${m.name}'s membership at ${center.name}?`);
      reason = d.getByLabel('Reason', { exact: true });
      await reason.fill('ab');
      await button(d, 'Pause membership').click();
      await expectError(d, REASON_REQUIRED, reason);
      await expect(reason, 'reason kept').toHaveValue('ab');
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent').toEqual([]);
    } finally {
      watch.stop();
    }
    expect((await ledgerOf(m.membershipId)).length).toBe(1);
  });

  // ---------- UX-AC-19: center deactivated mid-dialog (platform admin → center_inactive) ----------

  type MidDialog = {
    name: string;
    /** Set-up, open the dialog and fill valid values; returns the dialog, its submit label and a "kept" check. */
    open: (page: Page) => Promise<{ d: Locator; submit: string; kept: () => Promise<void>; unchanged: () => Promise<void> }>;
  };

  const MID_DIALOG: MidDialog[] = [
    {
      name: 'Add member',
      open: async (page) => {
        const phone = await freshPoolPhone();
        const name = `E2E Tmp Member ${runId()} ${rand()} inactive`;
        await gotoRoster(page);
        const d = await openDialog(page, button(main(page), '+ Add member'), `Add member at ${center.name}`);
        await d.getByLabel('Full name', { exact: true }).fill(name);
        await d.getByLabel('Phone', { exact: true }).fill(phone.slice(3));
        await d.getByLabel(CONSENT_LABEL).check();
        return {
          d,
          submit: 'Add member',
          kept: async () => {
            await expect(d.getByLabel('Full name', { exact: true })).toHaveValue(name);
            await expect(d.getByLabel('Phone', { exact: true })).toHaveValue(phone.slice(3));
          },
          unchanged: async () => expect(await profileIdByPhone(phone), 'no account created').toBeNull(),
        };
      },
    },
    {
      name: 'Record subscription',
      open: async (page) => {
        const m = await poolMemberAt(center, paId);
        const order = orderId();
        await openDetail(page, m.membershipId, m.name);
        const d = await openDialog(page, button(main(page), 'Record subscription'), `Record subscription for ${m.name}`);
        await d.getByLabel('Credits', { exact: true }).fill('12');
        await d.getByLabel('Order ID', { exact: true }).fill(order);
        return {
          d,
          submit: 'Record subscription',
          kept: async () => {
            await expect(d.getByLabel('Credits', { exact: true })).toHaveValue('12');
            await expect(d.getByLabel('Order ID', { exact: true })).toHaveValue(order);
          },
          unchanged: async () => expect(await ledgerOf(m.membershipId)).toEqual([]),
        };
      },
    },
    {
      name: 'Add opening balance',
      open: async (page) => {
        const m = await poolMemberAt(center, paId);
        await openDetail(page, m.membershipId, m.name);
        const d = await openDialog(page, button(main(page), 'Add opening balance'), `Add opening balance for ${m.name}`);
        await d.getByLabel('Credits', { exact: true }).fill('13');
        await d.getByLabel('Reason', { exact: true }).fill('E2E paper register page 7');
        return {
          d,
          submit: 'Add opening balance',
          kept: async () => {
            await expect(d.getByLabel('Credits', { exact: true })).toHaveValue('13');
            await expect(d.getByLabel('Reason', { exact: true })).toHaveValue('E2E paper register page 7');
          },
          unchanged: async () => expect(await ledgerOf(m.membershipId)).toEqual([]),
        };
      },
    },
    {
      name: 'Void',
      open: async (page) => {
        const m = await poolMemberAt(center, paId);
        const order = orderId();
        await recordPoolGrant({ membershipId: m.membershipId, credits: 5, orderId: order, actorId: paId });
        await openDetail(page, m.membershipId, m.name);
        const d = await openDialog(page, voidTrigger(page, order), 'Void this subscription?');
        await d.getByLabel('Reason', { exact: true }).fill('E2E void at inactive');
        return {
          d,
          submit: 'Void entry',
          kept: async () => expect(d.getByLabel('Reason', { exact: true })).toHaveValue('E2E void at inactive'),
          unchanged: async () => expect((await ledgerOf(m.membershipId)).map((e) => e.entry_type)).toEqual(['grant']),
        };
      },
    },
    {
      name: 'Pause',
      open: async (page) => {
        const m = await poolMemberAt(center, paId);
        await openDetail(page, m.membershipId, m.name);
        const d = await openDialog(page, button(main(page), 'Pause membership'), `Pause ${m.name}'s membership at ${center.name}?`);
        await d.getByLabel('Reason', { exact: true }).fill('E2E pause at inactive');
        return {
          d,
          submit: 'Pause membership',
          kept: async () => expect(d.getByLabel('Reason', { exact: true })).toHaveValue('E2E pause at inactive'),
          unchanged: async () => expect((await membershipState(m.membershipId)).status).toBe('active'),
        };
      },
    },
    {
      name: 'Resume',
      open: async (page) => {
        const m = await poolMemberAt(center, paId);
        await setPoolMembershipStatus({ membershipId: m.membershipId, status: 'paused', reason: 'E2E set-up pause', actorId: paId });
        await openDetail(page, m.membershipId, m.name);
        const d = await openDialog(page, button(main(page), 'Resume membership'), `Resume ${m.name}'s membership at ${center.name}?`);
        await d.getByLabel('Reason', { exact: true }).fill('E2E resume at inactive');
        return {
          d,
          submit: 'Resume membership',
          kept: async () => expect(d.getByLabel('Reason', { exact: true })).toHaveValue('E2E resume at inactive'),
          unchanged: async () => expect((await membershipState(m.membershipId)).status).toBe('paused'),
        };
      },
    },
    {
      name: 'Edit name',
      open: async (page) => {
        const m = await poolMemberAt(center, paId);
        const renamed = `E2E Tmp Member Renamed ${runId()} ${rand()}`;
        await openDetail(page, m.membershipId, m.name);
        const d = await openDialog(page, button(main(page), 'Edit name'), 'Edit name');
        await d.getByLabel(`Name at ${center.name}`, { exact: true }).fill(renamed);
        return {
          d,
          submit: 'Save',
          kept: async () => expect(d.getByLabel(`Name at ${center.name}`, { exact: true })).toHaveValue(renamed),
          unchanged: async () => expect((await membershipState(m.membershipId)).display_name).toBe(m.name),
        };
      },
    },
  ];

  for (const c of MID_DIALOG) {
    test(`UX-AC-19 center_inactive mid-dialog (platform admin): ${c.name} → "!" copy in the dialog, values kept, nothing written`, async ({ page }) => {
      const o = await c.open(page);
      await setCenterActive(center.id, false);
      await button(o.d, o.submit).click();
      await expectAlert(o.d, inactiveCopy(center.name));
      await expect(o.d, 'dialog stays open').toBeVisible();
      await o.kept();
      await o.unchanged();
    });
  }

  // ---------- UX-AC-20: offline (platform admin at a throwaway center; dialogs opened, never submitted online) ----------

  async function goOffline(context: BrowserContext, page: Page) {
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(offlineBanner(page), '"No connection" banner').toBeVisible();
  }

  async function goOnline(context: BrowserContext, page: Page) {
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  }

  test('UX-AC-20 member detail offline: banner; Record subscription, Add opening balance, Edit name, Pause, Reset PIN and Void disabled', async ({
    context,
    page,
  }) => {
    const m = await poolMemberAt(center, paId);
    const order = orderId();
    await recordPoolGrant({ membershipId: m.membershipId, credits: 2, orderId: order, actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    const controls = [
      button(main(page), 'Record subscription'),
      button(main(page), 'Add opening balance'),
      button(main(page), 'Edit name'),
      button(main(page), 'Pause membership'),
      main(page).getByRole('button', { name: /^Reset PIN\b/ }),
      voidTrigger(page, order),
    ];
    for (const c of controls) await expect(c, 'enabled online').toBeEnabled();
    await goOffline(context, page);
    for (const c of controls) await expect(c, 'disabled offline').toBeDisabled();
    await expect(page.getByRole('heading', { level: 1 }), 'page stays').toContainText(m.name);
    await goOnline(context, page);
    for (const c of controls) await expect(c, 'enabled again online').toBeEnabled();
  });

  type OfflineDialog = { name: string; open: (page: Page, m: PoolMembership, order: string) => Promise<{ d: Locator; submit: string; values: [Locator, string][] }> };

  const OFFLINE_DIALOGS: OfflineDialog[] = [
    {
      name: 'Add member',
      open: async (page) => {
        await gotoRoster(page);
        const d = await openDialog(page, button(main(page), '+ Add member'), `Add member at ${center.name}`);
        const name = d.getByLabel('Full name', { exact: true });
        const phone = d.getByLabel('Phone', { exact: true });
        await name.fill('E2E Tmp offline member');
        await phone.fill('9000060000');
        await d.getByLabel(CONSENT_LABEL).check();
        return { d, submit: 'Add member', values: [[name, 'E2E Tmp offline member'], [phone, '9000060000']] };
      },
    },
    {
      name: 'Record subscription',
      open: async (page, m) => {
        const d = await openDialog(page, button(main(page), 'Record subscription'), `Record subscription for ${m.name}`);
        const credits = d.getByLabel('Credits', { exact: true });
        const order = d.getByLabel('Order ID', { exact: true });
        await credits.fill('10');
        await order.fill('E2E-ORDER-OFFLINE-1');
        return { d, submit: 'Record subscription', values: [[credits, '10'], [order, 'E2E-ORDER-OFFLINE-1']] };
      },
    },
    {
      name: 'Add opening balance',
      open: async (page, m) => {
        const d = await openDialog(page, button(main(page), 'Add opening balance'), `Add opening balance for ${m.name}`);
        const credits = d.getByLabel('Credits', { exact: true });
        const reason = d.getByLabel('Reason', { exact: true });
        await credits.fill('14');
        await reason.fill('E2E offline reason');
        return { d, submit: 'Add opening balance', values: [[credits, '14'], [reason, 'E2E offline reason']] };
      },
    },
    {
      name: 'Edit name',
      open: async (page) => {
        const d = await openDialog(page, button(main(page), 'Edit name'), 'Edit name');
        const field = d.getByLabel(`Name at ${center.name}`, { exact: true });
        await field.fill('E2E Tmp offline name');
        return { d, submit: 'Save', values: [[field, 'E2E Tmp offline name']] };
      },
    },
    {
      name: 'Pause',
      open: async (page, m) => {
        const d = await openDialog(page, button(main(page), 'Pause membership'), `Pause ${m.name}'s membership at ${center.name}?`);
        const reason = d.getByLabel('Reason', { exact: true });
        await reason.fill('E2E offline reason');
        return { d, submit: 'Pause membership', values: [[reason, 'E2E offline reason']] };
      },
    },
    {
      name: 'Void',
      open: async (page, _m, order) => {
        const d = await openDialog(page, voidTrigger(page, order), 'Void this subscription?');
        const reason = d.getByLabel('Reason', { exact: true });
        await reason.fill('E2E offline reason');
        return { d, submit: 'Void entry', values: [[reason, 'E2E offline reason']] };
      },
    },
    {
      name: 'Reset PIN',
      open: async (page, m) => {
        const d = await openDialog(page, main(page).getByRole('button', { name: /^Reset PIN\b/ }), `Reset PIN for ${m.name}?`);
        const reason = d.getByLabel('Reason', { exact: true });
        await reason.fill('E2E offline reason');
        const pin = d.getByLabel('Temporary PIN', { exact: true });
        return { d, submit: 'Reset PIN', values: [[reason, 'E2E offline reason'], [pin, await pin.inputValue()]] };
      },
    },
  ];

  for (const c of OFFLINE_DIALOGS) {
    test(`UX-AC-20 ${c.name} dialog offline: banner, submit disabled, values kept, a submit sends nothing`, async ({ context, page }) => {
      const m = await poolMemberAt(center, paId);
      const order = orderId();
      await recordPoolGrant({ membershipId: m.membershipId, credits: 2, orderId: order, actorId: paId });
      if (c.name !== 'Add member') await openDetail(page, m.membershipId, m.name);
      const { d, submit, values } = await c.open(page, m, order);
      const submitButton = button(d, submit);
      await expect(submitButton, 'enabled online with valid values').toBeEnabled();

      await goOffline(context, page);
      await expect(submitButton, `${submit} disabled offline`).toBeDisabled();
      const watch = watchMutations(page);
      try {
        // a form submit that bypasses the disabled button (Enter in a field) must still send nothing
        await d.locator('form').evaluate((f) => (f as HTMLFormElement).requestSubmit());
        await page.waitForTimeout(500);
        expect(watch.seen, 'nothing sent offline').toEqual([]);
      } finally {
        watch.stop();
      }
      await expect(d, 'dialog stays open').toBeVisible();
      for (const [field, value] of values) await expect(field, 'value kept offline').toHaveValue(value);

      await goOnline(context, page);
      await expect(submitButton, 'enabled again online').toBeEnabled();
      for (const [field, value] of values) await expect(field, 'value kept after reconnect').toHaveValue(value);
      await button(d, 'Cancel').click();
      await expect(d).toHaveCount(0);
      expect((await ledgerOf(m.membershipId)).length, 'nothing written').toBe(1);
      expect((await membershipState(m.membershipId)).status).toBe('active');
      expect(await mustChangePin(m.userId), 'no reset').toBe(false);
    });
  }
});

// ======================= UX-AC-20 roster offline: fixture center admin …0003 (read-only) =======================

test.describe('Members roster offline: center admin …0003 at E2E Center (storageState, read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-20 roster offline: banner, "+ Add member" and Search disabled, table stays', async ({ context, page }) => {
    await gotoRoster(page);
    const add = button(main(page), '+ Add member');
    const search = page.getByRole('searchbox', { name: 'Search members' });
    const searchButton = button(main(page), 'Search');
    const table = main(page).getByRole('table');
    await expect(table).toBeVisible();
    for (const c of [add, search, searchButton]) await expect(c, 'enabled online').toBeEnabled();
    await expect(offlineBanner(page), 'no banner online').toHaveCount(0);

    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(offlineBanner(page), '"No connection" banner').toBeVisible();
    for (const c of [add, search, searchButton]) await expect(c, 'disabled offline').toBeDisabled();
    await expect(table, 'table stays').toBeVisible();
    await expect(table).toContainText('E2E Member');

    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await expect(offlineBanner(page)).toHaveCount(0);
    for (const c of [add, search, searchButton]) await expect(c, 'enabled again online').toBeEnabled();
  });
});

// ======================= forbidden mid-dialog: pool center admin, signed in through the console =======================

test.describe('Member errors: pool center admin (forbidden mid-dialog)', () => {
  let home: ThrowawayCenter;
  let paId: string;
  let caId: string;
  let caState: string;

  test.beforeAll(async ({ browser }) => {
    if (!hasServiceKey()) return;
    await pinLoginBudget.prepare(1);
    paId = await fixtureUserId(PHONES.platformAdmin);
    home = await createThrowawayCenter();
    const admin = await createPoolMember({ role: 'center_admin', centerId: home.id });
    caId = admin.id;
    caState = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), `wp-errors-ca-${runId()}-${Math.floor(Math.random() * 1e6)}.json`);
    const context = await browser.newContext({ storageState: STORAGE });
    try {
      const page = await context.newPage();
      expect(await signInPaced(page, admin.local, pinLoginBudget), 'pool center admin signs in to the console').toBe('console');
      await context.storageState({ path: caState });
    } finally {
      await context.close();
    }
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  /**
   * A fresh throwaway center X where the pool admin is center admin (role id returned) and a pool member is attached
   * by …0004; a page signed in as the pool admin with X active.
   */
  async function setup(browser: Browser) {
    const x = await createThrowawayCenter();
    const roleId = await assignRole(caId, 'center_admin', x.id);
    const m = await poolMemberAt(x, paId);
    const context = await browser.newContext({ storageState: caState });
    await setActiveCenterCookie(context, x.id);
    const page = await context.newPage();
    await openDetail(page, m.membershipId, m.name);
    return { x, roleId, m, context, page };
  }

  async function expectForbiddenWithReload(page: Page, d: Locator) {
    await expectAlert(d, FORBIDDEN);
    const reload = button(d, 'Reload');
    await expect(reload, '"Reload" offered').toBeVisible();
    await reload.click();
    await expect(dialog(page), 'Reload closes the dialog').toHaveCount(0);
  }

  test('UX-AC-19 forbidden mid-dialog: center admin role revoked → "!" forbidden copy + Reload (Record subscription), values kept, nothing written', async ({
    browser,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { roleId, m, context, page } = await setup(browser);
    try {
      const order = orderId();
      const d = await openDialog(page, button(main(page), 'Record subscription'), `Record subscription for ${m.name}`);
      await d.getByLabel('Credits', { exact: true }).fill('15');
      await d.getByLabel('Order ID', { exact: true }).fill(order);
      await revokeRole(roleId);
      await button(d, 'Record subscription').click();
      await expectAlert(d, FORBIDDEN);
      await expect(d.getByLabel('Credits', { exact: true }), 'credits kept').toHaveValue('15');
      await expect(d.getByLabel('Order ID', { exact: true }), 'order ID kept').toHaveValue(order);
      await expectForbiddenWithReload(page, d);
      expect(await ledgerOf(m.membershipId), 'nothing written').toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('UX-AC-19 forbidden mid-dialog: center deactivated, center admin → "!" forbidden copy + Reload (Pause; center_inactive is platform-admin only)', async ({
    browser,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { x, m, context, page } = await setup(browser);
    try {
      const d = await openDialog(page, button(main(page), 'Pause membership'), `Pause ${m.name}'s membership at ${x.name}?`);
      await d.getByLabel('Reason', { exact: true }).fill('E2E pause at deactivated');
      await setCenterActive(x.id, false);
      await button(d, 'Pause membership').click();
      await expectAlert(d, FORBIDDEN);
      await expect(d, 'never the center-admin inactive copy here (SQL answers forbidden)').not.toContainText(`${x.name} is inactive.`);
      await expect(d.getByLabel('Reason', { exact: true }), 'reason kept').toHaveValue('E2E pause at deactivated');
      await expectForbiddenWithReload(page, d);
      expect((await membershipState(m.membershipId)).status, 'nothing written').toBe('active');
    } finally {
      await context.close();
    }
  });

  test('UX-AC-19 Reset PIN (member): O-2 changes mid-dialog (member becomes staff elsewhere) → "!" forbidden copy + Reload, nothing reset', async ({
    browser,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { m, context, page } = await setup(browser);
    try {
      const elsewhere = await createThrowawayCenter();
      const d = await openDialog(page, main(page).getByRole('button', { name: /^Reset PIN\b/ }), `Reset PIN for ${m.name}?`);
      await d.getByLabel('Reason', { exact: true }).fill('E2E reset O-2 changed');
      const pin = await d.getByLabel('Temporary PIN', { exact: true }).inputValue();
      await assignRole(m.userId, 'staff', elsewhere.id);
      await button(d, 'Reset PIN').click();
      await expectAlert(d, FORBIDDEN);
      await expect(d, 'no other center named').not.toContainText(elsewhere.name);
      await expect(d.getByLabel('Reason', { exact: true }), 'reason kept').toHaveValue('E2E reset O-2 changed');
      await expect(d.getByLabel('Temporary PIN', { exact: true }), 'PIN kept').toHaveValue(pin);
      await expectForbiddenWithReload(page, d);
      expect(await mustChangePin(m.userId), 'nothing reset').toBe(false);
      expect((await auditRowsFor(m.userId)).filter((a) => a.action === 'account.pin_reset'), 'no reset audit row').toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('UX-AC-19 Reset PIN (member): center deactivated mid-dialog → "!" forbidden copy + Reload, nothing reset (center_inactive unreachable here)', async ({
    browser,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const { x, m, context, page } = await setup(browser);
    try {
      const d = await openDialog(page, main(page).getByRole('button', { name: /^Reset PIN\b/ }), `Reset PIN for ${m.name}?`);
      await d.getByLabel('Reason', { exact: true }).fill('E2E reset at deactivated');
      await setCenterActive(x.id, false);
      await button(d, 'Reset PIN').click();
      await expectAlert(d, FORBIDDEN);
      await expect(d.getByLabel('Reason', { exact: true }), 'reason kept').toHaveValue('E2E reset at deactivated');
      await expectForbiddenWithReload(page, d);
      expect(await mustChangePin(m.userId), 'nothing reset').toBe(false);
      expect((await auditRowsFor(m.userId)).filter((a) => a.action === 'account.pin_reset'), 'no reset audit row').toEqual([]);
    } finally {
      await context.close();
    }
  });
});
