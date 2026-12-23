// 11 step A5 (start/step part; spec API → `queue-action`, AC-4, AC-6..AC-15, AC-22, AC-23; plan A5; the takeover part
// is appended by A6's own test: commit). queue-action over HTTP:
//   start {idempotencyKey, orderId} → queue_start_order; step {idempotencyKey, orderId, expectedState} →
//   queue_advance_order; a pre-11 `advance` body → 400 invalid_request before SQL (no idempotency row); step with
//   expectedState queued → 400 invalid_transition before SQL; new codes not_next / open_token_exists / not_owner → 409;
//   start/step answers carry ownerId; the replay / conflict rules of 05 hold for start (AC-23).
// Targets: local stack (CI functions), hosted dev (`regression.yml` nightly; A10 adds this file to its Deno list) and,
// from A10 (O-2 (a), owner 22 Dec 23:09), hosted staging (release regression 3(b)): there the cases run on a fresh
// throwaway centre e2e-tmp-<runId>-<n> per run and two of this file's pool staff that hold no open order (read first;
// fewer than two free → the setup fails with a named message), and nothing is ever drained. Any other target (prod):
// every case is ignored (writes nothing).
// Data (docs/test-data.md, D-38): L = a throwaway centre e2e-tmp-<runId>-<n>; hosted dev = the reusable `e2e-queue-n`
// (reactivated at the start, deactivated at the end, as queue-action.test.ts). Actors are this file's own fixed pool
// ("E2E Q11 Staff 1/2" staff at the centre, "E2E Q11 Pool 1/2" members with their own grant of what they debit),
// +91 90000 6xxxx–9xxxx, never deleted. Fixture wallets are never touched.
// C-9 (owner 22 Dec 12:18, dev only, never staging/prod; Risk 10): the setup case first cancels, without refund,
// every active visit at the centre and every visit holding an open order of this file's staff (leftovers of a crashed
// run would make FIFO answer not_next or the one-open rule open_token_exists); logged by id only.
// A6 (takeover part; spec API `takeover {idempotencyKey, orderId, expectedOwnerId}` → queue_take_over_order, AC-16,
// AC-17 (sequential), AC-22, AC-23): shape faults → 400 invalid_request (not stored); a queued order → 409
// state_changed; a stale expectedOwnerId → 409 owner_changed (checked before open_token_exists); a caller holding
// another open order → 409 open_token_exists; success → 200 {ok, noop:false, orderId, kind, state, visitId, tokenNo,
// ownerId}, one order.taken_over row (object_type order, reason null, before {owner_id, state}, after {owner_id,
// state, kind, visit_id, token_no}), stored under order.takeover; the previous owner's step → 409 not_owner; the new
// owner's repeat → noop; one key ×5 at once → five identical bodies and one audit row; same key, other body →
// idempotency_conflict.
// Expected RED before 11-A6 (CI functions): every takeover line answers 400 invalid_request (`takeover` is not in
// QUEUE_ACTIONS), so the first asserted 409/200 fails; the shape-fault lines are guards.
// Expected RED before 11-A5 (CI functions): the old validator refuses `start`/`step` (400 invalid_request), so every
// start/step line is not the asserted status; the legacy `advance` line answers 200 instead of 400. Guards (green
// before A5): setup, drain, the fixture/cleanup lines.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { Personas, type Persona } from './test-utils/personas.ts';
import { sessionFor } from './test-utils/session.ts';
import { ActorPacer, type CheckinCenter, fixtureWallets, type Res } from './test-utils/checkin.ts';
import {
  type Actor, callQueue, checkInPoolMember, deactivateReusableCenter, endVisit, ensureMembership, ensureRole, legacyAdvanceBody,
  poolUser, queueCenter, queueRequestHash, type QueueMember, type QVisit, startBody, stepBody, takeoverBody, teaDoneBody,
  visitState,
} from './test-utils/queue.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const DEV_HOSTED = /^https:\/\/ywubiirafqprhipoihak\.supabase\.co\/?$/.test(URL_) && SERVICE !== '';
/** Hosted staging (architecture.md → Environments: staging `kecrjqoafhwtnucyjzdq`); whole URL, anchored. */
const STAGING_HOSTED = /^https:\/\/kecrjqoafhwtnucyjzdq\.supabase\.co\/?$/.test(URL_) && SERVICE !== '';
/** C-9: the drain runs on the local stack and hosted dev only, never staging or prod. */
const DRAIN = LOCAL || DEV_HOSTED;
const WRITES = DRAIN || STAGING_HOSTED;
/** O-2 (a): this file's staff pool; dev/local use the first two (drained), staging the first two that hold no open order. */
const STAFF_POOL = ['E2E Q11 Staff 1', 'E2E Q11 Staff 2', 'E2E Q11 Staff 3', 'E2E Q11 Staff 4'];

const STEP_KEYS = ['kind', 'noop', 'ok', 'orderId', 'ownerId', 'shakeState', 'state', 'teaState', 'tokenNo', 'visitId', 'visitStatus'];
const OTE_KEYS = ['centerId', 'centerName', 'code', 'kind', 'ok', 'orderId', 'tokenNo'];
const TAKEOVER_KEYS = ['kind', 'noop', 'ok', 'orderId', 'ownerId', 'state', 'tokenNo', 'visitId'];

function wtest(name: string, fn: () => Promise<void>): void {
  Deno.test({ name, ignore: !WRITES, fn });
}

const personas = new Personas();
const admin = personas.admin;
const pacer = new ActorPacer(100);
const startedVisits = new Set<string>();
let fixtureAtStart: string[] | null = null;

type Ctx = { a: CheckinCenter; s1: Actor; s2: Actor; p1: QueueMember; p2: QueueMember };
let ctxP: Promise<Ctx> | null = null;
function ctx(): Promise<Ctx> {
  ctxP ??= (async () => {
    const a = await queueCenter(personas, { reusable: DEV_HOSTED });
    const actor = async (p: Persona): Promise<Actor> => ({ ...p, s: await sessionFor(p.id, admin) });
    const [u1, u2] = DRAIN ? [await poolUser(admin, STAFF_POOL[0]), await poolUser(admin, STAFF_POOL[1])] : await freeStaff();
    const [m1, m2] = [await poolUser(admin, 'E2E Q11 Pool 1'), await poolUser(admin, 'E2E Q11 Pool 2')];
    await ensureRole(admin, u1.id, 'staff', a.id);
    await ensureRole(admin, u2.id, 'staff', a.id);
    const mem = async (p: Persona): Promise<QueueMember> => ({ ...(await actor(p)), membershipId: await ensureMembership(personas, p, a.id) });
    return { a, s1: await actor(u1), s2: await actor(u2), p1: await mem(m1), p2: await mem(m2) };
  })();
  return ctxP;
}

/** O-2 (a), off dev: the first two pool staff with no open (preparing/ready) order anywhere, read before any write. */
async function freeStaff(): Promise<[Persona, Persona]> {
  const free: Persona[] = [];
  for (const name of STAFF_POOL) {
    const p = await poolUser(admin, name);
    const open = await admin.from('orders').select('id').eq('owner_id', p.id).in('state', ['preparing', 'ready']);
    assertEquals(open.error, null, 'free staff: open orders read');
    if ((open.data as unknown[]).length === 0) free.push(p);
    if (free.length === 2) return [free[0], free[1]];
  }
  throw new Error(`queue-workflow (off dev): fewer than 2 of this file's ${STAFF_POOL.length} pool staff are free of an open order; no drain off dev (C-9, O-2): wait for the day close`);
}

async function qa(actor: Actor, body: unknown): Promise<Res> {
  await pacer.take(actor.id);
  return await callQueue(actor.s.accessToken, body);
}
function assertCode(r: Res, status: number, body: Record<string, unknown>, label: string) {
  assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
  assertEquals(r.body, body, label);
}
async function idem(actor: string, key: string) {
  const { data, error } = await admin.from('idempotency_keys').select('action, request_hash, response').eq('actor_id', actor).eq('key', key);
  if (error) throw new Error(`idempotency read: ${error.message}`);
  return data;
}
async function auditOf(key: string) {
  const { data, error } = await admin.from('audit_events').select('actor_id, actor_role, action, object_id, before, after').eq('request_id', key);
  if (error) throw new Error(`audit read: ${error.message}`);
  return data;
}
async function owner(orderId: string): Promise<string | null> {
  const { data, error } = await admin.from('orders').select('owner_id').eq('id', orderId).single();
  if (error) throw new Error(`order read: ${error.message}`);
  return (data.owner_id ?? null) as string | null;
}
async function visitIn(m: QueueMember, c: Ctx): Promise<QVisit> {
  const v = await checkInPoolMember(personas, m, c.a);
  startedVisits.add(v.visitId);
  return v;
}

/** C-9 drain: active visits at the centre, then any visit holding an open order of this file's staff (by its owner). */
async function drain(c: Ctx): Promise<string[]> {
  if (!DRAIN) throw new Error('queue-workflow: drain refused (local stack and hosted dev only, C-9)');
  const ended: string[] = [];
  const act = await admin.from('visits').select('id').eq('center_id', c.a.id).eq('status', 'active');
  assertEquals(act.error, null, 'drain: active visits read');
  for (const { id } of act.data as { id: string }[]) {
    if (await endVisit(admin, c.s1.id, id) === 'ended') ended.push(id);
  }
  const open = await admin.from('orders').select('visit_id, owner_id').in('owner_id', [c.s1.id, c.s2.id]).in('state', ['preparing', 'ready']);
  assertEquals(open.error, null, 'drain: open orders read');
  for (const o of open.data as { visit_id: string; owner_id: string }[]) {
    if (await endVisit(admin, o.owner_id, o.visit_id) === 'ended') ended.push(o.visit_id);
  }
  for (const id of ended) console.log(`[drain] cancelled leftover visit ${id} (no refund)`);
  return ended;
}

wtest('setup: fixture wallets snapshot; centre and this file\'s pool ready; C-9 drain (leftover active visits at the centre and open orders of this file\'s staff cancelled without refund, dev/local only; off dev a fresh centre and free staff, no drain)', async () => {
  fixtureAtStart = await fixtureWallets(admin);
  const c = await ctx();
  if (DRAIN) await drain(c);
  else console.log('[drain] not run off dev (O-2): fresh throwaway centre, staff chosen free of open orders');
  const act = await admin.from('visits').select('id').eq('center_id', c.a.id).eq('status', 'active');
  assertEquals(act.data, [], 'no active visit at the centre after the drain');
  const open = await admin.from('orders').select('id').in('owner_id', [c.s1.id, c.s2.id]).in('state', ['preparing', 'ready']);
  assertEquals(open.data, [], 'this file\'s staff hold no open order');
});

wtest('11 AC-6/7/8/11/12/13/14/22 over HTTP — FIFO not_next (stored, replays), start → ownerId S1 (order.start row, audit after.owner_id), another person\'s start → state_changed, the owner\'s re-start → noop, a second token → open_token_exists, a non-owner step → not_owner, owner steps → ready → served, Tea done by another staff member, step queued / shake served → 400 invalid_transition (not stored), a pre-11 advance body → 400 invalid_request (not stored)', async () => {
  const c = await ctx();
  const v1 = await visitIn(c.p1, c);
  const v2 = await visitIn(c.p2, c);
  try {
    // AC-7 FIFO
    const nn = startBody(v2.teaId);
    const nnr = await qa(c.s1, nn);
    assertCode(nnr, 409, { ok: false, code: 'not_next', tokenNo: v1.tokenNo }, 'AC-7 start V2 while V1 (older) is queued');
    assertEquals((await idem(c.s1.id, nn.idempotencyKey as string)).map((x) => [x.action, x.response]), [['order.start', nnr.body]], 'AC-7 not_next stored under order.start');
    assertCode(await qa(c.s1, nn), 409, nnr.body, 'AC-23 not_next replay = the stored body');
    // AC-6 start
    const st = startBody(v1.teaId);
    const r = await qa(c.s1, st);
    assertEquals(r.status, 200, r.text.slice(0, 300));
    assertEquals(Object.keys(r.body).sort(), STEP_KEYS, 'AC-6 start answer keys');
    assertEquals(r.body, {
      ok: true, noop: false, orderId: v1.teaId, kind: 'tea', state: 'preparing', visitId: v1.visitId, visitStatus: 'active',
      tokenNo: v1.tokenNo, teaState: 'preparing', shakeState: 'locked', ownerId: c.s1.id,
    }, 'AC-6 start body');
    const sr = await idem(c.s1.id, st.idempotencyKey as string);
    assertEquals([sr[0]?.action, sr[0]?.request_hash], ['order.start', await queueRequestHash(st)], 'AC-6 idempotency action + hash');
    assertEquals(await auditOf(st.idempotencyKey as string), [{
      actor_id: c.s1.id, actor_role: 'staff', action: 'order.advanced', object_id: v1.teaId, before: { state: 'queued' },
      after: { state: 'preparing', kind: 'tea', visit_id: v1.visitId, token_no: v1.tokenNo, owner_id: c.s1.id, shake_unlocked: false, visit_completed: false },
    }], 'AC-6 one order.advanced row with after.owner_id');
    assertEquals(await owner(v1.teaId), c.s1.id, 'AC-6 owner S1');
    // AC-11
    assertCode(await qa(c.s2, startBody(v1.teaId)), 409,
      { ok: false, code: 'state_changed', currentState: 'preparing', tokenNo: v1.tokenNo, visitStatus: 'active' }, 'AC-11 another person starts the same token');
    const noop = await qa(c.s1, startBody(v1.teaId));
    assertEquals([noop.status, noop.body?.noop, noop.body?.ownerId], [200, true, c.s1.id], 'AC-11 the owner re-starts → noop');
    // AC-8 / AC-4
    const ote = await qa(c.s1, startBody(v2.teaId));
    assertEquals(ote.status, 409, ote.text.slice(0, 200));
    assertEquals(Object.keys(ote.body).sort(), OTE_KEYS, 'AC-4 open_token_exists keys');
    assertEquals(ote.body, { ok: false, code: 'open_token_exists', tokenNo: v1.tokenNo, kind: 'tea', orderId: v1.teaId, centerId: c.a.id, centerName: c.a.name },
      'AC-8 open_token_exists names the token S1 holds');
    // AC-12
    assertCode(await qa(c.s2, stepBody(v1.teaId, 'preparing')), 409, { ok: false, code: 'not_owner', tokenNo: v1.tokenNo }, 'AC-12 a non-owner step');
    const rr = await qa(c.s1, stepBody(v1.teaId, 'preparing'));
    assertEquals([rr.status, rr.body?.state, rr.body?.ownerId], [200, 'ready', c.s1.id], 'AC-12 owner preparing → ready');
    const sv = await qa(c.s1, stepBody(v1.teaId, 'ready'));
    assertEquals([sv.status, sv.body?.state, sv.body?.ownerId, sv.body?.shakeState], [200, 'served', null, 'locked'], 'AC-12 owner ready → served, shake stays locked');
    // AC-13 Tea done by another staff member
    const td = await qa(c.s2, stepBody(v1.teaId, 'served'));
    assertEquals([td.status, td.body?.state, td.body?.shakeState], [200, 'completed', 'queued'], 'AC-13 S2 Tea done unlocks the shake');
    // AC-13 / AC-14 / AC-22 not stored
    for (const [label, body, status, code] of [
      ['AC-13 shake step served', stepBody(v1.shakeId, 'served'), 400, 'invalid_transition'],
      ['AC-14 step queued', stepBody(v2.teaId, 'queued'), 400, 'invalid_transition'],
      ['AC-22 pre-11 advance body', legacyAdvanceBody(v2.teaId, 'queued'), 400, 'invalid_request'],
    ] as [string, Record<string, unknown>, number, string][]) {
      assertCode(await qa(c.s1, body), status, { ok: false, code }, label);
      assertEquals(await idem(c.s1.id, body.idempotencyKey as string), [], `${label}: not stored`);
    }
    assertEquals(await visitState(admin, v2.visitId), { status: 'active', endReason: null, tea: 'queued', shake: 'locked' }, 'V2 untouched');
  } finally {
    await endVisit(admin, c.s1.id, v1.visitId);
    await endVisit(admin, c.s1.id, v2.visitId);
  }
});

wtest('11 AC-15 + AC-23 over HTTP — the member\'s Done with tea from ready → 409 state_changed {currentState ready}; start with one key ×5 at once → five identical 200 bodies, one owner, one audit row; the same key with another body → 409 idempotency_conflict', async () => {
  const c = await ctx();
  const v = await visitIn(c.p1, c);
  try {
    const body = startBody(v.teaId);
    const rs = await Promise.all(Array.from({ length: 5 }, () => qa(c.s2, body)));
    assertEquals(rs.map((x) => x.status), [200, 200, 200, 200, 200], rs.map((x) => x.text.slice(0, 80)).join(' | '));
    for (const x of rs.slice(1)) assertEquals(x.body, rs[0].body, 'AC-23 identical bodies');
    assertEquals([rs[0].body.noop, rs[0].body.ownerId], [false, c.s2.id], 'AC-23 one real start');
    assertEquals((await auditOf(body.idempotencyKey as string)).length, 1, 'AC-23 one audit row');
    assertCode(await qa(c.s2, stepBody(v.teaId, 'preparing', body.idempotencyKey as string)), 409, { ok: false, code: 'idempotency_conflict' }, 'AC-23 same key, other body');
    assertEquals(await owner(v.teaId), c.s2.id, 'AC-23 one owner');
    const rd = await qa(c.s2, stepBody(v.teaId, 'preparing'));
    assertEquals([rd.status, rd.body?.state], [200, 'ready'], 'setup: ready');
    assertCode(await qa(c.p1, teaDoneBody(v.visitId)), 409,
      { ok: false, code: 'state_changed', currentState: 'ready', tokenNo: v.tokenNo, visitStatus: 'active' }, 'AC-15 Done with tea from ready');
  } finally {
    await endVisit(admin, c.s1.id, v.visitId);
  }
});

async function takeoverAudit(key: string) {
  const { data, error } = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after').eq('request_id', key);
  if (error) throw new Error(`audit read: ${error.message}`);
  return data;
}

wtest('11 A6 AC-16/17/22/23 over HTTP — takeover: shape faults 400 (not stored); a queued order → state_changed; a stale expectedOwnerId → owner_changed before open_token_exists; holding another open order → open_token_exists; success → 200 body, one order.taken_over row, stored under order.takeover; the previous owner\'s step → not_owner; the owner\'s repeat → noop; one key ×5 at once → identical bodies, one audit row; same key, other body → idempotency_conflict', async () => {
  const c = await ctx();
  const v1 = await visitIn(c.p1, c);
  const v2 = await visitIn(c.p2, c);
  try {
    const st = await qa(c.s1, startBody(v1.teaId));
    assertEquals([st.status, st.body?.ownerId], [200, c.s1.id], 'setup: S1 starts V1\'s tea');
    // AC-22 shape faults (not stored)
    for (const [label, body] of [
      ['takeover without expectedOwnerId', (({ expectedOwnerId: _x, ...rest }) => rest)(takeoverBody(v1.teaId, c.s1.id))],
      ['takeover with a non-uuid expectedOwnerId', takeoverBody(v1.teaId, 'not-a-uuid')],
      ['takeover with an extra expectedState', { ...takeoverBody(v1.teaId, c.s1.id), expectedState: 'preparing' }],
    ] as [string, Record<string, unknown>][]) {
      assertCode(await qa(c.s2, body), 400, { ok: false, code: 'invalid_request' }, label);
      assertEquals(await idem(c.s2.id, body.idempotencyKey as string), [], `${label}: not stored`);
    }
    // AC-16 state_changed: V2's tea is queued
    const sc = takeoverBody(v2.teaId, c.s2.id);
    assertCode(await qa(c.s1, sc), 409,
      { ok: false, code: 'state_changed', currentState: 'queued', tokenNo: v2.tokenNo, visitStatus: 'active' }, 'AC-16 takeover of a queued order');
    assertEquals((await idem(c.s1.id, sc.idempotencyKey as string)).map((x) => x.action), ['order.takeover'], 'AC-16 state_changed stored under order.takeover');
    // S2 picks up V2's tea, so S2 holds an open order
    const st2 = await qa(c.s2, startBody(v2.teaId));
    assertEquals([st2.status, st2.body?.ownerId], [200, c.s2.id], 'setup: S2 starts V2\'s tea');
    // owner_changed before open_token_exists
    assertCode(await qa(c.s2, takeoverBody(v1.teaId, c.s2.id)), 409,
      { ok: false, code: 'owner_changed', tokenNo: v1.tokenNo, currentState: 'preparing' }, 'AC-16 stale expectedOwnerId → owner_changed (S2 also holds V2\'s tea)');
    const ote = await qa(c.s2, takeoverBody(v1.teaId, c.s1.id));
    assertEquals(ote.status, 409, ote.text.slice(0, 200));
    assertEquals(Object.keys(ote.body).sort(), OTE_KEYS, 'AC-16 open_token_exists keys');
    assertEquals(ote.body, { ok: false, code: 'open_token_exists', tokenNo: v2.tokenNo, kind: 'tea', orderId: v2.teaId, centerId: c.a.id, centerName: c.a.name },
      'AC-16 takeover while holding another open order → open_token_exists naming it');
    assertEquals(await owner(v1.teaId), c.s1.id, 'refusals change nothing');
    // S2 finishes V2's tea (free again)
    for (const e of ['preparing', 'ready']) {
      const r = await qa(c.s2, stepBody(v2.teaId, e));
      assertEquals(r.status, 200, `setup: S2 steps V2's tea from ${e}: ${r.text.slice(0, 120)}`);
    }
    // AC-16 success
    const tk = takeoverBody(v1.teaId, c.s1.id);
    const r = await qa(c.s2, tk);
    assertEquals(r.status, 200, r.text.slice(0, 300));
    assertEquals(Object.keys(r.body).sort(), TAKEOVER_KEYS, 'AC-16 takeover answer keys');
    assertEquals(r.body, { ok: true, noop: false, orderId: v1.teaId, kind: 'tea', state: 'preparing', visitId: v1.visitId, tokenNo: v1.tokenNo, ownerId: c.s2.id },
      'AC-16 takeover body');
    const ir = await idem(c.s2.id, tk.idempotencyKey as string);
    assertEquals([ir[0]?.action, ir[0]?.request_hash], ['order.takeover', await queueRequestHash(tk)], 'AC-16 idempotency action + hash');
    assertEquals(await takeoverAudit(tk.idempotencyKey as string), [{
      actor_id: c.s2.id, actor_role: 'staff', action: 'order.taken_over', object_type: 'order', object_id: v1.teaId, center_id: c.a.id,
      reason: null, before: { owner_id: c.s1.id, state: 'preparing' },
      after: { owner_id: c.s2.id, state: 'preparing', kind: 'tea', visit_id: v1.visitId, token_no: v1.tokenNo },
    }], 'AC-16 one order.taken_over row (ids only, no reason)');
    assertEquals(await owner(v1.teaId), c.s2.id, 'AC-16 owner S2');
    // AC-17 (sequential): the previous owner's step
    assertCode(await qa(c.s1, stepBody(v1.teaId, 'preparing')), 409, { ok: false, code: 'not_owner', tokenNo: v1.tokenNo }, 'AC-17 previous owner\'s Ready → not_owner');
    // noop
    const np = await qa(c.s2, takeoverBody(v1.teaId, c.s2.id));
    assertEquals([np.status, np.body?.noop, np.body?.ownerId, np.body?.state], [200, true, c.s2.id, 'preparing'], 'AC-16 the owner takes over again → noop');
    // AC-23: one key ×5 at once (S1 takes it back)
    const back = takeoverBody(v1.teaId, c.s2.id);
    const rs = await Promise.all(Array.from({ length: 5 }, () => qa(c.s1, back)));
    assertEquals(rs.map((x) => x.status), [200, 200, 200, 200, 200], rs.map((x) => x.text.slice(0, 80)).join(' | '));
    for (const x of rs.slice(1)) assertEquals(x.body, rs[0].body, 'AC-23 identical bodies');
    assertEquals([rs[0].body.noop, rs[0].body.ownerId], [false, c.s1.id], 'AC-23 one real takeover');
    assertEquals((await takeoverAudit(back.idempotencyKey as string)).length, 1, 'AC-23 one audit row');
    assertCode(await qa(c.s1, takeoverBody(v1.teaId, c.s1.id, back.idempotencyKey as string)), 409, { ok: false, code: 'idempotency_conflict' },
      'AC-23 same key, other body');
    assertEquals(await owner(v1.teaId), c.s1.id, 'AC-23 one owner (S1)');
  } finally {
    await endVisit(admin, c.s1.id, v1.visitId);
    await endVisit(admin, c.s1.id, v2.visitId);
  }
});

wtest('no visit started by this file is left active; this file\'s staff hold no open order; fixture wallets unchanged', async () => {
  const c = await ctx();
  assert(startedVisits.size > 0, 'this file started no visit');
  const a = await admin.from('visits').select('id').in('id', [...startedVisits]).eq('status', 'active');
  assertEquals(a.data, [], 'every visit this file started is ended');
  const open = await admin.from('orders').select('id').in('owner_id', [c.s1.id, c.s2.id]).in('state', ['preparing', 'ready']);
  assertEquals(open.data, [], 'no open order left with this file\'s staff');
  assert(fixtureAtStart, 'start snapshot missing');
  assertEquals(await fixtureWallets(admin), fixtureAtStart);
});

wtest('cleanup: deactivate this run\'s e2e-tmp centres and (hosted) the reusable e2e-queue-n (pool users are never deleted, D-38)', async () => {
  const problems = await personas.cleanup();
  if (DEV_HOSTED) await deactivateReusableCenter(admin);
  assertEquals(problems, []);
});
