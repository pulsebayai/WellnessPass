// 05 step A15: Edge Function queue-action (spec API → Edge Function `queue-action` sequence 1–8, Error codes; AC-1,
// AC-3, AC-4, AC-6–AC-11 over HTTP, AC-14 (L, timezone trick), AC-22 (L, log scan); Test strategy §3 N = 3 races over
// HTTP; plan A15 incl. P-5 as amended by architect I-1: over HTTP, validation comes before authZ).
// Spec sequence under test: method (405) → Bearer shape → getUser (4xx → 401, 0/5xx → 500) → hit_rate_limit
// ('queue-action:<actor>', 60) > 120 → 429 → JSON object ≤ 4 KB (else invalid_request) → validateQueueRequest
// (invalid_request / invalid_transition / reason_required) → request_hash (SHA-256 of the canonical body without
// idempotencyKey) → rpc by action (advance → queue_advance_order, tea_done → member_complete_tea, cancel →
// queue_cancel_visit, refund → queue_refund_visit) → map (ok 200; known code → its status, body verbatim; else 500).
// No CORS headers.
// 11 A5 (E-4, owner 21 Dec 18:59; spec AC-1/AC-6/AC-9/AC-12/AC-14/AC-15/AC-22): `advance` is retired (a pre-11 body →
// 400 invalid_request before SQL); `start` → queue_start_order (idempotency action order.start), `step` →
// queue_advance_order (preparing → ready → served by the owner; tea served → completed by any staff). Responses of
// start/step gain ownerId; member tea_done is unchanged. Setup walks (test-utils rpcAdvance) start with the walking
// staff as owner and pass ready. The AC-5 two-staff race now ends in one 200 and one 409 state_changed (AC-9).
// Targets (H-5): every case that creates data runs only on the local stack or hosted dev (`WRITES`); on any other
// target only the token-less parity case runs (writes nothing). Hosted dev = N (regression.yml nightly, once the
// builder adds this file to its Deno list); `ignore: !LOCAL` = L only: expired token (forged with the local JWT secret),
// staff and center admin of a second center (throwaway center), AC-14 timezone trick (H-7, throwaway center), AC-22
// functions-log scan (/tmp/functions.log).
// Data (H-2, H-3, H-6, D-38, docs/test-data.md): L = a throwaway center e2e-tmp-<runId>-<n>; N = the ONE reusable
// center `e2e-queue-n` (reactivated at the start, deactivated by the cleanup case). Actors are the fixed pool
// "E2E Queue Staff 1" (staff), "E2E Queue Staff 2" (staff + member at the center: own-visit cases), "E2E Queue CA"
// (center admin), "E2E Queue Pool 1–2" (members), all +91 90000 6xxxx–9xxxx, never deleted, each member with its OWN
// grant of exactly what it debits; throwaway 5xxxx users (no membership, deleted at cleanup) for the rate-limit and
// pending-PIN cases. Every visit this file starts is ended in a `finally` through the real SQL writer (test-utils
// endVisit), and an active visit found at the start is a logged leftover (H-2). platform_settings is never touched
// (H-6). Fixture wallets are never checked in: the last cases check them unchanged and run the 05 reconciliation
// (spec NFR (1)–(4)) over this file's centers.
// Wrong-reason guard (plan A15, tester A-6): this file and test-utils/queue.ts import only test-utils and
// supabase/functions/_shared/*, never functions/queue-action/index.ts, so `deno test` over the directory type-checks
// before the function exists. Expected RED before A15's code: the function is not served, so every HTTP case gets a
// status that is not the asserted one (the local runtime's own answer for a missing function); the log scan needs this
// file's 200 cancel/refund answers, so it is red too. Guards green before the code: self-check, fixture snapshot and
// "unchanged", the reconciliation (setup and teardown go through the real SQL writers), cleanup.
// Token budget (hosted): 0 pin-login calls; 9 session mints (5 pool + PA + rate-limit user + pending user + 1
// signed-out copy), each 1 Auth token verification.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals, assertMatch, assertNotEquals } from 'jsr:@std/assert@1';
import { Personas, type Persona } from './test-utils/personas.ts';
import { sessionFor, type TestSession } from './test-utils/session.ts';
import {
  ActorPacer, callCheckin, checkinBody, checkinCenter, type CheckinCenter, fixtureWallets, type Res, setCenterActive, sha256Hex,
} from './test-utils/checkin.ts';
import { gatewayTest, restartOnGateway, throwIfGateway } from './test-utils/gateway.ts';
import {
  type Actor, balanceOfMembership, legacyAdvanceBody, callQueue, cancelBody, checkInPoolMember, deactivateReusableCenter, diffWrites,
  drainLeftovers, endVisit, ensureMembership, ensureRole, grant, IDEM, leftoverGuard, NONE, poolUser, queueCenter, type QueueMember,
  queueRequestHash, type QVisit, reconcile05, refundBody, rpcAdvance, serveVisit, startBody, stepBody, teaDoneBody, visitState, walkTea,
  type Writes, writes,
} from './test-utils/queue.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
/** Hosted dev only (architecture.md → Environments: dev `ywubiirafqprhipoihak`); whole URL, anchored. */
const DEV_HOSTED = /^https:\/\/ywubiirafqprhipoihak\.supabase\.co\/?$/.test(URL_) && SERVICE !== '';
const WRITES = LOCAL || DEV_HOSTED;

/** AC-1 response keys of member tea_done (unchanged by 11). */
const ADVANCE_KEYS = ['kind', 'noop', 'ok', 'orderId', 'shakeState', 'state', 'teaState', 'tokenNo', 'visitId', 'visitStatus'];
/** 11 AC-6/AC-12: start and step answers carry ownerId too. */
const STEP_KEYS = ['kind', 'noop', 'ok', 'orderId', 'ownerId', 'shakeState', 'state', 'teaState', 'tokenNo', 'visitId', 'visitStatus'];
/** AC-9 response keys (no balance, O-5). */
const CANCEL_KEYS = ['endReason', 'ok', 'refundEntryId', 'shakeState', 'teaState', 'tokenNo', 'visitId', 'visitStatus'];
/** AC-10 refund response keys (no balance, O-5). */
const REFUND_KEYS = ['entryId', 'ok', 'tokenNo', 'visitId'];

function wtest(name: string, fn: () => Promise<void>): void {
  gatewayTest({ name, ignore: !WRITES, fn });
}
/** As wtest, without the hosted platform-5xx restart (maint nightly-green decision 5): for the burst case that runs
 * its own restartOnGateway budget, so it never gets more than MAX_GATEWAY_RESTARTS restarts. */
function wtestOwnRestart(name: string, fn: () => Promise<void>): void {
  Deno.test({ name, ignore: !WRITES, fn });
}
function ltest(name: string, fn: () => Promise<void>): void {
  Deno.test({ name, ignore: !LOCAL, fn });
}

const personas = new Personas();
const admin = personas.admin;
/** Stays under 120 calls / 60 s per actor (spec API step 3) for every case but the rate-limit one. */
const pacer = new ActorPacer(100);
/** AC-22: the unique reason marker of this run; sent in every cancel/refund through queue-action. */
const REASON = `E2E reason ${personas.runId}`;

const filePersonas: Persona[] = [];
const fileCenters: CheckinCenter[] = [];
/** visits this file started (all ended in a finally); cancel/refund 200 answers through queue-action (AC-22 guard). */
const startedVisits = new Set<string>();
let reasonOk = 0;
let fixtureAtStart: string[] | null = null;

// ---------------------------------------------------------------------------------------------------------------
// Context (lazy, shared): the queue center A, the fixed pool, the platform admin

type Ctx = {
  a: CheckinCenter;
  staff1: Actor; // staff at A
  staff2: QueueMember; // staff at A and member at A (own-visit cases, SM)
  ca: Actor; // center admin at A
  pool1: QueueMember;
  pool2: QueueMember;
  pa: Actor; // the active platform admin; no role at A
};
let ctxP: Promise<Ctx> | null = null;
function ctx(): Promise<Ctx> {
  ctxP ??= (async () => {
    const a = await queueCenter(personas, { reusable: !LOCAL });
    fileCenters.push(a);
    const actor = async (p: Persona): Promise<Actor> => {
      filePersonas.push(p);
      return { ...p, s: await sessionFor(p.id, admin) };
    };
    const s1 = await poolUser(admin, 'E2E Queue Staff 1');
    const s2 = await poolUser(admin, 'E2E Queue Staff 2');
    const cap = await poolUser(admin, 'E2E Queue CA');
    const p1 = await poolUser(admin, 'E2E Queue Pool 1');
    const p2 = await poolUser(admin, 'E2E Queue Pool 2');
    await ensureRole(admin, s1.id, 'staff', a.id);
    await ensureRole(admin, s2.id, 'staff', a.id);
    await ensureRole(admin, cap.id, 'center_admin', a.id);
    const mem = async (p: Persona): Promise<QueueMember> => ({ ...(await actor(p)), membershipId: await ensureMembership(personas, p, a.id) });
    const staff1 = await actor(s1);
    const staff2 = await mem(s2);
    const ca = await actor(cap);
    const pool1 = await mem(p1);
    const pool2 = await mem(p2);
    const paP = await personas.platformAdmin();
    const paRoles = await admin.from('role_assignments').select('id').eq('user_id', paP.id).eq('center_id', a.id).is('revoked_at', null);
    assertEquals(paRoles.data, [], 'precondition: the platform admin has no role at the queue center');
    const pa = { ...paP, s: await sessionFor(paP.id, admin) };
    await leftoverGuard(admin, staff1.id, a.id, [staff2.id, pool1.id, pool2.id]);
    // 11 A10 (O-1 (a), owner 22 Dec 23:09; C-9): dev/local only — leftover active visits at this centre and visits
    // holding an open order of this file's staff (FIFO / one-open rule since 11) are cancelled without refund.
    await drainLeftovers(admin, { allowed: WRITES, centerId: a.id, actorAtCenter: staff1.id, staffIds: [staff1.id, staff2.id, ca.id], label: 'queue-action' });
    return { a, staff1, staff2, ca, pool1, pool2, pa };
  })();
  return ctxP;
}

/** A visit of `m` at A that is always ended (staff1, refund false) when `fn` returns or throws. */
async function withVisit(m: QueueMember, fn: (v: QVisit, c: Ctx) => Promise<void>): Promise<void> {
  const c = await ctx();
  const v = await checkInPoolMember(personas, m, c.a);
  startedVisits.add(v.visitId);
  try {
    await fn(v, c);
  } finally {
    await endVisit(admin, c.staff1.id, v.visitId);
  }
}

/** POST through the per-actor pacer. */
async function qa(actor: { id: string; s: TestSession }, body: unknown, opts: { raw?: string; method?: string } = {}): Promise<Res> {
  await pacer.take(actor.id);
  const r = await callQueue(actor.s.accessToken, body, opts);
  const action = (body as { action?: unknown } | null)?.action;
  if (r.status === 200 && r.body?.ok === true && (action === 'cancel' || action === 'refund')) reasonOk++;
  return r;
}

function assertCode(r: Res, status: number, body: Record<string, unknown>, label: string) {
  assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
  assertEquals(r.body, body, label);
}
function assertUnauthorized(r: Res, label: string) {
  assertCode(r, 401, { ok: false, code: 'unauthorized' }, label);
}

async function orderRow(id: string) {
  const { data, error } = await admin.from('orders')
    .select('state, state_changed_at, queued_at, preparing_at, ready_at, served_at, completed_at, cancelled_at').eq('id', id).single();
  if (error) throw new Error(`order read: ${error.message}`);
  return data;
}

async function auditFor(key: string) {
  const { data, error } = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after').eq('request_id', key);
  if (error) throw new Error(`audit read: ${error.message}`);
  return data;
}

async function idemRows(actor: string, key: string) {
  const { data, error } = await admin.from('idempotency_keys').select('action, request_hash, response').eq('actor_id', actor).eq('key', key);
  if (error) throw new Error(`idempotency read: ${error.message}`);
  return data;
}

/** Writes delta of one call by `actor` at A. */
async function delta(c: Ctx, actorId: string, run: () => Promise<void>): Promise<Writes> {
  const before = await writes(admin, c.a.id, actorId);
  await run();
  return diffWrites(before, await writes(admin, c.a.id, actorId));
}

function tamper(jwt: string): string {
  const [h, p, s] = jwt.split('.');
  return `${h}.${p}.${s[0] === 'A' ? 'B' : 'A'}${s.slice(1)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Self-check, parity, snapshot

gatewayTest('self-check (no network): request hash = SHA-256 of the canonical body without idempotencyKey (key order and key value ignored; reason and refund change it)', async () => {
  const base = { action: 'cancel', visitId: '00000000-0000-4000-8000-000000000001', reason: 'Member left', refund: true };
  const h1 = await queueRequestHash({ idempotencyKey: crypto.randomUUID(), ...base });
  const h2 = await queueRequestHash({ refund: true, reason: 'Member left', visitId: base.visitId, action: 'cancel', idempotencyKey: crypto.randomUUID() });
  assertEquals(h1, h2);
  assertMatch(h1, /^[0-9a-f]{64}$/);
  assertEquals(h1, await sha256Hex('{"action":"cancel","reason":"Member left","refund":true,"visitId":"00000000-0000-4000-8000-000000000001"}'));
  assertNotEquals(h1, await queueRequestHash({ ...base, refund: false }));
  assertNotEquals(h1, await queueRequestHash({ ...base, reason: 'Member left ' }));
});

gatewayTest('AC-7 token-less parity (any target, writes nothing; prod smoke row): POST without Authorization → 401 {ok:false, code:"unauthorized"}; GET and PUT without Authorization → 405 {ok:false, code:"method_not_allowed"}; no CORS header on hosted', async () => {
  const body = startBody(crypto.randomUUID());
  const post = await callQueue(null, body);
  assertUnauthorized(post, 'POST without bearer');
  if (!LOCAL) assertEquals(post.headers.get('access-control-allow-origin'), null, 'no CORS header (hosted)');
  assertCode(await callQueue(null, null, { method: 'GET' }), 405, { ok: false, code: 'method_not_allowed' }, 'GET without bearer');
  assertCode(await callQueue(null, body, { method: 'PUT' }), 405, { ok: false, code: 'method_not_allowed' }, 'PUT without bearer');
});

wtest('setup: fixture wallets snapshot at file start (…0001 10 @ e2e-center, 5 @ e2e-center-b; …0002 3 @ e2e-center; no visits); queue center and fixed pool ready', async () => {
  fixtureAtStart = await fixtureWallets(admin);
  assertEquals(fixtureAtStart, ['e2e-center:10:0', 'e2e-center-b:5:0', 'e2e-center:3:0'],
    'fixture wallets must be seeded (seed-fixtures) and untouched before this file');
  const c = await ctx();
  const center = await admin.from('centers').select('is_active').eq('id', c.a.id).single();
  assertEquals(center.data?.is_active, true, 'queue center active');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-1, AC-3

let ac1Token = 0;
wtest('AC-1 every staff edge over HTTP (11: tea start→preparing, step →ready→served→completed, shake start→preparing, step →ready→served): 200 with exactly the AC-1 keys + ownerId and values; order state + its <state>_at + state_changed_at set; tea completed unlocks the shake (AC-2); shake served completes the visit (AC-3: completed/served/ended_at); 1 order.advanced audit per call (actor_role staff, request_id = key); idempotency row action order.start (start) / order.advance (step) with the spec request hash', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    ac1Token = v.tokenNo;
    const steps: [string, string, string, string, string, string][] = [
      // order, expected, to, teaState, shakeState, visitStatus
      [v.teaId, 'queued', 'preparing', 'preparing', 'locked', 'active'],
      [v.teaId, 'preparing', 'ready', 'ready', 'locked', 'active'],
      [v.teaId, 'ready', 'served', 'served', 'locked', 'active'],
      [v.teaId, 'served', 'completed', 'completed', 'queued', 'active'],
      [v.shakeId, 'queued', 'preparing', 'completed', 'preparing', 'active'],
      [v.shakeId, 'preparing', 'ready', 'completed', 'ready', 'active'],
      [v.shakeId, 'ready', 'served', 'completed', 'served', 'completed'],
    ];
    for (const [orderId, expected, to, tea, shake, visitStatus] of steps) {
      const kind = orderId === v.teaId ? 'tea' : 'shake';
      const label = `${kind} ${expected}→${to}`;
      const body = expected === 'queued' ? startBody(orderId) : stepBody(orderId, expected);
      let r = null as Res | null;
      const d = await delta(c, c.staff1.id, async () => {
        r = await qa(c.staff1, body);
      });
      assertEquals(r!.status, 200, `${label}: ${r!.text.slice(0, 300)}`);
      assertEquals(Object.keys(r!.body).sort(), STEP_KEYS, `${label}: keys exactly as spec`);
      assertEquals(r!.body, {
        ok: true, noop: false, orderId, kind, state: to, visitId: v.visitId, visitStatus, tokenNo: v.tokenNo, teaState: tea, shakeState: shake,
        ownerId: to === 'preparing' || to === 'ready' ? c.staff1.id : null,
      }, label);
      assertEquals(d, { audit: 1, ledger: 0, notes: 0, idem: 1 }, `${label}: 1 audit row + 1 idempotency row, no ledger write`);
      const o = await orderRow(orderId);
      assertEquals(o.state, to, `${label}: stored state`);
      const stamp = (o as Record<string, unknown>)[`${to}_at`];
      assert(typeof stamp === 'string', `${label}: ${to}_at set`);
      assertEquals(Date.parse(o.state_changed_at as string), Date.parse(stamp as string), `${label}: state_changed_at = ${to}_at (same now())`);
      const audit = await auditFor(body.idempotencyKey as string);
      assertEquals(audit.map((x) => [x.actor_id, x.actor_role, x.action, x.object_type, x.object_id, x.center_id]),
        [[c.staff1.id, 'staff', 'order.advanced', 'order', orderId, c.a.id]], `${label}: one order.advanced audit row`);
      const idem = await idemRows(c.staff1.id, body.idempotencyKey as string);
      assertEquals(idem.length, 1, `${label}: one idempotency row`);
      assertEquals(idem[0].action, expected === 'queued' ? 'order.start' : 'order.advance');
      assertEquals(idem[0].request_hash, await queueRequestHash(body), `${label}: request_hash = SHA-256 of canonical body without idempotencyKey`);
      assertEquals(idem[0].response, r!.body, `${label}: stored response = body`);
      if (!LOCAL) assertEquals(r!.headers.get('access-control-allow-origin'), null, `${label}: no CORS header (hosted)`);
    }
    const shakeRow = await orderRow(v.shakeId);
    assert(shakeRow.queued_at !== null, 'AC-2: shake queued_at set at the unlock');
    const visit = await admin.from('visits').select('status, end_reason, ended_at').eq('id', v.visitId).single();
    assertEquals([visit.data?.status, visit.data?.end_reason], ['completed', 'served'], 'AC-3: visit completed / served');
    assert(visit.data?.ended_at, 'AC-3: ended_at set');
  });
});

wtest('AC-3 the member whose visit was served checks in again at A → 200, a new visit, a new −1 debit, token > the served visit\'s token', async () => {
  const c = await ctx();
  assert(ac1Token > 0, 'precondition: the AC-1 visit was served');
  const bal = await balanceOfMembership(admin, c.pool1.membershipId);
  await withVisit(c.pool1, async (v) => {
    assert(v.tokenNo > ac1Token, `new token ${v.tokenNo} > ${ac1Token}`);
    const debit = await admin.from('credit_ledger').select('entry_type, quantity').eq('visit_id', v.visitId);
    assertEquals(debit.data, [{ entry_type: 'debit', quantity: -1 }], 'one −1 debit for the new visit');
    assertEquals(await balanceOfMembership(admin, c.pool1.membershipId), bal, 'grant 1 then debit 1: balance as before');
  });
});

wtest('AC-1 non-edges → 400 invalid_transition, nothing written (no idempotency row): step with tea expectedState locked/completed/cancelled/queued (11 AC-14), shake locked/completed/cancelled/queued/served; a non-enum expectedState → 400 invalid_request', async () => {
  const c = await ctx();
  await withVisit(c.pool2, async (v) => {
    const cases: [string, string, string][] = [
      ['tea', v.teaId, 'locked'], ['tea', v.teaId, 'completed'], ['tea', v.teaId, 'cancelled'], ['tea', v.teaId, 'queued'],
      ['shake', v.shakeId, 'locked'], ['shake', v.shakeId, 'completed'], ['shake', v.shakeId, 'cancelled'], ['shake', v.shakeId, 'queued'],
      ['shake', v.shakeId, 'served'],
    ];
    for (const [kind, orderId, expected] of cases) {
      const d = await delta(c, c.staff1.id, async () => {
        assertCode(await qa(c.staff1, stepBody(orderId, expected)), 400, { ok: false, code: 'invalid_transition' }, `${kind} ${expected}`);
      });
      assertEquals(d, NONE, `${kind} ${expected}: nothing written`);
    }
    const d = await delta(c, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, stepBody(v.teaId, 'bogus')), 400, { ok: false, code: 'invalid_request' }, 'expectedState not an enum value');
    });
    assertEquals(d, NONE, 'non-enum: nothing written');
    assertEquals(await visitState(admin, v.visitId), { status: 'active', endReason: null, tea: 'queued', shake: 'locked' }, 'visit untouched');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// AC-4, AC-6

wtest('AC-4 compare-and-set over HTTP: target already reached → 200 noop:true (AC-1 keys, current values), 0 audit; other state → 409 state_changed {currentState, tokenNo, visitStatus}; visit not active → 409 visit_not_active {visitStatus, endReason}; each stored (replay identical, only the idempotency row added)', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    await rpcAdvance(admin, c.staff1.id, v.teaId, 'queued'); // tea preparing, owner staff 1
    const noopBody = startBody(v.teaId); // 11 AC-11: the owner re-sends start → noop
    let r = null as Res | null;
    assertEquals(await delta(c, c.staff1.id, async () => {
      r = await qa(c.staff1, noopBody);
    }), IDEM, 'noop: idempotency row only');
    assertCode(r!, 200, {
      ok: true, noop: true, orderId: v.teaId, kind: 'tea', state: 'preparing', visitId: v.visitId, visitStatus: 'active', tokenNo: v.tokenNo,
      teaState: 'preparing', shakeState: 'locked', ownerId: c.staff1.id,
    }, 'noop');
    const scBody = stepBody(v.teaId, 'served');
    assertEquals(await delta(c, c.staff1.id, async () => {
      r = await qa(c.staff1, scBody);
    }), IDEM, 'state_changed: idempotency row only');
    assertCode(r!, 409, { ok: false, code: 'state_changed', currentState: 'preparing', tokenNo: v.tokenNo, visitStatus: 'active' }, 'state_changed');
    for (const [label, body, status] of [['noop', noopBody, 200], ['state_changed', scBody, 409]] as const) {
      const first = (await idemRows(c.staff1.id, body.idempotencyKey as string))[0].response;
      assertEquals(await delta(c, c.staff1.id, async () => {
        assertCode(await qa(c.staff1, body), status, first, `${label} replay`);
      }), NONE, `${label} replay: nothing written`);
    }
    assertEquals(await endVisit(admin, c.staff1.id, v.visitId), 'ended');
    const vnaBody = stepBody(v.teaId, 'preparing');
    assertEquals(await delta(c, c.staff1.id, async () => {
      r = await qa(c.staff1, vnaBody);
    }), IDEM, 'visit_not_active: idempotency row only');
    assertCode(r!, 409, { ok: false, code: 'visit_not_active', visitStatus: 'cancelled', endReason: 'staff_cancelled' }, 'visit_not_active');
    assertEquals(await delta(c, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, vnaBody), 409, r!.body, 'visit_not_active replay');
    }), NONE, 'replay: nothing written');
  });
});

wtest('AC-6 same key + start body ×5 concurrent → 5 identical 200 bodies, 1 transition, 1 audit; same key + other body (a step) → 409 idempotency_conflict, nothing written; the same UUID used by two actors → two independent results (keys per actor, D-48: staff 2\'s step is its own not_owner)', async () => {
  const c = await ctx();
  await withVisit(c.pool2, async (v) => {
    const body = startBody(v.teaId);
    let rs = [] as Res[];
    const d = await delta(c, c.staff1.id, async () => {
      rs = await Promise.all(Array.from({ length: 5 }, () => qa(c.staff1, body)));
    });
    assertEquals(rs.map((r) => r.status), [200, 200, 200, 200, 200], rs.map((r) => r.text.slice(0, 80)).join(' | '));
    for (const r of rs.slice(1)) assertEquals(r.body, rs[0].body, 'identical bodies');
    assertEquals([rs[0].body.noop, rs[0].body.state], [false, 'preparing'], 'one real transition');
    assertEquals(d, { audit: 1, ledger: 0, notes: 0, idem: 1 }, '1 audit, 1 idempotency row');
    assertEquals((await auditFor(body.idempotencyKey as string)).length, 1, '1 audit row for the key');
    assertEquals(await delta(c, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, stepBody(v.teaId, 'preparing', body.idempotencyKey as string)), 409, { ok: false, code: 'idempotency_conflict' }, 'same key, other body');
    }), NONE, 'conflict: nothing written');
    assertEquals((await visitState(admin, v.visitId)).tea, 'preparing', 'conflict did not advance');
    // the same UUID by another actor is another request
    const r2 = await qa(c.staff2, stepBody(v.teaId, 'preparing', body.idempotencyKey as string));
    assertCode(r2, 409, { ok: false, code: 'not_owner', tokenNo: v.tokenNo }, 'staff 2 with the same UUID: its own result (not a replay or conflict of staff 1\'s key)');
    assertEquals((await idemRows(c.staff2.id, body.idempotencyKey as string)).map((x) => x.action), ['order.advance'], 'staff 2: its own stored row');
    assertEquals((await auditFor(body.idempotencyKey as string)).map((x) => x.actor_id), [c.staff1.id], 'the only audit row under the key is staff 1\'s transition');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// AC-7 caller

wtest('AC-7 no / malformed bearer → 401 unauthorized, nothing written — no Authorization, garbage, tampered signature, anon key, non-Bearer scheme, oversized token', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    const seg = (n: number) => 'A'.repeat(n);
    const oversized = `${seg(1365)}.${seg(1365)}.${seg(1365)}`;
    const d = await delta(c, c.staff1.id, async () => {
      assertUnauthorized(await callQueue(null, startBody(v.teaId)), 'no Authorization header');
      for (const [label, authorization] of [
        ['garbage', 'Bearer not-a-jwt'],
        ['tampered signature', `Bearer ${tamper(c.staff1.s.accessToken)}`],
        ['anon key', `Bearer ${ANON}`],
        ['Authorization without "Bearer "', `Token ${c.staff1.s.accessToken}`],
        ['oversized token (4097 chars)', `Bearer ${oversized}`],
      ] as const) {
        assertUnauthorized(await callQueue(null, startBody(v.teaId), { authorization }), label);
      }
    });
    assertEquals(d, NONE, 'nothing written');
    assertEquals((await visitState(admin, v.visitId)).tea, 'queued', 'order untouched');
  });
});

// ---- local-only: expired token (forged with the local stack's JWT secret; a control proves the forgery is accepted)
function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlJson(seg: string): Record<string, unknown> {
  const pad = seg.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (seg.length % 4)) % 4);
  return JSON.parse(atob(pad));
}
async function localJwtSecret(): Promise<string | null> {
  const env = Deno.env.get('JWT_SECRET');
  if (env) return env;
  try {
    const text = await Deno.readTextFile('/tmp/st.env'); // written by ci.yml `supabase status -o env`
    const line = text.split('\n').find((l) => l.startsWith('JWT_SECRET='));
    return line ? line.slice('JWT_SECRET='.length).replace(/^"|"$/g, '') : null;
  } catch {
    return null;
  }
}
async function forge(header: Record<string, unknown>, payload: Record<string, unknown>, secret: string): Promise<string> {
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const signing = `${enc(header)}.${enc(payload)}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${signing}.${b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signing))))}`;
}

ltest('AC-7 expired bearer → 401 unauthorized, nothing written (local only: re-signed copy of a live staff token with exp in the past; control: the same copy with a future exp passes auth → 400 invalid_request)', async () => {
  const c = await ctx();
  const secret = await localJwtSecret();
  assert(secret, 'local JWT secret not found (env JWT_SECRET or JWT_SECRET= in /tmp/st.env); cannot build an expired token');
  const [h, p] = c.staff1.s.accessToken.split('.');
  const orig = b64urlJson(h);
  const header = orig.alg === 'HS256' ? orig : { alg: 'HS256', typ: 'JWT' };
  const payload = b64urlJson(p);
  const now = Math.floor(Date.now() / 1000);
  const d = await delta(c, c.staff1.id, async () => {
    const control = await forge(header, { ...payload, iat: now - 60, exp: now + 600 }, secret);
    assertCode(await callQueue(control, { action: 'advance' }), 400, { ok: false, code: 'invalid_request' },
      'control: re-signed token with a future exp is accepted by getUser');
    const expired = await forge(header, { ...payload, iat: now - 7200, exp: now - 3600 }, secret);
    assertUnauthorized(await callQueue(expired, startBody(crypto.randomUUID())), 'expired token');
  });
  assertEquals(d, NONE, 'nothing written');
});

wtest('AC-7 signed-out bearer: a second session of pool 2 passes auth (400 invalid_request), is signed out (scope local), then → 401 unauthorized, nothing written', async () => {
  const c = await ctx();
  const s = await sessionFor(c.pool2.id, admin);
  assertCode(await callQueue(s.accessToken, { action: 'advance' }), 400, { ok: false, code: 'invalid_request' }, 'precondition: the live token passes auth');
  const out = await admin.auth.admin.signOut(s.accessToken, 'local');
  assertEquals(out.error, null, `admin signOut(T, local): ${out.error?.message}`);
  const d = await delta(c, c.pool2.id, async () => {
    assertUnauthorized(await callQueue(s.accessToken, teaDoneBody(crypto.randomUUID())), 'signed-out token');
  });
  assertEquals(d, NONE, 'nothing written');
});

wtest('AC-7 PIN change pending (session issued before the flag) → 403 pin_change_required for start and tea_done, nothing written (not stored)', async () => {
  const c = await ctx();
  const u = await personas.user({ role: 'staff', centerId: c.a.id });
  const s = await sessionFor(u.id, admin);
  const flag = await admin.from('auth_pins').update({ must_change_pin: true }).eq('user_id', u.id);
  assertEquals(flag.error, null);
  await withVisit(c.pool1, async (v) => {
    const d = await delta(c, u.id, async () => {
      assertCode(await callQueue(s.accessToken, startBody(v.teaId)), 403, { ok: false, code: 'pin_change_required' }, 'start');
      assertCode(await callQueue(s.accessToken, teaDoneBody(v.visitId)), 403, { ok: false, code: 'pin_change_required' }, 'tea_done');
    });
    assertEquals(d, NONE, 'nothing written, no idempotency row');
    assertEquals((await visitState(admin, v.visitId)).tea, 'queued', 'order untouched');
  });
});

// Gateway 5xx (issue #40; owner 7 Dec): a platform-made 5xx restarts the whole case with a fresh actor, max 2.
wtestOwnRestart('AC-7 rate limit: one fresh actor, calls 1–120 with invalid bodies → 400 (none limited); the 121st within the minute → 429 rate_limited, nothing written', async () => {
  await restartOnGateway('queue-action AC-7 rate limit', async () => {
    const u = await personas.user();
    const s = await sessionFor(u.id, admin);
    const started = Date.now();
    const statuses: number[] = [];
    for (let batch = 0; batch < 12; batch++) {
      const rs = await Promise.all(Array.from({ length: 10 }, () => callQueue(s.accessToken, { action: 'advance' })));
      throwIfGateway(rs, batch * 10 + 1);
      statuses.push(...rs.map((r) => r.status));
    }
    assertEquals(statuses, Array(120).fill(400), 'calls 1–120: 400 invalid_request, none limited');
    const r121 = await callQueue(s.accessToken, startBody(crypto.randomUUID()));
    throwIfGateway([r121], 121);
    const elapsed = Date.now() - started;
    assert(elapsed < 55_000, `121 calls took ${elapsed} ms; the 60 s window may have rolled, so the case is inconclusive`);
    assertCode(r121, 429, { ok: false, code: 'rate_limited' }, '121st call');
    const idem = await admin.from('idempotency_keys').select('key', { count: 'exact', head: true }).eq('actor_id', u.id);
    assertEquals(idem.count, 0, 'nothing written');
  });
});

wtest('transport: GET and PUT with a bearer → 405; non-JSON, JSON array / null / string / number → 400 invalid_request; body of 4097 bytes (a valid advance padded with whitespace) → 400 invalid_request, of exactly 4096 bytes → passes the size check (404 not_found); nothing written', async () => {
  const c = await ctx();
  const d = await delta(c, c.staff1.id, async () => {
    for (const method of ['GET', 'PUT']) {
      assertCode(await qa(c.staff1, startBody(crypto.randomUUID()), { method }), 405, { ok: false, code: 'method_not_allowed' }, method);
    }
    for (const [label, raw] of [['not JSON', '{"action":'], ['JSON array', '[]'], ['JSON null', 'null'], ['JSON string', '"advance"'], ['JSON number', '1']] as const) {
      assertCode(await qa(c.staff1, null, { raw }), 400, { ok: false, code: 'invalid_request' }, label);
    }
    const pad = (n: number) => {
      const json = JSON.stringify(startBody(crypto.randomUUID()));
      return json + ' '.repeat(n - new TextEncoder().encode(json).length);
    };
    const big = pad(4097);
    assertEquals(new TextEncoder().encode(big).length, 4097, 'self-check: 4097 bytes');
    assertCode(await qa(c.staff1, null, { raw: big }), 400, { ok: false, code: 'invalid_request' }, '4097-byte body');
    const edge = pad(4096);
    assertEquals(new TextEncoder().encode(edge).length, 4096, 'self-check: 4096 bytes');
    assertCode(await qa(c.staff1, null, { raw: edge }), 404, { ok: false, code: 'not_found' }, '4096-byte body passes the size check');
  });
  assertEquals(d, NONE, 'nothing written');
});

wtest('validateQueueRequest over HTTP (P-5, spec API step 5), on a real active visit so that skipping validation would act: shape faults → 400 invalid_request; reason null / trimmed < 3 / > 200 → 400 reason_required; nothing written, no idempotency row', async () => {
  const c = await ctx();
  await withVisit(c.pool2, async (v) => {
    const k = () => crypto.randomUUID();
    const long201 = 'x'.repeat(201);
    const cases: [string, Record<string, unknown>, string][] = [
      ['unknown action', { action: 'serve', idempotencyKey: k(), orderId: v.teaId, expectedState: 'queued' }, 'invalid_request'],
      ['no action', { idempotencyKey: k(), orderId: v.teaId, expectedState: 'queued' }, 'invalid_request'],
      ['retired action advance (pre-11 client, 11 AC-22)', legacyAdvanceBody(v.teaId, 'queued'), 'invalid_request'],
      ['step missing expectedState', { action: 'step', idempotencyKey: k(), orderId: v.teaId }, 'invalid_request'],
      ['step extra key', { ...stepBody(v.teaId, 'preparing'), visitId: v.visitId }, 'invalid_request'],
      ['start extra expectedState', { ...startBody(v.teaId), expectedState: 'queued' }, 'invalid_request'],
      ['start non-uuid orderId', startBody('tea-1'), 'invalid_request'],
      ['missing idempotencyKey', { action: 'start', orderId: v.teaId }, 'invalid_request'],
      ['non-uuid idempotencyKey', stepBody(v.teaId, 'preparing', 'abc'), 'invalid_request'],
      ['step expectedState queued (11 AC-14)', stepBody(v.teaId, 'queued'), 'invalid_transition'],
      ['tea_done extra key', { ...teaDoneBody(v.visitId), reason: REASON }, 'invalid_request'],
      ['tea_done non-uuid visitId', teaDoneBody('v-1'), 'invalid_request'],
      ['cancel refund "yes"', cancelBody(v.visitId, REASON, 'yes'), 'invalid_request'],
      ['cancel refund null', cancelBody(v.visitId, REASON, null), 'invalid_request'],
      ['cancel missing refund', { action: 'cancel', idempotencyKey: k(), visitId: v.visitId, reason: REASON }, 'invalid_request'],
      ['cancel missing reason key', { action: 'cancel', idempotencyKey: k(), visitId: v.visitId, refund: false }, 'invalid_request'],
      ['cancel reason a number', cancelBody(v.visitId, 42, false), 'invalid_request'],
      ['cancel reason > 400 raw chars', cancelBody(v.visitId, 'x'.repeat(401), false), 'invalid_request'],
      ['cancel reason null', cancelBody(v.visitId, null, false), 'reason_required'],
      ['cancel reason "  ab  "', cancelBody(v.visitId, '  ab  ', false), 'reason_required'],
      ['cancel reason 201 chars', cancelBody(v.visitId, long201, true), 'reason_required'],
      ['refund missing reason key', { action: 'refund', idempotencyKey: k(), visitId: v.visitId }, 'invalid_request'],
      ['refund extra refund key', { ...refundBody(v.visitId, REASON), refund: true }, 'invalid_request'],
      ['refund reason "   "', refundBody(v.visitId, '   '), 'reason_required'],
    ];
    const d = await delta(c, c.staff1.id, async () => {
      for (const [label, body, code] of cases) assertCode(await qa(c.staff1, body), 400, { ok: false, code }, label);
    });
    assertEquals(d, NONE, 'nothing written, no idempotency row (SQL never called)');
    assertEquals(await visitState(admin, v.visitId), { status: 'active', endReason: null, tea: 'queued', shake: 'locked' }, 'visit untouched');
  });
});

wtest('AC-7 unknown ids → 404 not_found, nothing written: start (random orderId), tea_done (random visitId; and another member\'s visit), cancel and refund (random visitId)', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    const d1 = await delta(c, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, startBody(crypto.randomUUID())), 404, { ok: false, code: 'not_found' }, 'start unknown order');
      assertCode(await qa(c.staff1, cancelBody(crypto.randomUUID(), REASON, false)), 404, { ok: false, code: 'not_found' }, 'cancel unknown visit');
      assertCode(await qa(c.staff1, refundBody(crypto.randomUUID(), REASON)), 404, { ok: false, code: 'not_found' }, 'refund unknown visit');
    });
    assertEquals(d1, NONE, 'staff: nothing written');
    const d2 = await delta(c, c.pool2.id, async () => {
      assertCode(await qa(c.pool2, teaDoneBody(crypto.randomUUID())), 404, { ok: false, code: 'not_found' }, 'tea_done unknown visit');
      assertCode(await qa(c.pool2, teaDoneBody(v.visitId)), 404, { ok: false, code: 'not_found' }, 'tea_done on another member\'s visit');
    });
    assertEquals(d2, NONE, 'member: nothing written');
  });
});

/** L only: staff and center admin of a second (throwaway) center B. */
let bP: Promise<{ sB: Actor; cB: Actor }> | null = null;
function bActors(): Promise<{ sB: Actor; cB: Actor }> {
  bP ??= (async () => {
    const b = await checkinCenter(personas, true);
    const sB = await personas.user({ role: 'staff', centerId: b.id });
    const cB = await personas.user({ role: 'center_admin', centerId: b.id });
    filePersonas.push(sB, cB);
    return { sB: { ...sB, s: await sessionFor(sB.id, admin) }, cB: { ...cB, s: await sessionFor(cB.id, admin) } };
  })();
  return bP;
}

wtest('AC-7 forbidden: a member (no role at A) and the platform admin without a role at A → 403 forbidden for advance, cancel and refund; locally also staff of B and center admin of B; nothing written', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    const callers: [string, Actor][] = [['member (pool 2)', c.pool2], ['platform admin, no role at A', c.pa]];
    if (LOCAL) {
      const { sB, cB } = await bActors();
      callers.push(['staff of B', sB], ['center admin of B', cB]);
    }
    for (const [label, who] of callers) {
      const d = await delta(c, who.id, async () => {
        assertCode(await qa(who, startBody(v.teaId)), 403, { ok: false, code: 'forbidden' }, `${label}: start`);
        assertCode(await qa(who, cancelBody(v.visitId, REASON, false)), 403, { ok: false, code: 'forbidden' }, `${label}: cancel`);
        assertCode(await qa(who, refundBody(v.visitId, REASON)), 403, { ok: false, code: 'forbidden' }, `${label}: refund`);
      });
      assertEquals(d, NONE, `${label}: nothing written`);
    }
    assertEquals(await visitState(admin, v.visitId), { status: 'active', endReason: null, tea: 'queued', shake: 'locked' }, 'visit untouched');
  });
});

wtest('HTTP precedence = validation first (architect I-1): a forbidden caller (member; locally also staff of B) sending a null or 2-char reason → 400 reason_required, not 403; a missing reason key → 400 invalid_request; nothing written', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    const callers: [string, Actor][] = [['member (pool 2)', c.pool2]];
    if (LOCAL) callers.push(['staff of B', (await bActors()).sB]);
    for (const [label, who] of callers) {
      const d = await delta(c, who.id, async () => {
        assertCode(await qa(who, cancelBody(v.visitId, null, false)), 400, { ok: false, code: 'reason_required' }, `${label}: cancel reason null`);
        assertCode(await qa(who, refundBody(v.visitId, 'ab')), 400, { ok: false, code: 'reason_required' }, `${label}: refund reason "ab"`);
        assertCode(await qa(who, { action: 'refund', idempotencyKey: crypto.randomUUID(), visitId: v.visitId }), 400,
          { ok: false, code: 'invalid_request' }, `${label}: refund without reason key`);
      });
      assertEquals(d, NONE, `${label}: nothing written`);
    }
  });
});

wtest('AC-7 / AC-8 inactive center: staff advance, cancel and refund → 403 forbidden before the claim (no idempotency row); the member\'s tea_done → 409 center_inactive (stored); center reactivated in finally', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    await walkTea(admin, c.staff1.id, v, 'served');
    await setCenterActive(admin, c.a.id, false);
    try {
      const d1 = await delta(c, c.staff1.id, async () => {
        assertCode(await qa(c.staff1, stepBody(v.teaId, 'served')), 403, { ok: false, code: 'forbidden' }, 'step');
        assertCode(await qa(c.staff1, cancelBody(v.visitId, REASON, true)), 403, { ok: false, code: 'forbidden' }, 'cancel');
        assertCode(await qa(c.staff1, refundBody(v.visitId, REASON)), 403, { ok: false, code: 'forbidden' }, 'refund');
      });
      assertEquals(d1, NONE, 'staff: nothing written');
      const d2 = await delta(c, c.pool1.id, async () => {
        assertCode(await qa(c.pool1, teaDoneBody(v.visitId)), 409, { ok: false, code: 'center_inactive' }, 'tea_done');
      });
      assertEquals(d2, IDEM, 'tea_done: stored refusal, idempotency row only');
    } finally {
      await setCenterActive(admin, c.a.id, true);
    }
    assertEquals(await visitState(admin, v.visitId), { status: 'active', endReason: null, tea: 'served', shake: 'locked' }, 'visit untouched');
  });
});

wtest('AC-7 / AC-11 own visit (staff 2 is also a member at A): advance own tea → 200; cancel own with refund:true → 403 forbidden, nothing written; cancel own with refund:false → 200; refund own cancelled visit → 403 forbidden, nothing written', async () => {
  const c = await ctx();
  await withVisit(c.staff2, async (v) => {
    const r = await qa(c.staff2, startBody(v.teaId));
    assertEquals([r.status, r.body?.noop, r.body?.state, r.body?.ownerId], [200, false, 'preparing', c.staff2.id], `own start: ${r.text.slice(0, 200)}`);
    assertEquals(await delta(c, c.staff2.id, async () => {
      assertCode(await qa(c.staff2, cancelBody(v.visitId, REASON, true)), 403, { ok: false, code: 'forbidden' }, 'cancel own + refund');
    }), NONE, 'cancel+refund own: nothing written');
    const bal = await balanceOfMembership(admin, c.staff2.membershipId);
    const cancel = await qa(c.staff2, cancelBody(v.visitId, REASON, false));
    assertEquals([cancel.status, cancel.body?.visitStatus, cancel.body?.refundEntryId], [200, 'cancelled', null], `cancel own: ${cancel.text.slice(0, 200)}`);
    assertEquals(await delta(c, c.staff2.id, async () => {
      assertCode(await qa(c.staff2, refundBody(v.visitId, REASON)), 403, { ok: false, code: 'forbidden' }, 'refund own');
    }), NONE, 'refund own: nothing written');
    assertEquals(await balanceOfMembership(admin, c.staff2.membershipId), bal, 'no refund on one\'s own membership');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// AC-8 tea_done

wtest('AC-8 tea_done over HTTP, one pass per code: tea queued → 409 state_changed {currentState queued}; tea served → 200 (AC-1 shape: tea completed, shake queued), audit order.advanced actor_role self; again (new key) → 200 noop:true, 0 audit; after the visit ends → 409 visit_not_active', async () => {
  const c = await ctx();
  await withVisit(c.pool2, async (v) => {
    let r = null as Res | null;
    assertEquals(await delta(c, c.pool2.id, async () => {
      r = await qa(c.pool2, teaDoneBody(v.visitId));
    }), IDEM, 'state_changed: stored, idempotency row only');
    assertCode(r!, 409, { ok: false, code: 'state_changed', currentState: 'queued', tokenNo: v.tokenNo, visitStatus: 'active' }, 'tea queued');
    // 11 AC-15: Done with tea stays from served only; from ready → state_changed {currentState ready}
    await walkTea(admin, c.staff1.id, v, 'ready');
    assertEquals(await delta(c, c.pool2.id, async () => {
      r = await qa(c.pool2, teaDoneBody(v.visitId));
    }), IDEM, 'ready: stored state_changed, idempotency row only');
    assertCode(r!, 409, { ok: false, code: 'state_changed', currentState: 'ready', tokenNo: v.tokenNo, visitStatus: 'active' }, 'tea ready (11 AC-15)');
    await rpcAdvance(admin, c.staff1.id, v.teaId, 'ready'); // the owner serves it
    const body = teaDoneBody(v.visitId);
    assertEquals(await delta(c, c.pool2.id, async () => {
      r = await qa(c.pool2, body);
    }), { audit: 1, ledger: 0, notes: 0, idem: 1 }, 'tea_done: 1 audit, 1 idempotency row');
    assertEquals(r!.status, 200, r!.text.slice(0, 200));
    assertEquals(Object.keys(r!.body).sort(), ADVANCE_KEYS, 'AC-1 keys');
    assertEquals(r!.body, {
      ok: true, noop: false, orderId: v.teaId, kind: 'tea', state: 'completed', visitId: v.visitId, visitStatus: 'active', tokenNo: v.tokenNo,
      teaState: 'completed', shakeState: 'queued',
    }, 'tea_done body');
    const audit = await auditFor(body.idempotencyKey as string);
    assertEquals(audit.map((x) => [x.actor_id, x.actor_role, x.action, x.object_id]), [[c.pool2.id, 'self', 'order.advanced', v.teaId]], 'audit actor_role self');
    const idem = await idemRows(c.pool2.id, body.idempotencyKey as string);
    assertEquals([idem[0]?.action, idem[0]?.request_hash], ['order.tea_done', await queueRequestHash(body)], 'idempotency action + hash');
    assertEquals(await delta(c, c.pool2.id, async () => {
      r = await qa(c.pool2, teaDoneBody(v.visitId));
    }), IDEM, 'noop: idempotency row only');
    assertEquals([r!.status, r!.body?.noop, r!.body?.teaState, r!.body?.shakeState], [200, true, 'completed', 'queued'], 'second tea_done = noop');
    assertEquals(await endVisit(admin, c.staff1.id, v.visitId), 'ended');
    assertCode(await qa(c.pool2, teaDoneBody(v.visitId)), 409, { ok: false, code: 'visit_not_active', visitStatus: 'cancelled', endReason: 'staff_cancelled' }, 'visit ended');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// AC-9, AC-10, AC-11

wtest('AC-9 cancel without refund: 200 {ok, visitId, tokenNo, visitStatus cancelled, endReason staff_cancelled, teaState, shakeState, refundEntryId null} (served tea kept, shake cancelled); 1 visit.cancelled audit with the reason, actor_role staff; balance unchanged; cancel again → 409 visit_not_active (stored)', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    await walkTea(admin, c.staff1.id, v, 'served');
    const bal = await balanceOfMembership(admin, c.pool1.membershipId);
    const body = cancelBody(v.visitId, `  ${REASON}  `, false);
    let r = null as Res | null;
    assertEquals(await delta(c, c.staff1.id, async () => {
      r = await qa(c.staff1, body);
    }), { audit: 1, ledger: 0, notes: 0, idem: 1 }, '1 audit, no ledger or notes row');
    assertEquals(r!.status, 200, r!.text.slice(0, 200));
    assertEquals(Object.keys(r!.body).sort(), CANCEL_KEYS, 'keys exactly as AC-9 (no balance)');
    assertEquals(r!.body, {
      ok: true, visitId: v.visitId, tokenNo: v.tokenNo, visitStatus: 'cancelled', endReason: 'staff_cancelled', teaState: 'served',
      shakeState: 'cancelled', refundEntryId: null,
    }, 'cancel body');
    assertEquals(await visitState(admin, v.visitId), { status: 'cancelled', endReason: 'staff_cancelled', tea: 'served', shake: 'cancelled' });
    const audit = await auditFor(body.idempotencyKey as string);
    assertEquals(audit.map((x) => [x.actor_id, x.actor_role, x.action, x.object_type, x.object_id, x.reason]),
      [[c.staff1.id, 'staff', 'visit.cancelled', 'visit', v.visitId, REASON]], 'one visit.cancelled audit, trimmed reason');
    assertEquals(await balanceOfMembership(admin, c.pool1.membershipId), bal, 'no refund, debit kept');
    assertEquals((await idemRows(c.staff1.id, body.idempotencyKey as string))[0]?.request_hash, await queueRequestHash(body), 'hash over the body as sent');
    assertEquals(await delta(c, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, cancelBody(v.visitId, REASON, false)), 409,
        { ok: false, code: 'visit_not_active', visitStatus: 'cancelled', endReason: 'staff_cancelled' }, 'cancel again');
    }), IDEM, 'stored refusal');
  });
});

wtest('AC-10 cancel with refund (center admin): 200 with refundEntryId (uuid) and no balance; 1 refund +1 for the visit, 1 notes row (reason, actor, actor_role center_admin, request_id), ONE visit.cancelled audit with after.refund_entry_id; member balance = before + 1', async () => {
  const c = await ctx();
  await withVisit(c.pool2, async (v) => {
    const bal = await balanceOfMembership(admin, c.pool2.membershipId);
    const body = cancelBody(v.visitId, REASON, true);
    let r = null as Res | null;
    assertEquals(await delta(c, c.ca.id, async () => {
      r = await qa(c.ca, body);
    }), { audit: 1, ledger: 1, notes: 1, idem: 1 }, '1 audit, 1 refund, 1 notes row');
    assertEquals(r!.status, 200, r!.text.slice(0, 200));
    assertEquals(Object.keys(r!.body).sort(), CANCEL_KEYS, 'keys exactly as AC-9 (no balance)');
    assertMatch(String(r!.body.refundEntryId), /^[0-9a-f-]{36}$/, 'refundEntryId is a uuid');
    assertEquals([r!.body.visitStatus, r!.body.endReason, r!.body.teaState, r!.body.shakeState], ['cancelled', 'staff_cancelled', 'cancelled', 'cancelled']);
    const refund = await admin.from('credit_ledger').select('id, entry_type, quantity, visit_id, membership_id').eq('visit_id', v.visitId).eq('entry_type', 'refund');
    assertEquals(refund.data, [{ id: r!.body.refundEntryId, entry_type: 'refund', quantity: 1, visit_id: v.visitId, membership_id: c.pool2.membershipId }]);
    const notes = await admin.from('credit_ledger_notes').select('reason, actor_id, actor_role, request_id').eq('entry_id', r!.body.refundEntryId);
    assertEquals(notes.data, [{ reason: REASON, actor_id: c.ca.id, actor_role: 'center_admin', request_id: body.idempotencyKey }]);
    const audit = await auditFor(body.idempotencyKey as string);
    assertEquals(audit.length, 1, 'exactly one audit row');
    assertEquals([audit[0].action, audit[0].actor_role, audit[0].object_id, (audit[0].after as Record<string, unknown>).refund_entry_id],
      ['visit.cancelled', 'center_admin', v.visitId, r!.body.refundEntryId]);
    assertEquals(await balanceOfMembership(admin, c.pool2.membershipId), bal + 1, 'balance + 1');
  });
});

wtest('AC-10 / AC-11 refund action: active visit → 409 not_refundable {visitStatus active}; staff-cancelled visit → 200 {ok, entryId, visitId, tokenNo} (no balance), credit.refunded audit, +1; again (new key, other actor) → 409 already_refunded {entryId}; completed visit → 409 not_refundable {visitStatus completed}; refusals stored, nothing else written', async () => {
  const c = await ctx();
  await withVisit(c.pool1, async (v) => {
    assertEquals(await delta(c, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, refundBody(v.visitId, REASON)), 409, { ok: false, code: 'not_refundable', visitStatus: 'active' }, 'active visit');
    }), IDEM, 'not_refundable: stored, nothing else');
    assertEquals(await endVisit(admin, c.staff1.id, v.visitId), 'ended');
    const bal = await balanceOfMembership(admin, c.pool1.membershipId);
    const body = refundBody(v.visitId, REASON);
    let r = null as Res | null;
    assertEquals(await delta(c, c.staff1.id, async () => {
      r = await qa(c.staff1, body);
    }), { audit: 1, ledger: 1, notes: 1, idem: 1 }, '1 audit, 1 refund, 1 notes row');
    assertEquals(r!.status, 200, r!.text.slice(0, 200));
    assertEquals(Object.keys(r!.body).sort(), REFUND_KEYS, 'keys exactly as AC-10 (no balance)');
    assertEquals([r!.body.visitId, r!.body.tokenNo], [v.visitId, v.tokenNo]);
    const audit = await auditFor(body.idempotencyKey as string);
    assertEquals(audit.map((x) => [x.action, x.actor_role, x.object_type, x.object_id, x.reason]),
      [['credit.refunded', 'staff', 'ledger_entry', r!.body.entryId, REASON]], 'credit.refunded audit');
    assertEquals(await balanceOfMembership(admin, c.pool1.membershipId), bal + 1, 'balance + 1');
    assertEquals(await delta(c, c.ca.id, async () => {
      assertCode(await qa(c.ca, refundBody(v.visitId, REASON)), 409, { ok: false, code: 'already_refunded', entryId: r!.body.entryId }, 'second refund');
    }), IDEM, 'already_refunded: stored, nothing else');
  });
  await withVisit(c.pool1, async (v) => {
    await serveVisit(admin, c.staff1.id, v); // tea completed, shake served → visit completed
    assertEquals(await delta(c, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, refundBody(v.visitId, REASON)), 409, { ok: false, code: 'not_refundable', visitStatus: 'completed' }, 'completed visit');
    }), IDEM, 'not_refundable: stored, nothing else');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// AC-14 (L, timezone trick H-7)

ltest('AC-14 lazy end over HTTP (local only; timezone trick on a throwaway center): pool member checks in at Pacific/Pago_Pago, the center moves to Pacific/Kiritimati → the next check-in closes V1 (cancelled/day_closed) and accepts V2; queue-action start on V1 → 409 visit_not_active {cancelled, day_closed}; refund V1 → 200 (debit kept until the staff refund)', async () => {
  const c = await ctx();
  const t = await checkinCenter(personas, true);
  fileCenters.push(t);
  await ensureRole(admin, c.staff1.id, 'staff', t.id);
  const tz = async (zone: string) => {
    const u = await admin.from('centers').update({ timezone: zone }).eq('id', t.id);
    assertEquals(u.error, null, `setup: timezone ${zone}`);
  };
  await tz('Pacific/Pago_Pago');
  const m: QueueMember = { ...c.pool2, membershipId: await ensureMembership(personas, c.pool2, t.id) };
  const v1 = await checkInPoolMember(personas, m, t);
  startedVisits.add(v1.visitId);
  let v2: string | null = null;
  try {
    await tz('Pacific/Kiritimati');
    await grant(personas, m.membershipId, 1);
    const r = await callCheckin(m.s.accessToken, checkinBody(t));
    assertEquals(r.status, 200, `second check-in: ${r.text.slice(0, 200)}`);
    v2 = r.body.visitId as string;
    startedVisits.add(v2);
    assertEquals(await visitState(admin, v1.visitId), { status: 'cancelled', endReason: 'day_closed', tea: 'cancelled', shake: 'cancelled' }, 'V1 day-closed');
    assertCode(await qa(c.staff1, startBody(v1.teaId)), 409, { ok: false, code: 'visit_not_active', visitStatus: 'cancelled', endReason: 'day_closed' }, 'start on V1');
    const bal = await balanceOfMembership(admin, m.membershipId);
    const ref = await qa(c.staff1, refundBody(v1.visitId, REASON));
    assertEquals([ref.status, ref.body?.visitId], [200, v1.visitId], `refund day-closed V1: ${ref.text.slice(0, 200)}`);
    assertEquals(await balanceOfMembership(admin, m.membershipId), bal + 1, 'refund +1');
  } finally {
    await endVisit(admin, c.staff1.id, v1.visitId);
    if (v2) await endVisit(admin, c.staff1.id, v2);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// §3 races over HTTP, N = 3 (a fresh visit per iteration, ended afterwards)

wtest('AC-5 race (11 AC-9): two staff, different keys, start the same tea concurrently → one 200 noop:false and one 409 state_changed {currentState preparing}; tea preparing, one owner; exactly 1 order.advanced audit for the order (3 iterations)', async () => {
  const c = await ctx();
  for (let i = 0; i < 3; i++) {
    await withVisit(i % 2 ? c.pool2 : c.pool1, async (v) => {
      const bodies = [startBody(v.teaId), startBody(v.teaId)];
      const rs = await Promise.all([qa(c.staff1, bodies[0]), qa(c.staff2, bodies[1])]);
      assertEquals(rs.map((r) => r.status).sort(), [200, 409], `iteration ${i}: ${rs.map((r) => r.text.slice(0, 80)).join(' | ')}`);
      const win = rs.find((r) => r.status === 200)!;
      const lose = rs.find((r) => r.status === 409)!;
      assertEquals([win.body.noop, win.body.state], [false, 'preparing'], `iteration ${i}: one transition`);
      assertEquals(lose.body, { ok: false, code: 'state_changed', currentState: 'preparing', tokenNo: v.tokenNo, visitStatus: 'active' }, `iteration ${i}: the loser`);
      const owner = await admin.from('orders').select('owner_id').eq('id', v.teaId).single();
      assertEquals(owner.data?.owner_id, win.body.ownerId, `iteration ${i}: one owner = the winner`);
      assertEquals((await visitState(admin, v.visitId)).tea, 'preparing', `iteration ${i}: never a skipped edge`);
      const audits = await admin.from('audit_events').select('id').eq('object_id', v.teaId).eq('action', 'order.advanced');
      assertEquals(audits.data?.length, 1, `iteration ${i}: audit rows = transitions`);
    });
  }
});

wtest('AC-5 race: member tea_done ∥ staff step served→completed → one write (one noop:false, one noop:true), shake queued once, 1 audit for the tea (3 iterations)', async () => {
  const c = await ctx();
  for (let i = 0; i < 3; i++) {
    const m = i % 2 ? c.pool2 : c.pool1;
    await withVisit(m, async (v) => {
      await walkTea(admin, c.staff1.id, v, 'served');
      const rs = await Promise.all([qa(m, teaDoneBody(v.visitId)), qa(c.staff1, stepBody(v.teaId, 'served'))]);
      assertEquals(rs.map((r) => r.status), [200, 200], `iteration ${i}: ${rs.map((r) => r.text.slice(0, 80)).join(' | ')}`);
      assertEquals(rs.map((r) => r.body.noop).sort(), [false, true], `iteration ${i}: exactly one write`);
      assertEquals(await visitState(admin, v.visitId), { status: 'active', endReason: null, tea: 'completed', shake: 'queued' }, `iteration ${i}`);
      const audits = await admin.from('audit_events').select('id').eq('object_id', v.teaId).eq('action', 'order.advanced');
      assertEquals(audits.data?.length, 4, `iteration ${i}: 3 setup walks (start, ready, served) + 1 completion audit`);
    });
  }
});

wtest('AC-11 race: refund double submit on a cancelled visit — staff 1 twice with one key ∥ center admin with its own key → exactly 1 refund row; staff 1\'s two answers identical; the other answer is already_refunded {entryId} of the winner (3 iterations)', async () => {
  const c = await ctx();
  for (let i = 0; i < 3; i++) {
    const m = i % 2 ? c.pool2 : c.pool1;
    await withVisit(m, async (v) => {
      assertEquals(await endVisit(admin, c.staff1.id, v.visitId), 'ended');
      const bal = await balanceOfMembership(admin, m.membershipId);
      const b1 = refundBody(v.visitId, REASON);
      const rs = await Promise.all([qa(c.staff1, b1), qa(c.staff1, b1), qa(c.ca, refundBody(v.visitId, REASON))]);
      const label = `iteration ${i}: ${rs.map((r) => r.text.slice(0, 80)).join(' | ')}`;
      assertEquals(rs[0].body, rs[1].body, `${label}: same key → identical answers`);
      assertEquals(rs[0].status, rs[1].status, label);
      const refunds = await admin.from('credit_ledger').select('id').eq('visit_id', v.visitId).eq('entry_type', 'refund');
      assertEquals(refunds.data?.length, 1, `${label}: exactly one refund`);
      const entryId = refunds.data![0].id;
      const [win, lose] = rs[0].status === 200 ? [rs[0], rs[2]] : [rs[2], rs[0]];
      assertEquals([win.status, win.body.entryId], [200, entryId], `${label}: winner`);
      assertCode(lose, 409, { ok: false, code: 'already_refunded', entryId }, `${label}: loser`);
      assertEquals(await balanceOfMembership(admin, m.membershipId), bal + 1, `${label}: balance + 1 exactly`);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// AC-22 (L), fixture wallets, reconciliation, cleanup

const strip = (text: string) =>
  text.split('\n').map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, '')).join('\n');
const holds = (stripped: string, digits: string) => new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(stripped);
const phoneRe = (national: string) => `(?:\\+?91|0091|0)?${national}`;

ltest('AC-22 /tmp/functions.log holds none of this file\'s pool phones (every format), display names or the reason marker (local only; needs this file\'s 200 cancel/refund answers)', async () => {
  assert(holds(strip('{"phone":"+919000061234"}'), phoneRe('9000061234')), 'self-check: matcher finds an E.164 phone');
  assert(!holds(strip('n=290000612345 x'), phoneRe('9000061234')), 'self-check: matcher ignores a longer digit run');
  assert(reasonOk >= 4, `expected ≥ 4 accepted cancel/refund calls through queue-action carrying the reason marker, got ${reasonOk}`);
  assert(filePersonas.length >= 6, `expected this file's personas (got ${filePersonas.length})`);
  const log = strip(await Deno.readTextFile('/tmp/functions.log'));
  assert(log.trim().length > 0, '/tmp/functions.log is empty');
  assert(!log.includes(REASON), 'functions log holds the reason marker');
  assert(!log.includes('E2E reason'), 'functions log holds reason text');
  for (const p of filePersonas) {
    assert(!holds(log, phoneRe(p.phone.slice(3))), 'functions log holds a pool phone of this file');
    assert(!log.includes(p.displayName), 'functions log holds a display name of this file');
  }
});

wtest('no visit started by this file is left active', async () => {
  assert(startedVisits.size > 0, 'this file started no visit');
  const a = await admin.from('visits').select('id').in('id', [...startedVisits]).eq('status', 'active');
  assertEquals(a.error, null);
  assertEquals(a.data, [], 'every visit this file started is ended');
});

wtest('fixture wallets 10/5/3 unchanged (seed-fixtures memberships of +91 90000 00001/00002: balance and visits as at file start)', async () => {
  assert(fixtureAtStart, 'start snapshot missing');
  assertEquals(await fixtureWallets(admin), fixtureAtStart);
  assertEquals(fixtureAtStart, ['e2e-center:10:0', 'e2e-center-b:5:0', 'e2e-center:3:0']);
});

wtest('05 reconciliation over this file\'s centers (spec NFR (1)–(4)): this file\'s visits are there; per center count(debit) = count(visits); every visit one −1 debit; every refund +1 on a cancelled visit with a cancelled shake and its debit, ≤ 1 per visit, with notes and audit row; count(refund) ≤ count(cancelled); order states consistent; SUM = roster balance; none < 0', async () => {
  const rec = await reconcile05(admin, fileCenters.map((c) => c.id));
  const missing = [...startedVisits].filter((id) => !rec.visitIds.includes(id));
  assertEquals(missing, [], 'every visit of this file is at its centers');
  assertEquals(rec.perCenterDebitMismatch, [], 'per center count(debit) = count(visits)');
  assertEquals(rec.visitsWithoutOneDebit, [], 'every visit exactly one −1 debit at its membership');
  assertEquals(rec.badRefunds, [], 'every refund +1 on a cancelled visit (same membership) with a cancelled shake and its debit');
  assertEquals(rec.visitsWithTwoRefunds, [], '≤ 1 refund per visit');
  assertEquals(rec.refundsWithoutNotes, [], 'every refund has its notes row');
  assertEquals(rec.refundsWithoutAudit, [], 'every refund has its audit row');
  assertEquals(rec.centersMoreRefundsThanCancelled, [], 'count(refund) ≤ count(cancelled visits)');
  assertEquals(rec.inconsistentVisits, [], 'order states consistent with the visit status');
  assertEquals(rec.rosterMismatch, [], 'SUM(ledger) = member_roster.balance');
  assertEquals(rec.negative, [], 'no balance below 0');
});

wtest('cleanup: deactivate this run\'s e2e-tmp centers and (hosted) the reusable e2e-queue-n; delete this run\'s 5xxxx users (pool users are never deleted, D-38)', async () => {
  const problems = await personas.cleanup();
  if (!LOCAL) await deactivateReusableCenter(admin);
  assertEquals(problems, []);
  const active = await admin.from('centers').select('slug').like('slug', `e2e-tmp-${personas.runId}-%`).eq('is_active', true);
  assertEquals(active.data, [], 'no active center of this run is left');
  if (!LOCAL) {
    const n = await admin.from('centers').select('is_active').eq('slug', 'e2e-queue-n').single();
    assertEquals(n.data?.is_active, false, 'reusable center deactivated');
  }
});
