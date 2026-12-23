// 11 step A5 (spec Test strategy §2 R-1, R-2, R-2b, R-5, R-6, R-7, R-9 (start); plan A5). Real concurrency on
// public.queue_start_order: two (or five) direct Postgres sessions call the SQL function the way queue-action does
// (service-role definer, D-22). pgTAP runs in one session, so the races live here. A6 appends R-3, R-4, R-8 and R-9
// (takeover); A10 appends the R-5 8c variant and the part 8 SQL proof (§4).
// Forced cases: T1 = a transaction held open on its own connection; T2 is sent on another connection and is proven
// blocked by T1 (pg_blocking_pids, a row-lock wait in a statement that names the function, after its idempotency
// claim: granted RowExclusiveLock on idempotency_keys and an xid) before T1 commits; afterwards the stored idempotency
// row's xmin must equal the blocked backend's xid, so the answer is the blocked execution's, not a second one.
// Local stack only (ci.yml functions job): every case is ignored unless SUPABASE_URL and SUPABASE_DB_URL are local.
// Data (docs/test-data.md, D-38): one throwaway centre e2e-tmp-<runId>-<n> per case (so FIFO sees only that case's
// visits), deactivated by cleanup; staff and members are new member-pool users (+91 90000 6xxxx–9xxxx, "E2E Tmp Member
// <runId> <n>"), never deleted; each member gets an own grant of the one credit it debits; every visit a case creates
// is ended (queue_cancel_visit, refund false) in the finally block. Fixture wallets are never touched. No log line
// carries a phone, name, PIN or token; ids only.
// A6 cases (spec §2): R-3 takeover ∥ the owner's Ready, forced both ways (5 iterations each); R-4 two staff take over
// the same token at once (20 iterations); R-8 lock-order smoke (start, step, takeover, tea_done, cancel, a check-in, a
// guest create and a centre deactivation at one centre at once, 20 iterations, no 40P01 and no raised error); R-9 same
// key ×5 for takeover. Expected RED before 11-A6 (CI functions): public.queue_take_over_order does not exist (42883)
// in R-3, R-4, R-9 (takeover) and in R-8's takeover call (R-8 asserts that no call raised); setup is green before A6.
// Expected RED before 11-A5 (CI functions): public.queue_start_order does not exist (42883 "function ... does not
// exist") in every case; setup (centres, users, grants, check-ins, cancels) is green before A5.
// A10 cases (spec Test strategy §2 R-5, §4 "Functional proof of the part 8 SQL"; plan A10): PART8_SQL below is the
// CANONICAL reconciliation part 8 text (8a–8e). A10 tester B copies it verbatim into scripts/tests/volume-timing.test.sh
// (psql step reconcile11, all of dev); the only allowed difference is the lines marked `-- per-center`, which the
// all-of-dev copy drops (seed-volume-guard.test.ts checks the copy). Here it is scoped to one throwaway centre ($1):
// 0 for every sub-part on good data (with non-vacuous counts); exactly 1 for each planted 8c / 8d / 8e violation
// (owner session, `session_replication_role = replica`, rolled back); R-5's two shapes: a same-kind shake unlocked in
// an uncommitted T1 that commits within 2 s → 8c 0, the same T1 held 3 s → 8c exactly 1. 8a/8b cannot be planted while
// orders_one_open_per_owner and orders_owner_shape hold (pgTAP proves those exist); they are 0 on good data. Green on
// arrival: the SQL under test is this file's own text over the A5/A6 schema (not red evidence; listed in the handoff).
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL (default the local stack).
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { Client } from 'jsr:@db/postgres@0.19.5';
import { Personas, type Persona } from './test-utils/personas.ts';
import { checkinBody, checkinCenter, type CheckinCenter, checkinRequestHash, sha256Hex } from './test-utils/checkin.ts';
import { endVisit, ensureMembership, ensureRole, grant } from './test-utils/queue.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const DB_URL = Deno.env.get('SUPABASE_DB_URL') ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DB_LOCAL = /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URL);
const T = { ignore: !(LOCAL && DB_LOCAL), sanitizeOps: false, sanitizeResources: false };

const personas = new Personas();
const admin = personas.admin;
const created: { visitId: string; staff: string }[] = [];

// --- direct Postgres ----------------------------------------------------------------------------------------------
const opened = new Set<Client>();
async function connect(): Promise<Client> {
  if (!DB_LOCAL) throw new Error('queue-workflow-concurrency runs only against the local stack');
  const u = new URL(DB_URL);
  const c = new Client({
    hostname: u.hostname, port: Number(u.port || '5432'), user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password), database: u.pathname.slice(1) || 'postgres', tls: { enabled: false },
  });
  await c.connect();
  opened.add(c);
  return c;
}
async function disconnect(c: Client): Promise<void> {
  opened.delete(c);
  await c.end().catch(() => {});
}
async function q<R>(c: Client, text: string, ...args: unknown[]): Promise<R[]> {
  return (await c.queryObject<R>(text, args)).rows;
}
// deno-lint-ignore no-explicit-any
async function one(c: Client, text: string, ...args: unknown[]): Promise<any> {
  const [{ r }] = await q<{ r: unknown }>(c, text, ...args);
  return typeof r === 'string' ? JSON.parse(r) : r;
}
let pollP: Promise<Client> | null = null;
const poller = () => (pollP ??= connect());

const START_SQL = 'select public.queue_start_order($1::uuid, $2::uuid, $3::text, $4::uuid) as r';
const STEP_SQL = 'select public.queue_advance_order($1::uuid, $2::uuid, $3::text, $4::uuid, $5::public.order_state) as r';
const CANCEL_SQL = "select public.queue_cancel_visit($1::uuid, $2::uuid, $3::text, $4::uuid, 'E2E 11 race', false) as r";
const DEACTIVATE_SQL = "select public.admin_set_center_active($1::uuid, $2::uuid, $3::text, $4::uuid, false, 'E2E 11 race') as r";
// R-7 teardown: an inactive centre grants nothing, so queue_cancel_visit answers `forbidden` for its staff (A5 fix:
// the cleanup's endVisit failed on R-7's visit); the centre is reactivated, the visit ended by cleanup, which then
// deactivates every centre of this run.
const REACTIVATE_SQL = "select public.admin_set_center_active($1::uuid, $2::uuid, $3::text, $4::uuid, true, 'E2E 11 race teardown') as r";
const TAKEOVER_SQL = 'select public.queue_take_over_order($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid) as r';
const TEA_DONE_SQL = 'select public.member_complete_tea($1::uuid, $2::uuid, $3::text, $4::uuid) as r';
const GUEST_SQL =
  'select public.queue_create_guest_visit($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, false, $6::uuid, $7::uuid, null::uuid) as r';
const CHECKIN_SQL =
  'select public.member_check_in($1::uuid, $2::uuid, $3::text, $4::text, $5::uuid, $6::boolean, $7::uuid, $8::uuid, $9::integer) as r';

type Call = { key: string; hash: string };
async function call(): Promise<Call> {
  return { key: crypto.randomUUID(), hash: await sha256Hex(crypto.randomUUID()) };
}
// deno-lint-ignore no-explicit-any
async function start(c: Client, actor: string, orderId: string, k?: Call): Promise<any> {
  const x = k ?? await call();
  return one(c, START_SQL, actor, x.key, x.hash, orderId);
}
// deno-lint-ignore no-explicit-any
async function step(c: Client, actor: string, orderId: string, expected: string): Promise<any> {
  const x = await call();
  return one(c, STEP_SQL, actor, x.key, x.hash, orderId, expected);
}

// deno-lint-ignore no-explicit-any
async function takeover(c: Client, actor: string, orderId: string, expectedOwner: string, k?: Call): Promise<any> {
  const x = k ?? await call();
  return one(c, TAKEOVER_SQL, actor, x.key, x.hash, orderId, expectedOwner);
}

/** T1: a transaction held open on its own connection. */
async function openT1() {
  const conn = await connect();
  await conn.queryArray('begin');
  const [{ pid }] = await q<{ pid: number }>(conn, 'select pg_backend_pid() as pid');
  let open = true;
  return {
    conn, pid,
    async commit() { if (open) { open = false; await conn.queryArray('commit'); } },
    async close() {
      if (open) { open = false; await conn.queryArray('rollback').catch(() => {}); }
      await disconnect(conn);
    },
  };
}

type Waiter = { pid: number; xid: string; waitEvent: string };
const WAITER_SQL = `select a.pid, a.wait_event, a.backend_xid::text as xid
     from pg_stat_activity a
    where $1::int = any (pg_blocking_pids(a.pid))
      and a.wait_event_type = 'Lock'
      and a.wait_event in ('transactionid', 'tuple')
      and a.pid not in ($1::int, pg_backend_pid())
      and strpos(a.query, $2::text) > 0
      and a.backend_xid is not null
      and exists (select 1 from pg_locks l
                   where l.pid = a.pid and l.locktype = 'relation'
                     and l.relation = 'public.idempotency_keys'::regclass
                     and l.mode = 'RowExclusiveLock' and l.granted)
    order by a.pid`;

/** Waits until a session running `fn` is blocked by T1 (`pid`) past its idempotency claim; fails if `pending`
 * settles first or nothing is seen within 5 s. */
async function waitBlocked(pid: number, pending: Promise<unknown>, fn: string, label: string): Promise<Waiter> {
  const settled: { done: boolean; v?: unknown } = { done: false };
  pending.then((v) => { settled.done = true; settled.v = v; }, (e) => { settled.done = true; settled.v = String(e); });
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (settled.done) throw new Error(`harness: ${label} never blocked on T1 (finished first: ${JSON.stringify(settled.v)?.slice(0, 200)})`);
    const rows = await q<{ pid: number; wait_event: string; xid: string }>(await poller(), WAITER_SQL, pid, fn);
    if (rows.length > 0) {
      assertEquals(rows.length, 1, `${label}: exactly one session blocked by T1`);
      console.log(`waitBlocked ${label} (${fn}): pid ${rows[0].pid} xid ${rows[0].xid} wait_event ${rows[0].wait_event}`);
      return { pid: rows[0].pid, xid: rows[0].xid, waitEvent: rows[0].wait_event };
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`harness: ${label} never blocked on T1 (no ${fn} session past its claim in a row-lock wait within 5 s)`);
}

/** The answer comes from the blocked execution: the stored idempotency row's xmin = the waiter's xid. */
async function assertFromWaiter(w: Waiter, actor: string, key: string, label: string): Promise<void> {
  const rows = await q<{ xmin: string }>(await poller(),
    'select xmin::text as xmin from public.idempotency_keys where actor_id = $1::uuid and key = $2::uuid', actor, key);
  assertEquals(rows[0]?.xmin ?? 'none', w.xid, `${label}: stored idempotency xmin = blocked backend xid`);
}

// --- data ---------------------------------------------------------------------------------------------------------
type V = { visitId: string; teaId: string; shakeId: string; tokenNo: number; member: string };

async function staffAt(...centers: CheckinCenter[]): Promise<Persona> {
  const p = await personas.poolMember({ role: 'staff', centerId: centers[0].id });
  for (const c of centers.slice(1)) await ensureRole(admin, p.id, 'staff', c.id);
  return p;
}

/** A fresh pool member with one own credit at `c`, then a committed check-in (direct SQL, as member-checkin calls it). */
async function checkIn(c: CheckinCenter, staffForCleanup: string, conn?: Client): Promise<V> {
  const m = await personas.poolMember();
  await grant(personas, await ensureMembership(personas, m, c.id), 1);
  const r = await checkInOn(conn ?? await poller(), m.id, c);
  if (r?.ok !== true) throw new Error(`setup: check-in refused (${JSON.stringify(r?.code ?? null)})`);
  return await visitOf(r.visitId as string, m.id, staffForCleanup);
}
// deno-lint-ignore no-explicit-any
async function checkInOn(conn: Client, member: string, c: CheckinCenter): Promise<any> {
  const body = checkinBody(c);
  const hash = await checkinRequestHash(body);
  return one(conn, CHECKIN_SQL, member, body.idempotencyKey, hash, c.slug, body.teaFlavorId, body.surprise,
    body.temperatureId, body.shakeId, null);
}
async function visitOf(visitId: string, member: string, staffForCleanup: string): Promise<V> {
  created.push({ visitId, staff: staffForCleanup });
  const rows = await q<{ id: string; kind: string; token_no: number }>(await poller(),
    'select o.id::text as id, o.kind::text as kind, v.token_no from public.orders o join public.visits v on v.id = o.visit_id where o.visit_id = $1::uuid',
    visitId);
  const tea = rows.find((r) => r.kind === 'tea');
  const shake = rows.find((r) => r.kind === 'shake');
  if (!tea || !shake) throw new Error('setup: visit without tea and shake');
  return { visitId, teaId: tea.id, shakeId: shake.id, tokenNo: Number(rows[0].token_no), member };
}

type OrderRow = { state: string; owner_id: string | null };
async function orderRow(orderId: string): Promise<OrderRow> {
  const [r] = await q<OrderRow>(await poller(), 'select state::text as state, owner_id::text as owner_id from public.orders where id = $1::uuid', orderId);
  return r;
}
async function openOf(owner: string): Promise<number> {
  const [r] = await q<{ n: number }>(await poller(),
    "select count(*)::int as n from public.orders where owner_id = $1::uuid and state in ('preparing','ready')", owner);
  return r.n;
}
async function auditFor(keys: string[]): Promise<{ action: string; object_id: string }[]> {
  return await q(await poller(),
    'select action, object_id::text as object_id from public.audit_events where request_id = any($1::uuid[])', keys);
}
async function idemFor(actor: string, keys: string[]) {
  // deno-lint-ignore no-explicit-any
  return await q<{ action: string; response: any }>(await poller(),
    'select action, response from public.idempotency_keys where actor_id = $1::uuid and key = any($2::uuid[])', actor, keys);
}
/** Walks a tea queued → served (start, ready, served) by `s`; `s` holds no open order afterwards (served is not open). */
async function serveTea(s: string, v: V): Promise<void> {
  const c = await poller();
  const r0 = await start(c, s, v.teaId);
  assert(r0?.ok === true, `setup: start tea (${JSON.stringify(r0?.code ?? null)})`);
  for (const e of ['preparing', 'ready']) {
    const r = await step(c, s, v.teaId, e);
    assert(r?.ok === true, `setup: step tea from ${e} (${JSON.stringify(r?.code ?? null)})`);
  }
}

function settledCodes(rs: { ok?: boolean; code?: string }[]): string[] {
  return rs.map((r) => (r?.ok === true ? 'ok' : String(r?.code))).sort();
}

// --- R-1 ----------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: 'R-1(a) two staff start the same FIFO-first token at once → one 200, one stored state_changed {preparing}; one owner, one audit row, 2 idempotency rows',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [s1, s2] = [await staffAt(c), await staffAt(c)];
    const v = await checkIn(c, s1.id);
    const [c1, c2] = [await connect(), await connect()];
    try {
      const [k1, k2] = [await call(), await call()];
      const [r1, r2] = await Promise.all([start(c1, s1.id, v.teaId, k1), start(c2, s2.id, v.teaId, k2)]);
      assertEquals(settledCodes([r1, r2]), ['ok', 'state_changed'], `answers ${JSON.stringify([r1?.code, r2?.code])}`);
      const [win, lose, winKey, loseKey, loser] = r1.ok === true ? [s1, r2, k1, k2, s2] : [s2, r1, k2, k1, s1];
      assertEquals(lose.currentState, 'preparing', 'loser: currentState preparing');
      assertEquals(lose.tokenNo, v.tokenNo, 'loser: tokenNo');
      assertEquals(await orderRow(v.teaId), { state: 'preparing', owner_id: win.id }, 'one owner = the winner');
      const audit = await auditFor([k1.key, k2.key]);
      assertEquals(audit.map((a) => [a.action, a.object_id]), [['order.advanced', v.teaId]], 'exactly one order.advanced row');
      assertEquals((await idemFor(win.id, [winKey.key])).map((r) => r.action), ['order.start'], 'winner idempotency row');
      const stored = await idemFor(loser.id, [loseKey.key]);
      assertEquals(stored.length, 1, 'loser idempotency row stored');
      assertEquals(stored[0].response, lose, 'the stored response = the loser answer');
    } finally {
      await disconnect(c1);
      await disconnect(c2);
    }
  },
});

Deno.test({
  ...T,
  name: 'R-1(b) forced: T1 start uncommitted, T2 start of the same token blocks; T1 commits → T2 state_changed {preparing}',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [s1, s2] = [await staffAt(c), await staffAt(c)];
    const v = await checkIn(c, s1.id);
    const t1 = await openT1();
    const c2 = await connect();
    try {
      const r1 = await start(t1.conn, s1.id, v.teaId);
      assertEquals(r1?.ok, true, `T1 start (${JSON.stringify(r1?.code ?? null)})`);
      const k2 = await call();
      const pending = start(c2, s2.id, v.teaId, k2);
      const w = await waitBlocked(t1.pid, pending, 'queue_start_order', 'R-1(b) T2');
      await t1.commit();
      const r2 = await pending;
      assertEquals(r2?.code, 'state_changed', `T2 answer ${JSON.stringify(r2)}`);
      assertEquals(r2.currentState, 'preparing', 'T2 currentState');
      await assertFromWaiter(w, s2.id, k2.key, 'R-1(b)');
      assertEquals(await orderRow(v.teaId), { state: 'preparing', owner_id: s1.id }, 'owner = T1 staff');
    } finally {
      await t1.close();
      await disconnect(c2);
    }
  },
});

// --- R-2 / R-2b ---------------------------------------------------------------------------------------------------
/** Two FIFO-first orders for one person: tea of V1 at `a` and shake of V2 at `b` (V2's tea completed by a helper). */
async function pairR2(a: CheckinCenter, b: CheckinCenter, s: Persona): Promise<{ teaV1: string; shakeV2: string }> {
  const helper = await staffAt(b);
  const v2 = await checkIn(b, helper.id);
  await serveTea(helper.id, v2);
  const r = await step(await poller(), helper.id, v2.teaId, 'served');
  assert(r?.ok === true, `setup: Tea done (${JSON.stringify(r?.code ?? null)})`);
  assertEquals((await orderRow(v2.shakeId)).state, 'queued', 'setup: V2 shake unlocked');
  const v1 = await checkIn(a, s.id);
  return { teaV1: v1.teaId, shakeV2: v2.shakeId };
}

async function r2AtOnce(a: CheckinCenter, b: CheckinCenter, s: Persona, label: string) {
  const p = await pairR2(a, b, s);
  const [c1, c2] = [await connect(), await connect()];
  try {
    const [r1, r2] = await Promise.all([start(c1, s.id, p.teaV1), start(c2, s.id, p.shakeV2)]);
    assertEquals(settledCodes([r1, r2]), ['ok', 'open_token_exists'], `${label}: answers ${JSON.stringify([r1?.code, r2?.code])}`);
    const [win, lose] = r1.ok === true ? [r1, r2] : [r2, r1];
    if (lose.orderId !== null) assertEquals(lose.orderId, win.orderId, `${label}: open_token_exists names the winner`);
    assertEquals(await openOf(s.id), 1, `${label}: never two open orders for one person`);
  } finally {
    await disconnect(c1);
    await disconnect(c2);
  }
}

async function r2Forced(a: CheckinCenter, b: CheckinCenter, s: Persona, label: string) {
  const p = await pairR2(a, b, s);
  const t1 = await openT1();
  const c2 = await connect();
  try {
    const r1 = await start(t1.conn, s.id, p.teaV1);
    assertEquals(r1?.ok, true, `${label}: T1 start (${JSON.stringify(r1?.code ?? null)})`);
    const k2 = await call();
    const pending = start(c2, s.id, p.shakeV2, k2);
    const w = await waitBlocked(t1.pid, pending, 'queue_start_order', `${label} T2`);
    await t1.commit();
    const r2 = await pending;
    assertEquals(r2?.code, 'open_token_exists', `${label}: T2 answer ${JSON.stringify(r2)}`);
    assert(r2.orderId === null || r2.orderId === p.teaV1, `${label}: open_token_exists names T1's order or is null (race path)`);
    await assertFromWaiter(w, s.id, k2.key, label);
    const stored = await idemFor(s.id, [k2.key]);
    assertEquals(stored[0]?.response, r2, `${label}: open_token_exists stored`);
    assertEquals(await orderRow(p.shakeV2), { state: 'queued', owner_id: null }, `${label}: T2 order unchanged`);
    assertEquals(await openOf(s.id), 1, `${label}: never two open orders for one person`);
  } finally {
    await t1.close();
    await disconnect(c2);
  }
}

Deno.test({
  ...T,
  name: 'R-2 one person starts tea (V1) and shake (V2) at once from two sessions → one ok, one open_token_exists; never two open orders',
  fn: async () => {
    const c = await checkinCenter(personas);
    await r2AtOnce(c, c, await staffAt(c), 'R-2(a)');
  },
});

Deno.test({
  ...T,
  name: 'R-2 forced: T1 start uncommitted, T2 (same person, other order) waits on the one-open index entry → open_token_exists after T1 commits',
  fn: async () => {
    const c = await checkinCenter(personas);
    await r2Forced(c, c, await staffAt(c), 'R-2(b)');
  },
});

Deno.test({
  ...T,
  name: 'R-2b across two centres: one person staff at A and B starts at A and B at once and forced → one ok, one open_token_exists (P-2)',
  fn: async () => {
    const [a, b] = [await checkinCenter(personas), await checkinCenter(personas)];
    await r2AtOnce(a, b, await staffAt(a, b), 'R-2b(a)');
    const [a2, b2] = [await checkinCenter(personas), await checkinCenter(personas)];
    await r2Forced(a2, b2, await staffAt(a2, b2), 'R-2b(b)');
  },
});

// --- R-5 ----------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: 'R-5 start ∥ an uncommitted check-in at the centre: the start of a later-unlocked shake succeeds without waiting on T1 (lock_timeout 2 s); T1 commits',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [s0, s1] = [await staffAt(c), await staffAt(c)];
    const v0 = await checkIn(c, s0.id);
    await serveTea(s0.id, v0); // tea served, s0 free
    const m1 = await personas.poolMember();
    await grant(personas, await ensureMembership(personas, m1, c.id), 1);
    const t1 = await openT1();
    const c2 = await connect();
    try {
      const ci = await checkInOn(t1.conn, m1.id, c); // uncommitted: its tea queued_at = t0
      assertEquals(ci?.ok, true, `T1 check-in (${JSON.stringify(ci?.code ?? null)})`);
      const done = await step(await poller(), s0.id, v0.teaId, 'served'); // committed: V0 shake queued_at > t0
      assertEquals(done?.ok, true, `Tea done (${JSON.stringify(done?.code ?? null)})`);
      await c2.queryArray("set lock_timeout = '2s'");
      const t0 = Date.now();
      const r = await start(c2, s1.id, v0.shakeId);
      const ms = Date.now() - t0;
      assertEquals(r?.ok, true, `start while T1 is open: ${JSON.stringify(r)}`);
      assert(ms < 2_000, `start did not wait on T1 (${ms} ms)`);
      await t1.commit();
      created.push({ visitId: ci.visitId as string, staff: s1.id });
      assertEquals(await orderRow(v0.shakeId), { state: 'preparing', owner_id: s1.id }, 'shake started by s1');
    } finally {
      await t1.close();
      await disconnect(c2);
    }
  },
});

// --- R-6 ----------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: 'R-6(i) forced: staff cancel uncommitted, start of the same visit blocks → visit_not_active after the cancel commits',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [s1, s2] = [await staffAt(c), await staffAt(c)];
    const v = await checkIn(c, s1.id);
    const t1 = await openT1();
    const c2 = await connect();
    try {
      const x = await call();
      const cr = await one(t1.conn, CANCEL_SQL, s1.id, x.key, x.hash, v.visitId);
      assertEquals(cr?.ok, true, `T1 cancel (${JSON.stringify(cr?.code ?? null)})`);
      const k2 = await call();
      const pending = start(c2, s2.id, v.teaId, k2);
      const w = await waitBlocked(t1.pid, pending, 'queue_start_order', 'R-6(i) start');
      await t1.commit();
      const r = await pending;
      assertEquals(r?.code, 'visit_not_active', `start answer ${JSON.stringify(r)}`);
      await assertFromWaiter(w, s2.id, k2.key, 'R-6(i)');
      assertEquals(await orderRow(v.teaId), { state: 'cancelled', owner_id: null }, 'tea cancelled, no owner');
      assertEquals(await openOf(s2.id), 0, 's2 holds no open order');
    } finally {
      await t1.close();
      await disconnect(c2);
    }
  },
});

Deno.test({
  ...T,
  name: 'R-6(ii) forced: start uncommitted, staff cancel of the same visit blocks → cancel ok after the start commits; the owner is freed and starts the next token at once',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [s1, s2] = [await staffAt(c), await staffAt(c)];
    const v = await checkIn(c, s1.id);
    const next = await checkIn(c, s1.id);
    const t1 = await openT1();
    const c2 = await connect();
    try {
      const r1 = await start(t1.conn, s1.id, v.teaId);
      assertEquals(r1?.ok, true, `T1 start (${JSON.stringify(r1?.code ?? null)})`);
      const x = await call();
      const pending = one(c2, CANCEL_SQL, s2.id, x.key, x.hash, v.visitId);
      const w = await waitBlocked(t1.pid, pending, 'queue_cancel_visit', 'R-6(ii) cancel');
      await t1.commit();
      const cr = await pending;
      assertEquals(cr?.ok, true, `cancel answer ${JSON.stringify(cr)}`);
      await assertFromWaiter(w, s2.id, x.key, 'R-6(ii)');
      assertEquals((await orderRow(v.teaId)).state, 'cancelled', 'started tea cancelled');
      assertEquals(await openOf(s1.id), 0, 'the owner is freed by the cancel');
      const r2 = await start(await poller(), s1.id, next.teaId);
      assertEquals(r2?.ok, true, `the same staff starts the next token at once (${JSON.stringify(r2?.code ?? null)})`);
    } finally {
      await t1.close();
      await disconnect(c2);
    }
  },
});

// --- R-7 ----------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: 'R-7 forced: centre deactivation uncommitted, start blocks on the centre → stored center_inactive, 0 writes besides the idempotency row',
  fn: async () => {
    const c = await checkinCenter(personas);
    const s = await staffAt(c);
    const v = await checkIn(c, s.id);
    const pa = await personas.platformAdmin();
    const t1 = await openT1();
    const c2 = await connect();
    try {
      const x = await call();
      const d = await one(t1.conn, DEACTIVATE_SQL, pa.id, x.key, x.hash, c.id);
      assertEquals(d?.ok, true, `T1 deactivate (${JSON.stringify(d?.code ?? null)})`);
      const k2 = await call();
      const pending = start(c2, s.id, v.teaId, k2);
      const w = await waitBlocked(t1.pid, pending, 'queue_start_order', 'R-7 start');
      await t1.commit();
      const r = await pending;
      assertEquals(r?.code, 'center_inactive', `start answer ${JSON.stringify(r)}`);
      await assertFromWaiter(w, s.id, k2.key, 'R-7');
      const stored = await idemFor(s.id, [k2.key]);
      assertEquals(stored[0]?.response, r, 'center_inactive stored');
      assertEquals(await auditFor([k2.key]), [], 'no audit row');
      assertEquals(await orderRow(v.teaId), { state: 'queued', owner_id: null }, 'order unchanged');
    } finally {
      await t1.close();
      await disconnect(c2);
      const y = await call();
      const re = await one(await poller(), REACTIVATE_SQL, pa.id, y.key, y.hash, c.id);
      // no_change = the deactivation never committed (the case failed before T1's commit)
      assert(re?.ok === true || re?.code === 'no_change', `R-7 teardown: reactivate (${JSON.stringify(re?.code ?? null)})`);
    }
  },
});

// --- R-9 (start) --------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: 'R-9 same key ×5 for start at once → five identical bodies, one transition, one audit row',
  fn: async () => {
    const c = await checkinCenter(personas);
    const s = await staffAt(c);
    const v = await checkIn(c, s.id);
    const conns = await Promise.all([0, 1, 2, 3, 4].map(() => connect()));
    try {
      const k = await call();
      const rs = await Promise.all(conns.map((cn) => start(cn, s.id, v.teaId, k)));
      for (let i = 1; i < 5; i++) assertEquals(rs[i], rs[0], `body ${i} = body 0`);
      assertEquals(rs[0]?.ok, true, `answer ${JSON.stringify(rs[0])}`);
      assertEquals(rs[0].noop, false, 'one transition (not a noop)');
      assertEquals(rs[0].ownerId, s.id, 'ownerId');
      assertEquals((await auditFor([k.key])).length, 1, 'one audit row');
      assertEquals(await orderRow(v.teaId), { state: 'preparing', owner_id: s.id }, 'one transition');
    } finally {
      for (const cn of conns) await disconnect(cn);
    }
  },
});

// --- A6: takeover races -------------------------------------------------------------------------------------------
type M = { id: string; membershipId: string };
/** A reusable pool member with a membership at `c` (one own credit is granted per check-in). */
async function memberAt(c: CheckinCenter): Promise<M> {
  const m = await personas.poolMember();
  return { id: m.id, membershipId: await ensureMembership(personas, m, c.id) };
}
/** Committed check-in of `m` at `c` with a fresh own credit (direct SQL, as member-checkin calls it). */
async function checkInAs(c: CheckinCenter, m: M, staffForCleanup: string): Promise<V> {
  await grant(personas, m.membershipId, 1);
  const r = await checkInOn(await poller(), m.id, c);
  if (r?.ok !== true) throw new Error(`setup: check-in refused (${JSON.stringify(r?.code ?? null)})`);
  return await visitOf(r.visitId as string, m.id, staffForCleanup);
}
async function takeoverAudit(key: string): Promise<{ action: string; object_id: string; before: unknown; after: unknown }[]> {
  return await q(await poller(),
    'select action, object_id::text as object_id, before, after from public.audit_events where request_id = $1::uuid', key);
}
function assertOneOwner(row: OrderRow, o: string, t: string, nO: number, nT: number, label: string) {
  assert(row.owner_id === o || row.owner_id === t, `${label}: the order has an owner (O or the taker): ${row.owner_id}`);
  assertEquals(nO + nT, 1, `${label}: exactly one open order across O and the taker (never two owners, never lost)`);
}

Deno.test({
  ...T,
  name: 'R-3(i) forced ×5: takeover uncommitted, the owner\'s step preparing blocks → not_owner after the takeover commits; the order stays preparing with the taker',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [o, t] = [await staffAt(c), await staffAt(c)];
    const m = await memberAt(c);
    for (let i = 0; i < 5; i++) {
      const label = `R-3(i) #${i}`;
      const v = await checkInAs(c, m, o.id);
      const r0 = await start(await poller(), o.id, v.teaId);
      assertEquals(r0?.ok, true, `${label}: setup start by O (${JSON.stringify(r0?.code ?? null)})`);
      const t1 = await openT1();
      const c2 = await connect();
      try {
        const r1 = await takeover(t1.conn, t.id, v.teaId, o.id);
        assertEquals([r1?.ok, r1?.noop, r1?.ownerId], [true, false, t.id], `${label}: T1 takeover ${JSON.stringify(r1)}`);
        const k2 = await call();
        const pending = one(c2, STEP_SQL, o.id, k2.key, k2.hash, v.teaId, 'preparing');
        const w = await waitBlocked(t1.pid, pending, 'queue_advance_order', `${label} step`);
        await t1.commit();
        const r2 = await pending;
        assertEquals(r2, { ok: false, code: 'not_owner', tokenNo: v.tokenNo }, `${label}: the owner's step after the takeover`);
        await assertFromWaiter(w, o.id, k2.key, label);
        const row = await orderRow(v.teaId);
        assertEquals(row, { state: 'preparing', owner_id: t.id }, `${label}: preparing, owner = the taker`);
        assertOneOwner(row, o.id, t.id, await openOf(o.id), await openOf(t.id), label);
      } finally {
        await t1.close();
        await disconnect(c2);
        await endVisit(admin, o.id, v.visitId);
      }
    }
  },
});

Deno.test({
  ...T,
  name: 'R-3(ii) forced ×5: the owner\'s Ready uncommitted, takeover blocks → ok on the ready order (before {owner_id O, state ready}); one owner',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [o, t] = [await staffAt(c), await staffAt(c)];
    const m = await memberAt(c);
    for (let i = 0; i < 5; i++) {
      const label = `R-3(ii) #${i}`;
      const v = await checkInAs(c, m, o.id);
      const r0 = await start(await poller(), o.id, v.teaId);
      assertEquals(r0?.ok, true, `${label}: setup start by O (${JSON.stringify(r0?.code ?? null)})`);
      const t1 = await openT1();
      const c2 = await connect();
      try {
        const r1 = await step(t1.conn, o.id, v.teaId, 'preparing');
        assertEquals([r1?.ok, r1?.state], [true, 'ready'], `${label}: T1 Ready ${JSON.stringify(r1)}`);
        const k2 = await call();
        const pending = takeover(c2, t.id, v.teaId, o.id, k2);
        const w = await waitBlocked(t1.pid, pending, 'queue_take_over_order', `${label} takeover`);
        await t1.commit();
        const r2 = await pending;
        assertEquals(r2, { ok: true, noop: false, orderId: v.teaId, kind: 'tea', state: 'ready', visitId: v.visitId, tokenNo: v.tokenNo, ownerId: t.id },
          `${label}: takeover after the Ready`);
        await assertFromWaiter(w, t.id, k2.key, label);
        const au = await takeoverAudit(k2.key);
        assertEquals(au.map((a) => [a.action, a.object_id, a.before]), [['order.taken_over', v.teaId, { owner_id: o.id, state: 'ready' }]],
          `${label}: one order.taken_over row, before {owner_id O, state ready}`);
        const row = await orderRow(v.teaId);
        assertEquals(row, { state: 'ready', owner_id: t.id }, `${label}: ready, owner = the taker`);
        assertOneOwner(row, o.id, t.id, await openOf(o.id), await openOf(t.id), label);
      } finally {
        await t1.close();
        await disconnect(c2);
        await endVisit(admin, o.id, v.visitId);
      }
    }
  },
});

Deno.test({
  ...T,
  name: 'R-4 two staff take over the same token at once ×20 → one ok, one owner_changed {tokenNo, currentState}; exactly one owner',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [o, t1s, t2s] = [await staffAt(c), await staffAt(c), await staffAt(c)];
    const m = await memberAt(c);
    const [c1, c2] = [await connect(), await connect()];
    try {
      for (let i = 0; i < 20; i++) {
        const label = `R-4 #${i}`;
        const v = await checkInAs(c, m, o.id);
        try {
          const r0 = await start(await poller(), o.id, v.teaId);
          assertEquals(r0?.ok, true, `${label}: setup start by O (${JSON.stringify(r0?.code ?? null)})`);
          const [k1, k2] = [await call(), await call()];
          const [r1, r2] = await Promise.all([takeover(c1, t1s.id, v.teaId, o.id, k1), takeover(c2, t2s.id, v.teaId, o.id, k2)]);
          assertEquals(settledCodes([r1, r2]), ['ok', 'owner_changed'], `${label}: answers ${JSON.stringify([r1?.code, r2?.code])}`);
          const [win, lose, loser, loseKey] = r1.ok === true ? [t1s, r2, t2s, k2] : [t2s, r1, t1s, k1];
          assertEquals(lose, { ok: false, code: 'owner_changed', tokenNo: v.tokenNo, currentState: 'preparing' }, `${label}: loser body`);
          assertEquals((await idemFor(loser.id, [loseKey.key]))[0]?.response, lose, `${label}: owner_changed stored`);
          assertEquals(await orderRow(v.teaId), { state: 'preparing', owner_id: win.id }, `${label}: one owner = the winner`);
          assertEquals((await auditFor([k1.key, k2.key])).map((a) => a.action), ['order.taken_over'], `${label}: one audit row`);
          assertEquals([await openOf(o.id), await openOf(t1s.id) + await openOf(t2s.id)], [0, 1], `${label}: O freed, one taker holds it`);
        } finally {
          await endVisit(admin, o.id, v.visitId);
        }
      }
    } finally {
      await disconnect(c1);
      await disconnect(c2);
    }
  },
});

Deno.test({
  ...T,
  name: 'R-8 lock-order smoke ×20: start, step, takeover, tea_done, cancel, a check-in, a guest create and the centre deactivation at one centre at once → no 40P01, no raised error',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [a, b, cs, d] = [await staffAt(c), await staffAt(c), await staffAt(c), await staffAt(c)];
    const ms = await Promise.all([0, 1, 2, 3, 4, 5].map(() => memberAt(c)));
    const pa = await personas.platformAdmin();
    const conns = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(() => connect()));
    const raised: string[] = [];
    try {
      for (let i = 0; i < 20; i++) {
        const label = `R-8 #${i}`;
        // FIFO setup: v2 tea preparing (A), v3 tea preparing (B), v4 tea served (D, free), then v1 (queued, FIFO-first) and v5
        const v2 = await checkInAs(c, ms[1], a.id);
        assertEquals((await start(await poller(), a.id, v2.teaId))?.ok, true, `${label}: setup start v2`);
        const v3 = await checkInAs(c, ms[2], a.id);
        assertEquals((await start(await poller(), b.id, v3.teaId))?.ok, true, `${label}: setup start v3`);
        const v4 = await checkInAs(c, ms[3], a.id);
        await serveTea(d.id, v4);
        const v1 = await checkInAs(c, ms[0], a.id);
        const v5 = await checkInAs(c, ms[4], a.id);
        await grant(personas, ms[5].membershipId, 1);
        const ks = await Promise.all([0, 1, 2, 3, 4, 5, 6].map(() => call()));
        const guest = checkinBody(c);
        const calls: [string, Promise<unknown>][] = [
          ['start', one(conns[0], START_SQL, d.id, ks[0].key, ks[0].hash, v1.teaId)],
          ['step', one(conns[1], STEP_SQL, a.id, ks[1].key, ks[1].hash, v2.teaId, 'preparing')],
          ['takeover', one(conns[2], TAKEOVER_SQL, cs.id, ks[2].key, ks[2].hash, v3.teaId, b.id)],
          ['tea_done', one(conns[3], TEA_DONE_SQL, v4.member, ks[3].key, ks[3].hash, v4.visitId)],
          ['cancel', one(conns[4], CANCEL_SQL, b.id, ks[4].key, ks[4].hash, v5.visitId)],
          ['check-in', checkInOn(conns[5], ms[5].id, c)],
          ['guest', one(conns[6], GUEST_SQL, a.id, ks[5].key, ks[5].hash, c.id, guest.teaFlavorId, guest.temperatureId, guest.shakeId)],
          ['deactivate', one(conns[7], DEACTIVATE_SQL, pa.id, ks[6].key, ks[6].hash, c.id)],
        ];
        const settled = await Promise.allSettled(calls.map(([, p]) => p));
        settled.forEach((r, j) => {
          if (r.status === 'rejected') {
            const code = (r.reason as { fields?: { code?: string } })?.fields?.code ?? 'unknown';
            raised.push(`${label} ${calls[j][0]}: ${code}`);
          }
        });
        // teardown: reactivate (no_change if the deactivation lost to nothing), then end every active visit at the centre
        const y = await call();
        const re = await one(await poller(), REACTIVATE_SQL, pa.id, y.key, y.hash, c.id);
        assert(re?.ok === true || re?.code === 'no_change', `${label}: reactivate (${JSON.stringify(re?.code ?? null)})`);
        const act = await q<{ id: string }>(await poller(),
          "select id::text as id from public.visits where center_id = $1::uuid and status = 'active'", c.id);
        for (const { id } of act) await endVisit(admin, a.id, id);
        for (const st of [a, b, cs, d]) assertEquals(await openOf(st.id), 0, `${label}: teardown frees ${st.id}`);
      }
      assertEquals(raised.filter((x) => x.endsWith('40P01')), [], 'no deadlock (40P01) in any iteration');
      assertEquals(raised, [], 'no call raised (every writer answered with a body)');
    } finally {
      for (const cn of conns) await disconnect(cn);
    }
  },
});

Deno.test({
  ...T,
  name: 'R-9 same key ×5 for takeover at once → five identical bodies, one owner change, one audit row',
  fn: async () => {
    const c = await checkinCenter(personas);
    const [o, t] = [await staffAt(c), await staffAt(c)];
    const v = await checkIn(c, o.id);
    const r0 = await start(await poller(), o.id, v.teaId);
    assertEquals(r0?.ok, true, `setup start by O (${JSON.stringify(r0?.code ?? null)})`);
    const conns = await Promise.all([0, 1, 2, 3, 4].map(() => connect()));
    try {
      const k = await call();
      const rs = await Promise.all(conns.map((cn) => takeover(cn, t.id, v.teaId, o.id, k)));
      for (let i = 1; i < 5; i++) assertEquals(rs[i], rs[0], `body ${i} = body 0`);
      assertEquals([rs[0]?.ok, rs[0]?.noop, rs[0]?.ownerId], [true, false, t.id], `answer ${JSON.stringify(rs[0])}`);
      assertEquals((await auditFor([k.key])).map((a) => a.action), ['order.taken_over'], 'one audit row');
      assertEquals(await orderRow(v.teaId), { state: 'preparing', owner_id: t.id }, 'one owner change');
      assertEquals((await idemFor(t.id, [k.key])).map((r) => r.action), ['order.takeover'], 'stored under order.takeover');
    } finally {
      for (const cn of conns) await disconnect(cn);
    }
  },
});

// --- A10: reconciliation part 8 (canonical SQL + proof) and the R-5 8c variant ---------------------------------------
/** Reconciliation part 8, one centre ($1), counts only, read-only. r8a = owners with > 1 order in preparing/ready;
 * r8b = preparing/ready orders without an owner; r8c = pairs (o, p): o started by 11 (its order.advanced row to
 * preparing has the key owner_id), p of the same centre, kind and visit service day, earlier in FIFO order, queued at
 * least 2 s before o's start (Risk 3 tolerance) and still queued then; r8d = order.advanced rows to served with the key
 * owner_id whose order is not preparing_at <= ready_at <= served_at; r8e = order.taken_over rows without two non-null,
 * different owners or with a state other than preparing/ready. open_orders / started / served / takeovers = rows
 * checked. */
const PART8_SQL = `with s as (
  select o.id, o.center_id, o.kind, o.queued_at, o.preparing_at, v.token_no, v.service_day
    from public.orders o
    join public.visits v on v.id = o.visit_id
   where exists (select 1 from public.audit_events a
                  where a.object_type = 'order' and a.object_id = o.id
                    and a.action = 'order.advanced' and a.after ->> 'state' = 'preparing'
                    and a.after ? 'owner_id')
     and o.center_id = $1::uuid -- per-center
), op as (
  select o.id, o.owner_id
    from public.orders o
   where o.state in ('preparing', 'ready')
     and o.center_id = $1::uuid -- per-center
), sv as (
  select a.object_type, a.object_id
    from public.audit_events a
   where a.action = 'order.advanced' and a.after ->> 'state' = 'served' and a.after ? 'owner_id'
     and a.center_id = $1::uuid -- per-center
), tk as (
  select a.before, a.after
    from public.audit_events a
   where a.action = 'order.taken_over'
     and a.center_id = $1::uuid -- per-center
)
select (select count(*) from (select op.owner_id from op where op.owner_id is not null
                                group by op.owner_id having count(*) > 1) x)::int as r8a,
       (select count(*) from op where op.owner_id is null)::int as r8b,
       (select count(*) from s o
          join public.orders p on p.center_id = o.center_id and p.kind = o.kind and p.id <> o.id
          join public.visits pv on pv.id = p.visit_id and pv.service_day = o.service_day
         where (p.queued_at, pv.token_no) < (o.queued_at, o.token_no)
           and p.queued_at <= o.preparing_at - interval '2 seconds'
           and coalesce(p.preparing_at, p.cancelled_at, 'infinity') > o.preparing_at)::int as r8c,
       (select count(*) from sv
         where not exists (select 1 from public.orders o
                            where sv.object_type = 'order' and o.id = sv.object_id
                              and o.preparing_at <= o.ready_at and o.ready_at <= o.served_at))::int as r8d,
       (select count(*) from tk
         where not coalesce(tk.before ->> 'owner_id' is not null and tk.after ->> 'owner_id' is not null
                            and tk.before ->> 'owner_id' <> tk.after ->> 'owner_id'
                            and tk.after ->> 'state' in ('preparing', 'ready'), false))::int as r8e,
       (select count(*) from op)::int as open_orders,
       (select count(*) from s)::int as started,
       (select count(*) from sv)::int as served,
       (select count(*) from tk)::int as takeovers`;

type Part8 = { r8a: number; r8b: number; r8c: number; r8d: number; r8e: number; open_orders: number; started: number; served: number; takeovers: number };
async function part8(conn: Client, centerId: string): Promise<Part8> {
  const [r] = await q<Part8>(conn, PART8_SQL, centerId);
  return r;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const START_AUDIT_SQL = `insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, before, after)
  values ($1::uuid, 'staff', 'order.advanced', 'order', $2::uuid, $3::uuid, jsonb_build_object('state', 'queued'),
          jsonb_build_object('state', 'preparing', 'kind', 'tea', 'visit_id', $4::uuid, 'token_no', $5::int, 'owner_id', $1::uuid,
                             'shake_unlocked', false, 'visit_completed', false))`;
const TAKEOVER_AUDIT_SQL = `insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, before, after)
  values ($1::uuid, 'staff', 'order.taken_over', 'order', $2::uuid, $3::uuid, jsonb_build_object('owner_id', $1::uuid, 'state', 'preparing'),
          jsonb_build_object('owner_id', $1::uuid, 'state', 'preparing', 'kind', 'tea', 'visit_id', $4::uuid, 'token_no', $5::int))`;

Deno.test({
  ...T,
  name: 'A10 part 8 SQL proof: good data (start, takeover, ready, served by the new owner, next FIFO start) → 8a–8e all 0 over non-vacuous counts; a planted fake start row, a served order without ready_at and a same-owner takeover row each give exactly 1 (rolled back)',
  fn: async (t) => {
    const c = await checkinCenter(personas);
    const [a, b, x] = [await staffAt(c), await staffAt(c), await staffAt(c)];
    const v1 = await checkIn(c, a.id);
    const v2 = await checkIn(c, a.id);
    const pc = await poller();
    const r1 = await start(pc, a.id, v1.teaId);
    assertEquals(r1?.ok, true, `setup: A starts V1 tea (${JSON.stringify(r1?.code ?? null)})`);
    const r2 = await takeover(pc, b.id, v1.teaId, a.id);
    assertEquals(r2?.ok, true, `setup: B takes over V1 tea (${JSON.stringify(r2?.code ?? null)})`);
    for (const e of ['preparing', 'ready']) {
      const r = await step(pc, b.id, v1.teaId, e);
      assertEquals(r?.ok, true, `setup: B steps V1 tea from ${e} (${JSON.stringify(r?.code ?? null)})`);
    }
    const r3 = await start(pc, a.id, v2.teaId);
    assertEquals(r3?.ok, true, `setup: A starts V2 tea, now FIFO-first (${JSON.stringify(r3?.code ?? null)})`);
    const good: Part8 = { r8a: 0, r8b: 0, r8c: 0, r8d: 0, r8e: 0, open_orders: 1, started: 2, served: 1, takeovers: 1 };
    assertEquals(await part8(pc, c.id), good, 'good data: 8a–8e 0; 1 open order, 2 starts, 1 served row, 1 takeover');
    // Two later queued teas, queued ≥ 2 s before the planting transaction starts (now() = its start time).
    const v3 = await checkIn(c, a.id);
    const v4 = await checkIn(c, a.id);
    await sleep(2_200);
    const conn = await connect();
    const lines: string[] = [];
    const planted = async (name: string, plant: () => Promise<void>, want: Partial<Part8>) => {
      await conn.queryArray('savepoint plant');
      await plant();
      const got = await part8(conn, c.id);
      for (const [k, v] of Object.entries(want)) assertEquals(got[k as keyof Part8], v, `${name}: ${k}`);
      for (const k of ['r8a', 'r8b', 'r8c', 'r8d', 'r8e'] as const) {
        if (!(k in want)) assertEquals(got[k], 0, `${name}: ${k} stays 0 (only the planted sub-part reports)`);
      }
      lines.push(`${name}: ${JSON.stringify(got)}`);
      await conn.queryArray('rollback to savepoint plant');
    };
    try {
      await conn.queryArray('begin');
      await conn.queryArray('set local session_replication_role = replica');
      const [{ role }] = await q<{ role: string }>(conn, "select current_setting('session_replication_role') as role");
      assertEquals(role, 'replica', 'control: triggers are off for the planted rows');
      assertEquals(await part8(conn, c.id), good, 'control: the transaction starts from the good data');
      await planted('8c fake start row: V4 tea started while the earlier V3 tea is still queued', async () => {
        await conn.queryObject(
          `update public.orders set state = 'preparing', owner_id = $2::uuid, owner_since = now(), preparing_at = now(),
                  state_changed_at = now() where id = $1::uuid and state = 'queued'`, [v4.teaId, x.id]);
        await conn.queryObject(START_AUDIT_SQL, [x.id, v4.teaId, c.id, v4.visitId, v4.tokenNo]);
      }, { r8c: 1, started: 3, open_orders: 2 });
      await planted('8d served order without ready_at (V1 tea, served by its owner B)', async () => {
        await conn.queryObject('update public.orders set ready_at = null where id = $1::uuid', [v1.teaId]);
      }, { r8d: 1, served: 1 });
      await planted('8e takeover row with the same owner before and after (V2 tea, owner A)', async () => {
        await conn.queryObject(TAKEOVER_AUDIT_SQL, [a.id, v2.teaId, c.id, v2.visitId, v2.tokenNo]);
      }, { r8e: 1, takeovers: 2 });
    } finally {
      await conn.queryArray('rollback').catch(() => {});
      await disconnect(conn);
    }
    assertEquals(await part8(await poller(), c.id), good, 'control: everything planted was rolled back');
    assertEquals((await orderRow(v3.teaId)).state, 'queued', 'control: V3 tea still queued');
    assertEquals((await orderRow(v4.teaId)).state, 'queued', 'control: V4 tea still queued');
    for (const l of lines) await t.step(`A10 part 8 planted: ${l}`, () => {});
  },
});

/** R-5 shape for 8c: Vx's shake is unlocked inside an uncommitted T1 (queued_at = T1's start); after `holdMs`, V0's
 * shake is unlocked and committed, then started by S1 (without waiting on T1); T1 commits; part 8 runs. */
async function r5Shakes(holdMs: number, label: string): Promise<Part8> {
  const c = await checkinCenter(personas);
  const [s0, s1, sx] = [await staffAt(c), await staffAt(c), await staffAt(c)];
  const vx = await checkIn(c, sx.id);
  const v0 = await checkIn(c, s0.id);
  await serveTea(sx.id, vx);
  await serveTea(s0.id, v0);
  const t1 = await openT1();
  const c2 = await connect();
  try {
    const dx = await step(t1.conn, sx.id, vx.teaId, 'served'); // uncommitted: Vx shake queued_at = T1 start
    assertEquals(dx?.ok, true, `${label}: Tea done of Vx inside T1 (${JSON.stringify(dx?.code ?? null)})`);
    if (holdMs > 0) await sleep(holdMs);
    const d0 = await step(await poller(), s0.id, v0.teaId, 'served'); // committed: V0 shake queued_at later
    assertEquals(d0?.ok, true, `${label}: Tea done of V0 (${JSON.stringify(d0?.code ?? null)})`);
    await c2.queryArray("set lock_timeout = '2s'");
    const t0 = Date.now();
    const r = await start(c2, s1.id, v0.shakeId);
    const ms = Date.now() - t0;
    assertEquals(r?.ok, true, `${label}: start of V0 shake while T1 is open: ${JSON.stringify(r)}`);
    assert(ms < 2_000, `${label}: the start waited on T1 (${ms} ms)`);
    await t1.commit();
    assertEquals((await orderRow(vx.shakeId)).state, 'queued', `${label}: Vx shake queued after T1 commits`);
    return await part8(await poller(), c.id);
  } finally {
    await t1.close();
    await disconnect(c2);
  }
}

Deno.test({
  ...T,
  name: 'A10 R-5 8c tolerance: a same-kind shake unlocked in an uncommitted T1 that commits within 2 s is not reported (8c 0; 8a, 8b, 8d, 8e 0)',
  fn: async () => {
    const p = await r5Shakes(0, 'R-5 8c within 2 s');
    assertEquals([p.r8a, p.r8b, p.r8c, p.r8d, p.r8e], [0, 0, 0, 0, 0], `part 8 ${JSON.stringify(p)}`);
    assertEquals([p.started, p.served], [3, 2], 'non-vacuous: three 11 starts (two teas, one shake) and two owner-served teas');
  },
});

Deno.test({
  ...T,
  name: 'A10 R-5 8c variant: the same T1 held 3 s before the later shake is started → 8c reports exactly 1 (the 2 s tolerance is not vacuous)',
  fn: async () => {
    const p = await r5Shakes(3_000, 'R-5 8c held 3 s');
    assertEquals(p.r8c, 1, `8c over the 3 s hold: ${JSON.stringify(p)}`);
    assertEquals([p.r8a, p.r8b, p.r8d, p.r8e], [0, 0, 0, 0], `the other sub-parts stay 0: ${JSON.stringify(p)}`);
  },
});

// --- cleanup ------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: 'cleanup: every visit of this file ended (no refund), throwaway centres deactivated, connections closed',
  fn: async () => {
    try {
      for (const v of created) await endVisit(admin, v.staff, v.visitId);
      const problems = await personas.cleanup();
      assertEquals(problems, [], 'cleanup problems');
    } finally {
      if (pollP) await disconnect(await pollP);
      for (const c of [...opened]) await disconnect(c);
    }
  },
});
