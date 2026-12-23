// 08-A A10: console Queue monitor `/console/queue` on real data (spec-08a.md AC-A1, AC-A2, AC-A3 (intent metric 4),
// AC-A6, intent metric 5; UX-AC-A3, A4, A5, A6, A10 (second half); Test strategy §3 rows A1, A2, A3, A6, §5, §6).
// Every test here is L (ephemeral local stack only): it writes visits and orders, signs in pool admins or measures on
// the real clock. Each test calls `test.skip(!isLocalStack(), …)` first, so the hosted nightly skips (never fails) them.
// First assertion of every test after the page opens: the guard "08 queue page not built" (h1 "Queue"); until A10's code
// /console/queue is a 404, so every test is red on that guard.
// Viewers: fixture platform admin …0004 (auth.setup storageState, 0 pin-login) with `wp_active_center` set to the
// throwaway center; one pool center admin of a throwaway center (+91 90000 6xxxx–9xxxx, never deleted, D-38; privacy
// case: the console shell lists only that center); one throwaway `5xxxx` center admin with no membership (401 case);
// fixture center admin …0003 (E2E Center, read-only, isolation). 2 paced pin-login calls in this file.
// Data (docs/test-data.md, spec §5): throwaway centers `e2e-tmp-<runId>-<n>` with the test menu (deactivated in
// afterAll and by global-teardown); member visits by fresh pool members with their own grant (`member-checkin`), guest
// visits by pool staff (`queue_create_guest_visit`), advances by pool staff through `queue-action`; every visit is ended
// in `finally` (staff cancel, no refund, reason `E2E ops <runId>`). No fixture wallet is written; nothing is printed but
// metric samples.
// Copy typed from ux-08a.md §1/§7 (test-utils/ops.ts QCOPY).
import { formatToken } from '@wp/domain';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { PHONES, signInPaced, storageFor } from './helpers';
import {
  adminDb,
  assignRole,
  createPoolMember,
  createThrowawayUser,
  deactivateThrowawayCenters,
  fixtureCenterId,
  fixtureUserId,
  hasServiceKey,
  pinLoginBudget,
  revokeRole,
  setCenterActive,
  createGuestVisit,
  type ThrowawayUser,
} from './test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember, type CheckInCenter } from './test-utils/checkin';
import { isLocalStack } from './test-utils/local-sql';
import {
  LIVE_PATH,
  QCOPY,
  QUEUE_PATH,
  STATE_TEXT,
  advance,
  contextOf,
  counterTable,
  countLine,
  countLineOf,
  endVisits,
  expectRows,
  guardQueue,
  h1,
  main,
  openRowIds,
  readCounter,
  refreshButton,
  rowIds,
  rowTestId,
  setActiveCenter,
  shakeContext,
  teaContext,
  announcer,
} from './test-utils/ops';
import { freshPoolStaff } from './test-utils/queue-action';

const LOCAL_ONLY = 'local stack only (writes visits; spec Test strategy L)';
const NEEDS_KEY = 'needs a service key (local stack)';
const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const PHONE_AC15 = /(?<!\d)\+?91[ -]?\d{5}[ -]?\d{5}(?!\d)/;
const TEST_RANGE = /90000[\s.-]?\d{5}/;
const WAITING = /^(Under 1 min|\d+ min)$/;
const METRIC4_GATE_MS = 31_000;

function skipUnlessLocal() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), NEEDS_KEY);
}

test.afterAll(async () => {
  if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
});

type Visit = { visitId: string; token: number; kind: 'member' | 'guest' };

async function guest(center: CheckInCenter, staff: ThrowawayUser): Promise<Visit> {
  const g = await createGuestVisit(center.id, staff.id);
  return { visitId: g.visitId, token: g.tokenNo, kind: 'guest' };
}
async function member(center: CheckInCenter, actorId: string): Promise<Visit & { userId: string; membershipId: string; name: string; phone: string }> {
  const m = await freshCheckInMember({ center, actorId, credits: 2 });
  const a = await checkIn(m);
  return { visitId: a.visitId, token: a.tokenNo, kind: 'member', userId: m.user.id, membershipId: m.membershipId, name: m.user.name, phone: m.user.phoneE164 };
}

async function openQueue(page: Page): Promise<void> {
  const res = await page.goto(QUEUE_PATH);
  await guardQueue(page);
  expect(res?.status(), `${QUEUE_PATH} status`).toBe(200);
}

// =====================================================================================================================
// Platform admin …0004 watching a throwaway center (0 pin-login)
// =====================================================================================================================
test.describe('08 queue monitor (L): platform admin watching a throwaway center', () => {
  test.use({ storageState: storageFor('pa') });

  test('AC-A1 / UX-AC-A3 / UX-AC-A4: open orders per counter, longest wait first, guest tag on guest rows only, count and context lines', async ({ page, context }) => {
    skipUnlessLocal();
    test.setTimeout(180_000);
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const x = await checkinCenter();
    await setActiveCenter(context, x.id);
    await openQueue(page);

    const staff = await freshPoolStaff(x);
    const visits: Visit[] = [];
    try {
      // Created in this order, so tea queued_at order = token order: g1, m2, m3, g4, m5, g6.
      const g1 = await guest(x, staff);
      visits.push(g1);
      const m2 = await member(x, paId);
      visits.push(m2);
      const m3 = await member(x, paId);
      visits.push(m3);
      const g4 = await guest(x, staff);
      visits.push(g4);
      const m5 = await member(x, paId);
      visits.push(m5);
      const g6 = await guest(x, staff);
      visits.push(g6);
      // 11 A5 (E-13, AC-7): starts follow FIFO (token order here), each by its own fresh owner; an owner finishes its
      // token in any order, so m2's tea completes before g1's and m2's shake unlocks first.
      for (const v of [g1, m2, m3, g4]) await advance(staff, v.visitId, 'tea', 'queued'); // teas preparing
      await advance(staff, g4.visitId, 'tea', 'preparing'); // → ready
      await advance(staff, g4.visitId, 'tea', 'ready'); // g4 tea served → context, not a row
      for (const v of [m2, g1]) for (const st of ['preparing', 'ready', 'served']) await advance(staff, v.visitId, 'tea', st);
      // m2 shake unlocked first, g1 second: shake order m2 then g1 (queued_at, not token)
      await advance(staff, m2.visitId, 'shake', 'queued'); // m2 shake preparing (FIFO-first shake)

      await page.reload();
      await guardQueue(page);
      await expect(main(page).getByText(QCOPY.intro(x.name), { exact: true }), 'intro names the center').toBeVisible();
      await expect(main(page).getByRole('heading', { level: 2, name: QCOPY.counter.tea, exact: true })).toBeVisible();
      await expect(main(page).getByRole('heading', { level: 2, name: QCOPY.counter.shake, exact: true })).toBeVisible();

      await expectRows(page, 'tea', [rowTestId('tea', m3.token), rowTestId('tea', m5.token), rowTestId('tea', g6.token)], 'tea queued_at asc');
      await expectRows(page, 'shake', [rowTestId('shake', m2.token), rowTestId('shake', g1.token)], 'shake by unlock time, not token');

      const tea = await readCounter(page, 'tea');
      expect(tea.map((r) => r.token)).toEqual([m3, m5, g6].map((v) => formatToken(v.token)));
      expect(tea.map((r) => r.guest), 'guest tag on g6 only').toEqual([false, false, true]);
      expect(tea[0]!.state).toMatch(STATE_TEXT.preparing);
      expect(tea[1]!.state).toMatch(STATE_TEXT.queued);
      expect(tea[2]!.state).toMatch(STATE_TEXT.queued);
      for (const r of tea) expect(r.waiting, `${r.id}: waiting (UX §0.6 monitor format)`).toMatch(WAITING);
      const shake = await readCounter(page, 'shake');
      expect(shake.map((r) => r.guest), 'guest tag on g1 only').toEqual([false, true]);
      expect(shake[0]!.state).toMatch(STATE_TEXT.preparing);
      expect(shake[1]!.state).toMatch(STATE_TEXT.queued);

      // No served / locked / completed order is a row.
      for (const id of [rowTestId('tea', g4.token), rowTestId('tea', g1.token), rowTestId('tea', m2.token), rowTestId('shake', m3.token), rowTestId('shake', g4.token)]) {
        await expect(page.getByTestId(id), `${id} is not a row`).toHaveCount(0);
      }
      await expect(countLineOf(page, 'tea')).toHaveText(countLine(2, 1));
      await expect(countLineOf(page, 'shake')).toHaveText(countLine(1, 1));
      await expect(contextOf(page, 'tea')).toHaveText(teaContext(1));
      await expect(contextOf(page, 'shake')).toHaveText(shakeContext(4));
      await expect(main(page).getByText(QCOPY.footer('Asia/Kolkata'), { exact: true }), 'footer names the timezone').toBeVisible();
      // Read-only: no form, no button other than "Refresh now" in main.
      expect(await main(page).locator('form').count(), 'no form').toBe(0);
      expect((await main(page).getByRole('button').allInnerTexts()).map((t) => t.trim()), 'only "Refresh now"').toEqual([QCOPY.refreshNow]);
    } finally {
      await endVisits(staff, visits.map((v) => v.visitId));
    }
  });

  test('AC-A3 / UX-AC-A5 (intent metric 4, real clock): 2 staff advances show within 30 s + 1 s; "Refresh now" shows a change after one read and announces it', async ({ page, context }) => {
    skipUnlessLocal();
    test.setTimeout(120_000);
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const x = await checkinCenter();
    await setActiveCenter(context, x.id);
    // First DOM time of each "<row test id>|preparing" and "gone|<row test id>" (page clock = host clock, local).
    await page.addInitScript(() => {
      const w = window as unknown as { __wpSeen: Record<string, number>; __wpPresent: Set<string> };
      w.__wpSeen = {};
      w.__wpPresent = new Set();
      const scan = () => {
        const now = Date.now();
        const present = new Set<string>();
        document.querySelectorAll('[data-testid^="queue-row-"]').forEach((el) => {
          const id = el.getAttribute('data-testid') ?? '';
          present.add(id);
          if (/Preparing/.test(el.textContent ?? '') && !(`${id}|preparing` in w.__wpSeen)) w.__wpSeen[`${id}|preparing`] = now;
        });
        w.__wpPresent.forEach((id) => {
          if (!present.has(id) && !(`gone|${id}` in w.__wpSeen)) w.__wpSeen[`gone|${id}`] = now;
        });
        w.__wpPresent = present;
      };
      new MutationObserver(scan).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    await openQueue(page);

    const staff = await freshPoolStaff(x);
    const visits: Visit[] = [];
    try {
      const g = await guest(x, staff);
      visits.push(g);
      const m = await member(x, paId);
      visits.push(m);
      await page.reload();
      await guardQueue(page);
      for (const v of visits) await expect(page.getByTestId(rowTestId('tea', v.token)), `${formatToken(v.token)} new (11 ux §6: "○ New")`).toContainText('New');

      const seen = () => page.evaluate(() => (window as unknown as { __wpSeen: Record<string, number> }).__wpSeen);
      const samples: number[] = [];
      for (const v of visits) {
        const key = `${rowTestId('tea', v.token)}|preparing`;
        expect((await seen())[key], `precondition: ${key} not yet shown`).toBeUndefined();
        await page.waitForTimeout(Math.floor(Math.random() * 5000));
        const answeredAt = await advance(staff, v.visitId, 'tea', 'queued');
        await expect.poll(async () => (await seen())[key], { message: `monitor shows ${key} without a reload`, timeout: 40_000 }).toBeDefined();
        const d = (await seen())[key]! - answeredAt;
        samples.push(d);
        console.log(`08 metric 4 sample ${samples.length}: token ${formatToken(v.token)} tea queued → preparing: ${d} ms`);
      }
      const max = Math.max(...samples);
      console.log(`08 metric 4 samples (ms): ${samples.join(', ')} · max ${max} ms · gate ≤ ${METRIC4_GATE_MS} ms`);
      expect(samples.length).toBe(2);
      expect(max, 'metric 4: staff advance → monitor ≤ 30 s + 1 s').toBeLessThanOrEqual(METRIC4_GATE_MS);

      // "Refresh now": m's tea served leaves the table after one read; the announcer speaks the counts.
      await advance(staff, m.visitId, 'tea', 'preparing'); // → ready (11: still an open row)
      await advance(staff, m.visitId, 'tea', 'ready'); // → served
      await refreshButton(page).click();
      await expect(page.getByTestId(rowTestId('tea', m.token)), 'served tea leaves after one manual read').toHaveCount(0, { timeout: 10_000 });
      await expect(announcer(page)).toHaveText(QCOPY.announce.manual(1, 0));
      await expect(refreshButton(page), 'focus stays on "Refresh now"').toBeFocused();
    } finally {
      await endVisits(staff, visits.map((v) => v.visitId));
    }
  });

  test('AC-A6 / UX-AC-A10 (L): the watched center is deactivated → "This center\'s queue is no longer available to you. Reload the page." + "Reload"; rows hidden, polling stops', async ({ page, context }) => {
    skipUnlessLocal();
    test.setTimeout(90_000);
    const x = await checkinCenter();
    await setActiveCenter(context, x.id);
    await openQueue(page);
    await expect(counterTable(page, 'tea').or(page.getByTestId('queue-empty-tea')), 'monitor rendered').toBeVisible();

    await setCenterActive(x.id, false);
    const direct = await page.request.get(`${LIVE_PATH}?center=${x.id}`);
    expect(direct.status(), 'deactivated center → 403').toBe(403);
    expect(await direct.json()).toEqual({ ok: false, code: 'center_unavailable' });

    await refreshButton(page).click();
    const card = main(page).getByRole('alert').filter({ hasText: QCOPY.unavailable });
    await expect(card).toBeVisible();
    await expect(card.getByRole('link', { name: QCOPY.reload, exact: true })).toBeVisible();
    await expect(counterTable(page, 'tea'), 'rows hidden').toHaveCount(0);
    await expect(counterTable(page, 'shake'), 'rows hidden').toHaveCount(0);
    await expect(refreshButton(page), 'no refresh once stopped').toHaveCount(0);
  });
});

// =====================================================================================================================
// Pool / throwaway center admins signed in through the console form (2 paced pin-login calls)
// =====================================================================================================================
test.describe('08 queue monitor (L): center admins signed in through the form', () => {
  test.beforeAll(async () => {
    if (!isLocalStack() || !hasServiceKey()) return;
    await pinLoginBudget.prepare(2);
  });

  test('AC-A2 / UX-AC-A3 (T-A10): HTML, RSC payload and /console/queue/live bodies hold no name, phone or id; the only UUID is the center id', async ({ page }) => {
    skipUnlessLocal();
    test.setTimeout(180_000);
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const x = await checkinCenter();
    const ca = await createPoolMember({ role: 'center_admin', centerId: x.id });
    expect(await signInPaced(page, ca.local, pinLoginBudget), 'pool center admin signs in').toBe('console');
    await openQueue(page);

    const staff = await freshPoolStaff(x);
    const visits: Visit[] = [];
    try {
      const g = await guest(x, staff);
      visits.push(g);
      const m = await member(x, paId);
      visits.push(m);
      await page.reload();
      await guardQueue(page);
      await expect(page.getByTestId(rowTestId('tea', m.token))).toBeVisible();

      const html = (await (await page.request.get(QUEUE_PATH)).text()) + (await page.content());
      const rsc = await (await page.request.get(QUEUE_PATH, { headers: { RSC: '1' } })).text();
      expect(rsc.length, 'RSC payload fetched').toBeGreaterThan(0);
      const liveRes = await page.request.get(`${LIVE_PATH}?center=${x.id}`);
      expect(liveRes.status(), 'live 200').toBe(200);
      const live = await liveRes.text();
      expect((JSON.parse(live) as { tea: unknown[] }).tea.length, 'live body holds the rows').toBe(2);

      const forbiddenIds = [g.visitId, m.visitId, m.userId, m.membershipId, staff.id, ca.id, paId];
      const ord = await adminDb().from('orders').select('id').in('visit_id', [g.visitId, m.visitId]);
      if (ord.error) throw new Error('read order ids failed');
      forbiddenIds.push(...(ord.data ?? []).map((r) => String(r.id)));
      const phones = [m.phone, staff.phoneE164, ca.phoneE164].flatMap((p) => {
        const local = p.slice(3);
        return [p, local, `${local.slice(0, 5)} ${local.slice(5)}`];
      });
      for (const [label, body] of [['HTML', html], ['RSC', rsc], ['live body', live]] as const) {
        expect(new Set(body.match(UUID_G) ?? []), `${label}: the only UUID is the center id`).toEqual(new Set([x.id]));
        for (const id of forbiddenIds) expect(body, `${label}: no visit, order, user or membership id`).not.toContain(id);
        for (const key of ['user_id', 'membership_id', 'userId', 'membershipId', 'visitId', 'orderId']) expect(body, `${label}: no ${key} key`).not.toContain(`"${key}"`);
        expect(body, `${label}: no member name`).not.toContain(m.name);
        expect(body, `${label}: no staff name`).not.toContain(staff.name);
        expect(body.match(PHONE_AC15), `${label}: no phone`).toBeNull();
        expect(body.match(TEST_RANGE), `${label}: no +91 90000 number`).toBeNull();
        for (const p of phones) expect(body, `${label}: no phone of the run`).not.toContain(p);
      }

      const visible = await main(page).innerText();
      expect(visible.match(UUID_G), 'no UUID in visible text').toBeNull();
      expect(visible, 'no member name in visible text').not.toContain(m.name);
      const names = await main(page).evaluate((root) => {
        const out: string[] = [];
        for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
          for (const attr of ['aria-label', 'title', 'aria-description']) {
            const v = el.getAttribute(attr);
            if (v) out.push(v);
          }
          for (const attr of ['aria-describedby', 'aria-labelledby']) {
            const ids = el.getAttribute(attr);
            if (ids) for (const id of ids.split(/\s+/)) out.push(document.getElementById(id)?.textContent ?? '');
          }
        }
        return out.join('\n');
      });
      expect(names.match(UUID_G), 'no UUID in accessible names').toBeNull();
    } finally {
      await endVisits(staff, visits.map((v) => v.visitId));
    }
  });

  test('AC-A6 / UX-AC-A10 (L): a center admin whose role is removed → GET 401 unauthorized and the page goes to /console/access-changed', async ({ page }) => {
    skipUnlessLocal();
    test.setTimeout(90_000);
    const x = await checkinCenter();
    const ca = await createThrowawayUser();
    const assignment = await assignRole(ca.id, 'center_admin', x.id);
    expect(await signInPaced(page, ca.local, pinLoginBudget), 'throwaway center admin signs in').toBe('console');
    await openQueue(page);
    await expect(main(page).getByText(QCOPY.intro(x.name), { exact: true })).toBeVisible();

    await revokeRole(assignment);
    const direct = await page.request.get(`${LIVE_PATH}?center=${x.id}`, { maxRedirects: 0 });
    expect(direct.status(), 'not admitted any more → 401').toBe(401);
    expect(await direct.json()).toEqual({ ok: false, code: 'unauthorized' });
    expect(direct.headers()['cache-control']).toBe('no-store');

    const accessChanged = page.waitForRequest((r) => new URL(r.url()).pathname === '/console/access-changed', { timeout: 20_000 });
    await refreshButton(page).click();
    await accessChanged;
    await expect(page).toHaveURL(/\/login\?notice=access_changed$/);
  });
});

// =====================================================================================================================
// Isolation (intent metric 5, spec §6): CA …0003 never sees another center's orders
// =====================================================================================================================
test.describe('08 queue monitor (L): isolation', () => {
  async function pageAs(browser: Browser, who: 'ca' | 'pa') {
    const context = await browser.newContext({ storageState: storageFor(who) });
    return { context, page: await context.newPage() };
  }

  test('§6 / UX-AC-A6: CA of E2E Center sees exactly E2E Center\'s open orders, none of X\'s; PA switched to X sees X\'s order', async ({ browser }) => {
    skipUnlessLocal();
    test.setTimeout(120_000);
    const x = await checkinCenter();
    const staff = await freshPoolStaff(x);
    const ca = await pageAs(browser, 'ca');
    const pa = await pageAs(browser, 'pa');
    const visits: Visit[] = [];
    try {
      await openQueue(ca.page);
      const g = await guest(x, staff);
      visits.push(g);

      // CA …0003: rows = E2E Center's own open orders (service-role read, never assumed empty).
      const e2eCenter = await fixtureCenterId('e2e-center');
      const want = await openRowIds(e2eCenter);
      await ca.page.reload();
      await guardQueue(ca.page);
      await expect(main(ca.page).getByText(QCOPY.intro('E2E Center'), { exact: true })).toBeVisible();
      expect((await rowIds(ca.page, 'tea')).sort(), 'CA tea rows = E2E Center open teas').toEqual([...want.tea].sort());
      expect((await rowIds(ca.page, 'shake')).sort(), 'CA shake rows = E2E Center open shakes').toEqual([...want.shake].sort());
      const caText = await main(ca.page).innerText();
      expect(caText, "no X name on the CA's page").not.toContain(x.name);
      const refused = await ca.page.request.get(`${LIVE_PATH}?center=${x.id}`);
      expect(refused.status(), "CA asking for X's queue → 403").toBe(403);
      expect(await refused.json()).toEqual({ ok: false, code: 'center_unavailable' });

      // Positive control: PA switched to X sees X's guest row and the intro names X.
      await setActiveCenter(pa.context, x.id);
      await openQueue(pa.page);
      await expect(main(pa.page).getByText(QCOPY.intro(x.name), { exact: true })).toBeVisible();
      await expect(pa.page.getByTestId(rowTestId('tea', g.token))).toBeVisible();
      await expect(h1(pa.page)).toHaveText(QCOPY.h1);
    } finally {
      await endVisits(staff, visits.map((v) => v.visitId));
      await ca.context.close();
      await pa.context.close();
    }
  });
});
