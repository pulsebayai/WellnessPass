// 14-B pw-web helpers (plan-14B B2, W-STAFF): the staff screens of the web app (11-B Queue, centre chooser, sheets).
// Copy is typed from ux.md (§0.4, §0.9, §2, §4) and the built 11-B screens, never imported from the app.
// Data (docs/test-data.md, spec T9 l.815): every write is by fresh member-pool accounts (+91 90000 6xxxx–9xxxx, never
// deleted, D-38): pool staff with a `staff` role and NO membership at a throwaway centre e2e-tmp-<runId>-<n> (so D-41
// never applies), and pool members checked in through the real `member-checkin`. Never a fixture wallet, never E2E
// Center. Every visit a test starts is ended by the test (`endVisits`: cancel WITHOUT refund through the real
// `queue-action`, so no ledger row is written by the clean-up). Service key only (local stack and hosted dev).
// Tap counts (plan-14B B0, recorded from scripts/tests/maestro-taps.test.sh on BASE_14B 1f971a2): staff-queue 9
// (7 state changes + 2 tab switches), member-done-tea 7 (6 + 1), staff-guest 6, staff-takeover 2, staff-cancel-refund 5.
import type { Locator, Page, Request } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { formatToken } from '@wp/domain';
import {
  adminDb,
  assignRole,
  attachPoolMember,
  fixtureUserId,
  recordPoolGrant,
  type ThrowawayCenter,
  type ThrowawayUser,
} from '../../test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember, type CheckInCenter, type CheckInMember } from '../../test-utils/checkin';
import { freshPoolStaff, postQueueAction } from '../../test-utils/queue-action';
import { expect } from './guard';
import { PHONES } from './signin';
import { signInPool, webCheckinCenter, type WebCheckinCenter } from './checkin';

export { freshPoolStaff, postQueueAction };

// ---------- copy / constants ----------

/** OD-5 (owner 23 Dec 21:50): the counter device is a laptop; R21 budget viewport 1366 × 768 CSS px at 100 % zoom. */
export const LAPTOP = { width: 1366, height: 768 } as const;
/** ux §0.2: one centred column. */
export const COLUMN_PX = 600;

/** ux §0.9 titles for the staff screens. */
export const STAFF_TITLES = {
  home: 'Wellness Pass',
  queue: 'Queue · Wellness Pass',
  notServed: 'Not served · Wellness Pass',
} as const;

/** ux §0.4: the Queue's Refresh (visible "Refresh", accessible name = the Queue's refresh label). */
export const QUEUE_REFRESH_LABEL = 'Refresh queue';
export const CHOOSER_H1 = 'Choose your center';
export const ACCESS_ENDED = 'Your staff access has ended. Ask your center admin if this is wrong.';

/** Recorded B0 totals of maestro-taps.test.sh (plan-14B P-B7: measured, not re-pinned). */
export const MAESTRO_TAPS = {
  staffQueue: { total: 9, stateChanges: 7, switches: 2 },
  memberDoneTea: { total: 7, stateChanges: 6, switches: 1 },
  staffGuest: 6,
  staffTakeover: 2,
} as const;

export const tokenText = (n: number) => formatToken(n);
/** "0 1 2": the spoken token in accessible names (QueuePrimary, Take over). */
export const tokenSpoken = (n: number) => formatToken(n).split('').join(' ');

// ---------- locators ----------

export const tab = (page: Page, kind: 'tea' | 'shake' | 'postserve'): Locator => page.getByTestId(`queue-tab-${kind}`);
export const action = (page: Page, kind: 'tea' | 'shake', n: number): Locator => page.getByTestId(`queue-action-${kind}-${tokenText(n)}`);
export const card = (page: Page, kind: 'tea' | 'shake', n: number): Locator => page.getByTestId(`queue-card-${kind}-${tokenText(n)}`);
export const postServeAction = (page: Page, n: number): Locator => page.getByTestId(`postserve-action-${tokenText(n)}`);
export const postServeCard = (page: Page, n: number): Locator => page.getByTestId(`postserve-card-${tokenText(n)}`);
export const filter = (page: Page, v: 'mine' | 'all'): Locator => page.getByTestId(`queue-filter-${v}`);
/** The Queue's web Refresh (WebRefreshButton's own test id, ux §7; reused, not new). */
export const queueRefresh = (page: Page): Locator => page.getByTestId('web-refresh-button');

/** Waits until the primary of a card shows `label` (its accessible name "<label>, token 0 1 2") and is enabled. */
export async function expectPrimary(page: Page, kind: 'tea' | 'shake', n: number, label: string): Promise<void> {
  const b = action(page, kind, n);
  await expect(b, `${kind} ${tokenText(n)}: "${label}"`).toHaveAccessibleName(`${label}, token ${tokenSpoken(n)}`, { timeout: 15_000 });
  await expect(b).toBeEnabled({ timeout: 10_000 });
}

/**
 * Moves the keyboard focus to `target` and waits until it holds it. A `focus()` can land while a re-render or the
 * counter list's `inert` (R23) is still settling after a poll or a tab switch, leaving focus elsewhere so the next key
 * press activates nothing (run 51579304046, WebKit). Retries the focus only; it never presses a key.
 */
export async function focusOn(target: Locator): Promise<void> {
  await expect(async () => {
    await target.focus();
    await expect(target).toBeFocused({ timeout: 500 });
  }, 'the target takes the keyboard focus').toPass({ timeout: 10_000 });
}

// ---------- data ----------

export type StaffCenter = WebCheckinCenter | CheckInCenter;

/** Fixture platform admin id (the actor that attaches and grants pool members at throwaway centres). */
export async function platformAdminId(): Promise<string> {
  return fixtureUserId(PHONES.platformAdmin);
}

/** A throwaway centre with one item per group (preselected on 1-item groups), or two per group (`rich`). */
export async function staffCenter(o: { rich?: boolean } = {}): Promise<StaffCenter> {
  return o.rich ? webCheckinCenter() : checkinCenter();
}

/** Adds "With ice" / "Without ice" (`shake_ice`, D-68) to a throwaway centre; returns their ids by label. */
export async function addIce(center: ThrowawayCenter): Promise<Record<string, string>> {
  if (!center.slug.startsWith('e2e-tmp-')) throw new Error('staff helper: ice items only at throwaway centres');
  const out: Record<string, string> = {};
  for (const [code, label, sort] of [['with-ice', 'With ice', 1], ['without-ice', 'Without ice', 2]] as const) {
    const { data, error } = await adminDb().rpc('ops_upsert_menu_item', {
      p_center_id: center.id,
      p_kind: 'shake_ice',
      p_code: code,
      p_label: label,
      p_sort_order: sort,
      p_is_active: true,
    });
    if (error || !data) throw new Error(`staff helper: ops_upsert_menu_item (ice) failed: ${error?.message ?? 'no id'}`);
    out[label] = String(data);
  }
  return out;
}

/** A pool member checked in once at `center` (tea queued, shake locked). */
export async function checkedInMember(center: CheckInCenter, actorId: string): Promise<{ member: CheckInMember; visitId: string; tokenNo: number }> {
  const member = await freshCheckInMember({ center, actorId, credits: 2 });
  const a = await checkIn(member);
  return { member, visitId: a.visitId, tokenNo: a.tokenNo };
}

/** Pool staff with a `staff` role at each of `centers` (no membership anywhere). */
export async function poolStaffAt(centers: readonly ThrowawayCenter[]): Promise<ThrowawayUser> {
  const [first, ...rest] = centers;
  if (!first) throw new Error('staff helper: at least one centre');
  const staff = await freshPoolStaff(first);
  for (const c of rest) {
    if (!c.slug.startsWith('e2e-tmp-')) throw new Error('staff helper: roles only at throwaway centres');
    await assignRole(staff.id, 'staff', c.id);
  }
  return staff;
}

/** Pool staff who is also a member at `center` with `credits` (Member view; D-41: nobody writes their own wallet). */
export async function poolStaffMember(center: ThrowawayCenter, actorId: string, credits = 2): Promise<{ staff: ThrowawayUser; membershipId: string }> {
  const staff = await freshPoolStaff(center);
  const membershipId = await attachPoolMember({ user: staff, center, actorId });
  await recordPoolGrant({ membershipId, credits, orderId: `E2E-WEB-STF-${randomUUID().slice(0, 8).toUpperCase()}`, actorId });
  return { staff, membershipId };
}

/** One `queue-action` as `staff` (own session); throws unless 200 ok. */
export async function staffAction(staff: ThrowawayUser, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const a = await postQueueAction(staff, { ...body, idempotencyKey: randomUUID() });
  if (a.status !== 200 || a.body?.ok !== true) throw new Error(`staff helper: ${String(body.action)} → ${a.status} ${String(a.body?.code ?? 'no body')}`);
  return a.body;
}

/** Orders of a visit by kind (service role, read-only). */
export async function ordersByKind(visitId: string): Promise<Record<'tea' | 'shake', { id: string; state: string; owner_id: string | null }>> {
  const { data, error } = await adminDb().from('orders').select('id, kind, state, owner_id').eq('visit_id', visitId);
  if (error) throw new Error(`staff helper: read orders failed: ${error.message}`);
  const out = {} as Record<'tea' | 'shake', { id: string; state: string; owner_id: string | null }>;
  for (const r of data ?? []) out[String(r.kind) as 'tea' | 'shake'] = { id: String(r.id), state: String(r.state), owner_id: r.owner_id == null ? null : String(r.owner_id) };
  return out;
}

/** Status of a visit (service role, read-only). */
export async function visitStatus(visitId: string): Promise<{ status: string; end_reason: string | null }> {
  const { data, error } = await adminDb().from('visits').select('status, end_reason').eq('id', visitId).single();
  if (error || !data) throw new Error(`staff helper: read visit failed: ${error?.message ?? 'no row'}`);
  return { status: String(data.status), end_reason: data.end_reason == null ? null : String(data.end_reason) };
}

/** Active visits at a throwaway centre (service role, read-only). */
export async function activeVisitsAt(centerId: string): Promise<{ id: string; kind: string; token_no: number }[]> {
  const { data, error } = await adminDb().from('visits').select('id, kind, token_no').eq('center_id', centerId).eq('status', 'active');
  if (error) throw new Error(`staff helper: read visits failed: ${error.message}`);
  return (data ?? []).map((r) => ({ id: String(r.id), kind: String(r.kind), token_no: Number(r.token_no) }));
}

/**
 * Clean-up (docs/test-data.md "every test ends the visits it starts"): cancels, WITHOUT refund, every still-active
 * visit at the throwaway centre through the real `queue-action` as `staff` (a staff member there). Never throws for an
 * already-ended visit; safe in `finally`.
 */
export async function endVisits(center: ThrowawayCenter, staff: ThrowawayUser): Promise<void> {
  if (!center.slug.startsWith('e2e-tmp-')) throw new Error('staff helper: clean-up only at throwaway centres');
  for (const v of await activeVisitsAt(center.id)) {
    await postQueueAction(staff, { action: 'cancel', idempotencyKey: randomUUID(), visitId: v.id, reason: 'E2E web staff clean-up', refund: false });
  }
}

// ---------- browser ----------

/** `/` → Sign in as pool staff (one paced pin-login) → the Queue of its one centre (`centerName` in the header). */
export async function signInToQueue(page: Page, staff: ThrowawayUser, centerName: string): Promise<void> {
  await page.goto('/');
  await signInPool(page, staff);
  await expect(tab(page, 'tea'), 'the Queue opens (one centre)').toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(centerName, { exact: true }).first()).toBeVisible();
}

/** `/` → Sign in as pool staff with ≥ 2 centres → "Choose your center". */
export async function signInToChooser(page: Page, staff: ThrowawayUser): Promise<void> {
  await page.goto('/');
  await signInPool(page, staff);
  await expect(page.getByText(CHOOSER_H1, { exact: true })).toBeVisible({ timeout: 20_000 });
}

const path = (r: Request) => {
  try {
    return new URL(r.url()).pathname;
  } catch {
    return '';
  }
};
/** A Queue read (`useStaffQueue`: GET `/rest/v1/staff_queue`). */
export const isStaffQueueRead = (r: Request) => r.method() === 'GET' && path(r).endsWith('/rest/v1/staff_queue');

/**
 * Activation counter (plan-14B B2 "Tap counts", P-B7): wraps `click`/`press` between `start()` and `end()`, the same
 * markers as maestro-taps.test.sh; navigation (`focus()`, Tab) is not an activation. `kinds` keeps the split.
 */
export function counted(page: Page) {
  let on = false;
  const log: { kind: 'state' | 'switch'; what: string }[] = [];
  return {
    start() {
      on = true;
    },
    end() {
      on = false;
    },
    get n() {
      return log.length;
    },
    split() {
      return { state: log.filter((x) => x.kind === 'state').length, switch: log.filter((x) => x.kind === 'switch').length };
    },
    log,
    async click(target: Locator, kind: 'state' | 'switch', what: string) {
      if (on) log.push({ kind, what });
      await target.click();
    },
    /** One key press on the focused element (Enter / Space / arrow) = one activation. */
    async press(key: string, kind: 'state' | 'switch', what: string) {
      if (on) log.push({ kind, what });
      await page.keyboard.press(key);
    },
  };
}

/** What has keyboard focus: test id, role, accessible name, aria-selected / aria-checked. */
export async function focusedInfo(page: Page): Promise<{ testId: string | null; role: string | null; name: string; selected: string | null; checked: string | null }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { testId: null, role: null, name: '', selected: null, checked: null };
    return {
      testId: el.getAttribute('data-testid'),
      role: el.getAttribute('role'),
      name: (el.getAttribute('aria-label') || el.textContent || '').trim(),
      selected: el.getAttribute('aria-selected'),
      checked: el.getAttribute('aria-checked'),
    };
  });
}

/**
 * UX-AC-W2 "every focused element is fully visible": problems with the focused element (none = ok): an ancestor with
 * computed opacity 0 (a hidden counter list), `visibility: hidden`, a zero box, or a box covered by the counter tab bar
 * (`[role="tablist"]`) or outside the viewport.
 */
export async function focusedVisibilityProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return out;
    const name = `${el.getAttribute('data-testid') ?? el.getAttribute('role') ?? el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"`;
    if (el.closest('[inert]')) out.push(`${name}: inside an inert subtree`);
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
      const st = getComputedStyle(n);
      if (st.opacity === '0') {
        out.push(`${name}: under an opacity 0 ancestor (hidden list)`);
        break;
      }
      if (st.visibility === 'hidden') {
        out.push(`${name}: visibility hidden`);
        break;
      }
    }
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) out.push(`${name}: zero box`);
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    if (r.top < -1 || r.bottom > vh + 1 || r.left < -1 || r.right > vw + 1) out.push(`${name}: outside the viewport`);
    const bar = document.querySelector('[role="tablist"]');
    if (bar && !bar.contains(el)) {
      const b = bar.getBoundingClientRect();
      if (r.bottom > b.top + 1 && r.top < b.bottom - 1) out.push(`${name}: under the counter tab bar`);
    }
    return out;
  });
}

/**
 * Presses Tab up to `max` times from the current focus and returns every element focused on the way (test id, role,
 * name) plus the visibility problems seen, so a caller can assert both reachability and UX-AC-W2.
 */
export async function tabWalk(page: Page, max = 40): Promise<{ seen: { testId: string | null; role: string | null; name: string }[]; problems: string[] }> {
  const seen: { testId: string | null; role: string | null; name: string }[] = [];
  const problems: string[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const f = await focusedInfo(page);
    seen.push({ testId: f.testId, role: f.role, name: f.name });
    problems.push(...(await focusedVisibilityProblems(page)));
  }
  return { seen, problems: [...new Set(problems)] };
}

/**
 * UX-AC-W3 (sheets are dialogs): after the sheet opened from the keyboard, focus is on its title (`titleText`), Tab
 * and Shift+Tab stay inside the role=dialog / aria-modal element, Esc closes it and focus returns to `trigger`.
 */
export async function expectDialog(page: Page, o: { titleText: string; trigger: Locator; tabs?: number }): Promise<void> {
  // Wait for focus on the title INSIDE the dialog: a trigger can carry the same text as the title (Queue "More" opens
  // the sheet titled "More"), so the text alone can match the trigger before the sheet moved focus (run 51579304046).
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const a = document.activeElement;
          return {
            text: (a?.textContent ?? '').trim(),
            inDialog: !!a && a !== document.body && !!a.closest('[role="dialog"],[aria-modal="true"]'),
          };
        }),
      { message: `focus on the sheet title "${o.titleText}" inside the dialog`, timeout: 5_000 },
    )
    .toEqual({ text: o.titleText, inDialog: true });
  const inside = () =>
    page.evaluate(() => {
      const a = document.activeElement;
      const d = a?.closest('[role="dialog"],[aria-modal="true"]');
      return !!a && a !== document.body && !!d;
    });
  expect(await inside(), 'the sheet title sits inside a dialog (role=dialog / aria-modal)').toBe(true);
  for (let i = 0; i < (o.tabs ?? 8); i++) {
    await page.keyboard.press('Tab');
    expect(await inside(), `focus stays inside the sheet after Tab #${i + 1}`).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  expect(await inside(), 'focus stays inside the sheet after Shift+Tab').toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="dialog"], [aria-modal="true"]'), 'Esc closes the sheet').toHaveCount(0, { timeout: 5_000 });
  await expect(o.trigger, 'focus returns to the trigger').toBeFocused({ timeout: 5_000 });
}

// ---------- 14-B B3: cancel, refund and Not served (05 B7 CancelSheet / NotServedScreen; 11-B; D-55, D-65) ----------
// Copy typed from the 05/07-B/11 ux decks (as built in CancelSheet.tsx / NotServedScreen.tsx), never imported.

/** Recorded B0 total of maestro-taps.test.sh for staff-cancel-refund (UX-AC-12): ⋯, Cancel visit…, reason, Refund, primary. */
export const STAFF_CANCEL_REFUND_TAPS = 5;
export const CANCEL_COPY = {
  consequence: 'Both drinks leave the queue. The credit stays used unless you refund it.',
  guestConsequence: 'Both drinks leave the queue. Settle any cash with the guest at the counter; nothing is refunded in the app.',
  noAnswer: "We couldn't confirm this change. Try again to check.",
  already: "This visit's credit was already refunded.",
} as const;
export const NOT_SERVED_H1 = 'Not served';
/** ux §0.4: Not served's web Refresh (visible "Refresh", accessible name = the screen's pull-to-refresh label). */
export const NOT_SERVED_REFRESH_LABEL = 'Refresh list';
export const NOT_SERVED_BODY = (center: string) =>
  `Visits at ${center} from the last 7 days where the shake was not served. Refund only if the member should get the credit back.`;

/** A card's "⋯" (the cancel menu trigger). */
export const moreFor = (page: Page, kind: 'tea' | 'shake', n: number): Locator => page.getByTestId(`queue-more-${kind}-${tokenText(n)}`);
export const notServedRow = (page: Page, visitId: string): Locator => page.getByTestId(`not-served-row-${visitId}`);
export const notServedRefunded = (page: Page, visitId: string): Locator => page.getByTestId(`not-served-refunded-${visitId}`);
/** Not served's read (`fetchUnservedVisits`: GET `/rest/v1/staff_unserved_visits`). */
export const isUnservedRead = (r: Request) => r.method() === 'GET' && path(r).endsWith('/rest/v1/staff_unserved_visits');

/** Clicks "⋯" on a card, then "Cancel visit…"; waits for the cancel sheet "Cancel token 012?". */
export async function openCancelSheet(page: Page, kind: 'tea' | 'shake', n: number): Promise<void> {
  await moreFor(page, kind, n).click();
  await page.getByRole('button', { name: 'Cancel visit…', exact: true }).click();
  await expect(page.getByText(`Cancel token ${tokenText(n)}?`, { exact: true })).toBeVisible({ timeout: 10_000 });
}

/** From the Queue: More options → "Not served (refunds)" → the Not served screen (h1 + its body line). */
export async function openNotServed(page: Page, centerName: string): Promise<void> {
  await page.getByRole('button', { name: 'More options', exact: true }).click();
  await page.getByRole('button', { name: 'Not served (refunds)', exact: true }).click();
  await expect(page.getByText(NOT_SERVED_BODY(centerName), { exact: true })).toBeVisible({ timeout: 20_000 });
}

export type VisitLedger = {
  rows: { id: string; entry_type: string; quantity: number; membership_id: string }[];
  notes: { entry_id: string; reason: string | null; actor_id: string; actor_role: string }[];
  audit: { action: string; object_id: string; actor_id: string | null; actor_role: string; reason: string | null; after: Record<string, unknown> | null }[];
};

/**
 * Read-only (service role): every ledger row naming `visitId`, the notes rows of those entries, and the audit rows whose
 * object is the visit or one of those entries (D-55: a refund has a notes row and either `visit.cancelled` with
 * `after.refund_entry_id` or `credit.refunded` naming the entry). Never writes.
 */
export async function visitLedger(visitId: string): Promise<VisitLedger> {
  const db = adminDb();
  const l = await db.from('credit_ledger').select('id, entry_type, quantity, membership_id').eq('visit_id', visitId).order('created_at').order('id');
  if (l.error) throw new Error(`staff helper: read credit_ledger failed: ${l.error.message}`);
  const rows = (l.data ?? []).map((r) => ({ id: String(r.id), entry_type: String(r.entry_type), quantity: Number(r.quantity), membership_id: String(r.membership_id) }));
  const ids = rows.map((r) => r.id);
  let notes: VisitLedger['notes'] = [];
  if (ids.length) {
    const n = await db.from('credit_ledger_notes').select('entry_id, reason, actor_id, actor_role').in('entry_id', ids);
    if (n.error) throw new Error(`staff helper: read credit_ledger_notes failed: ${n.error.message}`);
    notes = (n.data ?? []).map((r) => ({ entry_id: String(r.entry_id), reason: r.reason == null ? null : String(r.reason), actor_id: String(r.actor_id), actor_role: String(r.actor_role) }));
  }
  const a = await db.from('audit_events').select('action, object_id, actor_id, actor_role, reason, after').in('object_id', [visitId, ...ids]).order('id');
  if (a.error) throw new Error(`staff helper: read audit_events failed: ${a.error.message}`);
  const audit = (a.data ?? []).map((r) => ({
    action: String(r.action),
    object_id: String(r.object_id),
    actor_id: r.actor_id == null ? null : String(r.actor_id),
    actor_role: String(r.actor_role),
    reason: r.reason == null ? null : String(r.reason),
    after: (r.after ?? null) as Record<string, unknown> | null,
  }));
  return { rows, notes, audit };
}

/** Visible leaf elements whose whole text is `glyph` (e.g. the cancel sheet's "☐"), split by aria-hidden ancestry. */
export async function glyphHidden(page: Page, glyph: string): Promise<{ exposed: number; hidden: number }> {
  return page.evaluate((g) => {
    let exposed = 0;
    let hidden = 0;
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
      if (el.children.length > 0 || (el.textContent ?? '').trim() !== g) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (el.closest('[aria-hidden="true"]')) hidden += 1;
      else exposed += 1;
    }
    return { exposed, hidden };
  }, glyph);
}

/**
 * Waits until keyboard focus is on the element whose text is `text` (a sheet's title: BottomSheet focuses it a moment
 * after opening, 14-A S10). Call it before focusing anything inside a just-opened sheet, or the title focus lands on
 * top of it (same race as the chooser heading, B2 fix e82960e).
 */
export async function waitFocusOn(page: Page, text: string): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (document.activeElement?.textContent ?? '').trim()), { message: `focus settles on "${text}"`, timeout: 5_000 })
    .toBe(text);
}
