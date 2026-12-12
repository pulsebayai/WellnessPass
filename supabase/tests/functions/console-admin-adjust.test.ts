// 07 step A3: console-admin action `ledger.adjust` over HTTP (spec API → `console-admin` action `ledger.adjust`, Error
// codes; AC-1, AC-2, AC-3 (completed visit + the new status codes), AC-4, AC-5; Test strategy §3 rows 1–5).
// Sequence under test (console-admin index.ts, unchanged auth, rate limit and hashing): method (405) → Bearer shape →
// getUser (4xx → 401) → hit_rate_limit('console-admin:<actor>', 60) > 120 → 429 → JSON object → action + UUID
// idempotencyKey (else invalid_request) → ledger.adjust plan: isUuid(centerId), isUuid(membershipId), visitId absent /
// null → null, else a UUID or invalid_request; reason via optString (non-string → invalid_request); quantity isInt4
// else invalid_quantity → rpc admin_adjust_credits → map (ok 200; known code → its status, body verbatim; STATUS gains
// invalid_visit 400, not_refundable 409, already_refunded 409).
// Targets: every case that writes runs only on the local stack or hosted dev (`WRITES`); on any other target only the
// self-check and the token-less case run. N = hosted dev nightly (once A6 adds this file to regression.yml); `ltest`
// = L only: expired token (forged with the local JWT secret), center admins of another / an inactive throwaway center,
// the membership at another center (D-30), the 429 case (dedicated pool center admin) and the functions-log scan.
// Data (spec Test strategy §7, §10; owner T-a): L = a throwaway center e2e-tmp-<runId>-<n> with the test menu; N = the
// ONE reusable center `e2e-adjust-n` (looked up by slug, created once, reactivated at the start, deactivated by the
// cleanup case). Fixed pool, +91 90000 6xxxx–9xxxx, never deleted (D-38): "E2E Adjust Pool 1–3" (members),
// "E2E Adjust CA 1" (center admin), "E2E Adjust CA 2" (center admin and member at the center: own-membership case,
// D-41). Throwaway 5xxxx users (no membership, deleted at cleanup) for staff, pending-PIN and (L) CB/CC. Each run adds
// only its own ledger rows to pool wallets; fixture wallets are never written (checked unchanged at the end). Every
// visit this file starts is ended in a `finally` through the real SQL writer. The platform admin (shared fixture on
// hosted) sends 2 calls. Reasons carry the run marker `E2E adjust <runId>`.
// Own membership as a platform admin (§3 row 4) is NOT sent over HTTP: only one active platform admin may exist and
// it is a fixture user that may never receive a membership (docs/test-data.md); pg 0044 covers it (fb:PA:own).
// Wrong-reason guard: this file imports only test-utils and supabase/functions/_shared (never console-admin/index.ts).
// Expected RED before A3's code: `ledger.adjust` is an unknown action → 400 invalid_request wherever 200 or another
// code is expected (and a pending-PIN / forbidden / not_found answer, which come from SQL, are 400 too). Green before
// the code (listed in the handoff): self-check, token-less, setup, the 401 bearer cases (incl. expired, signed-out),
// the invalid_request shape cases and transport (405, non-JSON, oversized malformed body), no visit left active, fixture wallets,
// cleanup.
// Token budget (hosted): 0 pin-login calls; 8 session mints (CA 1, CA 2, PA, Pool 1, Pool 3, staff, pending, signed-out
// copy), each 1 Auth token verification.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals, assertMatch, assertNotEquals } from 'jsr:@std/assert@1';
import { Personas, type Persona } from './test-utils/personas.ts';
import { sessionFor, type TestSession } from './test-utils/session.ts';
import {
  ActorPacer, attachMember, canonical, checkinCenter, type CheckinCenter, fixtureWallets, type MenuKey, type Res,
  setCenterActive, sha256Hex, TEST_MENU,
} from './test-utils/checkin.ts';
import { gatewayTest } from './test-utils/gateway.ts';
import {
  type Actor, balanceOfMembership, checkInPoolMember, diffWrites, endVisit, ensureMembership, ensureRole, IDEM,
  leftoverGuard, NONE, poolUser, type QueueMember, serveVisit, type Writes, writes,
} from './test-utils/queue.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
/** Hosted dev only (architecture.md → Environments: dev `ywubiirafqprhipoihak`); whole URL, anchored. */
const DEV_HOSTED = /^https:\/\/ywubiirafqprhipoihak\.supabase\.co\/?$/.test(URL_) && SERVICE !== '';
const WRITES = LOCAL || DEV_HOSTED;
const FN = `${URL_}/functions/v1/console-admin`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Spec Test strategy §7 (owner T-a): the one reusable hosted center of this file. */
const REUSABLE_SLUG = 'e2e-adjust-n';
const REUSABLE_NAME = 'E2E Adjust N';
const POOL_NAMES = ['E2E Adjust Pool 1', 'E2E Adjust Pool 2', 'E2E Adjust Pool 3', 'E2E Adjust CA 1', 'E2E Adjust CA 2'];

function wtest(name: string, fn: () => Promise<void>): void {
  gatewayTest({ name, ignore: !WRITES, fn });
}
function ltest(name: string, fn: () => Promise<void>): void {
  Deno.test({ name, ignore: !LOCAL, fn });
}

const personas = new Personas();
const admin = personas.admin;
/** Stays under 120 calls / 60 s per actor (console-admin limit) for every case but the 429 one. */
const pacer = new ActorPacer(100);
/** Spec §10: the run marker carried by every reason this file sends. */
const REASON = `E2E adjust ${personas.runId}`;

const filePersonas: Persona[] = [];
const startedVisits = new Set<string>();
/** ledger.adjust 200 answers (the log scan needs them, AC-33 / D-32). */
let adjustOk = 0;
let fixtureAtStart: string[] | null = null;

// ---------------------------------------------------------------------------------------------------------------
// Context (lazy, shared): center X, the fixed pool, the platform admin

type Ctx = {
  x: CheckinCenter;
  ca1: Actor; // center admin at X
  ca2: QueueMember; // center admin at X and member at X (own membership, D-41)
  pa: Actor; // the active platform admin
  pool1: QueueMember;
  pool2: QueueMember;
  pool3: QueueMember; // visits (AC-3)
};
let ctxP: Promise<Ctx> | null = null;

/** L: throwaway center with TEST_MENU. N: the reusable `e2e-adjust-n` (created once, reactivated, menu upserted). */
async function adjustCenter(): Promise<CheckinCenter> {
  if (LOCAL) return await checkinCenter(personas, true);
  const found = await admin.from('centers').select('id, name, is_active').eq('slug', REUSABLE_SLUG).maybeSingle();
  if (found.error) throw new Error(`adjust: reusable center lookup failed: ${found.error.message}`);
  let id: string;
  let name: string;
  if (found.data) {
    id = found.data.id as string;
    name = found.data.name as string;
    if (found.data.is_active !== true) await setCenterActive(admin, id, true);
  } else {
    const ins = await admin.from('centers').insert({ slug: REUSABLE_SLUG, name: REUSABLE_NAME, is_active: true }).select('id').single();
    if (ins.error) throw new Error(`adjust: reusable center insert failed: ${ins.error.message}`);
    id = ins.data.id as string;
    name = REUSABLE_NAME;
  }
  const items = {} as Record<MenuKey, string>;
  for (const r of TEST_MENU) {
    const res = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: id, p_kind: r.kind, p_code: r.code, p_label: r.label, p_sort_order: r.sortOrder, p_is_active: r.active,
    });
    if (res.error || typeof res.data !== 'string') throw new Error(`adjust: ops_upsert_menu_item failed: ${res.error?.code ?? 'no id'}`);
    items[r.key] = res.data;
  }
  return { id, slug: REUSABLE_SLUG, name, items };
}

function ctx(): Promise<Ctx> {
  ctxP ??= (async () => {
    const x = await adjustCenter();
    const actor = async (p: Persona): Promise<Actor> => {
      filePersonas.push(p);
      return { ...p, s: await sessionFor(p.id, admin) };
    };
    const [p1, p2, p3, c1, c2] = await Promise.all(POOL_NAMES.map((n) => poolUser(admin, n)));
    await ensureRole(admin, c1.id, 'center_admin', x.id);
    await ensureRole(admin, c2.id, 'center_admin', x.id);
    const mem = async (p: Persona): Promise<QueueMember> => ({ ...(await actor(p)), membershipId: await ensureMembership(personas, p, x.id) });
    const ca1 = await actor(c1);
    const ca2 = await mem(c2);
    const pool1 = await mem(p1);
    // pool 2 and pool 3 need no session for most cases; pool 3 checks in (member-checkin needs its session)
    const pool2 = await mem(p2);
    const pool3 = await mem(p3);
    const paP = await personas.platformAdmin();
    const pa = { ...paP, s: await sessionFor(paP.id, admin) };
    await leftoverGuard(admin, ca1.id, x.id, [pool3.id]);
    return { x, ca1, ca2, pa, pool1, pool2, pool3 };
  })();
  return ctxP;
}

// ---------------------------------------------------------------------------------------------------------------
// Transport, bodies, bookkeeping

/** POSTs to console-admin. `token` null → no Authorization header; `authorization` replaces the header value; `raw`
 * sends that string as the body; `method` defaults to POST. */
async function callAdmin(
  token: string | null,
  body: unknown,
  opts: { method?: string; raw?: string; authorization?: string } = {},
): Promise<Res> {
  const headers: Record<string, string> = { apikey: ANON, 'content-type': 'application/json' };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (opts.authorization !== undefined) headers.authorization = opts.authorization;
  const method = opts.method ?? 'POST';
  const res = await fetch(FN, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : opts.raw ?? JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

/** POST through the per-actor pacer; counts ledger.adjust 200 answers. */
async function adj(actor: { id: string; s: TestSession }, body: unknown, opts: { raw?: string; method?: string } = {}): Promise<Res> {
  await pacer.take(actor.id);
  const r = await callAdmin(actor.s.accessToken, body, opts);
  if (r.status === 200 && r.body?.ok === true) adjustOk++;
  return r;
}

/** Spec API body (the server action always sends visitId, null or a UUID). */
function adjustBody(centerId: string, membershipId: string, quantity: unknown, reason: unknown = REASON, visitId: unknown = null,
  key: string = crypto.randomUUID()): Record<string, unknown> {
  return { action: 'ledger.adjust', idempotencyKey: key, centerId, membershipId, quantity, reason, visitId };
}

/** Spec API: request_hash = SHA-256 of the canonical body without idempotencyKey (and tempPin; none here). */
function adjustHash(body: Record<string, unknown>): Promise<string> {
  const { idempotencyKey: _k, tempPin: _p, ...rest } = body;
  return sha256Hex(canonical(rest));
}

function assertCode(r: Res, status: number, body: Record<string, unknown>, label: string) {
  assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
  assertEquals(r.body, body, label);
}
function assertUnauthorized(r: Res, label: string) {
  assertCode(r, 401, { ok: false, code: 'unauthorized' }, label);
}

/** Writes delta at X of one block of calls by `actorId` (ledger, notes and audit rows at X; idempotency rows of the
 * actor). Exact because this file's cases run one at a time. */
async function delta(c: Ctx, actorId: string, run: () => Promise<void>): Promise<Writes> {
  const before = await writes(admin, c.x.id, actorId);
  await run();
  return diffWrites(before, await writes(admin, c.x.id, actorId));
}
const WRITE1: Writes = { audit: 1, ledger: 1, notes: 1, idem: 1 };

async function auditFor(key: string) {
  const { data, error } = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id').eq('request_id', key);
  if (error) throw new Error(`audit read: ${error.message}`);
  return data;
}
async function notesFor(entryId: string) {
  const { data, error } = await admin.from('credit_ledger_notes')
    .select('entry_id, user_id, center_id, reason, actor_id, actor_role, request_id').eq('entry_id', entryId);
  if (error) throw new Error(`notes read: ${error.message}`);
  return data;
}
async function entry(entryId: string) {
  const { data, error } = await admin.from('credit_ledger')
    .select('membership_id, user_id, center_id, entry_type, quantity, visit_id, subscription_id, voids_entry_id, order_ref').eq('id', entryId);
  if (error) throw new Error(`ledger read: ${error.message}`);
  return data;
}
async function idemRows(actor: string, key: string) {
  const { data, error } = await admin.from('idempotency_keys').select('action, request_hash, response').eq('actor_id', actor).eq('key', key);
  if (error) throw new Error(`idempotency read: ${error.message}`);
  return data;
}

/** Spec AC-1 / M2 step 6: the exact rows of one accepted adjustment. */
async function assertAdjustmentRows(
  c: Ctx,
  r: Res,
  body: Record<string, unknown>,
  m: QueueMember,
  actor: { id: string },
  role: 'center_admin' | 'platform_admin',
  q: { quantity: number; before: number; visitId: string | null; tokenNo: number | null },
  label: string,
) {
  const entryId = r.body.entryId as string;
  assertEquals(await entry(entryId), [{
    membership_id: m.membershipId, user_id: m.id, center_id: c.x.id, entry_type: 'adjustment', quantity: q.quantity,
    visit_id: q.visitId, subscription_id: null, voids_entry_id: null, order_ref: null,
  }], `${label}: one adjustment entry`);
  const key = body.idempotencyKey as string;
  assertEquals(await notesFor(entryId), [{
    entry_id: entryId, user_id: m.id, center_id: c.x.id, reason: REASON, actor_id: actor.id, actor_role: role, request_id: key,
  }], `${label}: one notes row (reason, actor, actor_role, request_id)`);
  assertEquals(await auditFor(key), [{
    actor_id: actor.id, actor_role: role, action: 'credit.adjusted', object_type: 'ledger_entry', object_id: entryId,
    center_id: c.x.id, reason: REASON, before: { balance: q.before },
    after: {
      membership_id: m.membershipId, entry_type: 'adjustment', quantity: q.quantity, visit_id: q.visitId, token_no: q.tokenNo,
      balance_after: q.before + q.quantity,
    },
    request_id: key,
  }], `${label}: one credit.adjusted audit row`);
  const idem = await idemRows(actor.id, key);
  assertEquals(idem.length, 1, `${label}: one idempotency row`);
  assertEquals(idem[0].action, 'ledger.adjust', `${label}: idempotency action`);
  assertEquals(idem[0].request_hash, await adjustHash(body), `${label}: request_hash = SHA-256 of the canonical body without idempotencyKey`);
  assertEquals(idem[0].response, r.body, `${label}: stored response = body`);
}

function tamper(jwt: string): string {
  const [h, p, s] = jwt.split('.');
  return `${h}.${p}.${s[0] === 'A' ? 'B' : 'A'}${s.slice(1)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Self-check, token-less, setup

gatewayTest('self-check (no network): request hash = SHA-256 of the canonical body without idempotencyKey (key order and key value ignored); quantity, reason and visitId (null vs a UUID) change it', async () => {
  const base = { action: 'ledger.adjust', centerId: '00000000-0000-4000-8000-000000000001', membershipId: '00000000-0000-4000-8000-000000000002', quantity: -3, reason: 'Paper card showed 3 fewer', visitId: null };
  const h1 = await adjustHash({ idempotencyKey: crypto.randomUUID(), ...base });
  const h2 = await adjustHash({ visitId: null, reason: base.reason, quantity: -3, membershipId: base.membershipId, centerId: base.centerId, action: 'ledger.adjust', idempotencyKey: crypto.randomUUID() });
  assertEquals(h1, h2);
  assertMatch(h1, /^[0-9a-f]{64}$/);
  assertEquals(h1, await sha256Hex('{"action":"ledger.adjust","centerId":"00000000-0000-4000-8000-000000000001","membershipId":"00000000-0000-4000-8000-000000000002","quantity":-3,"reason":"Paper card showed 3 fewer","visitId":null}'));
  assertNotEquals(h1, await adjustHash({ ...base, quantity: 3 }));
  assertNotEquals(h1, await adjustHash({ ...base, reason: `${base.reason} ` }));
  assertNotEquals(h1, await adjustHash({ ...base, visitId: '00000000-0000-4000-8000-000000000003' }));
  assert(REASON.startsWith('E2E adjust '), 'run marker prefix (zz-functions-log.test.ts scans for it)');
});

gatewayTest('token-less (any target, writes nothing): POST {action:"ledger.adjust"} without Authorization → 401 {ok:false, code:"unauthorized"}; GET without Authorization → 405 method_not_allowed', async () => {
  assertUnauthorized(await callAdmin(null, { action: 'ledger.adjust' }), 'POST without bearer');
  assertCode(await callAdmin(null, null, { method: 'GET' }), 405, { ok: false, code: 'method_not_allowed' }, 'GET without bearer');
});

wtest('setup: fixture wallets snapshot at file start; center (L throwaway / N e2e-adjust-n) active; fixed pool E2E Adjust Pool 1–3 / CA 1–2 ready (CA 2 also a member: D-41 case)', async () => {
  fixtureAtStart = await fixtureWallets(admin);
  const c = await ctx();
  const center = await admin.from('centers').select('is_active').eq('id', c.x.id).single();
  assertEquals(center.data?.is_active, true, 'adjust center active');
  for (const m of [c.ca2, c.pool1, c.pool2, c.pool3]) assertMatch(m.membershipId, UUID_RE);
});

// ---------------------------------------------------------------------------------------------------------------
// AC-1, AC-2

wtest('AC-1 adjust up (CA): +3 on pool 1 → 200 {ok:true, entryId, balance, visitId:null}; exactly 1 adjustment, 1 notes row (reason, actor, center_admin, request_id), 1 credit.adjusted audit row (before/after), 1 idempotency row ledger.adjust with the spec request hash; no CORS header on hosted', async () => {
  const c = await ctx();
  const before = await balanceOfMembership(admin, c.pool1.membershipId);
  const body = adjustBody(c.x.id, c.pool1.membershipId, 3);
  let r = null as Res | null;
  const d = await delta(c, c.ca1.id, async () => {
    r = await adj(c.ca1, body);
  });
  assertEquals(r!.status, 200, r!.text.slice(0, 300));
  assertMatch(String(r!.body?.entryId), UUID_RE);
  assertEquals(r!.body, { ok: true, entryId: r!.body.entryId, balance: before + 3, visitId: null }, 'exact body');
  assertEquals(d, WRITE1, 'one ledger, notes, audit and idempotency row');
  await assertAdjustmentRows(c, r!, body, c.pool1, c.ca1, 'center_admin', { quantity: 3, before, visitId: null, tokenNo: null }, 'CA +3');
  assertEquals(await balanceOfMembership(admin, c.pool1.membershipId), before + 3, 'SUM = response balance');
  if (!LOCAL) assertEquals(r!.headers.get('access-control-allow-origin'), null, 'no CORS header (hosted)');
});

wtest('AC-1 adjust up on a PAUSED membership (O-1): pool 2 paused (setup SQL), CA +2 → 200, balance + 2; resumed in finally', async () => {
  const c = await ctx();
  const pa = await personas.platformAdmin();
  const setStatus = async (status: 'paused' | 'active') => {
    const res = await admin.rpc('admin_set_membership_status', {
      p_actor: pa.id, p_request_id: crypto.randomUUID(), p_request_hash: await sha256Hex(crypto.randomUUID()),
      p_membership_id: c.pool2.membershipId, p_status: status, p_reason: 'E2E adjust setup',
    });
    if (res.error || (res.data?.ok !== true && res.data?.code !== 'no_change')) throw new Error(`setup status ${status}: ${res.error?.code ?? res.data?.code}`);
  };
  await setStatus('paused');
  try {
    const before = await balanceOfMembership(admin, c.pool2.membershipId);
    const body = adjustBody(c.x.id, c.pool2.membershipId, 2);
    let r = null as Res | null;
    const d = await delta(c, c.ca1.id, async () => {
      r = await adj(c.ca1, body);
    });
    assertEquals(r!.status, 200, r!.text.slice(0, 300));
    assertEquals(r!.body, { ok: true, entryId: r!.body.entryId, balance: before + 2, visitId: null }, 'exact body');
    assertEquals(d, WRITE1, 'one ledger, notes, audit and idempotency row');
    await assertAdjustmentRows(c, r!, body, c.pool2, c.ca1, 'center_admin', { quantity: 2, before, visitId: null, tokenNo: null }, 'paused +2');
  } finally {
    await setStatus('active');
  }
});

wtest('AC-1 adjust up (PA): +1 on pool 1 → 200; notes and audit actor_role platform_admin', async () => {
  const c = await ctx();
  const before = await balanceOfMembership(admin, c.pool1.membershipId);
  const body = adjustBody(c.x.id, c.pool1.membershipId, 1);
  const r = await adj(c.pa, body);
  assertEquals(r.status, 200, r.text.slice(0, 300));
  assertEquals(r.body, { ok: true, entryId: r.body.entryId, balance: before + 1, visitId: null }, 'exact body');
  await assertAdjustmentRows(c, r, body, c.pool1, c.pa, 'platform_admin', { quantity: 1, before, visitId: null, tokenNo: null }, 'PA +1');
});

wtest('AC-2 adjust down: pool 2 balance b → −(b+1) → 409 {ok:false, code:"would_go_negative", balance:b}, stored (replay identical, nothing written); −b → 200 balance 0', async () => {
  const c = await ctx();
  const b = await balanceOfMembership(admin, c.pool2.membershipId);
  assert(b + 1 <= 100, `precondition: pool 2 balance ${b} must be at most 99 (the AC-1 paused case adds 2; this case returns it to 0)`);
  const neg = adjustBody(c.x.id, c.pool2.membershipId, -(b + 1));
  let r = null as Res | null;
  assertEquals(await delta(c, c.ca1.id, async () => {
    r = await adj(c.ca1, neg);
  }), IDEM, 'would_go_negative: stored (idempotency row only)');
  assertCode(r!, 409, { ok: false, code: 'would_go_negative', balance: b }, 'would_go_negative');
  assertEquals(await delta(c, c.ca1.id, async () => {
    assertCode(await adj(c.ca1, neg), 409, r!.body, 'replay');
  }), NONE, 'replay: nothing written');
  assert(b >= 1, `non-vacuous: pool 2 balance ${b} must be ≥ 1 here (the AC-1 paused case adds 2 first)`);
  const down = adjustBody(c.x.id, c.pool2.membershipId, -b);
  const ok = await adj(c.ca1, down);
  assertEquals(ok.status, 200, ok.text.slice(0, 300));
  assertEquals(ok.body, { ok: true, entryId: ok.body.entryId, balance: 0, visitId: null }, 'down to 0');
  await assertAdjustmentRows(c, ok, down, c.pool2, c.ca1, 'center_admin', { quantity: -b, before: b, visitId: null, tokenNo: null }, `−${b}`);
});

// ---------------------------------------------------------------------------------------------------------------
// AC-3

wtest('AC-3 adjustment for a completed visit (N): pool 3 checks in and is served to the end; CA 2 +1 with visitId → 200 {ok, entryId, balance, visitId:V}; entry visit_id V; audit after.visit_id V and after.token_no = V\'s token; a second adjustment naming V → 409 already_refunded {entryId: the first}, stored', async () => {
  const c = await ctx();
  const v = await checkInPoolMember(personas, c.pool3, c.x);
  startedVisits.add(v.visitId);
  try {
    await serveVisit(admin, c.ca1.id, v);
    const vs = await admin.from('visits').select('status, end_reason').eq('id', v.visitId).single();
    assertEquals([vs.data?.status, vs.data?.end_reason], ['completed', 'served'], 'precondition: visit completed / served');
    const before = await balanceOfMembership(admin, c.pool3.membershipId);
    const body = adjustBody(c.x.id, c.pool3.membershipId, 1, REASON, v.visitId);
    let r = null as Res | null;
    const d = await delta(c, c.ca2.id, async () => {
      r = await adj(c.ca2, body);
    });
    assertEquals(r!.status, 200, r!.text.slice(0, 300));
    assertEquals(r!.body, { ok: true, entryId: r!.body.entryId, balance: before + 1, visitId: v.visitId }, 'exact body');
    assertEquals(d, WRITE1, 'one ledger, notes, audit and idempotency row');
    await assertAdjustmentRows(c, r!, body, c.pool3, c.ca2, 'center_admin', { quantity: 1, before, visitId: v.visitId, tokenNo: v.tokenNo }, 'linked +1');
    const again = adjustBody(c.x.id, c.pool3.membershipId, 1, REASON, v.visitId);
    let r2 = null as Res | null;
    assertEquals(await delta(c, c.ca2.id, async () => {
      r2 = await adj(c.ca2, again);
    }), IDEM, 'already_refunded: stored, nothing else written');
    assertCode(r2!, 409, { ok: false, code: 'already_refunded', entryId: r!.body.entryId }, 'second adjustment naming V');
  } finally {
    await endVisit(admin, c.ca1.id, v.visitId);
  }
});

wtest('AC-3 refusal codes over HTTP (STATUS map): unknown visitId → 400 invalid_visit (not stored); pool 3\'s ACTIVE visit → 409 {ok:false, code:"not_refundable", visitStatus:"active"} (stored); quantity 2 with a visitId → 400 invalid_quantity', async () => {
  const c = await ctx();
  assertEquals(await delta(c, c.ca1.id, async () => {
    assertCode(await adj(c.ca1, adjustBody(c.x.id, c.pool3.membershipId, 1, REASON, crypto.randomUUID())), 400,
      { ok: false, code: 'invalid_visit' }, 'unknown visitId');
  }), NONE, 'invalid_visit: before the claim, nothing written');
  const v = await checkInPoolMember(personas, c.pool3, c.x);
  startedVisits.add(v.visitId);
  try {
    let r = null as Res | null;
    assertEquals(await delta(c, c.ca1.id, async () => {
      r = await adj(c.ca1, adjustBody(c.x.id, c.pool3.membershipId, 1, REASON, v.visitId));
    }), IDEM, 'not_refundable: stored (idempotency row only)');
    assertCode(r!, 409, { ok: false, code: 'not_refundable', visitStatus: 'active' }, 'active visit');
    assertEquals(await delta(c, c.ca1.id, async () => {
      assertCode(await adj(c.ca1, adjustBody(c.x.id, c.pool3.membershipId, 2, REASON, v.visitId)), 400,
        { ok: false, code: 'invalid_quantity' }, 'quantity 2 with a visitId');
    }), NONE, 'invalid_quantity: nothing written');
  } finally {
    await endVisit(admin, c.ca1.id, v.visitId);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// AC-4 caller

wtest('AC-4 no / malformed bearer → 401 unauthorized, nothing written — no Authorization, garbage, tampered signature, anon key, non-Bearer scheme, oversized token', async () => {
  const c = await ctx();
  const seg = (n: number) => 'A'.repeat(n);
  const oversized = `${seg(1365)}.${seg(1365)}.${seg(1365)}`;
  const body = () => adjustBody(c.x.id, c.pool1.membershipId, 1);
  const d = await delta(c, c.ca1.id, async () => {
    assertUnauthorized(await callAdmin(null, body()), 'no Authorization header');
    for (const [label, authorization] of [
      ['garbage', 'Bearer not-a-jwt'],
      ['tampered signature', `Bearer ${tamper(c.ca1.s.accessToken)}`],
      ['anon key', `Bearer ${ANON}`],
      ['Authorization without "Bearer "', `Token ${c.ca1.s.accessToken}`],
      ['oversized token (4097 chars)', `Bearer ${oversized}`],
    ] as const) {
      assertUnauthorized(await callAdmin(null, body(), { authorization }), label);
    }
  });
  assertEquals(d, NONE, 'nothing written');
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

ltest('AC-4 expired bearer → 401 unauthorized, nothing written (local only: re-signed copy of a live CA token with exp in the past; control: the same copy with a future exp passes auth → 400 invalid_request for a body without idempotencyKey)', async () => {
  const c = await ctx();
  const secret = await localJwtSecret();
  assert(secret, 'local JWT secret not found (env JWT_SECRET or JWT_SECRET= in /tmp/st.env); cannot build an expired token');
  const [h, p] = c.ca1.s.accessToken.split('.');
  const orig = b64urlJson(h);
  const header = orig.alg === 'HS256' ? orig : { alg: 'HS256', typ: 'JWT' };
  const payload = b64urlJson(p);
  const now = Math.floor(Date.now() / 1000);
  const d = await delta(c, c.ca1.id, async () => {
    const control = await forge(header, { ...payload, iat: now - 60, exp: now + 600 }, secret);
    assertCode(await callAdmin(control, { action: 'ledger.adjust' }), 400, { ok: false, code: 'invalid_request' },
      'control: re-signed token with a future exp is accepted by getUser');
    const expired = await forge(header, { ...payload, iat: now - 7200, exp: now - 3600 }, secret);
    assertUnauthorized(await callAdmin(expired, adjustBody(c.x.id, c.pool1.membershipId, 1)), 'expired token');
  });
  assertEquals(d, NONE, 'nothing written');
});

wtest('AC-4 signed-out bearer: a second session of CA 1 passes auth (400 invalid_request for a body without idempotencyKey), is signed out (scope local), then → 401 unauthorized, nothing written', async () => {
  const c = await ctx();
  const s = await sessionFor(c.ca1.id, admin);
  assertCode(await callAdmin(s.accessToken, { action: 'ledger.adjust' }), 400, { ok: false, code: 'invalid_request' }, 'precondition: the live token passes auth');
  const out = await admin.auth.admin.signOut(s.accessToken, 'local');
  assertEquals(out.error, null, `admin signOut(T, local): ${out.error?.message}`);
  const d = await delta(c, c.ca1.id, async () => {
    assertUnauthorized(await callAdmin(s.accessToken, adjustBody(c.x.id, c.pool1.membershipId, 1)), 'signed-out token');
  });
  assertEquals(d, NONE, 'nothing written');
});

wtest('AC-4 PIN change pending (center admin at X, session issued before the flag) → 403 pin_change_required, nothing written (not stored)', async () => {
  const c = await ctx();
  const u = await personas.user({ role: 'center_admin', centerId: c.x.id });
  const s = await sessionFor(u.id, admin);
  const flag = await admin.from('auth_pins').update({ must_change_pin: true }).eq('user_id', u.id);
  assertEquals(flag.error, null);
  const d = await delta(c, u.id, async () => {
    assertCode(await callAdmin(s.accessToken, adjustBody(c.x.id, c.pool1.membershipId, 1)), 403, { ok: false, code: 'pin_change_required' }, 'pending PIN');
  });
  assertEquals(d, NONE, 'nothing written, no idempotency row');
});

wtest('AC-4 forbidden: staff at X and a member (pool 1) → 403 forbidden; locally also a center admin of another center (CB) and a center admin whose only center is inactive (CC); nothing written, no idempotency row', async () => {
  const c = await ctx();
  const callers: [string, { id: string; s: TestSession }][] = [];
  const st = await personas.user({ role: 'staff', centerId: c.x.id });
  callers.push(['staff at X', { id: st.id, s: await sessionFor(st.id, admin) }]);
  callers.push(['member (pool 1)', c.pool1]);
  if (LOCAL) {
    const y = await personas.center(true);
    const cb = await personas.user({ role: 'center_admin', centerId: y.id });
    callers.push(['CB (center admin of Y)', { id: cb.id, s: await sessionFor(cb.id, admin) }]);
    const z = await personas.center(true);
    const cc = await personas.user({ role: 'center_admin', centerId: z.id });
    const ccS = await sessionFor(cc.id, admin);
    await setCenterActive(admin, z.id, false);
    callers.push(['CC (center admin of inactive Z only)', { id: cc.id, s: ccS }]);
  }
  for (const [label, who] of callers) {
    const d = await delta(c, who.id, async () => {
      assertCode(await callAdmin(who.s.accessToken, adjustBody(c.x.id, c.pool1.membershipId, 1)), 403, { ok: false, code: 'forbidden' }, label);
    });
    assertEquals(d, NONE, `${label}: nothing written`);
  }
});

wtest('AC-4 own membership (D-41): CA 2 (center admin and member at X) adjusting its own membership → 403 forbidden, also with quantity 0 (own-membership check before the quantity range); nothing written; guard: CA 1 on CA 2\'s membership → 200', async () => {
  const c = await ctx();
  const d = await delta(c, c.ca2.id, async () => {
    assertCode(await adj(c.ca2, adjustBody(c.x.id, c.ca2.membershipId, 1)), 403, { ok: false, code: 'forbidden' }, 'own membership');
    assertCode(await adj(c.ca2, adjustBody(c.x.id, c.ca2.membershipId, 0)), 403, { ok: false, code: 'forbidden' }, 'own membership, quantity 0');
  });
  assertEquals(d, NONE, 'nothing written');
  const g = await adj(c.ca1, adjustBody(c.x.id, c.ca2.membershipId, 1));
  assertEquals(g.status, 200, `guard: another center admin adjusts CA 2's membership (${g.text.slice(0, 200)})`);
});

wtest('AC-4 not_found: unknown membershipId; pool 1\'s membership with another centerId (D-30 stale page); locally also a membership at another center Y sent with centerId X → 404 not_found, nothing written', async () => {
  const c = await ctx();
  const cases: [string, Record<string, unknown>][] = [
    ['unknown membership', adjustBody(c.x.id, crypto.randomUUID(), 1)],
    ['membership of X with an unknown centerId', adjustBody(crypto.randomUUID(), c.pool1.membershipId, 1)],
  ];
  if (LOCAL) {
    const y = await personas.center(true);
    const py = await personas.poolMember();
    const myId = await attachMember(personas, py, y.id, 0);
    cases.push(['membership at Y with centerId X', adjustBody(c.x.id, myId, 1)]);
  }
  for (const [label, body] of cases) {
    const d = await delta(c, c.ca2.id, async () => {
      assertCode(await adj(c.ca2, body), 404, { ok: false, code: 'not_found' }, label);
    });
    assertEquals(d, NONE, `${label}: nothing written`);
  }
});

wtest('AC-4 inactive center: X deactivated → PA on pool 1 → 409 center_inactive before the claim (no idempotency row); CA 1, whose only center is X → 403 forbidden; nothing written; X reactivated in finally', async () => {
  const c = await ctx();
  await setCenterActive(admin, c.x.id, false);
  try {
    let r = null as Res | null;
    assertEquals(await delta(c, c.pa.id, async () => {
      r = await adj(c.pa, adjustBody(c.x.id, c.pool1.membershipId, 1));
    }), NONE, 'PA: nothing written, no idempotency row');
    assertCode(r!, 409, { ok: false, code: 'center_inactive' }, 'PA at the inactive center');
    assertEquals(await delta(c, c.ca1.id, async () => {
      assertCode(await adj(c.ca1, adjustBody(c.x.id, c.pool1.membershipId, 1)), 403, { ok: false, code: 'forbidden' }, 'CA whose only center is inactive');
    }), NONE, 'CA: nothing written');
  } finally {
    await setCenterActive(admin, c.x.id, true);
  }
});

wtest('AC-4 quantity: null, missing, 0, 2.5, "3", 101, −101, 2147483648 → 400 invalid_quantity, never 500; nothing written, no idempotency row', async () => {
  const c = await ctx();
  const cases: [string, Record<string, unknown>][] = [];
  for (const [label, q] of [['null', null], ['0', 0], ['2.5', 2.5], ['"3"', '3'], ['101', 101], ['−101', -101], ['2147483648', 2147483648]] as [string, unknown][]) {
    cases.push([label, adjustBody(c.x.id, c.pool1.membershipId, q)]);
  }
  const missing = adjustBody(c.x.id, c.pool1.membershipId, 1);
  delete missing.quantity;
  cases.push(['missing', missing]);
  for (const [label, body] of cases) {
    const d = await delta(c, c.ca1.id, async () => {
      assertCode(await adj(c.ca1, body), 400, { ok: false, code: 'invalid_quantity' }, `quantity ${label}`);
    });
    assertEquals(d, NONE, `quantity ${label}: nothing written`);
  }
});

wtest('AC-4 reason: null, missing, "ab", 201 chars, "   ab   " → 400 reason_required; nothing written, no idempotency row', async () => {
  const c = await ctx();
  const cases: [string, Record<string, unknown>][] = [
    ['null', adjustBody(c.x.id, c.pool1.membershipId, 1, null)],
    ['"ab"', adjustBody(c.x.id, c.pool1.membershipId, 1, 'ab')],
    ['201 chars', adjustBody(c.x.id, c.pool1.membershipId, 1, 'x'.repeat(201))],
    ['"   ab   "', adjustBody(c.x.id, c.pool1.membershipId, 1, '   ab   ')],
  ];
  const missing = adjustBody(c.x.id, c.pool1.membershipId, 1);
  delete missing.reason;
  cases.push(['missing', missing]);
  for (const [label, body] of cases) {
    const d = await delta(c, c.ca1.id, async () => {
      assertCode(await adj(c.ca1, body), 400, { ok: false, code: 'reason_required' }, `reason ${label}`);
    });
    assertEquals(d, NONE, `reason ${label}: nothing written`);
  }
});

wtest('AC-4 shape → 400 invalid_request, nothing written: centerId / membershipId not a UUID or missing, visitId "abc" / "" / 123, reason 123 (not a string), idempotencyKey missing or not a UUID', async () => {
  const c = await ctx();
  const ok = () => adjustBody(c.x.id, c.pool1.membershipId, 1);
  const noCenter = ok();
  delete noCenter.centerId;
  const noKey = ok();
  delete noKey.idempotencyKey;
  const cases: [string, Record<string, unknown>][] = [
    ['centerId not a UUID', { ...ok(), centerId: 'center-x' }],
    ['centerId missing', noCenter],
    ['membershipId not a UUID', { ...ok(), membershipId: 'm-1' }],
    ['visitId "abc"', { ...ok(), visitId: 'abc' }],
    ['visitId ""', { ...ok(), visitId: '' }],
    ['visitId 123', { ...ok(), visitId: 123 }],
    ['reason 123', { ...ok(), reason: 123 }],
    ['idempotencyKey missing', noKey],
    ['idempotencyKey not a UUID', { ...ok(), idempotencyKey: 'abc' }],
  ];
  const d = await delta(c, c.ca1.id, async () => {
    for (const [label, body] of cases) assertCode(await adj(c.ca1, body), 400, { ok: false, code: 'invalid_request' }, label);
  });
  assertEquals(d, NONE, 'nothing written');
});

wtest('transport: GET and PUT with a bearer → 405; non-JSON, JSON array, JSON null → 400 invalid_request; an oversized malformed body (4097 bytes: a ledger.adjust whose membershipId is a 4 KB non-UUID string) → 400 invalid_request, never 500 (console-admin has no body-size limit; this case does not test one); nothing written', async () => {
  const c = await ctx();
  const d = await delta(c, c.ca1.id, async () => {
    for (const method of ['GET', 'PUT']) {
      assertCode(await adj(c.ca1, adjustBody(c.x.id, c.pool1.membershipId, 1), { method }), 405, { ok: false, code: 'method_not_allowed' }, method);
    }
    for (const [label, raw] of [['not JSON', '{"action":'], ['JSON array', '[]'], ['JSON null', 'null']] as const) {
      assertCode(await adj(c.ca1, null, { raw }), 400, { ok: false, code: 'invalid_request' }, label);
    }
    const shell = JSON.stringify(adjustBody(c.x.id, '', 1));
    const filler = 'z'.repeat(4097 - new TextEncoder().encode(shell).length);
    const big = JSON.stringify(adjustBody(c.x.id, filler, 1));
    assertEquals(new TextEncoder().encode(big).length, 4097, 'self-check: 4097 bytes');
    assertCode(await adj(c.ca1, null, { raw: big }), 400, { ok: false, code: 'invalid_request' }, 'oversized malformed body (4097 bytes, non-UUID membershipId)');
  });
  assertEquals(d, NONE, 'nothing written');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-5

wtest('AC-5 same key + body ×5 concurrent (CA 2 on pool 1, +1) → 5 identical 200 bodies, exactly 1 entry, 1 notes row, 1 audit row; same key + other body (quantity 2) → 409 idempotency_conflict, nothing written', async () => {
  const c = await ctx();
  const before = await balanceOfMembership(admin, c.pool1.membershipId);
  const body = adjustBody(c.x.id, c.pool1.membershipId, 1);
  let rs = [] as Res[];
  const d = await delta(c, c.ca2.id, async () => {
    rs = await Promise.all(Array.from({ length: 5 }, () => adj(c.ca2, body)));
  });
  assertEquals(rs.map((r) => r.status), [200, 200, 200, 200, 200], rs.map((r) => r.text.slice(0, 80)).join(' | '));
  for (const r of rs.slice(1)) assertEquals(r.body, rs[0].body, 'identical bodies');
  assertEquals(rs[0].body, { ok: true, entryId: rs[0].body.entryId, balance: before + 1, visitId: null }, 'exact body');
  assertEquals(d, WRITE1, 'one ledger, notes, audit and idempotency row in total');
  await assertAdjustmentRows(c, rs[0], body, c.pool1, c.ca2, 'center_admin', { quantity: 1, before, visitId: null, tokenNo: null }, '5× concurrent');
  assertEquals(await delta(c, c.ca2.id, async () => {
    assertCode(await adj(c.ca2, { ...body, quantity: 2 }), 409, { ok: false, code: 'idempotency_conflict' }, 'same key, other body');
  }), NONE, 'conflict: nothing written');
  assertEquals(await balanceOfMembership(admin, c.pool1.membershipId), before + 1, 'balance + 1 once');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-4 rate limit (L only), log scan (L only)

ltest('AC-4 rate limit (local only, dedicated pool center admin at X): calls 1–120 of ledger.adjust with quantity "3" → 400 invalid_quantity (none limited); the 121st (a valid body) within the minute → 429 rate_limited, nothing written', async () => {
  const c = await ctx();
  const u = await personas.poolMember({ role: 'center_admin', centerId: c.x.id });
  const s = await sessionFor(u.id, admin);
  const started = Date.now();
  const codes: string[] = [];
  for (let batch = 0; batch < 12; batch++) {
    const rs = await Promise.all(Array.from({ length: 10 }, () => callAdmin(s.accessToken, adjustBody(c.x.id, c.pool1.membershipId, '3'))));
    codes.push(...rs.map((r) => `${r.status} ${r.body?.code ?? '-'}`));
  }
  assertEquals(codes, Array(120).fill('400 invalid_quantity'), 'calls 1–120: 400 invalid_quantity from the ledger.adjust plan, none limited');
  const r121 = await callAdmin(s.accessToken, adjustBody(c.x.id, c.pool1.membershipId, 1));
  const elapsed = Date.now() - started;
  assert(elapsed < 55_000, `121 calls took ${elapsed} ms; the 60 s window may have rolled, so the case is inconclusive`);
  assertCode(r121, 429, { ok: false, code: 'rate_limited' }, '121st call');
  const idem = await admin.from('idempotency_keys').select('key', { count: 'exact', head: true }).eq('actor_id', u.id);
  assertEquals(idem.count, 0, 'nothing written');
});

ltest('D-32 / AC-33 /tmp/functions.log holds none of this file\'s pool phones (every format), pool display names or the reason marker (local only; needs this file\'s 200 ledger.adjust answers)', async () => {
  assert(adjustOk >= 5, `expected this file's ledger.adjust 200 answers before the scan (got ${adjustOk})`);
  const strip = (text: string) => text.split('\n').map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, '')).join('\n');
  const log = strip(await Deno.readTextFile('/tmp/functions.log'));
  assert(log.trim().length > 0, '/tmp/functions.log is empty');
  for (const p of filePersonas) {
    const national = p.phone.replace(/^\+91/, '');
    assert(!new RegExp(`(?<!\\d)(?:\\+?91|0091|0)?${national}(?!\\d)`).test(log), 'functions log holds a pool phone of this file');
    assert(!log.includes(p.displayName), 'functions log holds a pool display name of this file');
  }
  assert(!log.includes(REASON), 'functions log holds this run\'s reason marker');
});

// ---------------------------------------------------------------------------------------------------------------
// End state, cleanup

wtest('no visit started by this file is left active', async () => {
  for (const id of startedVisits) {
    const v = await admin.from('visits').select('status').eq('id', id).single();
    assertEquals(v.data?.status !== 'active', true, `visit ${id} left active`);
  }
});

wtest('fixture wallets unchanged (seed-fixtures memberships of +91 90000 00001/00002: balance and visits as at file start)', async () => {
  assert(fixtureAtStart !== null, 'setup snapshot taken');
  assertEquals(await fixtureWallets(admin), fixtureAtStart);
});

wtest('cleanup: deactivate this run\'s e2e-tmp centers and (hosted) the reusable e2e-adjust-n; delete this run\'s 5xxxx users (pool users are never deleted, D-38)', async () => {
  if (!LOCAL) {
    const r = await admin.from('centers').update({ is_active: false }).eq('slug', REUSABLE_SLUG);
    assertEquals(r.error, null);
  }
  assertEquals(await personas.cleanup(), []);
});
