// 07-B step B3: Edge Function queue-action, action `guest` (spec-07b API → `queue-action` action `guest`, Error codes
// (07-B); AC-B1, AC-B3, AC-B4 over HTTP; Test strategy §1, §3 rows B1/B3/B4, §10; plan-07b B3 "Tests first (tester,
// 15 Dec)" incl. the tester corrections (i)–(v)). B4 appends the guest advance / tea_done / cancel / refund cases.
// A NEW file, never an append to queue-action.test.ts: that file closes with reconcile05 over its centers, which counts
// every visit of the center against debits, so one guest visit at e2e-queue-n would fail it on hosted dev for ever.
// Sequence under test (queue-action, unchanged for `guest`): method → Bearer shape → getUser (4xx → 401) → rate limit
// (> 120 / 60 s → 429) → JSON object ≤ 4 KB → validateQueueRequest (guest shape → invalid_request) → for `guest`
// validateOrderSelection (shake_required / invalid_order, 400, before any SQL) → request_hash → rpc
// queue_create_guest_visit → map (ok 200; known code → its status, body verbatim: menu_item_unavailable 409; else 500).
// Every case asserts the status AND the code / body. Targets: every case that sends a guest body runs only on the local
// stack or hosted dev (`WRITES`); `ignore: !LOCAL` = L only: expired token, staff / center admin of other centers
// (throwaway centers), menu_item_unavailable, the rate limit, the token cap.
// Data (spec §10, T-B10, docs/test-data.md): L = a throwaway center e2e-tmp-<runId>-<n>; N = the ONE reusable center
// `e2e-guest-n` (reactivated and its test menu upserted at the start, deactivated by the cleanup case after every guest
// is ended). Actors: the fixed pool "E2E Guest Staff 1" (staff), "E2E Guest Staff 2" (staff; second session for the
// signed-out case), "E2E Guest CA" (center admin), all +91 90000 6xxxx–9xxxx, never deleted, with NO membership;
// throwaway 5xxxx users (no membership, deleted at cleanup) for the pending-PIN, no-role, rate-limit and other-center
// cases. Guests have no account: no pool member, membership or wallet is written. Every guest this file creates is
// ended in a `finally` through the real SQL writer queue_cancel_visit (refund false; test-utils endVisit); an active
// guest found at the start is a logged leftover. Hosted growth per run: 3 guest visits (staff, center admin, ×5).
// Wrong-reason guard: this file and test-utils/guest.ts import only test-utils and jsr/npm modules, never
// functions/queue-action/index.ts, so `deno test` type-checks before B3's code.
// Expected RED before B3 (queue-action served, `guest` not in QUEUE_ACTIONS → 400 invalid_request for every guest
// body): the 200 cases (staff, center admin), ×5 concurrent, shake_required, invalid_order ×3, pin_change_required (SQL
// decides it, after validation), forbidden ×5, 409 menu_item_unavailable, token cap 500 — each gets 400
// {ok:false, code:'invalid_request'}. Green on arrival, listed, NOT red evidence: the 401 cases (before the body),
// the invalid_request shape cases (vacuously: an unknown action is already invalid_request), the > 4 KB case, the 429
// case (rate limit before the body), the hash self-check, the cleanup and leftover guards.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (+ SUPABASE_DB_URL / local default for the L cap case).
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { Client } from 'jsr:@db/postgres@0.19.5';
import { Personas, type Persona } from './test-utils/personas.ts';
import { sessionFor, type TestSession } from './test-utils/session.ts';
import { ActorPacer, checkinCenter, type CheckinCenter, localDay, type Res, setCenterActive, sha256Hex } from './test-utils/checkin.ts';
import { gatewayTest } from './test-utils/gateway.ts';
import {
  type Actor, callQueue, startBody, stepBody, cancelBody, drainLeftovers, endVisit, ensureRole, poolUser, queueRequestHash, refundBody, teaDoneBody,
  visitState,
} from './test-utils/queue.ts';
import {
  deactivateGuestCenter, diffGuestWrites, G_ACCEPTED, G_IDEM, G_NONE, GUEST_KEYS, GUEST_POOL, GUEST_SLUG, guestBody,
  guestCenter, guestLeftoverGuard, type GuestWrites, guestWrites,
} from './test-utils/guest.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
/** Hosted dev only (architecture.md → Environments: dev `ywubiirafqprhipoihak`); whole URL, anchored. */
const DEV_HOSTED = /^https:\/\/ywubiirafqprhipoihak\.supabase\.co\/?$/.test(URL_) && SERVICE !== '';
const WRITES = LOCAL || DEV_HOSTED;
const DB_URL = Deno.env.get('SUPABASE_DB_URL') ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DB_LOCAL = /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URL);

/** AC-B1 response keys (the 04 check-in body minus centerName and balance). */
const BODY_KEYS = ['acceptedAt', 'centerId', 'ok', 'serviceDay', 'shake', 'tea', 'tokenNo', 'visitId'];
const TEA_KEYS = ['flavorId', 'label', 'orderId', 'state', 'surprise', 'temperatureLabel'];
const SHAKE_KEYS = ['label', 'orderId', 'shakeId', 'state'];
/** AC-B1 audit `after` keys (codes and the token only; no person, D-23). */
const AFTER_KEYS = ['kind', 'service_day', 'shake_code', 'surprise', 'tea_code', 'temperature_code', 'token_no'];

function wtest(name: string, fn: () => Promise<void>): void {
  gatewayTest({ name, ignore: !WRITES, fn });
}
function ltest(name: string, fn: () => Promise<void>): void {
  Deno.test({ name, ignore: !LOCAL, fn });
}

const personas = new Personas();
const admin = personas.admin;
/** Stays under 120 calls / 60 s per actor for every case but the rate-limit one. */
const pacer = new ActorPacer(100);
/** Run marker (zz-functions-log scans for it): sent only inside request bodies, never as data that is stored. */
const REASON = `E2E guest ${personas.runId}`;

const filePersonas: Persona[] = [];
/** Guest visits this file created (each ended in a finally). */
const createdGuests = new Set<string>();

// ---------------------------------------------------------------------------------------------------------------
// Context (lazy, shared): the guest center, the fixed pool, the platform admin

type Ctx = { c: CheckinCenter; tz: string; staff1: Actor; staff2: Actor; ca: Actor; pa: Actor };
let ctxP: Promise<Ctx> | null = null;
function ctx(): Promise<Ctx> {
  ctxP ??= (async () => {
    const c = await guestCenter(personas, { reusable: !LOCAL });
    const tzRow = await admin.from('centers').select('timezone').eq('id', c.id).single();
    if (tzRow.error) throw new Error(`center timezone read failed: ${tzRow.error.message}`);
    const actor = async (p: Persona): Promise<Actor> => {
      filePersonas.push(p);
      return { ...p, s: await sessionFor(p.id, admin) };
    };
    const s1 = await poolUser(admin, GUEST_POOL.staff1);
    const s2 = await poolUser(admin, GUEST_POOL.staff2);
    const cap = await poolUser(admin, GUEST_POOL.ca);
    await ensureRole(admin, s1.id, 'staff', c.id);
    await ensureRole(admin, s2.id, 'staff', c.id);
    await ensureRole(admin, cap.id, 'center_admin', c.id);
    const staff1 = await actor(s1);
    const staff2 = await actor(s2);
    const ca = await actor(cap);
    const paP = await personas.platformAdmin();
    const paRoles = await admin.from('role_assignments').select('id').eq('user_id', paP.id).eq('center_id', c.id).is('revoked_at', null);
    assertEquals(paRoles.data, [], 'precondition: the platform admin has no role at the guest center');
    const pa = { ...paP, s: await sessionFor(paP.id, admin) };
    await guestLeftoverGuard(admin, staff1.id, c.id);
    // 11 A10 (O-1 (a), owner 22 Dec 23:09; C-9): dev/local only — leftover active visits at this centre and visits
    // holding an open order of this file's staff (FIFO / one-open rule since 11) are cancelled without refund.
    await drainLeftovers(admin, { allowed: WRITES, centerId: c.id, actorAtCenter: staff1.id, staffIds: [staff1.id, staff2.id, ca.id], label: 'queue-action-guest' });
    return { c, tz: tzRow.data.timezone as string, staff1, staff2, ca, pa };
  })();
  return ctxP;
}

/** POST through the per-actor pacer. */
async function qa(actor: { id: string; s: TestSession }, body: unknown, opts: { raw?: string; method?: string } = {}): Promise<Res> {
  await pacer.take(actor.id);
  return await callQueue(actor.s.accessToken, body, opts);
}

function assertCode(r: Res, status: number, body: Record<string, unknown>, label: string) {
  assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
  assertEquals(r.body, body, label);
}
function assertUnauthorized(r: Res, label: string) {
  assertCode(r, 401, { ok: false, code: 'unauthorized' }, label);
}

/** Writes delta at the guest center (and the actor's idempotency rows) around `run`. */
async function delta(centerId: string, actorId: string, run: () => Promise<void>): Promise<GuestWrites> {
  const before = await guestWrites(admin, centerId, actorId);
  await run();
  return diffGuestWrites(before, await guestWrites(admin, centerId, actorId));
}

/** Ends every guest visit written under `key` at `centerId` (staff actor, refund false); records it for the final guard. */
async function endGuestsOfKey(c: Ctx, key: string): Promise<void> {
  const v = await admin.from('visits').select('id').eq('center_id', c.c.id).eq('request_id', key);
  if (v.error) throw new Error(`visit read failed: ${v.error.message}`);
  for (const row of v.data as { id: string }[]) {
    createdGuests.add(row.id);
    await endVisit(admin, c.staff1.id, row.id);
  }
}

function tamper(jwt: string): string {
  const [h, p, s] = jwt.split('.');
  return `${h}.${p}.${s[0] === 'A' ? 'B' : 'A'}${s.slice(1)}`;
}

/** AC-B1: the 200 body, the visits row, both orders, no ledger row, the one audit row and the stored idempotency row. */
async function assertGuestCreated(c: Ctx, r: Res, body: Record<string, unknown>, actor: Actor, role: 'staff' | 'center_admin', d: GuestWrites) {
  const key = body.idempotencyKey as string;
  assertEquals(r.status, 200, `status (body ${r.text.slice(0, 300)})`);
  assertEquals(d, G_ACCEPTED, 'deltas: 1 visit, 2 orders, 0 ledger, 0 notes, 1 audit row, 1 idempotency row');
  assertEquals(Object.keys(r.body).sort(), BODY_KEYS, 'body keys exactly as AC-B1');
  assertEquals(Object.keys(r.body.tea).sort(), TEA_KEYS, 'tea keys exactly as AC-B1');
  assertEquals(Object.keys(r.body.shake).sort(), SHAKE_KEYS, 'shake keys exactly as AC-B1');

  const v = await admin.from('visits')
    .select('id, kind, membership_id, user_id, center_id, status, service_day, token_no, request_id, scan_to_submit_ms, accepted_at, end_reason, ended_at')
    .eq('center_id', c.c.id).eq('request_id', key);
  assertEquals(v.error, null, `visit read: ${v.error?.message}`);
  assertEquals(v.data?.length, 1, 'exactly one visit under the key');
  const visit = v.data![0];
  assertEquals({ ...visit, id: '<id>', token_no: '<token>', service_day: '<day>', accepted_at: '<at>' }, {
    id: '<id>', kind: 'guest', membership_id: null, user_id: null, center_id: c.c.id, status: 'active', service_day: '<day>',
    token_no: '<token>', request_id: key, scan_to_submit_ms: null, accepted_at: '<at>', end_reason: null, ended_at: null,
  }, 'visits row: guest, no membership, no user, the center, active, request_id = the key');
  assertEquals(visit.service_day, localDay(visit.accepted_at as string, c.tz), 'service_day = the center-local day of accepted_at');
  assert(Number.isInteger(visit.token_no) && visit.token_no >= 1, 'token_no is a positive integer');

  const o = await admin.from('orders')
    .select('id, kind, state, user_id, center_id, item_id, item_code, item_label, temperature_id, temperature_code, temperature_label, surprise')
    .eq('visit_id', visit.id);
  assertEquals(o.error, null, `orders read: ${o.error?.message}`);
  const tea = (o.data ?? []).find((x) => x.kind === 'tea');
  const shake = (o.data ?? []).find((x) => x.kind === 'shake');
  assertEquals(o.data?.length, 2, 'exactly two orders');
  assertEquals({ ...tea, id: '<id>' }, {
    id: '<id>', kind: 'tea', state: 'queued', user_id: null, center_id: c.c.id, item_id: c.c.items.ginger, item_code: 'ginger',
    item_label: 'Ginger', temperature_id: c.c.items.hot, temperature_code: 'hot', temperature_label: 'Hot', surprise: false,
  }, 'tea order: queued, no user, labels snapshotted');
  assertEquals({ ...shake, id: '<id>' }, {
    id: '<id>', kind: 'shake', state: 'locked', user_id: null, center_id: c.c.id, item_id: c.c.items.vanilla, item_code: 'vanilla',
    item_label: 'Vanilla', temperature_id: null, temperature_code: null, temperature_label: null, surprise: false,
  }, 'shake order: locked, no user, labels snapshotted');

  const l = await admin.from('credit_ledger').select('id').eq('visit_id', visit.id);
  assertEquals(l.data, [], 'no credit_ledger row names the guest visit');

  assertEquals(r.body, {
    ok: true, visitId: visit.id, centerId: c.c.id, tokenNo: visit.token_no, serviceDay: visit.service_day, acceptedAt: r.body.acceptedAt,
    tea: { orderId: tea!.id, state: 'queued', flavorId: c.c.items.ginger, label: 'Ginger', temperatureLabel: 'Hot', surprise: false },
    shake: { orderId: shake!.id, state: 'locked', shakeId: c.c.items.vanilla, label: 'Vanilla' },
  }, 'body values = the rows');
  assertEquals(Date.parse(r.body.acceptedAt), Date.parse(visit.accepted_at as string), 'acceptedAt = visits.accepted_at');

  const a = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after').eq('request_id', key);
  assertEquals(a.error, null, `audit read: ${a.error?.message}`);
  assertEquals(a.data, [{
    actor_id: actor.id, actor_role: role, action: 'visit.guest_created', object_type: 'visit', object_id: visit.id,
    center_id: c.c.id, reason: null, before: null,
    after: { kind: 'guest', token_no: visit.token_no, service_day: visit.service_day, tea_code: 'ginger', temperature_code: 'hot', shake_code: 'vanilla', surprise: false },
  }], 'exactly one visit.guest_created row (actor, role at the center, codes and token only)');
  assertEquals(Object.keys(a.data![0].after as Record<string, unknown>).sort(), AFTER_KEYS, 'after keys exactly the 7');

  const i = await admin.from('idempotency_keys').select('action, request_hash, response').eq('actor_id', actor.id).eq('key', key);
  assertEquals(i.data, [{ action: 'visit.guest', request_hash: await queueRequestHash(body), response: r.body }],
    'one idempotency row: action visit.guest, the spec request hash, the response stored');
}

// ---------------------------------------------------------------------------------------------------------------
// Self-check, setup

gatewayTest('queue-action guest: self-check (no network): request hash of a guest body = SHA-256 of the canonical body without idempotencyKey; a null teaFlavorId is part of it (sent, never omitted)', async () => {
  const base = {
    action: 'guest', centerId: '00000000-0000-4000-8000-000000000001', teaFlavorId: null, surprise: true,
    temperatureId: '00000000-0000-4000-8000-000000000002', shakeId: '00000000-0000-4000-8000-000000000003',
  };
  const h = await queueRequestHash({ idempotencyKey: crypto.randomUUID(), ...base });
  assertMatch(h, /^[0-9a-f]{64}$/);
  assertEquals(h, await sha256Hex(
    '{"action":"guest","centerId":"00000000-0000-4000-8000-000000000001","shakeId":"00000000-0000-4000-8000-000000000003","surprise":true,"teaFlavorId":null,"temperatureId":"00000000-0000-4000-8000-000000000002"}',
  ));
  const { teaFlavorId: _t, ...omitted } = base;
  assert(h !== await queueRequestHash({ idempotencyKey: crypto.randomUUID(), ...omitted }), 'omitting teaFlavorId changes the hash');
  assertEquals(Object.keys(guestBody({ id: base.centerId, slug: 'x', name: 'x', items: {} as CheckinCenter['items'] })).sort(),
    [...GUEST_KEYS].sort(), 'guestBody sends exactly the 7 keys');
});

wtest('queue-action guest: setup — guest center (L throwaway / N e2e-guest-n) active with the test menu, fixed pool roles, no leftover active guest', async () => {
  const c = await ctx();
  const center = await admin.from('centers').select('is_active, slug').eq('id', c.c.id).single();
  assertEquals(center.data?.is_active, true, 'guest center active');
  if (!LOCAL) assertEquals(center.data?.slug, GUEST_SLUG, 'hosted: the reusable e2e-guest-n (never e2e-queue-n / e2e-adjust-n)');
  const left = await admin.from('visits').select('id').eq('center_id', c.c.id).eq('status', 'active').is('membership_id', null);
  assertEquals(left.data, [], 'no active guest visit at the center before the cases');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-B1, AC-B4

wtest('queue-action guest: AC-B1 200 as staff (L+N) — exact body (keys and values = rows), guest visit row, tea queued + shake locked with no user, no ledger row, one visit.guest_created audit row (actor_role staff), idempotency row visit.guest with the spec hash; guest ended in finally', async () => {
  const c = await ctx();
  const body = guestBody(c.c);
  try {
    let r = null as Res | null;
    const d = await delta(c.c.id, c.staff1.id, async () => {
      r = await qa(c.staff1, body);
    });
    await assertGuestCreated(c, r!, body, c.staff1, 'staff', d);
  } finally {
    await endGuestsOfKey(c, body.idempotencyKey as string);
  }
});

wtest('queue-action guest: AC-B1 200 as center admin (L+N) — as the staff case, through the center_admin role (audit actor_role center_admin); guest ended in finally', async () => {
  const c = await ctx();
  const body = guestBody(c.c);
  try {
    let r = null as Res | null;
    const d = await delta(c.c.id, c.ca.id, async () => {
      r = await qa(c.ca, body);
    });
    await assertGuestCreated(c, r!, body, c.ca, 'center_admin', d);
  } finally {
    await endGuestsOfKey(c, body.idempotencyKey as string);
  }
});

wtest('queue-action guest: AC-B4 ×5 concurrent same key → identical 200 bodies, 1 visit (L+N) — five POSTs of one body at once: all 200 ok, deep-equal bodies, one visit / one audit row / one idempotency row under the key; guest ended in finally', async () => {
  const c = await ctx();
  const body = guestBody(c.c);
  try {
    const rs = await Promise.all(Array.from({ length: 5 }, () => qa(c.staff1, body)));
    assertEquals(rs.map((r) => r.status), [200, 200, 200, 200, 200], rs.map((r) => r.text.slice(0, 80)).join(' | '));
    assertEquals(rs.map((r) => r.body?.ok), [true, true, true, true, true], 'every answer is ok');
    for (const r of rs.slice(1)) assertEquals(r.body, rs[0].body, 'identical bodies');
    const key = body.idempotencyKey as string;
    const v = await admin.from('visits').select('id').eq('center_id', c.c.id).eq('request_id', key);
    assertEquals(v.data?.length, 1, 'exactly one visit under the key');
    assertEquals(v.data![0].id, rs[0].body.visitId, 'the visit of the answer');
    const o = await admin.from('orders').select('id').eq('visit_id', rs[0].body.visitId);
    assertEquals(o.data?.length, 2, 'two orders');
    const a = await admin.from('audit_events').select('id').eq('request_id', key);
    assertEquals(a.data?.length, 1, 'one audit row');
    const i = await admin.from('idempotency_keys').select('key').eq('actor_id', c.staff1.id).eq('key', key);
    assertEquals(i.data?.length, 1, 'one idempotency row');
  } finally {
    await endGuestsOfKey(c, body.idempotencyKey as string);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// AC-B3 401

wtest('queue-action guest: AC-B3 401 no / malformed bearer → 401 unauthorized, nothing written — no Authorization, garbage, tampered signature, anon key, non-Bearer scheme, oversized token', async () => {
  const c = await ctx();
  const seg = (n: number) => 'A'.repeat(n);
  const oversized = `${seg(1365)}.${seg(1365)}.${seg(1365)}`;
  const d = await delta(c.c.id, c.staff1.id, async () => {
    assertUnauthorized(await callQueue(null, guestBody(c.c)), 'no Authorization header');
    for (const [label, authorization] of [
      ['garbage', 'Bearer not-a-jwt'],
      ['tampered signature', `Bearer ${tamper(c.staff1.s.accessToken)}`],
      ['anon key', `Bearer ${ANON}`],
      ['Authorization without "Bearer "', `Token ${c.staff1.s.accessToken}`],
      ['oversized token (4097 chars)', `Bearer ${oversized}`],
    ] as const) {
      assertUnauthorized(await callQueue(null, guestBody(c.c), { authorization }), label);
    }
  });
  assertEquals(d, G_NONE, 'nothing written');
});

wtest('queue-action guest: AC-B3 401 signed-out bearer — a second session of Staff 2 passes auth (precondition 400 invalid_request), is signed out (scope local), then a guest body → 401 unauthorized, nothing written', async () => {
  const c = await ctx();
  const s = await sessionFor(c.staff2.id, admin);
  assertCode(await callQueue(s.accessToken, { action: 'guest' }), 400, { ok: false, code: 'invalid_request' }, 'precondition: the live token passes auth');
  const out = await admin.auth.admin.signOut(s.accessToken, 'local');
  assertEquals(out.error, null, `admin signOut(T, local): ${out.error?.message}`);
  const d = await delta(c.c.id, c.staff2.id, async () => {
    assertUnauthorized(await callQueue(s.accessToken, guestBody(c.c)), 'signed-out token');
  });
  assertEquals(d, G_NONE, 'nothing written');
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

ltest('queue-action guest: AC-B3 401 expired bearer (L) — re-signed copy of a live staff token with exp in the past → 401 unauthorized, nothing written (control: the same copy with a future exp passes auth → 400 invalid_request)', async () => {
  const c = await ctx();
  const secret = await localJwtSecret();
  assert(secret, 'local JWT secret not found (env JWT_SECRET or JWT_SECRET= in /tmp/st.env); cannot build an expired token');
  const [h, p] = c.staff1.s.accessToken.split('.');
  const orig = b64urlJson(h);
  const header = orig.alg === 'HS256' ? orig : { alg: 'HS256', typ: 'JWT' };
  const payload = b64urlJson(p);
  const now = Math.floor(Date.now() / 1000);
  const d = await delta(c.c.id, c.staff1.id, async () => {
    const control = await forge(header, { ...payload, iat: now - 60, exp: now + 600 }, secret);
    assertCode(await callQueue(control, { action: 'guest' }), 400, { ok: false, code: 'invalid_request' },
      'control: re-signed token with a future exp is accepted by getUser');
    const expired = await forge(header, { ...payload, iat: now - 7200, exp: now - 3600 }, secret);
    assertUnauthorized(await callQueue(expired, guestBody(c.c)), 'expired token');
  });
  assertEquals(d, G_NONE, 'nothing written');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-B3 400

wtest('queue-action guest: AC-B3 400 invalid_request shapes — not a JSON object, > 4 KB, missing / extra key, non-UUID centerId / idempotencyKey, menu id ""/"x"/1, surprise "true"/null → 400 invalid_request, nothing written, no idempotency row (staff of the center: skipping validation would create a guest)', async () => {
  const c = await ctx();
  const ok = guestBody(c.c);
  const without = (k: string) => {
    const b = { ...guestBody(c.c) };
    delete b[k];
    return b;
  };
  const pad = (n: number) => {
    const json = JSON.stringify(guestBody(c.c));
    return json + ' '.repeat(n - new TextEncoder().encode(json).length);
  };
  const big = pad(4097);
  assertEquals(new TextEncoder().encode(big).length, 4097, 'self-check: 4097 bytes');
  const raws: [string, string][] = [['not JSON', '{"action":'], ['JSON array', '[]'], ['JSON null', 'null'], ['JSON string', '"guest"'], ['4097-byte guest body', big]];
  const bodies: [string, Record<string, unknown>][] = [
    ...GUEST_KEYS.map((k) => [`missing ${k}`, without(k)] as [string, Record<string, unknown>]),
    ['extra reason', { ...guestBody(c.c), reason: REASON }],
    ['extra visitId', { ...guestBody(c.c), visitId: crypto.randomUUID() }],
    ['extra centerSlug', { ...guestBody(c.c), centerSlug: c.c.slug }],
    ['centerId not a UUID', { ...guestBody(c.c), centerId: 'not-a-uuid' }],
    ['centerId the slug', { ...guestBody(c.c), centerId: c.c.slug }],
    ['idempotencyKey not a UUID', { ...guestBody(c.c), idempotencyKey: 'abc' }],
    ['teaFlavorId ""', { ...guestBody(c.c), teaFlavorId: '' }],
    ['teaFlavorId "x"', { ...guestBody(c.c), teaFlavorId: 'x' }],
    ['teaFlavorId 1', { ...guestBody(c.c), teaFlavorId: 1 }],
    ['temperatureId ""', { ...guestBody(c.c), temperatureId: '' }],
    ['temperatureId "x"', { ...guestBody(c.c), temperatureId: 'x' }],
    ['temperatureId 1', { ...guestBody(c.c), temperatureId: 1 }],
    ['shakeId ""', { ...guestBody(c.c), shakeId: '' }],
    ['shakeId "x"', { ...guestBody(c.c), shakeId: 'x' }],
    ['shakeId 1', { ...guestBody(c.c), shakeId: 1 }],
    ['surprise "true"', { ...guestBody(c.c), surprise: 'true' }],
    ['surprise null', { ...guestBody(c.c), surprise: null }],
  ];
  assertEquals(Object.keys(ok).sort(), [...GUEST_KEYS].sort(), 'self-check: the valid body has the 7 keys');
  const d = await delta(c.c.id, c.staff1.id, async () => {
    for (const [label, raw] of raws) assertCode(await qa(c.staff1, null, { raw }), 400, { ok: false, code: 'invalid_request' }, label);
    for (const [label, body] of bodies) assertCode(await qa(c.staff1, body), 400, { ok: false, code: 'invalid_request' }, label);
  });
  assertEquals(d, G_NONE, 'nothing written, no idempotency row (SQL never called)');
});

wtest('queue-action guest: AC-B3 400 shake_required — shakeId null (otherwise valid, staff of the center) → 400 {ok:false, code:"shake_required"}, nothing written, no idempotency row', async () => {
  const c = await ctx();
  const d = await delta(c.c.id, c.staff1.id, async () => {
    assertCode(await qa(c.staff1, guestBody(c.c, { shake: null })), 400, { ok: false, code: 'shake_required' }, 'shakeId null');
  });
  assertEquals(d, G_NONE, 'nothing written, no idempotency row');
});

for (const [label, sel] of [
  ['temperatureId null', { temperature: null }],
  ['surprise true with a flavor', { surprise: true, tea: 'ginger' }],
  ['surprise false with a null flavor', { surprise: false, tea: null }],
] as const) {
  wtest(`queue-action guest: AC-B3 400 invalid_order ${label} → 400 {ok:false, code:"invalid_order"}, nothing written, no idempotency row`, async () => {
    const c = await ctx();
    const body = guestBody(c.c, sel);
    const d = await delta(c.c.id, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, body), 400, { ok: false, code: 'invalid_order' }, label);
    });
    assertEquals(d, G_NONE, 'nothing written, no idempotency row');
  });
}

// ---------------------------------------------------------------------------------------------------------------
// AC-B3 403

wtest('queue-action guest: AC-B3 403 pin_change_required — a throwaway staff of the center whose PIN change is pending (session issued before the flag) → 403 {ok:false, code:"pin_change_required"}, nothing written, not stored', async () => {
  const c = await ctx();
  const u = await personas.user({ role: 'staff', centerId: c.c.id });
  const s = await sessionFor(u.id, admin);
  const flag = await admin.from('auth_pins').update({ must_change_pin: true }).eq('user_id', u.id);
  assertEquals(flag.error, null);
  const d = await delta(c.c.id, u.id, async () => {
    assertCode(await callQueue(s.accessToken, guestBody(c.c)), 403, { ok: false, code: 'pin_change_required' }, 'pending PIN');
  });
  assertEquals(d, G_NONE, 'nothing written, no idempotency row');
});

/** 403 forbidden for `who` sending a guest body for `center` (default: the guest center); nothing written. */
async function assertForbidden(c: Ctx, who: { id: string; s: TestSession }, body: Record<string, unknown>, label: string) {
  const d = await delta(c.c.id, who.id, async () => {
    assertCode(await qa(who, body), 403, { ok: false, code: 'forbidden' }, label);
  });
  assertEquals(d, G_NONE, `${label}: nothing written, no idempotency row`);
}

wtest('queue-action guest: AC-B3 403 forbidden member-app user without a role at the center (L+N; throwaway 5xxxx user, no membership) → 403 forbidden, nothing written', async () => {
  const c = await ctx();
  const u = await personas.user();
  await assertForbidden(c, { id: u.id, s: await sessionFor(u.id, admin) }, guestBody(c.c), 'user without a role');
});

wtest('queue-action guest: AC-B3 403 forbidden platform admin without a center role (L+N) → 403 forbidden, nothing written', async () => {
  const c = await ctx();
  await assertForbidden(c, c.pa, guestBody(c.c), 'platform admin, no role at the center');
});

wtest('queue-action guest: AC-B3 403 forbidden unknown centerId (L+N; staff of the guest center, menu ids of the guest center) → 403 forbidden, nothing written', async () => {
  const c = await ctx();
  await assertForbidden(c, c.staff1, guestBody(c.c, {}, { centerId: crypto.randomUUID() }), 'unknown centerId');
});

ltest('queue-action guest: AC-B3 403 forbidden center admin of another center (L; throwaway center B) → 403 forbidden, nothing written', async () => {
  const c = await ctx();
  const b = await checkinCenter(personas, true);
  const cb = await personas.user({ role: 'center_admin', centerId: b.id });
  filePersonas.push(cb);
  await assertForbidden(c, { id: cb.id, s: await sessionFor(cb.id, admin) }, guestBody(c.c), 'center admin of B at the guest center');
});

ltest('queue-action guest: AC-B3 403 forbidden staff of an inactive center (L; throwaway center C, deactivated) at C → 403 forbidden (not center_inactive), nothing written', async () => {
  const c = await ctx();
  const cc = await checkinCenter(personas, true);
  const sc = await personas.user({ role: 'staff', centerId: cc.id });
  filePersonas.push(sc);
  await setCenterActive(admin, cc.id, false);
  const s = await sessionFor(sc.id, admin);
  const d = await delta(cc.id, sc.id, async () => {
    assertCode(await qa({ id: sc.id, s }, guestBody(cc)), 403, { ok: false, code: 'forbidden' }, 'staff of the inactive C at C');
  });
  assertEquals(d, G_NONE, 'nothing written at C, no idempotency row');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-B3 409, 429, 500 (L)

ltest('queue-action guest: AC-B3 409 menu_item_unavailable (inactive shake, L) → 409 {ok:false, code:"menu_item_unavailable"}, stored (idempotency row only); the same key and body replays the identical 409 and writes nothing', async () => {
  const c = await ctx();
  const body = guestBody(c.c, { shake: 'oldchoco' });
  const want = { ok: false, code: 'menu_item_unavailable' };
  const d1 = await delta(c.c.id, c.staff1.id, async () => {
    assertCode(await qa(c.staff1, body), 409, want, 'inactive shake');
  });
  assertEquals(d1, G_IDEM, 'stored: the idempotency row only');
  const i = await admin.from('idempotency_keys').select('action, response').eq('actor_id', c.staff1.id).eq('key', body.idempotencyKey as string);
  assertEquals(i.data, [{ action: 'visit.guest', response: want }], 'the refusal is the stored response');
  const d2 = await delta(c.c.id, c.staff1.id, async () => {
    assertCode(await qa(c.staff1, body), 409, want, 'replay');
  });
  assertEquals(d2, G_NONE, 'replay writes nothing');
});

ltest('queue-action guest: AC-B3 429 on the 121st call (L) — its own throwaway staff: calls 1–120 with {action:"guest"} → 400 (none limited); the 121st, a valid guest body, within the minute → 429 rate_limited, nothing written', async () => {
  const c = await ctx();
  const u = await personas.user({ role: 'staff', centerId: c.c.id });
  const s = await sessionFor(u.id, admin);
  const started = Date.now();
  const statuses: number[] = [];
  for (let batch = 0; batch < 12; batch++) {
    const rs = await Promise.all(Array.from({ length: 10 }, () => callQueue(s.accessToken, { action: 'guest' })));
    statuses.push(...rs.map((r) => r.status));
  }
  assertEquals(statuses, Array(120).fill(400), 'calls 1–120: 400 invalid_request, none limited');
  let r121 = null as Res | null;
  const d = await delta(c.c.id, u.id, async () => {
    r121 = await callQueue(s.accessToken, guestBody(c.c));
  });
  const elapsed = Date.now() - started;
  assert(elapsed < 55_000, `121 calls took ${elapsed} ms; the 60 s window may have rolled, so the case is inconclusive`);
  assertCode(r121!, 429, { ok: false, code: 'rate_limited' }, '121st call');
  assertEquals(d, G_NONE, 'nothing written');
});

/** L only: owner-built complete guest visit with token 9999 today at `centerId` (its tea, shake and visit.guest_created
 * row, one statement, committed). Returns the visit id. */
async function ownerGuest9999(centerId: string, items: CheckinCenter['items']): Promise<string> {
  if (!DB_LOCAL) throw new Error('the token-cap case runs only against the local stack (non-local SUPABASE_DB_URL)');
  const u = new URL(DB_URL);
  const db = new Client({
    hostname: u.hostname, port: Number(u.port || '5432'), user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password), database: u.pathname.slice(1) || 'postgres', tls: { enabled: false },
  });
  await db.connect();
  try {
    const visitId = crypto.randomUUID();
    const uuid = (s: string) => {
      assertMatch(s, /^[0-9a-f-]{36}$/, 'self-check: a UUID literal');
      return `'${s}'::uuid`;
    };
    await db.queryArray(`do $$
      declare v_day date;
      begin
        select private.service_day(c.timezone, now()) into v_day from public.centers c where c.id = ${uuid(centerId)};
        insert into public.visits (id, kind, membership_id, user_id, center_id, service_day, token_no, status, accepted_at, request_id)
        values (${uuid(visitId)}, 'guest', null, null, ${uuid(centerId)}, v_day, 9999, 'active', now(), gen_random_uuid());
        insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                                   temperature_id, temperature_code, temperature_label, surprise)
        select ${uuid(visitId)}, null, ${uuid(centerId)}, 'tea', 'queued', f.id, f.code, f.label, t.id, t.code, t.label, false
          from public.menu_items f, public.menu_items t where f.id = ${uuid(items.ginger)} and t.id = ${uuid(items.hot)};
        insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise)
        select ${uuid(visitId)}, null, ${uuid(centerId)}, 'shake', 'locked', s.id, s.code, s.label, false
          from public.menu_items s where s.id = ${uuid(items.vanilla)};
        insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, after)
        values (null, 'system', 'visit.guest_created', 'visit', ${uuid(visitId)}, ${uuid(centerId)},
                jsonb_build_object('kind', 'guest', 'token_no', 9999, 'service_day', v_day, 'tea_code', 'ginger',
                                   'temperature_code', 'hot', 'shake_code', 'vanilla', 'surprise', false));
      end $$`);
    return visitId;
  } finally {
    await db.end().catch(() => {});
  }
}

ltest('queue-action guest: AC-B3 token cap → 500 error (L) — at a throwaway center whose day already has token 9999 (owner-built guest visit), a staff guest body → 500 {ok:false, code:"error"} (23514 rolled back), nothing written, no idempotency row; the token-9999 visit ended in finally', async () => {
  const c = await ctx();
  const x = await checkinCenter(personas, true);
  await ensureRole(admin, c.staff1.id, 'staff', x.id);
  const v9999 = await ownerGuest9999(x.id, x.items);
  try {
    const d = await delta(x.id, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, guestBody(x)), 500, { ok: false, code: 'error' }, 'token 10000 of the day');
    });
    assertEquals(d, G_NONE, 'nothing written (rolled back), no idempotency row');
  } finally {
    await endVisit(admin, c.staff1.id, v9999);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 07-B step B4 (AC-B5 writer half, AC-B6 over HTTP; spec-07b M5 parts 2–3, API "cancel/refund on a guest", Test
// strategy §3 rows B5/B6; plan-07b B4 "Tests first (tester, 15 Dec)"). L + N. Two guests per run (spec §10 growth):
// guest A walks every edge (ends served); guest B (shared by the four cases below, in file order) takes tea_done,
// cancel refund:true, refund while active, then cancel refund:false with the refused refund's key (ends cancelled) and
// a refund while cancelled. Each case ends what it leaves active in a `finally` only when it is the last user of the
// guest; the final guard below checks that every guest of this file is ended.
// Expected RED before B4 (07-A queue_cancel_visit / queue_refund_visit): cancel refund:true → 500 {ok:false,
// code:'error'} (the refund ledger insert raises on the null membership, rolled back); refund on the active guest →
// 409 {ok:false, code:'not_refundable', visitStatus:'active'} (wrong body, and STORED: Δidem 1); the cancel with that
// key → 409 idempotency_conflict instead of 200. Green on arrival (B-6 (a), listed, not red evidence): the advance
// edges, tea_done → 404 not_found.

type Guest = { visitId: string; teaId: string; shakeId: string; tokenNo: number; key: string };

/** One guest at the guest center as Staff 1 (200 asserted, so a failure here is a setup error, not the case). */
async function newGuest(c: Ctx): Promise<Guest> {
  const body = guestBody(c.c);
  const r = await qa(c.staff1, body);
  assertEquals(r.status, 200, `setup: guest created (body ${r.text.slice(0, 200)})`);
  createdGuests.add(r.body.visitId);
  return { visitId: r.body.visitId, teaId: r.body.tea.orderId, shakeId: r.body.shake.orderId, tokenNo: r.body.tokenNo, key: body.idempotencyKey as string };
}

let guestBP: Promise<Guest> | null = null;
/** Guest B, created by the first B4 case that needs it. */
function guestB(c: Ctx): Promise<Guest> {
  guestBP ??= newGuest(c);
  return guestBP;
}

const GUEST_REFUSAL = { ok: false, code: 'not_refundable', visitKind: 'guest' };
/** Writes of a queue action that changes one visit: one audit row and the stored response. */
const G_ACTION: GuestWrites = { visits: 0, orders: 0, ledger: 0, notes: 0, audit: 1, idem: 1 };

// 11 A5 (U-9, owner default 22 Dec 23:09): the walk is start + step through ready (Staff 1 owns each order); the body
// gains ownerId (open states only) and the audit after gains owner_id (Staff 1, historical for the centre admin's Tea done).
wtest('queue-action guest: AC-B5 start/step through every edge (L+N) — tea start→preparing, step →ready→served (Staff 1), served→completed (center admin: staff complete the tea; the shake unlocks), shake start→preparing, step →ready→served (Staff 1): each 200 with the body + ownerId, one order.advanced row and the stored response; the visit ends completed/served with no ledger row', async () => {
  const c = await ctx();
  const g = await newGuest(c);
  try {
    const edges: [Actor, 'tea' | 'shake', string, string, string, string, string, string][] = [
      // actor, kind, from, to, tea after, shake after, visit after, role
      [c.staff1, 'tea', 'queued', 'preparing', 'preparing', 'locked', 'active', 'staff'],
      [c.staff1, 'tea', 'preparing', 'ready', 'ready', 'locked', 'active', 'staff'],
      [c.staff1, 'tea', 'ready', 'served', 'served', 'locked', 'active', 'staff'],
      [c.ca, 'tea', 'served', 'completed', 'completed', 'queued', 'active', 'center_admin'],
      [c.staff1, 'shake', 'queued', 'preparing', 'completed', 'preparing', 'active', 'staff'],
      [c.staff1, 'shake', 'preparing', 'ready', 'completed', 'ready', 'active', 'staff'],
      [c.staff1, 'shake', 'ready', 'served', 'completed', 'served', 'completed', 'staff'],
    ];
    for (const [actor, kind, from, to, tea, shake, visit, role] of edges) {
      const label = `${kind} ${from}→${to}`;
      const orderId = kind === 'tea' ? g.teaId : g.shakeId;
      const body = from === 'queued' ? startBody(orderId) : stepBody(orderId, from);
      let r = null as Res | null;
      const d = await delta(c.c.id, actor.id, async () => {
        r = await qa(actor, body);
      });
      assertCode(r!, 200, {
        ok: true, noop: false, orderId, kind, state: to, visitId: g.visitId, visitStatus: visit, tokenNo: g.tokenNo,
        teaState: tea, shakeState: shake, ownerId: to === 'preparing' || to === 'ready' ? c.staff1.id : null,
      }, label);
      assertEquals(d, G_ACTION, `${label}: one audit row and the stored response, nothing else`);
      const a = await admin.from('audit_events').select('actor_id, actor_role, action, object_id, before, after')
        .eq('request_id', body.idempotencyKey as string);
      assertEquals(a.data, [{
        actor_id: actor.id, actor_role: role, action: 'order.advanced', object_id: orderId, before: { state: from },
        after: {
          state: to, kind, visit_id: g.visitId, token_no: g.tokenNo, owner_id: c.staff1.id, shake_unlocked: kind === 'tea' && to === 'completed',
          visit_completed: kind === 'shake' && to === 'served',
        },
      }], `${label}: exactly one order.advanced row`);
    }
    assertEquals(await visitState(admin, g.visitId), { status: 'completed', endReason: 'served', tea: 'completed', shake: 'served' },
      'the guest visit ends completed/served');
    const l = await admin.from('credit_ledger').select('id').eq('visit_id', g.visitId);
    assertEquals(l.data, [], 'no credit_ledger row names the guest visit');
  } finally {
    await endVisit(admin, c.staff1.id, g.visitId);
  }
});

wtest('queue-action guest: AC-B5 tea_done → 404 not_found (L+N) — guest B (active): tea_done by Staff 1 and by the center admin → 404 {ok:false, code:"not_found"} (a guest has no member), nothing written, not stored', async () => {
  const c = await ctx();
  const g = await guestB(c);
  for (const actor of [c.staff1, c.ca]) {
    const d = await delta(c.c.id, actor.id, async () => {
      assertCode(await qa(actor, teaDoneBody(g.visitId)), 404, { ok: false, code: 'not_found' }, `tea_done by ${actor === c.ca ? 'CA' : 'staff'}`);
    });
    assertEquals(d, G_NONE, 'nothing written, no idempotency row');
  }
  assertEquals(await visitState(admin, g.visitId), { status: 'active', endReason: null, tea: 'queued', shake: 'locked' }, 'guest B unchanged');
});

wtest('queue-action guest: AC-B6 cancel refund:true → 409 not_refundable visitKind guest (L+N) — guest B (active), Staff 1 → 409 {ok:false, code:"not_refundable", visitKind:"guest"}, nothing written, not stored; the guest stays active', async () => {
  const c = await ctx();
  const g = await guestB(c);
  const d = await delta(c.c.id, c.staff1.id, async () => {
    assertCode(await qa(c.staff1, cancelBody(g.visitId, REASON, true)), 409, GUEST_REFUSAL, 'cancel refund:true on a guest');
  });
  assertEquals(d, G_NONE, 'nothing written, no idempotency row (not stored)');
  assertEquals(await visitState(admin, g.visitId), { status: 'active', endReason: null, tea: 'queued', shake: 'locked' }, 'guest B not cancelled');
});

/** The key of the refused refund on the active guest B; the next case re-uses it for its cancel. */
let refusedRefundKey: string | null = null;

wtest('queue-action guest: AC-B6 refund → 409 not_refundable visitKind guest (L+N) — guest B while active, Staff 1 → 409 {ok:false, code:"not_refundable", visitKind:"guest"} (no visitStatus), nothing written, not stored', async () => {
  const c = await ctx();
  const g = await guestB(c);
  const body = refundBody(g.visitId, REASON);
  refusedRefundKey = body.idempotencyKey as string;
  let r = null as Res | null;
  const d = await delta(c.c.id, c.staff1.id, async () => {
    r = await qa(c.staff1, body);
  });
  assertCode(r!, 409, GUEST_REFUSAL, 'refund on an active guest');
  assertEquals(d, G_NONE, 'nothing written, no idempotency row (not stored)');
  assertEquals(await visitState(admin, g.visitId), { status: 'active', endReason: null, tea: 'queued', shake: 'locked' }, 'guest B unchanged');
});

wtest('queue-action guest: AC-B6 cancel refund:false → 200, guest ended (L+N) — guest B with the refused refund\'s key (it was not stored: no replay, no idempotency_conflict) → 200 with the 05 body, one visit.cancelled row (refund_entry_id null), no ledger row; then refund on the cancelled guest → 409 not_refundable visitKind guest, nothing written', async () => {
  const c = await ctx();
  const g = await guestB(c);
  try {
    assert(refusedRefundKey, 'precondition: the refund case ran first and recorded its key');
    const body = cancelBody(g.visitId, REASON, false, refusedRefundKey);
    let r = null as Res | null;
    const d = await delta(c.c.id, c.staff1.id, async () => {
      r = await qa(c.staff1, body);
    });
    assertCode(r!, 200, {
      ok: true, visitId: g.visitId, tokenNo: g.tokenNo, visitStatus: 'cancelled', endReason: 'staff_cancelled',
      teaState: 'cancelled', shakeState: 'cancelled', refundEntryId: null,
    }, 'cancel refund:false on a guest');
    assertEquals(d, G_ACTION, 'one audit row and the stored response; no ledger or notes row');
    assertEquals(await visitState(admin, g.visitId), { status: 'cancelled', endReason: 'staff_cancelled', tea: 'cancelled', shake: 'cancelled' }, 'guest B ended');
    const a = await admin.from('audit_events').select('actor_id, actor_role, action, object_type, object_id, reason, after')
      .eq('request_id', refusedRefundKey);
    assertEquals(a.data?.length, 1, 'exactly one audit row under the key');
    const row = a.data![0];
    assertEquals({ ...row, after: { status: row.after?.status, end_reason: row.after?.end_reason, refund_entry_id: row.after?.refund_entry_id } }, {
      actor_id: c.staff1.id, actor_role: 'staff', action: 'visit.cancelled', object_type: 'visit', object_id: g.visitId,
      reason: REASON, after: { status: 'cancelled', end_reason: 'staff_cancelled', refund_entry_id: null },
    }, 'one visit.cancelled row, refund_entry_id null');

    const d2 = await delta(c.c.id, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, refundBody(g.visitId, REASON)), 409, GUEST_REFUSAL, 'refund on a cancelled guest');
    });
    assertEquals(d2, G_NONE, 'nothing written, no idempotency row (not stored)');
    const l = await admin.from('credit_ledger').select('id').eq('visit_id', g.visitId);
    assertEquals(l.data, [], 'no credit_ledger row names the guest visit');
  } finally {
    await endVisit(admin, c.staff1.id, g.visitId);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 10 step S6: shake ice on the guest create (10 spec AC-18 "queue-action guest", AC-9, API → queue-action `guest`,
// Test strategy §3/§4; D-68, D-48). The guest body accepts an optional 8th key `iceId`: absent | null → no ice; a UUID →
// p_ice_id; anything else → 400 invalid_request before any SQL (validateQueueRequest, so before
// validateOrderSelection). The 200 `shake` gains iceId/iceLabel and the visit.guest_created audit `after` gains
// ice_code only when ice was chosen (O-3 (a)). Centres: throwaway e2e-tmp-<runId>-<n> (checkinCenter + shake_ice items
// through ops_upsert_menu_item, like TEST_MENU): No-ice (0 shake_ice items), No-ice (only an inactive one), Ice-2 (two
// active + one inactive). Actor: the fixed pool "E2E Guest Staff 1" with a staff role at each throwaway centre
// (ensureRole; pool users are never deleted, D-38). Every guest created here is ended in a finally (endVisit) and
// recorded for the final guard. Rule T-2 (plan A-5): these cases create centres and orders, so they run on the local
// stack only (`ltest`), never on hosted dev.
// Expected RED before S6's code (validateQueueRequest knows only the 7 guest keys, so every 8-key body answers 400
// invalid_request): Ice-2 with ice (want 200 with shake.iceId/iceLabel), Ice-2 refusals with iceId null / inactive /
// other centre's / own shake id (want 409 menu_item_unavailable), No-ice with iceId null (want 200), ice sent where none
// is offered (want 409), valid iceId + shake null (want 400 shake_required). Green on arrival (guards, listed in the
// S6 handoff): Ice-2 old 7-key body → 409 menu_item_unavailable (S3 SQL), No-ice 7-key body → 200 (09 contract),
// malformed iceId and iceId on the other actions → 400 invalid_request.

type GIceKey = 'withIce' | 'noIce' | 'oldIce';
const G_ICE_MENU: readonly { key: GIceKey; code: string; label: string; sortOrder: number; active: boolean }[] = [
  { key: 'withIce', code: 'with-ice', label: 'With ice', sortOrder: 10, active: true },
  { key: 'noIce', code: 'no-ice', label: 'Without ice', sortOrder: 20, active: true },
  { key: 'oldIce', code: 'old-ice', label: 'Old ice', sortOrder: 30, active: false },
];
const G_ICE2: GIceKey[] = ['withIce', 'noIce', 'oldIce'];
type GIceCenter = CheckinCenter & { ice: Partial<Record<GIceKey, string>> };

/** Throwaway centre with TEST_MENU plus the named shake_ice items; Staff 1 gets a staff role there. */
async function guestIceCenter(c: Ctx, keys: GIceKey[]): Promise<GIceCenter> {
  const t = await checkinCenter(personas, true);
  const ice: Partial<Record<GIceKey, string>> = {};
  for (const r of G_ICE_MENU.filter((x) => keys.includes(x.key))) {
    const res = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: t.id, p_kind: 'shake_ice', p_code: r.code, p_label: r.label, p_sort_order: r.sortOrder, p_is_active: r.active,
    });
    if (res.error || typeof res.data !== 'string') throw new Error(`setup: shake_ice item ${r.key}: ${res.error?.code ?? 'no id'}`);
    ice[r.key] = res.data;
  }
  await ensureRole(admin, c.staff1.id, 'staff', t.id);
  return { ...t, ice };
}

/** Ends every guest visit written under `key` at `centerId` (Staff 1, refund false) and records it for the final guard. */
async function endGuestsAt(c: Ctx, centerId: string, key: string): Promise<void> {
  const v = await admin.from('visits').select('id').eq('center_id', centerId).eq('request_id', key);
  if (v.error) throw new Error(`visit read failed: ${v.error.message}`);
  for (const row of v.data as { id: string }[]) {
    createdGuests.add(row.id);
    await endVisit(admin, c.staff1.id, row.id);
  }
}

async function guestOrderIce(visitId: string): Promise<[string, string | null, string | null, string | null][]> {
  const { data, error } = await admin.from('orders').select('kind, ice_id, ice_code, ice_label').eq('visit_id', visitId);
  if (error) throw new Error(`orders ice read: ${error.message}`);
  return (data as { kind: string; ice_id: string | null; ice_code: string | null; ice_label: string | null }[])
    .map((o) => [o.kind, o.ice_id, o.ice_code, o.ice_label] as [string, string | null, string | null, string | null])
    .sort((a, b) => a[0].localeCompare(b[0]));
}

async function guestAuditAfter(key: string): Promise<Record<string, unknown>> {
  const a = await admin.from('audit_events').select('after').eq('request_id', key).eq('action', 'visit.guest_created');
  if (a.error) throw new Error(`audit read: ${a.error.message}`);
  assertEquals(a.data.length, 1, 'one visit.guest_created audit row');
  return a.data[0].after as Record<string, unknown>;
}

ltest('queue-action guest: 10 AC-18 Ice-2 centre, guest with ice (L) — iceId = active "With ice" → 200; top keys as AC-B1, shake = {orderId, state locked, shakeId, label, iceId, iceLabel "With ice"}; shake order stores ice_id/ice_code/ice_label, tea none; audit after = the 7 07-B keys + ice_code "with-ice" (no label); idempotency row hash over the 8-key body as sent; replay → identical 200, nothing written; same key with iceId absent / null / "Without ice" → 409 idempotency_conflict, nothing written; then a second guest with "Without ice" → 200 iceLabel "Without ice"; guests ended in finally', async () => {
  const c = await ctx();
  const t = await guestIceCenter(c, G_ICE2);
  const body = guestBody(t, {}, { iceId: t.ice.withIce });
  const body2 = guestBody(t, {}, { iceId: t.ice.noIce });
  try {
    let r = null as Res | null;
    const d = await delta(t.id, c.staff1.id, async () => {
      r = await qa(c.staff1, body);
    });
    assertEquals(r!.status, 200, `status (body ${r!.text.slice(0, 300)})`);
    assertEquals(d, G_ACCEPTED, 'deltas: 1 visit, 2 orders, 0 ledger, 1 audit, 1 idempotency row');
    assertEquals(Object.keys(r!.body).sort(), BODY_KEYS, 'top keys exactly as AC-B1');
    assertEquals(Object.keys(r!.body.tea).sort(), TEA_KEYS, 'tea keys exactly as AC-B1');
    const shakeRow = await admin.from('orders').select('id').eq('visit_id', r!.body.visitId).eq('kind', 'shake').single();
    assertEquals(r!.body.shake, {
      orderId: shakeRow.data?.id, state: 'locked', shakeId: t.items.vanilla, label: 'Vanilla', iceId: t.ice.withIce, iceLabel: 'With ice',
    }, 'shake with the ice keys');
    assertEquals(await guestOrderIce(r!.body.visitId), [['shake', t.ice.withIce!, 'with-ice', 'With ice'], ['tea', null, null, null]],
      'ice snapshot on the shake order only');
    const after = await guestAuditAfter(body.idempotencyKey as string);
    assertEquals(Object.keys(after).sort(), [...AFTER_KEYS, 'ice_code'].sort(), 'audit after = 07-B keys + ice_code');
    assertEquals(after.ice_code, 'with-ice', 'audit ice_code (code, no label)');
    const i = await admin.from('idempotency_keys').select('action, request_hash, response').eq('actor_id', c.staff1.id)
      .eq('key', body.idempotencyKey as string);
    assertEquals(i.data, [{ action: 'visit.guest', request_hash: await queueRequestHash(body), response: r!.body }],
      'idempotency row: visit.guest, hash over the body as sent (iceId included), response stored');

    const { iceId: _i, ...noIceKey } = body;
    const d2 = await delta(t.id, c.staff1.id, async () => {
      const replay = await qa(c.staff1, { ...body });
      assertEquals([replay.status, replay.body], [200, r!.body], 'replay: identical 200 body');
      for (const [label, other] of [
        ['iceId absent', noIceKey],
        ['iceId null', { ...body, iceId: null }],
        ['iceId "Without ice"', { ...body, iceId: t.ice.noIce }],
      ] as [string, Record<string, unknown>][]) {
        assertCode(await qa(c.staff1, other), 409, { ok: false, code: 'idempotency_conflict' }, `same key, ${label}`);
      }
    });
    assertEquals(d2, G_NONE, 'replay and conflicts write nothing');

    const r2 = await qa(c.staff1, body2);
    assertEquals(r2.status, 200, `"Without ice": ${r2.text.slice(0, 300)}`);
    assertEquals([r2.body.shake.iceId, r2.body.shake.iceLabel], [t.ice.noIce, 'Without ice'], 'shake without ice');
    assertEquals(await guestOrderIce(r2.body.visitId), [['shake', t.ice.noIce!, 'no-ice', 'Without ice'], ['tea', null, null, null]],
      'ice snapshot "Without ice"');
    assertEquals((await guestAuditAfter(body2.idempotencyKey as string)).ice_code, 'no-ice', 'audit ice_code no-ice');
  } finally {
    await endGuestsAt(c, t.id, body.idempotencyKey as string);
    await endGuestsAt(c, t.id, body2.idempotencyKey as string);
  }
});

ltest('queue-action guest: 10 AC-18 / AC-9 / Q-6 Ice-2 centre, no valid ice (L) — iceId absent (old 7-key body), null, the centre\'s inactive ice item, another centre\'s active ice item, the centre\'s own shake id → 409 {ok:false, code:"menu_item_unavailable"}; each stored (idempotency row only; the same key replays the 409); no guest visit at the centre', async () => {
  const c = await ctx();
  const t = await guestIceCenter(c, G_ICE2);
  const o = await guestIceCenter(c, ['withIce']);
  const cases: [string, Record<string, unknown>][] = [
    ['iceId absent (old body)', guestBody(t)],
    ['iceId null', guestBody(t, {}, { iceId: null })],
    ['inactive ice item of the centre', guestBody(t, {}, { iceId: t.ice.oldIce })],
    ['another centre\'s active ice item', guestBody(t, {}, { iceId: o.ice.withIce })],
    ['the centre\'s shake item as iceId', guestBody(t, {}, { iceId: t.items.mango })],
  ];
  for (const [label, body] of cases) {
    const d = await delta(t.id, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, body), 409, { ok: false, code: 'menu_item_unavailable' }, label);
    });
    assertEquals(d, G_IDEM, `${label}: stored refusal only`);
    const d2 = await delta(t.id, c.staff1.id, async () => {
      assertCode(await qa(c.staff1, { ...body }), 409, { ok: false, code: 'menu_item_unavailable' }, `${label}: replay`);
    });
    assertEquals(d2, G_NONE, `${label}: replay writes nothing`);
  }
  const v = await admin.from('visits').select('id').eq('center_id', t.id);
  assertEquals(v.data, [], 'no visit at the Ice-2 centre');
});

ltest('queue-action guest: 10 AC-18 No-ice centres, 07-B contract unchanged (L) — iceId absent and null at a centre with 0 shake_ice items, iceId null at a centre with only an inactive one → 200; shake keys exactly the 07-B four (no iceId/iceLabel), audit after exactly the 7 07-B keys (no ice_code), no ice stored; hash over the body as sent (iceId:null hashes differently from no key); ice sent where none is offered (another centre\'s ice item, the inactive item, a random UUID) → 409 menu_item_unavailable, stored, no visit; guests ended in finally', async () => {
  const c = await ctx();
  const n0 = await guestIceCenter(c, []);
  const n1 = await guestIceCenter(c, ['oldIce']);
  const o = await guestIceCenter(c, ['withIce']);
  const oks: [string, GIceCenter, Record<string, unknown>][] = [
    ['absent, 0 ice items', n0, guestBody(n0)],
    ['null, 0 ice items', n0, guestBody(n0, {}, { iceId: null })],
    ['null, only an inactive ice item', n1, guestBody(n1, {}, { iceId: null })],
  ];
  try {
    for (const [label, at, body] of oks) {
      let r = null as Res | null;
      const d = await delta(at.id, c.staff1.id, async () => {
        r = await qa(c.staff1, body);
      });
      assertEquals(r!.status, 200, `${label}: ${r!.text.slice(0, 300)}`);
      assertEquals(d, G_ACCEPTED, `${label}: rows`);
      assertEquals(Object.keys(r!.body).sort(), BODY_KEYS, `${label}: top keys`);
      assertEquals(Object.keys(r!.body.shake).sort(), SHAKE_KEYS, `${label}: shake keys exactly as 07-B`);
      assertEquals(Object.keys(await guestAuditAfter(body.idempotencyKey as string)).sort(), AFTER_KEYS, `${label}: audit after keys`);
      assertEquals(await guestOrderIce(r!.body.visitId), [['shake', null, null, null], ['tea', null, null, null]], `${label}: no ice stored`);
      const i = await admin.from('idempotency_keys').select('request_hash').eq('actor_id', c.staff1.id).eq('key', body.idempotencyKey as string);
      assertEquals(i.data?.[0]?.request_hash, await queueRequestHash(body), `${label}: hash over the body as sent`);
      await endGuestsAt(c, at.id, body.idempotencyKey as string);
    }
    const withNull = guestBody(n0, {}, { iceId: null });
    const { iceId: _i, ...without } = withNull;
    assert(await queueRequestHash(withNull) !== await queueRequestHash(without), 'self-check: iceId:null changes the hash');

    for (const [label, at, body] of [
      ['0 ice items, another centre\'s ice item', n0, guestBody(n0, {}, { iceId: o.ice.withIce })],
      ['only an inactive ice item, that item', n1, guestBody(n1, {}, { iceId: n1.ice.oldIce })],
      ['0 ice items, random UUID', n0, guestBody(n0, {}, { iceId: crypto.randomUUID() })],
    ] as [string, GIceCenter, Record<string, unknown>][]) {
      const d = await delta(at.id, c.staff1.id, async () => {
        assertCode(await qa(c.staff1, body), 409, { ok: false, code: 'menu_item_unavailable' }, label);
      });
      assertEquals(d, G_IDEM, `${label}: stored refusal only`);
    }
  } finally {
    for (const [, at, body] of oks) await endGuestsAt(c, at.id, body.idempotencyKey as string);
  }
});

ltest('queue-action guest: 10 AC-18 malformed iceId and iceId on other actions → 400 invalid_request before any SQL (L) — guest iceId "x", "", 1, 0, true, false, {}, [], [uuid], a UUID with a suffix / braces / a leading space, at a No-ice and an Ice-2 centre; bad iceId + shakeId null → invalid_request (shape before shake_required); advance / tea_done / cancel / refund + iceId (UUID or null) → invalid_request; nothing written, no idempotency row', async () => {
  const c = await ctx();
  const n = await guestIceCenter(c, []);
  const t = await guestIceCenter(c, G_ICE2);
  const u = crypto.randomUUID();
  const bad: [string, unknown][] = [
    ['"x"', 'x'], ['""', ''], ['1', 1], ['0', 0], ['true', true], ['false', false], ['{}', {}], ['[]', []], ['[uuid]', [u]],
    ['UUID + suffix', `${u}x`], ['{UUID}', `{${u}}`], ['" UUID"', ` ${u}`],
  ];
  const ids = { visit: crypto.randomUUID(), order: crypto.randomUUID() };
  for (const at of [n, t]) {
    const d = await delta(at.id, c.staff1.id, async () => {
      for (const [label, iceId] of bad) {
        assertCode(await qa(c.staff1, guestBody(at, {}, { iceId })), 400, { ok: false, code: 'invalid_request' },
          `${at === n ? 'No-ice' : 'Ice-2'}: iceId ${label}`);
      }
      assertCode(await qa(c.staff1, guestBody(at, { shake: null }, { iceId: 'x' })), 400, { ok: false, code: 'invalid_request' },
        'bad iceId + shakeId null');
      for (const iceId of [t.ice.withIce, null]) {
        for (const [label, body] of [
          ['start', { ...startBody(ids.order), iceId }], // 11 A5: advance retired (value swap, owner default)
          ['step', { ...stepBody(ids.order, 'preparing'), iceId }],
          ['tea_done', { ...teaDoneBody(ids.visit), iceId }],
          ['cancel', { ...cancelBody(ids.visit, REASON, false), iceId }],
          ['refund', { ...refundBody(ids.visit, REASON), iceId }],
        ] as [string, Record<string, unknown>][]) {
          assertCode(await qa(c.staff1, body), 400, { ok: false, code: 'invalid_request' }, `${label} + iceId ${iceId === null ? 'null' : 'UUID'}`);
        }
      }
    });
    assertEquals(d, G_NONE, 'nothing written, no idempotency row (SQL never called)');
  }
});

ltest('queue-action guest: 10 AC-18 tea-only still refused at an Ice-2 centre (L) — shakeId null with a valid iceId → 400 shake_required; shakeId and temperatureId null with a valid iceId → 400 shake_required; nothing written', async () => {
  const c = await ctx();
  const t = await guestIceCenter(c, G_ICE2);
  const d = await delta(t.id, c.staff1.id, async () => {
    assertCode(await qa(c.staff1, guestBody(t, { shake: null }, { iceId: t.ice.withIce })), 400, { ok: false, code: 'shake_required' }, 'no shake, iceId');
    assertCode(await qa(c.staff1, guestBody(t, { shake: null, temperature: null }, { iceId: t.ice.noIce })), 400,
      { ok: false, code: 'shake_required' }, 'no shake, no temperature, iceId');
  });
  assertEquals(d, G_NONE, 'nothing written');
});

// ---------------------------------------------------------------------------------------------------------------
// Guards and cleanup

wtest('queue-action guest: no guest visit created by this file is left active (every guest ended in its test)', async () => {
  const c = await ctx();
  assert(createdGuests.size > 0, 'this file ended no guest visit (the AC-B1 / AC-B4 cases created none)');
  const a = await admin.from('visits').select('id').in('id', [...createdGuests]).eq('status', 'active');
  assertEquals(a.error, null);
  assertEquals(a.data, [], 'every guest this file created is ended');
  const left = await admin.from('visits').select('id').eq('center_id', c.c.id).eq('status', 'active').is('membership_id', null);
  assertEquals(left.data, [], 'no active guest visit at the guest center');
});

wtest('queue-action guest: cleanup — deactivate this run\'s e2e-tmp centers and (hosted) the reusable e2e-guest-n; delete this run\'s 5xxxx users (pool users are never deleted, D-38)', async () => {
  const problems = await personas.cleanup();
  if (!LOCAL) await deactivateGuestCenter(admin);
  assertEquals(problems, []);
  const active = await admin.from('centers').select('slug').like('slug', `e2e-tmp-${personas.runId}-%`).eq('is_active', true);
  assertEquals(active.data, [], 'no active center of this run is left');
  if (!LOCAL) {
    const n = await admin.from('centers').select('is_active').eq('slug', GUEST_SLUG).single();
    assertEquals(n.data?.is_active, false, 'reusable e2e-guest-n deactivated');
  }
});
