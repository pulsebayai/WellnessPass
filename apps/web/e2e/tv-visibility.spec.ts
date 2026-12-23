// 06 AC-12 CI visibility (plan step 4b, batch W2; spec AC-12, Test strategy §2 "tv-visibility.spec.ts"; intent metric 1).
// The board polls the real local stack at the real default interval (2000 ms, real clock). A pool staff account sends
// 10 queue-action advances (2 check-ins × 5: tea → preparing → served → completed (tea row leaves, shake row joins) →
// shake preparing → served), each at a random 0–2000 ms offset. Sample = the time the TV DOM first shows the change
// (MutationObserver init script, Date.now() in the page) minus the time the staff call got its answer (Date.now() in
// Node; same host clock). Every sample is printed; gate: max ≤ 3000 ms (nearest-rank p95 = max at n = 10).
// Runs only against a localhost base URL (PR CI leaves WP_BASE_URL unset → http://localhost:3000); skipped on hosted
// targets (the page and the test runner would not share a clock). Needs the service key.
// Data: one throwaway center e2e-tmp-<runId>-<n> (test menu, deactivated in afterAll), two fresh member-pool accounts
// (+91 90000 6xxxx–9xxxx, never deleted, D-38) attached by the fixture platform admin …0004 with their own grant, one
// fresh pool staff account at that center. Fixture wallets are never written.
// Expected first result (RED, CI `web e2e`): the named guard `06 TV board not built` (placeholder page, no tv-board).
// 11 E-12 (A4; spec AC-21, owner O-1 (a)): tv_board returns no served row, so a served order leaves the board at once
// (no 60 s linger): the two "preparing → served" samples are the time the row is first gone (`gone|<row>`), not the
// time a served label is shown. Red before 11-M2 Part 5 (A4): the served row lingers 60 s, so `gone|…` is not seen
// within 15 s on the tea "preparing → served" step.
// 11 A5 (A4 tester note, E-12; spec AC-6, AC-12, AC-21, AC-30): `advance` is retired. Each check-in has its own pool
// staff (one open token per person, AC-4); `start` leaves queued, `step` moves preparing → ready → served and tea
// served → completed. 14 transitions (2 check-ins × 7): tea → preparing → ready ("Ready, Collect!!" shown) → served
// (row leaves) → completed (shake joins) → shake preparing → ready → served (row leaves). Same gate (max ≤ 3000 ms).
import { formatToken } from '@wp/domain';
import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { PHONES } from './helpers';
import { adminDb, deactivateThrowawayCenters, fixtureUserId, hasServiceKey } from './test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember } from './test-utils/checkin';
import { freshPoolStaff, postQueueAction } from './test-utils/queue-action';
import { COPY, board, guardBoard, rowId } from './test-utils/tv';

const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE_URL);
const GATE_MS = 3000;

test.afterAll(async () => {
  if (hasServiceKey()) await deactivateThrowawayCenters();
});

test('AC-12 CI visibility: 14 staff transitions, every sample printed, max ≤ 3000 ms', async ({ page, request }) => {
  test.skip(!LOCAL, 'AC-12 runs only against a localhost base URL (ephemeral stack, shared clock)');
  test.skip(!hasServiceKey(), 'needs a service key (local stack)');
  test.setTimeout(180_000);

  const center = await checkinCenter();
  const actorId = await fixtureUserId(PHONES.platformAdmin);
  const visits: { token: number; visitId: string }[] = [];
  for (let i = 0; i < 2; i++) {
    const m = await freshCheckInMember({ center, actorId, credits: 2 });
    const a = await checkIn(m);
    visits.push({ token: a.tokenNo, visitId: a.visitId });
  }
  const staffOf = [await freshPoolStaff(center), await freshPoolStaff(center)];

  // First DOM time of each "<row test id>|<status text>" and "gone|<row test id>" (page clock = host clock).
  await page.addInitScript(() => {
    const w = window as unknown as { __wpSeen: Record<string, number>; __wpPresent: Set<string> };
    w.__wpSeen = {};
    w.__wpPresent = new Set();
    const scan = () => {
      const now = Date.now();
      const present = new Set<string>();
      document.querySelectorAll('[data-testid^="tv-row-"]').forEach((el) => {
        const id = el.getAttribute('data-testid') ?? '';
        present.add(id);
        const status = (el.querySelector('[data-testid="tv-status"]')?.textContent ?? '').trim();
        const key = `${id}|${status}`;
        if (!(key in w.__wpSeen)) w.__wpSeen[key] = now;
      });
      w.__wpPresent.forEach((id) => {
        if (!present.has(id) && !(`gone|${id}` in w.__wpSeen)) w.__wpSeen[`gone|${id}`] = now;
      });
      w.__wpPresent = present;
    };
    new MutationObserver(scan).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });

  await page.goto(`/tv/${center.slug}`);
  await guardBoard(page);

  const url = process.env.SUPABASE_URL!;
  const key = process.env.SUPABASE_ANON_KEY!;
  const s = await request.post(`${url}/rest/v1/rpc/tv_settings`, { headers: { apikey: key, 'content-type': 'application/json' }, data: {} });
  expect(s.status(), 'precondition: anon tv_settings() answers').toBe(200);
  expect(await s.json(), 'precondition: tv_settings() = 2000 (real default interval)').toBe(2000);

  await expect(board(page)).toHaveAttribute('data-state', 'live', { timeout: 10_000 });
  for (const v of visits) await expect(page.getByTestId(rowId('tea', v.token)), `token ${formatToken(v.token)} waiting`).toContainText(COPY.queued);

  const seen = () => page.evaluate(() => (window as unknown as { __wpSeen: Record<string, number> }).__wpSeen);
  const orderOf = async (visitId: string, kind: 'tea' | 'shake'): Promise<string> => {
    const { data, error } = await adminDb().from('orders').select('id').eq('visit_id', visitId).eq('kind', kind).single();
    if (error || !data) throw new Error(`tv-visibility: read ${kind} order failed: ${error?.message ?? 'no row'}`);
    return String(data.id);
  };
  type Step = { kind: 'tea' | 'shake'; expected: string; key: (token: number) => string; label: string };
  const steps: Step[] = [
    { kind: 'tea', expected: 'queued', key: (t) => `${rowId('tea', t)}|${COPY.preparing}`, label: 'tea queued → preparing' },
    { kind: 'tea', expected: 'preparing', key: (t) => `${rowId('tea', t)}|${COPY.ready}`, label: 'tea preparing → ready' },
    { kind: 'tea', expected: 'ready', key: (t) => `gone|${rowId('tea', t)}`, label: 'tea ready → served (row leaves)' },
    { kind: 'tea', expected: 'served', key: (t) => `${rowId('shake', t)}|${COPY.queued}`, label: 'tea served → completed (shake joins)' },
    { kind: 'shake', expected: 'queued', key: (t) => `${rowId('shake', t)}|${COPY.preparing}`, label: 'shake queued → preparing' },
    { kind: 'shake', expected: 'preparing', key: (t) => `${rowId('shake', t)}|${COPY.ready}`, label: 'shake preparing → ready' },
    { kind: 'shake', expected: 'ready', key: (t) => `gone|${rowId('shake', t)}`, label: 'shake ready → served (row leaves)' },
  ];

  const samples: number[] = [];
  for (const st of steps) {
    for (const [i, v] of visits.entries()) {
      const k = st.key(v.token);
      expect((await seen())[k], `precondition: ${k} not yet shown`).toBeUndefined();
      const orderId = await orderOf(v.visitId, st.kind);
      await page.waitForTimeout(Math.floor(Math.random() * 2000));
      const body =
        st.expected === 'queued'
          ? { action: 'start', idempotencyKey: randomUUID(), orderId }
          : { action: 'step', idempotencyKey: randomUUID(), orderId, expectedState: st.expected };
      const a = await postQueueAction(staffOf[i]!, body);
      const answeredAt = Date.now();
      expect(a.status, `${st.label} (${formatToken(v.token)}): queue-action status`).toBe(200);
      expect(a.body?.ok === true && a.body?.noop !== true, `${st.label} (${formatToken(v.token)}): applied, not a noop`).toBe(true);
      await expect.poll(async () => (await seen())[k], { message: `TV shows ${k}`, timeout: 15_000 }).toBeDefined();
      if (st.expected === 'served' && st.kind === 'tea') {
        await expect.poll(async () => (await seen())[`gone|${rowId('tea', v.token)}`], { message: `tea row ${formatToken(v.token)} leaves` }).toBeDefined();
      }
      const d = (await seen())[k]! - answeredAt;
      samples.push(d);
      console.log(`AC-12 sample ${samples.length}: ${st.label}, token ${formatToken(v.token)}: ${d} ms`);
    }
  }
  const max = Math.max(...samples);
  console.log(`AC-12 samples (ms): ${samples.join(', ')} · max ${max} ms · gate ≤ ${GATE_MS} ms`);
  expect(samples.length, '14 samples').toBe(14);
  expect(max, 'AC-12 max (= p95 at n = 10) ≤ 3000 ms').toBeLessThanOrEqual(GATE_MS);
});
