// 05 step A17: CI visibility check (spec AC-19a, AC-25 last bullet; Test strategy Q5; plan A17, P-3; D-57, D-59).
// A mechanics check on the local stack, not the real chain (the two-phone stopwatch on staging measures that, B9(g)):
// staff B polls `staff_queue?select=<STAFF_QUEUE_COLUMNS>&center_id=eq.<c>&visit_status=eq.active` every
// staff_poll_interval_ms (2000) on a real clock, one read in flight; staff A sends 10 advance calls through queue-action
// at random offsets; per call: sample = (receive time of B's first read that shows the changed state) − (time A received
// its answer). Bound: p95 (nearest rank, so with 10 samples p95 = max) and max ≤ interval + 1 s = 3000 ms.
// Green on arrival (plan Owner decision 4), conditions asserted here: exactly 10 samples; for every sample B's
// first-seen changed state equals the state in A's answer (a poller that never sees a change FAILS, never skips);
// every sample printed; platform_settings.staff_poll_interval_ms = 2000 checked (as B reads it) before the loop; the
// select is built from STAFF_QUEUE_COLUMNS (architect P-3 condition: every column must exist in the view, else the first
// read is refused and the case fails). Samples are printed as step names (the junit reporter in CI drops console
// output but lists steps), plus a summary step that holds the p95/max assertions.
// Real clock on a shared runner: a flake goes to the architect (plan Risks); the bound is never loosened here.
// Imports: test-utils and supabase/functions/_shared/* only (the domain sync copy of packages/domain/src/queue.ts),
// never functions/queue-action/index.ts (plan A15 tester A-6).
// Data (H-1, H-2, H-3, H-6, D-38, docs/test-data.md): local only (`ignore: !LOCAL`); one throwaway center
// e2e-tmp-<runId>-<n> (deactivated at cleanup); fixed pool "E2E Queue Staff 1" (A) and "E2E Queue Staff 2" (B) as staff
// there, "E2E Queue Pool 1–3" as members, each with its OWN grant of exactly the 1 credit it debits; every visit is
// ended in a `finally` through the real SQL writer (test-utils endVisit, no refund). platform_settings is only read,
// never written, so there is nothing to restore; it is checked unchanged after the loop. Fixture wallets unchanged and
// the 05 reconciliation over this center close the file. Nothing logged here holds a phone, name, PIN or token.
// 11 E-6 (A4; spec AC-19, R-5): STAFF_QUEUE_COLUMNS = 22 names (after 10) + the 14 appended 11 names = 36, the 14
// last in spec order (literal below, never imported from the domain); B's PostgREST read of all 36 is accepted, and
// on B's first read (every tea queued, every shake locked) the 11 owner/time columns are null and *_is_mine false.
// Red before 11-M2 Part 6 + the domain sync (A4, CI functions): the list check (22 names, no 11 name).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { DEFAULT_POLL_INTERVAL_MS, STAFF_QUEUE_COLUMNS } from '../../functions/_shared/queue.ts';
import { Personas } from './test-utils/personas.ts';
import { sessionFor, userClient } from './test-utils/session.ts';
import { checkinCenter, type CheckinCenter, fixtureWallets } from './test-utils/checkin.ts';
import {
  type Actor, callQueue, startBody, stepBody, checkInPoolMember, endVisit, ensureMembership, ensureRole, leftoverGuard,
  poolUser, type QueueMember, type QVisit, reconcile05,
} from './test-utils/queue.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';

/** Owner condition: exactly this many samples. */
const SAMPLES = 10;
/** Spec AC-19a: commit → visible ≤ interval + 1 s at the 2 s default. */
const BOUND_MS = 3000;
/** 11 (AC-19, spec Part 6 order): the 14 staff_queue columns appended after 10's ice_label. */
const COLUMNS_11 = [
  'tea_preparing_at', 'tea_ready_at', 'tea_served_at', 'tea_owner_id', 'tea_owner_name', 'tea_is_mine',
  'tea_owner_since', 'shake_preparing_at', 'shake_ready_at', 'shake_served_at', 'shake_owner_id', 'shake_owner_name',
  'shake_is_mine', 'shake_owner_since',
] as const;
/** A poller that has not shown a change this long after A's answer fails the sample (never skipped). */
const SEE_TIMEOUT_MS = 10_000;

function ltest(name: string, fn: (t: Deno.TestContext) => Promise<void>): void {
  Deno.test({ name, ignore: !LOCAL, fn });
}

const personas = new Personas();
const admin = personas.admin;
const now = () => performance.now();
const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, Math.max(0, ms)));
/** Uniform integer in [0, n) from the platform CSPRNG. */
function randomInt(n: number): number {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return b[0] % n;
}

let center: CheckinCenter | null = null;
const startedVisits: string[] = [];
let fixtureAtStart: string[] | null = null;
let mainRan = false;

// ---------------------------------------------------------------------------------------------------------------
// B's poller: fixed cadence of `intervalMs`, one read in flight (the next read starts only after the previous ended).

type Row = Record<string, unknown>;
type Snap = { sentAt: number; receivedAt: number; states: Map<string, string>; rows: Row[] };

class Poller {
  readonly snaps: Snap[] = [];
  readonly errors: string[] = [];
  inFlight = 0;
  maxInFlight = 0;
  private running = true;
  private loop: Promise<void> | null = null;

  constructor(private readonly url: string, private readonly token: string, private readonly intervalMs: number) {}

  start(): void {
    this.loop = this.run();
  }

  private async run(): Promise<void> {
    let next = now();
    while (this.running) {
      const sentAt = now();
      this.inFlight++;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      try {
        const res = await fetch(this.url, { headers: { apikey: ANON, authorization: `Bearer ${this.token}` } });
        const text = await res.text();
        const receivedAt = now();
        if (res.status !== 200) {
          this.errors.push(`read ${this.snaps.length + this.errors.length}: status ${res.status} ${text.slice(0, 200)}`);
        } else {
          const rows = JSON.parse(text) as Row[];
          const states = new Map<string, string>();
          for (const r of rows) {
            states.set(r.tea_order_id as string, r.tea_state as string);
            states.set(r.shake_order_id as string, r.shake_state as string);
          }
          this.snaps.push({ sentAt, receivedAt, states, rows });
        }
      } catch (e) {
        this.errors.push(`read failed: ${(e as Error).name}`);
      } finally {
        this.inFlight--;
      }
      next += this.intervalMs;
      const wait = next - now();
      if (wait > 0) await sleep(wait);
      else next = now(); // a read longer than the interval: the next read starts right after it (never two in flight)
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.loop) await this.loop;
  }

  /** Waits until a read received after `after` satisfies `pred`; returns it, or null after `timeoutMs`. */
  async waitFor(after: number, pred: (s: Snap) => boolean, timeoutMs: number): Promise<Snap | null> {
    const deadline = now() + timeoutMs;
    for (;;) {
      const hit = this.snaps.find((s) => s.receivedAt > after && pred(s));
      if (hit) return hit;
      if (now() > deadline) return null;
      await sleep(20);
    }
  }
}

/** Nearest-rank percentile (p95 of 10 samples = the 10th value = max). */
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

// ---------------------------------------------------------------------------------------------------------------

/** Every sample is printed as a step name: CI runs `deno test --reporter=junit`, which drops console output but lists
 * each step (name included) in the job log and the junit artifact. A failed step aborts the case. */
async function printed(t: Deno.TestContext, name: string, fn: () => void): Promise<void> {
  console.log(`[A17] ${name}`);
  // B's poller keeps fetches and timers in flight across the step; the parent case (sanitizers on) stops it first.
  const ok = await t.step({ name, fn, sanitizeOps: false, sanitizeResources: false });
  if (!ok) throw new Error(`[A17] failed: ${name}`);
}

ltest('AC-19a CI visibility (local): B polls staff_queue (select = STAFF_QUEUE_COLUMNS) every 2000 ms, one read in flight; A sends exactly 10 advances through queue-action at random offsets; per call B first sees A\'s answer state; p95 and max of (B first sees − A received the answer) ≤ 3000 ms; every sample printed', async (t) => {
  mainRan = true;
  fixtureAtStart = await fixtureWallets(admin);
  center = await checkinCenter(personas, true);
  const c = center;
  const actor = async (name: string): Promise<Actor> => {
    const p = await poolUser(admin, name);
    return { ...p, s: await sessionFor(p.id, admin) };
  };
  const a = await actor('E2E Queue Staff 1');
  const b = await actor('E2E Queue Staff 2');
  await ensureRole(admin, a.id, 'staff', c.id);
  await ensureRole(admin, b.id, 'staff', c.id);
  const members: QueueMember[] = [];
  for (const name of ['E2E Queue Pool 1', 'E2E Queue Pool 2', 'E2E Queue Pool 3']) {
    const m = await actor(name);
    members.push({ ...m, membershipId: await ensureMembership(personas, m, c.id) });
  }
  await leftoverGuard(admin, a.id, c.id, members.map((m) => m.id));

  // Owner condition: the staff interval is 2000 before the loop, read as B (the app's read path: RLS + column grant).
  const bClient = userClient(b.s);
  const ps = await bClient.from('platform_settings').select('staff_poll_interval_ms').single();
  assertEquals(ps.error, null, 'B reads platform_settings');
  const intervalMs = ps.data?.staff_poll_interval_ms as number;
  assertEquals(intervalMs, 2000, 'platform_settings.staff_poll_interval_ms = 2000 before the loop');
  assertEquals(intervalMs, DEFAULT_POLL_INTERVAL_MS, 'the default the clients use');
  assertEquals(intervalMs + 1000, BOUND_MS, 'bound = interval + 1 s');

  const visits: QVisit[] = [];
  let poller: Poller | null = null;
  try {
    for (const m of members) {
      const v = await checkInPoolMember(personas, m, c);
      visits.push(v);
      startedVisits.push(v.visitId);
    }
    const [v1, v2, v3] = visits;
    // 10 staff edges over 3 visits; no shake preparing→served (that would complete the visit and drop it from B's
    // `visit_status=eq.active` read, so B could not see the state). Tea completed unlocks the shake (shake → queued).
    // 11 A5 (owner default 22 Dec 23:09, value swap of the E-4 kind): A may hold one open token (11 AC-4) and starts in
    // FIFO order (AC-7), so A takes each tea through start → ready → served before the next; then v1's Tea done.
    const steps: { orderId: string; label: string; from: string; to: string }[] = [
      { orderId: v1.teaId, label: 'v1 tea', from: 'queued', to: 'preparing' },
      { orderId: v1.teaId, label: 'v1 tea', from: 'preparing', to: 'ready' },
      { orderId: v1.teaId, label: 'v1 tea', from: 'ready', to: 'served' },
      { orderId: v2.teaId, label: 'v2 tea', from: 'queued', to: 'preparing' },
      { orderId: v2.teaId, label: 'v2 tea', from: 'preparing', to: 'ready' },
      { orderId: v2.teaId, label: 'v2 tea', from: 'ready', to: 'served' },
      { orderId: v3.teaId, label: 'v3 tea', from: 'queued', to: 'preparing' },
      { orderId: v3.teaId, label: 'v3 tea', from: 'preparing', to: 'ready' },
      { orderId: v3.teaId, label: 'v3 tea', from: 'ready', to: 'served' },
      { orderId: v1.teaId, label: 'v1 tea', from: 'served', to: 'completed' },
    ];
    assertEquals(steps.length, SAMPLES, 'exactly 10 start/step calls');

    const cols = [...STAFF_QUEUE_COLUMNS];
    // 11 E-6: the app's select list carries the 14 appended columns, last, in spec order (36 names, R-5).
    assertEquals([cols.length, cols.slice(-14)], [36, [...COLUMNS_11]], 'STAFF_QUEUE_COLUMNS = 22 + the 14 11 columns, last');
    const url = `${URL_}/rest/v1/staff_queue?select=${cols.join(',')}&center_id=eq.${c.id}&visit_status=eq.active`;
    poller = new Poller(url, b.s.accessToken, intervalMs);
    const t0 = now();
    poller.start();

    // B's first read: every STAFF_QUEUE_COLUMNS column exists (P-3) and the 3 fresh visits are there.
    const first = await poller.waitFor(t0, () => true, SEE_TIMEOUT_MS);
    assertEquals(poller.errors, [], 'B\'s reads are accepted (every STAFF_QUEUE_COLUMNS column exists in staff_queue)');
    assert(first, 'B read staff_queue');
    assertEquals(first.rows.length, 3, 'B sees the 3 active visits of the throwaway center');
    for (const r of first.rows) assertEquals(Object.keys(r).sort(), [...cols].sort(), 'row keys = STAFF_QUEUE_COLUMNS');
    for (const v of visits) {
      assertEquals([first.states.get(v.teaId), first.states.get(v.shakeId)], ['queued', 'locked'], 'initial states');
    }
    // 11 E-6 (AC-19 null rules over PostgREST): nothing started yet → no owner, no name, not mine, no 11 times.
    for (const r of first.rows) {
      assertEquals(COLUMNS_11.map((k) => [k, r[k]]), COLUMNS_11.map((k) => [k, k.endsWith('_is_mine') ? false : null]),
        'queued/locked row: 11 owner and time columns null, *_is_mine false');
    }

    const samples: number[] = [];
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      // B is up to date with the order's current state before A acts.
      const ready = await poller.waitFor(-1, (s) => s === poller!.snaps[poller!.snaps.length - 1] && s.states.get(st.orderId) === st.from, SEE_TIMEOUT_MS);
      assert(ready, `sample ${i + 1} (${st.label}): B's latest read shows ${st.from} before the call`);
      const offset = randomInt(intervalMs);
      await sleep(offset);
      const tSent = now();
      const r = await callQueue(a.s.accessToken, st.from === 'queued' ? startBody(st.orderId) : stepBody(st.orderId, st.from));
      const tAnswer = now();
      assertEquals(r.status, 200, `sample ${i + 1} (${st.label}): status (body ${r.text.slice(0, 200)})`);
      assertEquals([r.body?.ok, r.body?.noop, r.body?.orderId, r.body?.state], [true, false, st.orderId, st.to], `sample ${i + 1}: A's answer`);
      const answerState = r.body.state as string;
      // First read received after A sent the call whose state for this order differs from `from`.
      const seen = await poller.waitFor(tSent, (s) => s.states.get(st.orderId) !== st.from, Math.max(0, tAnswer - now()) + SEE_TIMEOUT_MS);
      const head = `sample ${i + 1}/${SAMPLES} ${st.label} ${st.from}→${st.to}: offset ${offset} ms, answer after ${Math.round(tAnswer - tSent)} ms`;
      if (!seen) {
        await printed(t, `${head}, B saw NO change within ${SEE_TIMEOUT_MS} ms`, () => {
          throw new Error(`sample ${i + 1} (${st.label}): B never saw a change within ${SEE_TIMEOUT_MS} ms of A's answer`);
        });
        return; // unreachable: printed() throws on a failed step
      }
      const seenState = seen.states.get(st.orderId) ?? '(row missing)';
      const ms = Math.round(seen.receivedAt - tAnswer);
      samples.push(ms);
      await printed(
        t,
        `${head}, B first saw '${seenState}' ${ms} ms after the answer (read sent ${Math.round(seen.sentAt - tAnswer)} ms, took ${Math.round(seen.receivedAt - seen.sentAt)} ms)`,
        () => assertEquals(seenState, answerState, `sample ${i + 1} (${st.label}): B's first-seen state = A's answer state`),
      );
    }

    // Platform settings unchanged by the loop (this file never writes them).
    const ps2 = await bClient.from('platform_settings').select('staff_poll_interval_ms').single();
    assertEquals(ps2.data?.staff_poll_interval_ms, 2000, 'platform_settings.staff_poll_interval_ms still 2000');

    await poller.stop();
    assertEquals(poller.errors, [], 'no failed read during the loop');
    assertEquals(poller.maxInFlight, 1, 'one read in flight');
    const gaps = poller.snaps.slice(1).map((s, k) => s.sentAt - poller!.snaps[k].sentAt);
    const meanGap = gaps.reduce((x, y) => x + y, 0) / Math.max(1, gaps.length);
    const sorted = [...samples].sort((x, y) => x - y);
    const p95 = percentile(sorted, 95);
    const max = sorted[sorted.length - 1];
    await printed(
      t,
      `summary: samples ms ${JSON.stringify(samples)}; n=${samples.length} p95=${p95} ms max=${max} ms median=${percentile(sorted, 50)} ms bound=${BOUND_MS} ms; reads=${poller.snaps.length} mean read spacing=${Math.round(meanGap)} ms (interval ${intervalMs} ms)`,
      () => {
        assertEquals(samples.length, SAMPLES, 'exactly 10 samples');
        assert(p95 <= BOUND_MS, `p95 ${p95} ms > ${BOUND_MS} ms (report to the architect; never loosen)`);
        assert(max <= BOUND_MS, `max ${max} ms > ${BOUND_MS} ms (report to the architect; never loosen)`);
      },
    );
  } finally {
    if (poller) await poller.stop();
    for (const v of visits) await endVisit(admin, a.id, v.visitId);
  }
});

ltest('no visit started by this file is left active; fixture wallets 10/5/3 unchanged', async () => {
  assert(mainRan && startedVisits.length === 3, `the visibility case started 3 visits (got ${startedVisits.length})`);
  const act = await admin.from('visits').select('id').in('id', startedVisits).eq('status', 'active');
  assertEquals(act.error, null);
  assertEquals(act.data, [], 'every visit this file started is ended');
  assert(fixtureAtStart, 'start snapshot missing');
  assertEquals(await fixtureWallets(admin), fixtureAtStart);
  assertEquals(fixtureAtStart, ['e2e-center:10:0', 'e2e-center-b:5:0', 'e2e-center:3:0']);
});

ltest('05 reconciliation over this file\'s center (spec NFR (1)–(4)): 3 visits, one −1 debit each, no refund, order states consistent, SUM = roster balance, none < 0', async () => {
  assert(center, 'center missing');
  const rec = await reconcile05(admin, [center.id]);
  assertEquals(rec.visitIds, [...startedVisits].sort(), 'exactly this file\'s visits at its center');
  assertEquals(rec.refunds, 0, 'no refund');
  assertEquals(rec.perCenterDebitMismatch, [], 'count(debit) = count(visits)');
  assertEquals(rec.visitsWithoutOneDebit, [], 'every visit exactly one −1 debit at its membership');
  assertEquals(rec.badRefunds, []);
  assertEquals(rec.inconsistentVisits, [], 'order states consistent with the visit status');
  assertEquals(rec.rosterMismatch, [], 'SUM(ledger) = member_roster.balance');
  assertEquals(rec.negative, [], 'no balance below 0');
});

ltest('cleanup: deactivate this run\'s e2e-tmp center (pool users are never deleted, D-38)', async () => {
  const problems = await personas.cleanup();
  assertEquals(problems, []);
  const active = await admin.from('centers').select('slug').like('slug', `e2e-tmp-${personas.runId}-%`).eq('is_active', true);
  assertEquals(active.data, [], 'no active center of this run is left');
});
