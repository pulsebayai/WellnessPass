// 14-B pw-web B3 (single: drives the ledger refund writers `queue-action` `cancel` with `refund:true` and `refund`, D-55;
// 05 B7 CancelSheet / NotServedScreen, 07-B guest D-65, 11 B4; ux §0.3, §0.4, §0.9, UX-AC-W2/W3; Maestro parity
// `staff-cancel-refund`, `staff-guest-cancel`): cancel, refund and Not served on the web app.
//   - parity staff-cancel-refund: ⋯ → Cancel visit… → Member left → Refund 1 credit to … → "Cancel visit and refund 1
//     credit" = exactly 5 clicks (maestro-taps B0: 5); toast "Token 012 cancelled. 1 credit refunded."; the card leaves;
//     the visit is cancelled / staff_cancelled; exactly one +1 `refund` beside the −1 debit, its notes row (reason
//     "Member left", this staff, role staff) and one `visit.cancelled` audit row naming it (admin-db, read-only); the
//     request body is byte-equal to the native contract (same JS: `{action, visitId, reason, refund, idempotencyKey}`);
//   - UX-AC-W3: the cancel sheet opened from the keyboard is a dialog named by its title: focus on the title, Tab and
//     Shift+Tab stay inside, Esc = "Keep visit" (no request), focus returns to the card's "⋯";
//   - reason picker by keyboard: a reason chip and the primary are activated with Enter (F-c: RNW presses any
//     Pressable on Enter); the body carries that reason and `refund:false`; no ledger row is written;
//   - recovery (D-48): the first POST reaches the server and commits, its answer is lost → "We couldn't confirm this
//     change. Try again to check." → Try again resends the same idempotencyKey and body → still exactly one refund;
//   - guest cancel (D-55/D-65): the guest line and consequence, no refund offered anywhere, `refund:false`, toast "Guest
//     token 012 cancelled.", no ledger row for the guest visit;
//   - Not served (ux §0.4, §0.9): title "Not served · Wellness Pass"; "Refresh" (name "Refresh list") re-reads once and
//     shows a visit cancelled after the first read; refund from the list → "✓ Refunded", toast, never offered again,
//     exactly one refund + notes + `credit.refunded`; a visit refunded behind the page's back → the sheet answers
//     "This visit's credit was already refunded." and still exactly one refund.
// Red at the B3 test commit (expected): Not served has no "Refresh list" button on web and its title is not "Not served ·
// Wellness Pass". Green on arrival (expected, recorded): the cancel/refund parity, dialog, keyboard reason, recovery,
// body keys, guest cancel, Not served refund and already-refunded cases (14-A shims + 11-B screens; request path
// untouched by B3).
// Data (docs/test-data.md, spec T9): fresh pool staff (staff role, no membership, so D-41 never applies) and fresh pool
// members (+91 90000 6xxxx–9xxxx, never deleted) at a fresh throwaway centre per test; never a fixture wallet, never E2E
// Center. Every ledger write goes through the real `queue-action` (the UI, or `staffAction` for setup); the checks read
// the ledger read-only. Every visit a test starts is ended (`endVisits`, cancel without refund) in `finally`.
import type { Page, Request } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { createGuestVisit, deactivateThrowawayCenters, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import { isQueueActionPost, recordPosts, type SentPost } from './test-utils/checkin';
import {
  CANCEL_COPY,
  NOT_SERVED_H1,
  NOT_SERVED_REFRESH_LABEL,
  STAFF_CANCEL_REFUND_TAPS,
  STAFF_TITLES,
  card,
  checkedInMember,
  counted,
  endVisits,
  expectDialog,
  expectPrimary,
  isUnservedRead,
  moreFor,
  notServedRefunded,
  notServedRow,
  openCancelSheet,
  openNotServed,
  platformAdminId,
  poolStaffAt,
  signInToQueue,
  staffAction,
  staffCenter,
  tokenSpoken,
  tokenText,
  visitLedger,
  visitStatus,
  waitFocusOn,
} from './test-utils/staff';

const NEEDS_KEY = 'needs a service key for pool staff and pool check-ins at throwaway centres (local stack and hosted dev only)';

/** Raw bodies of every `queue-action` POST from now on (byte-level contract check). */
function rawQueueBodies(page: Page): string[] {
  const out: string[] = [];
  page.on('request', (r: Request) => {
    if (isQueueActionPost(r)) out.push(r.postData() ?? '');
  });
  return out;
}

/** Exactly one +1 refund beside the visit's −1 debit, with its notes row (reason, actor, role staff). */
function expectOneRefund(l: Awaited<ReturnType<typeof visitLedger>>, o: { membershipId: string; staffId: string; reason: string }) {
  const refunds = l.rows.filter((r) => r.entry_type === 'refund');
  const debits = l.rows.filter((r) => r.entry_type === 'debit');
  expect(debits.map((r) => r.quantity), 'the visit keeps its one −1 debit').toEqual([-1]);
  expect(refunds.map((r) => r.quantity), 'exactly one +1 refund for the visit (D-55)').toEqual([1]);
  expect(l.rows.length, 'no other ledger row names the visit').toBe(2);
  const refund = refunds[0]!;
  expect(refund.membership_id, 'the refund is on the member\'s own membership').toBe(o.membershipId);
  const note = l.notes.find((n) => n.entry_id === refund.id);
  expect(note, 'the refund has its credit_ledger_notes row').toBeTruthy();
  expect(note!.reason).toBe(o.reason);
  expect(note!.actor_id, 'actor = this staff account').toBe(o.staffId);
  expect(note!.actor_role).toBe('staff');
  return refund;
}

// ---------- TEMPORARY diagnostic for staff-cancel l.185 (orchestrator 24 Dec, builder attempt 2 ci 51605070705) ----------
// Logs only; no assertion is loosened. Lines start with "[diag" so they can be grepped from the job log; digit runs
// of 6 or more are masked. Removed or kept as ruled later.
const diagLog = (tag: string, msg: string) => console.log(`[diag ${tag}] ${msg.replace(/\d{6,}/g, '######')}`);

/** Page-side capture listeners (window, capture: before any document listener) for Enter keydown/keyup and focusin. */
async function diagInstall(page: Page, tag: string): Promise<void> {
  page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('[diag-page] ')) diagLog(tag, `page: ${t.slice(12)}`);
  });
  await page.evaluate(() => {
    const desc = (n: EventTarget | null): string => {
      const el = n as HTMLElement | null;
      if (!el || !el.tagName) return String(n);
      if (el === document.body) return 'body';
      const name = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40);
      return `${el.tagName.toLowerCase()} testid=${el.getAttribute('data-testid')} role=${el.getAttribute('role')} name="${name}"`;
    };
    for (const type of ['keydown', 'keyup']) {
      window.addEventListener(
        type,
        (e) => {
          const k = (e as KeyboardEvent).key;
          if (k !== 'Enter') return;
          console.log(`[diag-page] ${type} Enter target={${desc(e.target)}} active={${desc(document.activeElement)}} defaultPrevented=${e.defaultPrevented}`);
          // after all listeners of this event ran
          setTimeout(() => console.log(`[diag-page] after ${type} Enter: defaultPrevented=${e.defaultPrevented} active={${desc(document.activeElement)}}`), 0);
        },
        true,
      );
    }
    window.addEventListener('focusin', (e) => console.log(`[diag-page] focusin {${desc(e.target)}}`), true);
  });
}

/** One snapshot: active element, each reason chip's aria-checked, the Cancel visit button's disabled state, dialogs. */
async function diagState(page: Page, tag: string, label: string): Promise<void> {
  const st = await page.evaluate(() => {
    const desc = (el: Element | null): string => {
      const h = el as HTMLElement | null;
      if (!h) return 'null';
      if (h === document.body) return 'body';
      const name = (h.getAttribute('aria-label') || h.textContent || '').trim().slice(0, 40);
      return `${h.tagName.toLowerCase()} testid=${h.getAttribute('data-testid')} role=${h.getAttribute('role')} name="${name}"`;
    };
    const chips = Array.from(document.querySelectorAll('[role="radio"]'))
      .filter((r) => ['Member left', 'Ordered by mistake', "Couldn't make the drink", 'Other'].includes(r.getAttribute('aria-label') ?? ''))
      .map((r) => `${r.getAttribute('aria-label')}=${r.getAttribute('aria-checked')}`);
    const btn = Array.from(document.querySelectorAll('[role="button"],button')).find((b) => b.getAttribute('aria-label') === 'Cancel visit');
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).map((d) => d.getAttribute('aria-label'));
    const problem = Array.from(document.querySelectorAll('[role="dialog"] *'))
      .filter((n) => n.children.length === 0 && /reason|couldn't|try again/i.test(n.textContent ?? ''))
      .map((n) => (n.textContent ?? '').trim().slice(0, 60));
    return {
      active: desc(document.activeElement),
      chips: chips.join(', '),
      button: btn ? `disabled=${(btn as HTMLButtonElement).disabled ?? 'n/a'} aria-disabled=${btn.getAttribute('aria-disabled')} aria-busy=${btn.getAttribute('aria-busy')} tabindex=${btn.getAttribute('tabindex')}` : 'not found',
      dialogs: dialogs.join(' | '),
      texts: problem.join(' | '),
    };
  });
  diagLog(tag, `${label}: active={${st.active}} chips=[${st.chips}] cancelVisit={${st.button}} dialogs=[${st.dialogs}] texts=[${st.texts}]`);
}

/** Every queue-action request and answer the page sends from now on. */
function diagRequests(page: Page, tag: string): void {
  let n = 0;
  page.on('request', (r) => {
    if (!isQueueActionPost(r)) return;
    n += 1;
    let b: Record<string, unknown> = {};
    try {
      b = JSON.parse(r.postData() ?? '{}') as Record<string, unknown>;
    } catch {
      /* logged as empty */
    }
    diagLog(tag, `queue-action request #${n}: action=${String(b.action)} reason=${String(b.reason)} refund=${String(b.refund)}`);
  });
  page.on('response', (res) => {
    if (isQueueActionPost(res.request())) diagLog(tag, `queue-action response: ${res.status()}`);
  });
}

test.describe('web staff cancel, refund and Not served (14-B B3; Maestro staff-cancel-refund, staff-guest-cancel; UX-AC-W3) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    await pinLoginBudget.prepare(7);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('parity staff-cancel-refund: 5 clicks cancel + refund; toast; one refund + notes + visit.cancelled; body byte-equal to the native contract @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const a = await checkedInMember(center, actorId);
      await signInToQueue(page, staff, center.name);
      await expectPrimary(page, 'tea', a.tokenNo, 'Start preparing');
      const posts = recordPosts(page, isQueueActionPost);
      const raw = rawQueueBodies(page);

      const c = counted(page);
      c.start();
      await c.click(moreFor(page, 'tea', a.tokenNo), 'state', '⋯');
      await expect(page.getByRole('button', { name: 'Cancel visit…', exact: true })).toBeVisible({ timeout: 10_000 });
      await c.click(page.getByRole('button', { name: 'Cancel visit…', exact: true }), 'state', 'Cancel visit…');
      await expect(page.getByText(`Cancel token ${tokenText(a.tokenNo)}?`, { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText(CANCEL_COPY.consequence, { exact: true })).toBeVisible();
      await c.click(page.getByRole('radio', { name: 'Member left', exact: true }), 'state', 'Member left');
      const refundBox = page.getByRole('checkbox', { name: /Refund 1 credit to / });
      await expect(refundBox).toBeVisible();
      await c.click(refundBox, 'state', 'Refund 1 credit to …');
      const primary = page.getByRole('button', { name: 'Cancel visit and refund 1 credit', exact: true });
      await expect(primary).toBeVisible({ timeout: 10_000 });
      await c.click(primary, 'state', 'Cancel visit and refund 1 credit');
      await expect(page.getByText(`Token ${tokenText(a.tokenNo)} cancelled. 1 credit refunded.`, { exact: true })).toBeVisible({ timeout: 15_000 });
      c.end();
      expect(c.n, 'cancel + refund = 5 clicks (UX-AC-12, maestro-taps staff-cancel-refund)').toBe(STAFF_CANCEL_REFUND_TAPS);
      await expect(card(page, 'tea', a.tokenNo), 'the card leaves the queue').toHaveCount(0, { timeout: 15_000 });

      expect(posts.list.length, 'exactly one queue-action POST').toBe(1);
      const sent = posts.list[0] as SentPost;
      const key = String(sent.body.idempotencyKey);
      expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect(raw, 'the body is byte-equal to the native contract (CancelSheet request + idempotencyKey, D-48)').toEqual([
        JSON.stringify({ action: 'cancel', visitId: a.visitId, reason: 'Member left', refund: true, idempotencyKey: key }),
      ]);
      expect(sent.status, 'answered 200').toBe(200);

      expect(await visitStatus(a.visitId)).toEqual({ status: 'cancelled', end_reason: 'staff_cancelled' });
      const l = await visitLedger(a.visitId);
      const refund = expectOneRefund(l, { membershipId: a.member.membershipId, staffId: staff.id, reason: 'Member left' });
      const cancelled = l.audit.filter((x) => x.action === 'visit.cancelled' && x.object_id === a.visitId);
      expect(cancelled.length, 'one visit.cancelled audit row (cancel + refund = one call, one audit row)').toBe(1);
      expect(cancelled[0]!.after?.refund_entry_id, 'the audit row names the refund entry').toBe(refund.id);
      expect(cancelled[0]!.actor_id).toBe(staff.id);
      expect(cancelled[0]!.reason).toBe('Member left');
    } finally {
      await endVisits(center, staff);
    }
  });

  test('UX-AC-W3: the cancel sheet is a dialog named by its title (title focus, Tab kept inside, Esc = Keep visit, focus back on "⋯"); no request on Esc', async ({ page }, info) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.skip(info.project.name === 'web-app-webkit', 'WebKit skips buttons on Tab by default; the dialog behaviour is covered in Chromium and desktop');
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const a = await checkedInMember(center, actorId);
      await signInToQueue(page, staff, center.name);
      await expectPrimary(page, 'tea', a.tokenNo, 'Start preparing');
      const posts = recordPosts(page, isQueueActionPost);
      const trigger = moreFor(page, 'tea', a.tokenNo);
      await trigger.focus();
      await page.keyboard.press('Enter');
      const menuItem = page.getByRole('button', { name: 'Cancel visit…', exact: true });
      await expect(menuItem).toBeVisible({ timeout: 10_000 });
      await waitFocusOn(page, `Token ${tokenText(a.tokenNo)}`); // the one-row sheet's title focus first (red 51582118160)
      await menuItem.focus();
      await page.keyboard.press('Enter');
      const title = `Cancel token ${tokenText(a.tokenNo)}?`;
      await expect(page.getByRole('dialog', { name: title, exact: true }), 'the cancel sheet is a dialog named by its title (R45)').toBeVisible({ timeout: 10_000 });
      await expectDialog(page, { titleText: title, trigger });
      expect(posts.list.length, 'Esc (Keep visit) sends nothing').toBe(0);
      expect(await visitStatus(a.visitId), 'the visit is untouched').toEqual({ status: 'active', end_reason: null });
      expect((await visitLedger(a.visitId)).rows.map((r) => r.entry_type), 'only the debit').toEqual(['debit']);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('reason picker by keyboard: Enter on a reason chip and on "Cancel visit" cancels without refund; body reason + refund:false; no ledger row', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const a = await checkedInMember(center, actorId);
      await signInToQueue(page, staff, center.name);
      await expectPrimary(page, 'tea', a.tokenNo, 'Start preparing');
      await openCancelSheet(page, 'tea', a.tokenNo);
      await waitFocusOn(page, `Cancel token ${tokenText(a.tokenNo)}?`); // the sheet's title focus first (red 51582118160)
      const tag = `l.185 ${test.info().project.name}`;
      await diagInstall(page, tag);
      diagRequests(page, tag);
      await diagState(page, tag, 'sheet open, title focused');
      const posts = recordPosts(page, isQueueActionPost);
      const chip = page.getByRole('radio', { name: 'Ordered by mistake', exact: true });
      await chip.focus();
      await diagState(page, tag, 'after chip.focus()');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      await diagState(page, tag, 'after Enter on chip (+300 ms)');
      const primary = page.getByRole('button', { name: 'Cancel visit', exact: true });
      await primary.focus();
      await diagState(page, tag, 'after primary.focus()');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      await diagState(page, tag, 'after Enter on Cancel visit (+300 ms)');
      try {
        await expect(page.getByText(`Token ${tokenText(a.tokenNo)} cancelled.`, { exact: true })).toBeVisible({ timeout: 15_000 });
      } catch (err) {
        await diagState(page, tag, 'at the failing toast wait');
        diagLog(tag, `recorded queue-action POSTs: ${posts.list.length} [${posts.list.map((p) => String(p.body.action)).join(', ')}]`);
        throw err;
      }
      expect(posts.list.length).toBe(1);
      const body = (posts.list[0] as SentPost).body;
      expect(body.reason, 'the chip chosen by Enter is the reason').toBe('Ordered by mistake');
      expect(body.refund, 'refund unchecked by default (D-03)').toBe(false);
      expect(await visitStatus(a.visitId)).toEqual({ status: 'cancelled', end_reason: 'staff_cancelled' });
      expect((await visitLedger(a.visitId)).rows.map((r) => r.entry_type), 'no refund: only the debit').toEqual(['debit']);
    } finally {
      await endVisits(center, staff);
    }
  });

  // TEMPORARY @diag control for l.185 (orchestrator 24 Dec): the same cancel without refund by mouse clicks only, so
  // the job log shows whether the request path works without the keyboard.
  test('@diag control for l.185: click "Ordered by mistake", click "Cancel visit" → toast; trace logged', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const a = await checkedInMember(center, actorId);
      await signInToQueue(page, staff, center.name);
      await expectPrimary(page, 'tea', a.tokenNo, 'Start preparing');
      await openCancelSheet(page, 'tea', a.tokenNo);
      const tag = `diag-click ${test.info().project.name}`;
      await diagInstall(page, tag);
      diagRequests(page, tag);
      await diagState(page, tag, 'sheet open');
      await page.getByRole('radio', { name: 'Ordered by mistake', exact: true }).click();
      await page.waitForTimeout(300);
      await diagState(page, tag, 'after click on chip (+300 ms)');
      await page.getByRole('button', { name: 'Cancel visit', exact: true }).click();
      await page.waitForTimeout(300);
      await diagState(page, tag, 'after click on Cancel visit (+300 ms)');
      try {
        await expect(page.getByText(`Token ${tokenText(a.tokenNo)} cancelled.`, { exact: true })).toBeVisible({ timeout: 15_000 });
        diagLog(tag, 'toast shown');
      } catch (err) {
        await diagState(page, tag, 'at the failing toast wait');
        throw err;
      }
      expect(await visitStatus(a.visitId)).toEqual({ status: 'cancelled', end_reason: 'staff_cancelled' });
    } finally {
      await endVisits(center, staff);
    }
  });

  test('recovery: the cancel + refund POST commits but its answer is lost → "couldn\'t confirm" → Try again resends the same key and body → exactly one refund @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const a = await checkedInMember(center, actorId);
      await signInToQueue(page, staff, center.name);
      await expectPrimary(page, 'tea', a.tokenNo, 'Start preparing');
      await openCancelSheet(page, 'tea', a.tokenNo);
      await page.getByRole('radio', { name: 'Member left', exact: true }).click();
      await page.getByRole('checkbox', { name: /Refund 1 credit to / }).click();

      let intercepted = 0;
      let firstStatus = 0;
      await page.route(/\/functions\/v1\/queue-action(\?.*)?$/, async (route) => {
        if (route.request().method() !== 'POST' || intercepted > 0) return route.fallback();
        intercepted += 1;
        const res = await route.fetch(); // the request reaches the server and commits …
        firstStatus = res.status();
        await route.abort('failed'); // … and the browser never sees the answer
      });
      const posts = recordPosts(page, isQueueActionPost);
      await page.getByRole('button', { name: 'Cancel visit and refund 1 credit', exact: true }).click();
      await expect(page.getByText(CANCEL_COPY.noAnswer, { exact: true })).toBeVisible({ timeout: 20_000 });
      expect(intercepted).toBe(1);
      expect(firstStatus, 'the first POST was accepted by the server').toBe(200);
      expect((await visitLedger(a.visitId)).rows.filter((r) => r.entry_type === 'refund').length, 'the lost POST wrote the refund').toBe(1);

      await page.getByRole('button', { name: 'Try again', exact: true }).click();
      await expect(page.getByText(`Token ${tokenText(a.tokenNo)} cancelled. 1 credit refunded.`, { exact: true })).toBeVisible({ timeout: 15_000 });
      expect(posts.list.length, 'two POSTs: the lost one and Try again').toBe(2);
      const [first, retry] = posts.list as [SentPost, SentPost];
      expect(retry.body.idempotencyKey, 'Try again carries the same idempotencyKey (D-48)').toBe(first.body.idempotencyKey);
      expect(retry.body, 'Try again resends the same body').toEqual(first.body);
      expect(retry.status, 'the replay is answered 200').toBe(200);
      const l = await visitLedger(a.visitId);
      expectOneRefund(l, { membershipId: a.member.membershipId, staffId: staff.id, reason: 'Member left' });
      expect(l.audit.filter((x) => x.action === 'visit.cancelled').length, 'one visit.cancelled audit row after the replay').toBe(1);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('guest cancel (D-55/D-65): guest line + consequence, no refund offered, refund:false, "Guest token 012 cancelled.", no ledger row @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const g = await createGuestVisit(center.id, staff.id);
      await signInToQueue(page, staff, center.name);
      await expectPrimary(page, 'tea', g.tokenNo, 'Start preparing');
      await openCancelSheet(page, 'tea', g.tokenNo);
      const dialog = page.getByRole('dialog', { name: `Cancel token ${tokenText(g.tokenNo)}?`, exact: true });
      await expect(dialog.getByText(/^Guest · /)).toBeVisible();
      await expect(dialog.getByText(CANCEL_COPY.guestConsequence, { exact: true })).toBeVisible();
      await expect(dialog.getByRole('checkbox'), 'no refund checkbox for a guest').toHaveCount(0);
      await expect(dialog.getByText(/Refund/), 'no refund wording anywhere in the sheet').toHaveCount(0);
      await expect(dialog.getByRole('button', { name: 'Cancel visit and refund 1 credit', exact: true })).toHaveCount(0);
      const posts = recordPosts(page, isQueueActionPost);
      await dialog.getByRole('radio', { name: 'Member left', exact: true }).click();
      await dialog.getByRole('button', { name: 'Cancel visit', exact: true }).click();
      await expect(page.getByText(`Guest token ${tokenText(g.tokenNo)} cancelled.`, { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/1 credit refunded/)).toHaveCount(0);
      expect(posts.list.length).toBe(1);
      expect((posts.list[0] as SentPost).body.refund, 'a guest cancel never asks for a refund').toBe(false);
      expect(await visitStatus(g.visitId)).toEqual({ status: 'cancelled', end_reason: 'staff_cancelled' });
      expect((await visitLedger(g.visitId)).rows, 'no ledger row for a guest visit (D-65)').toEqual([]);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('Not served: title "Not served · Wellness Pass"; Refresh ("Refresh list") re-reads once; refund from the list → ✓ Refunded, one refund + notes + credit.refunded, never offered again @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const a = await checkedInMember(center, actorId);
      await staffAction(staff, { action: 'cancel', visitId: a.visitId, reason: 'E2E web not served', refund: false });
      await signInToQueue(page, staff, center.name);
      const reads = { n: 0 };
      page.on('request', (r) => {
        if (isUnservedRead(r)) reads.n += 1;
      });
      await openNotServed(page, center.name);
      await expect(page.getByRole('heading', { name: NOT_SERVED_H1, exact: true })).toBeVisible();
      await expect(notServedRow(page, a.visitId)).toBeVisible({ timeout: 20_000 });
      await expect(page, 'Not served page title (ux §0.9, route useWebTitle, R11)').toHaveTitle(STAFF_TITLES.notServed);

      // A second visit cancelled after the first read is not shown until Refresh (read on open and on refresh only).
      const b = await checkedInMember(center, actorId);
      await staffAction(staff, { action: 'cancel', visitId: b.visitId, reason: 'E2E web not served', refund: false });
      await page.waitForTimeout(1_500);
      await expect(notServedRow(page, b.visitId), 'no polling on Not served').toHaveCount(0);
      const refresh = page.getByRole('button', { name: NOT_SERVED_REFRESH_LABEL, exact: true });
      await expect(refresh, 'Not served has a web "Refresh" named "Refresh list" (ux §0.4)').toBeVisible({ timeout: 10_000 });
      await expect(refresh).toHaveText('Refresh');
      const before = reads.n;
      await refresh.click();
      await expect(notServedRow(page, b.visitId), 'Refresh re-reads the list').toBeVisible({ timeout: 15_000 });
      expect(reads.n - before, 'one read per Refresh click').toBe(1);

      // Refund from the list (Maestro staff-cancel-refund second half).
      const offer = page.getByRole('button', { name: `Refund 1 credit, token ${tokenSpoken(a.tokenNo)}`, exact: true });
      await offer.click();
      await expect(page.getByText(`Refund token ${tokenText(a.tokenNo)}?`, { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText(`Adds 1 credit back at ${center.name}.`, { exact: true })).toBeVisible();
      const posts = recordPosts(page, isQueueActionPost);
      await page.getByRole('radio', { name: 'Member left', exact: true }).click();
      await page.getByRole('button', { name: 'Refund 1 credit', exact: true }).click();
      await expect(notServedRefunded(page, a.visitId)).toHaveText('Refunded', { timeout: 15_000 });
      await expect(page.getByText(`1 credit refunded for token ${tokenText(a.tokenNo)}.`, { exact: true })).toBeVisible();
      await expect(offer, 'a refunded visit is never offered again').toHaveCount(0);
      expect(posts.list.length).toBe(1);
      const body = (posts.list[0] as SentPost).body;
      expect(Object.keys(body).sort(), 'refund body keys = the native contract').toEqual(['action', 'idempotencyKey', 'reason', 'visitId']);
      expect(body).toMatchObject({ action: 'refund', visitId: a.visitId, reason: 'Member left' });

      const l = await visitLedger(a.visitId);
      const refund = expectOneRefund(l, { membershipId: a.member.membershipId, staffId: staff.id, reason: 'Member left' });
      const audit = l.audit.filter((x) => x.action === 'credit.refunded');
      expect(audit.length, 'one credit.refunded audit row').toBe(1);
      expect(audit[0]!.object_id, 'the audit row names the refund entry').toBe(refund.id);
      expect(audit[0]!.actor_id).toBe(staff.id);
      expect((await visitLedger(b.visitId)).rows.map((r) => r.entry_type), 'the other visit is untouched').toEqual(['debit']);
    } finally {
      await endVisits(center, staff);
    }
  });

  test('Not served: a visit refunded behind the page\'s back → the sheet says "already refunded", the row shows ✓ Refunded, still exactly one refund @dev-write', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    try {
      const a = await checkedInMember(center, actorId);
      await staffAction(staff, { action: 'cancel', visitId: a.visitId, reason: 'E2E web not served', refund: false });
      await signInToQueue(page, staff, center.name);
      await openNotServed(page, center.name);
      const offer = page.getByRole('button', { name: `Refund 1 credit, token ${tokenSpoken(a.tokenNo)}`, exact: true });
      await expect(offer).toBeVisible({ timeout: 20_000 });
      // The same refund through the real queue-action from another session (the page's list is now stale).
      await staffAction(staff, { action: 'refund', visitId: a.visitId, reason: 'E2E web refunded elsewhere' });

      await offer.click();
      await expect(page.getByText(`Refund token ${tokenText(a.tokenNo)}?`, { exact: true })).toBeVisible({ timeout: 10_000 });
      await page.getByRole('radio', { name: 'Member left', exact: true }).click();
      await page.getByRole('button', { name: 'Refund 1 credit', exact: true }).click();
      await expect(page.getByText(CANCEL_COPY.already, { exact: true }), 'already_refunded copy in the sheet').toBeVisible({ timeout: 15_000 });
      await expect(notServedRefunded(page, a.visitId), 'the row behind switches to ✓ Refunded').toHaveText('Refunded', { timeout: 10_000 });
      const l = await visitLedger(a.visitId);
      expectOneRefund(l, { membershipId: a.member.membershipId, staffId: staff.id, reason: 'E2E web refunded elsewhere' });
    } finally {
      await endVisits(center, staff);
    }
  });
});
