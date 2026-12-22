// 04 step A9: Edge Function member-checkin (spec API → Edge Function `member-checkin`, Error codes; AC-1, 3, 4, 5, 6,
// 9, 12, 16, 17, 33 function side; Test strategy §3 N = 3 races over HTTP; architect A7 pre-build ruling #2/#3).
// Spec sequence under test: method → Bearer shape → getUser (4xx → 401, 0/5xx → 500) → hit_rate_limit
// ('member-checkin:<actor>', 60) > 30 → 429 → JSON object ≤ 4 KB → key UUID → isValidCenterSlug (else
// center_not_found) → ids UUID or null and surprise boolean (else invalid_request; architect: a non-boolean surprise is
// invalid_request here, before validateOrderSelection) → validateOrderSelection → normalizeScanToSubmitMs →
// request_hash (canonical body without idempotencyKey and scanToSubmitMs) → rpc member_check_in → map (ok 200,
// known code → its status, else 500). No CORS headers.
// Runs on the local stack (ci.yml functions) and, once the builder adds it to regression.yml, hosted dev nightly.
// Targets (H-5, spec Test strategy §7 "no check-in on staging/prod"): every case that creates data or checks in runs
// only on the local stack or hosted dev (`WRITES`: local URL, or exactly the dev project URL, with a service key);
// on any other target (staging regression run) only the token-less parity case runs (writes nothing).
// Local-only cases (`ignore: !LOCAL`): expired token (forged with the local JWT secret), platform admin own
// membership (needs the single platform_admin slot), functions-log scan (/tmp/functions.log).
// Data (H-1..H-3, D-38, docs/test-data.md): every user here is a member-pool user (+91 90000 6xxxx–9xxxx, "E2E Tmp
// Member <runId> <n>", never deleted) with its OWN grant written through the 03 SQL functions; memberships only at
// this run's throwaway centers e2e-tmp-<runId>-<n>, each with a test-owned placeholder menu (ops_upsert_menu_item),
// deactivated by the cleanup test. One pool member per check-in scenario; a race scenario's 3 iterations run at 3
// fresh centers, each preceded by the O-5 guard (assertNoActiveVisit). Fixture wallets are never checked in: the
// last cases check them unchanged (10/5/3) and run the AC-2 reconciliation over this file's centers.
// Token budget: 0 pin-login calls; 12 session mints hosted (+1 local), each 1 Auth token verification.
// Expected RED before A9's code: the function is not served, so every HTTP case gets 404 (or the local runtime's
// "function not found" error) and no status/body assertion can match; the log scan and the reconciliation require
// this file's accepted check-ins, so they are red too. Guards green before the code: self-check, fixture wallet
// snapshot and "unchanged", cleanup.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { BCRYPT_COST } from '../../functions/_shared/pin.ts';
import { Personas, type Persona } from './test-utils/personas.ts';
import { sessionFor, type TestSession, userClient } from './test-utils/session.ts';
import {
  ACCEPTED, ActorPacer, assertNoActiveVisit, attachMember, balanceOf, callCheckin, checkinBody, checkinCenter,
  type CheckinCenter, type CheckInMember, checkinRequestHash, diffCounts, fixtureWallets, freshCheckInMember,
  IDEM_ONLY, localDay, menuRow, pauseMembership, reconcile, type Res, rowCounts, setCenterActive, SETUP_REASON, sha256Hex, ZERO,
} from './test-utils/checkin.ts';
import { gatewayTest, restartOnGateway, throwIfGateway } from './test-utils/gateway.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
/** Hosted dev only (architecture.md → Environments: dev `ywubiirafqprhipoihak`); whole URL, anchored. */
const DEV_HOSTED = /^https:\/\/ywubiirafqprhipoihak\.supabase\.co\/?$/.test(URL_) && SERVICE !== '';
/** Data-creating / check-in cases run only here (H-5: never a check-in on staging or prod). */
const WRITES = LOCAL || DEV_HOSTED;
const OK_KEYS = ['acceptedAt', 'balance', 'centerId', 'centerName', 'ok', 'serviceDay', 'shake', 'tea', 'tokenNo', 'visitId'];
/** Minimum accepted check-ins of this file (hosted; +1 locally): AC-1 1, AC-3 3, AC-4 3, AC-33 3, AC-9 2, O-9 2. */
const MIN_ACCEPTED = 14;

/** A case that creates data or checks in: ignored unless WRITES. */
function wtest(name: string, fn: () => Promise<void>): void {
  gatewayTest({ name, ignore: !WRITES, fn });
}
/** As wtest, without the hosted platform-5xx restart (maint nightly-green decision 5): for the burst case that runs
 * its own restartOnGateway budget, so it never gets more than MAX_GATEWAY_RESTARTS restarts. */
function wtestOwnRestart(name: string, fn: () => Promise<void>): void {
  Deno.test({ name, ignore: !WRITES, fn });
}

const personas = new Personas();
const admin = personas.admin;
const pacer = new ActorPacer();

/** Every persona of this file (log scan), every center (reconciliation), every accepted visit id. */
const filePersonas: Persona[] = [];
const fileCenters: CheckinCenter[] = [];
const accepted = new Set<string>();
let fixtureAtStart: string[] | null = null;

type Member = CheckInMember & { s: TestSession };

async function center(active = true): Promise<CheckinCenter> {
  const c = await checkinCenter(personas, active);
  fileCenters.push(c);
  return c;
}

async function member(grants: { center: CheckinCenter; credits: number }[]): Promise<Member> {
  const m = await freshCheckInMember(personas, grants);
  filePersonas.push(m);
  return { ...m, s: await sessionFor(m.id, admin) };
}

/** POST through the per-actor pacer (stays under 30 calls / 60 s); records accepted visits. */
async function post(m: { id: string; s: TestSession }, body: unknown, opts: { raw?: string } = {}): Promise<Res> {
  await pacer.take(m.id);
  const r = await callCheckin(m.s.accessToken, body, opts);
  if (r.status === 200 && r.body?.ok === true && typeof r.body.visitId === 'string') accepted.add(r.body.visitId);
  return r;
}

function assertCode(r: Res, status: number, body: Record<string, unknown>, label: string) {
  assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
  assertEquals(r.body, body, label);
}

/** A-35 parity: every 401 is exactly {ok:false, code:'unauthorized'}. */
function assertUnauthorized(r: Res, label: string) {
  assertCode(r, 401, { ok: false, code: 'unauthorized' }, label);
}

async function visitRow(id: string) {
  const { data, error } = await admin.from('visits')
    .select('id, membership_id, user_id, center_id, service_day, token_no, status, accepted_at, scan_to_submit_ms, request_id')
    .eq('id', id).single();
  if (error) throw new Error(`visit read: ${error.message}`);
  return data;
}

async function ordersOf(visitId: string) {
  const { data, error } = await admin.from('orders')
    .select('id, kind, state, item_id, item_code, item_label, temperature_id, temperature_label, surprise, queued_at')
    .eq('visit_id', visitId).order('kind');
  if (error) throw new Error(`orders read: ${error.message}`);
  return data;
}

async function visitsAt(centerId: string) {
  const { data, error } = await admin.from('visits').select('id, user_id, token_no, service_day').eq('center_id', centerId);
  if (error) throw new Error(`visits read: ${error.message}`);
  return data;
}

async function idemRow(actor: string, key: string) {
  const { data, error } = await admin.from('idempotency_keys').select('action, request_hash, response').eq('actor_id', actor).eq('key', key);
  if (error) throw new Error(`idempotency read: ${error.message}`);
  return data;
}

async function myBalance(m: Member, centerId: string): Promise<number | null> {
  const { data, error } = await userClient(m.s).from('my_memberships').select('balance').eq('center_id', centerId);
  if (error) throw new Error(`my_memberships read: ${error.message}`);
  return data.length === 1 ? data[0].balance as number : null;
}

/** Serialised text must hold no phone (national digits) or display name of `p`. */
function assertNoPersonalData(text: string, p: Persona, label: string) {
  assert(!text.includes(p.phone.slice(3)), `${label}: holds the phone`);
  assert(!text.includes(p.displayName), `${label}: holds the display name`);
}

function tamper(jwt: string): string {
  const [h, p, s] = jwt.split('.');
  return `${h}.${p}.${s[0] === 'A' ? 'B' : 'A'}${s.slice(1)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Shared members (lazy): m1 = AC-1/3/4/5 member; mv = validation/transport member (never accepted)

type M1 = { a: CheckinCenter; m: Member };
let m1P: Promise<M1> | null = null;
function m1Ctx(): Promise<M1> {
  m1P ??= (async () => {
    const a = await center(true);
    return { a, m: await member([{ center: a, credits: 2 }]) };
  })();
  return m1P;
}

type MV = { c: CheckinCenter; m: Member };
let mvP: Promise<MV> | null = null;
function mvCtx(): Promise<MV> {
  mvP ??= (async () => {
    const c = await center(true);
    return { c, m: await member([{ center: c, credits: 2 }]) };
  })();
  return mvP;
}

// ---------------------------------------------------------------------------------------------------------------
// Self-checks and start snapshot

gatewayTest('self-check (no network): request hash ignores idempotencyKey and scanToSubmitMs, key order; local day', async () => {
  const base = { centerSlug: 'e2e-x', teaFlavorId: null, surprise: true, temperatureId: 'a', shakeId: 'b' };
  const h1 = await checkinRequestHash({ idempotencyKey: crypto.randomUUID(), scanToSubmitMs: 10, ...base });
  const h2 = await checkinRequestHash({ shakeId: 'b', temperatureId: 'a', surprise: true, teaFlavorId: null, centerSlug: 'e2e-x', scanToSubmitMs: 99 });
  assertEquals(h1, h2);
  assertMatch(h1, /^[0-9a-f]{64}$/);
  assert(h1 !== await checkinRequestHash({ ...base, shakeId: 'c' }), 'a different selection changes the hash');
  assertEquals(localDay('2026-12-06T18:29:59Z'), '2026-12-06');
  assertEquals(localDay('2026-12-06T18:30:00Z'), '2026-12-07');
});

gatewayTest('AC-12 token-less parity (any target, writes nothing; AC-14 smoke row): POST without Authorization → 401 {ok:false, code:"unauthorized"}; GET without Authorization → 405 {ok:false, code:"method_not_allowed"}; no CORS header on hosted', async () => {
  const body = { idempotencyKey: crypto.randomUUID(), centerSlug: 'e2e-center', teaFlavorId: null, surprise: true, temperatureId: null, shakeId: null };
  const post = await callCheckin(null, body);
  assertUnauthorized(post, 'POST without bearer');
  if (!LOCAL) assertEquals(post.headers.get('access-control-allow-origin'), null, 'no CORS header (hosted)');
  assertCode(await callCheckin(null, null, { method: 'GET' }), 405, { ok: false, code: 'method_not_allowed' }, 'GET without bearer');
});

wtest('setup: fixture wallets snapshot at file start (…0001 10 @ e2e-center, 5 @ e2e-center-b; …0002 3 @ e2e-center; no visits)', async () => {
  fixtureAtStart = await fixtureWallets(admin);
  assertEquals(fixtureAtStart, ['e2e-center:10:0', 'e2e-center-b:5:0', 'e2e-center:3:0'],
    'fixture wallets must be seeded (seed-fixtures) and untouched before this file');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-1, AC-16, AC-3 replay, AC-4

wtest('AC-1 200 body shape, balance = my_memberships.balance — fresh center, pool member with own grant 2: {ok,visitId,centerId,centerName,tokenNo 1,serviceDay (center-local date of acceptedAt),acceptedAt,balance 1,tea{queued},shake{locked}}; 1 visit, 2 orders, 1 −1 debit, 1 visit.checked_in audit (self, no PII), idempotency row with the spec hash; scanToSubmitMs 4200 stored (AC-16)', async () => {
  const { a, m } = await m1Ctx();
  await assertNoActiveVisit(admin, m.id, a.id);
  const mid = m.memberships[a.id];
  assertEquals(await balanceOf(admin, mid), 2, 'precondition: own grant 2');
  const before = await rowCounts(admin, m.id);
  const body = checkinBody(a, { tea: 'ginger', temperature: 'hot', shake: 'vanilla' }, { scanToSubmitMs: 4200 });
  const r = await post(m, body);
  assertEquals(r.status, 200, r.text.slice(0, 300));
  assertEquals(Object.keys(r.body).sort(), OK_KEYS, 'body keys exactly as spec');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ACCEPTED, 'rows: 1 visit, 2 orders, 1 ledger, 1 audit, 1 idempotency');

  const v = await visitRow(r.body.visitId);
  const orders = await ordersOf(v.id);
  assertEquals(orders.length, 2, 'exactly two orders');
  const byKind = Object.fromEntries(orders.map((o) => [o.kind, o]));
  assertEquals(typeof r.body.acceptedAt, 'string');
  assertEquals(Date.parse(r.body.acceptedAt), Date.parse(v.accepted_at as string), 'acceptedAt = visits.accepted_at');
  assertEquals(r.body, {
    ok: true, visitId: v.id, centerId: a.id, centerName: a.name, tokenNo: 1, serviceDay: v.service_day,
    acceptedAt: r.body.acceptedAt, balance: 1,
    tea: { orderId: byKind.tea.id, state: 'queued', flavorId: a.items.ginger, label: 'Ginger', temperatureLabel: 'Hot', surprise: false },
    shake: { orderId: byKind.shake.id, state: 'locked', shakeId: a.items.vanilla, label: 'Vanilla' },
  });
  assertEquals(r.body.serviceDay, localDay(r.body.acceptedAt), 'serviceDay = Asia/Kolkata date of acceptedAt');
  assertEquals([v.membership_id, v.user_id, v.center_id, v.status, v.token_no, v.request_id, v.scan_to_submit_ms],
    [mid, m.id, a.id, 'active', 1, body.idempotencyKey, 4200], 'visit row (AC-16: scanToSubmitMs stored)');
  assertEquals([byKind.tea.state, byKind.tea.item_code, byKind.tea.temperature_label, byKind.tea.surprise], ['queued', 'ginger', 'Hot', false]);
  assert(byKind.tea.queued_at !== null, 'tea queued_at set');
  assertEquals([byKind.shake.state, byKind.shake.item_code, byKind.shake.temperature_id, byKind.shake.queued_at], ['locked', 'vanilla', null, null]);

  const debit = await admin.from('credit_ledger').select('membership_id, entry_type, quantity').eq('visit_id', v.id);
  assertEquals(debit.data, [{ membership_id: mid, entry_type: 'debit', quantity: -1 }], 'exactly one −1 debit referencing the visit');
  assertEquals(await balanceOf(admin, mid), 1, 'SUM after = 1');
  assertEquals(await myBalance(m, a.id), 1, 'my_memberships.balance (member session) = response balance');

  const audit = await admin.from('audit_events').select('actor_id, actor_role, action, object_type, object_id, center_id, before, after')
    .eq('request_id', body.idempotencyKey as string);
  assertEquals(audit.error, null);
  assertEquals(audit.data?.map((x) => [x.actor_id, x.actor_role, x.action, x.object_type, x.object_id, x.center_id]),
    [[m.id, 'self', 'visit.checked_in', 'visit', v.id, a.id]], 'one visit.checked_in audit row, actor_role self');
  assertEquals(Object.keys(audit.data![0].after).sort(),
    ['balance_after', 'entry_id', 'membership_id', 'service_day', 'shake_code', 'surprise', 'tea_code', 'temperature_code', 'token_no']);
  assertNoPersonalData(JSON.stringify(audit.data), m, 'audit row');

  const idem = await idemRow(m.id, body.idempotencyKey as string);
  assertEquals(idem.length, 1, 'one idempotency row');
  assertEquals(idem[0].action, 'visit.check_in');
  assertEquals(idem[0].request_hash, await checkinRequestHash(body), 'request_hash = SHA-256 of canonical body without idempotencyKey/scanToSubmitMs');
  assertEquals(idem[0].response, r.body, 'stored response = body');

  const mine = await userClient(m.s).from('my_visits').select('visit_id, token_no, status, tea_state, shake_state').eq('center_id', a.id);
  assertEquals(mine.data, [{ visit_id: v.id, token_no: 1, status: 'active', tea_state: 'queued', shake_state: 'locked' }], 'my_visits shows it');
  if (!LOCAL) assertEquals(r.headers.get('access-control-allow-origin'), null, 'no CORS header (hosted)');
});

wtest('AC-3 replay: same key + same selection, different scanToSubmitMs → identical 200 body; still 1 visit; scan_to_submit_ms keeps the first value. Same key + other selection → 409 idempotency_conflict, nothing written', async () => {
  const { a, m } = await m1Ctx();
  const idem = await admin.from('idempotency_keys').select('key, response').eq('actor_id', m.id).eq('action', 'visit.check_in');
  assertEquals(idem.data?.length, 1, 'precondition: the AC-1 check-in exists');
  const first = idem.data![0].response;
  const key = idem.data![0].key as string;
  const before = await rowCounts(admin, m.id);
  const body = { ...checkinBody(a, { tea: 'ginger', temperature: 'hot', shake: 'vanilla' }), idempotencyKey: key, scanToSubmitMs: 9999 };
  const r = await post(m, body);
  assertEquals(r.status, 200, r.text.slice(0, 200));
  assertEquals(r.body, first, 'replay body identical (same token)');
  assertEquals((await visitRow(first.visitId)).scan_to_submit_ms, 4200, 'first scanToSubmitMs kept');
  const conflict = await post(m, { ...body, shakeId: a.items.mango });
  assertCode(conflict, 409, { ok: false, code: 'idempotency_conflict' }, 'same key, other shake');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written by the replay or the conflict');
});

wtest('AC-4 active_visit_exists: new key while the AC-1 visit is active → 409 {ok:false, code, visitId, tokenNo, centerName}; idempotency row only, balance unchanged', async () => {
  const { a, m } = await m1Ctx();
  const visit = (await visitsAt(a.id)).find((x) => x.user_id === m.id);
  assert(visit, 'precondition: the AC-1 visit exists');
  const bal = await balanceOf(admin, m.memberships[a.id]);
  const before = await rowCounts(admin, m.id);
  const r = await post(m, checkinBody(a, { tea: 'lemon', temperature: 'warm', shake: 'mango' }));
  assertCode(r, 409, { ok: false, code: 'active_visit_exists', visitId: visit.id, tokenNo: visit.token_no, centerName: a.name }, 'active visit');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), IDEM_ONLY, 'stored refusal: idempotency row only');
  assertEquals(await balanceOf(admin, m.memberships[a.id]), bal, 'balance unchanged');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-5 / AC-6: HTTP status per code

wtest('AC-4/AC-5 HTTP status per code — center_not_found 404 (unknown, malformed, reserved slug), center_inactive 409, not_member 403 + centerName, membership_paused 409 + centerName, no_credits 409 + centerName + balance 0, menu_item_unavailable 409 (inactive item, other center\'s item, wrong kind); stored only after the claim', async () => {
  const { a, m } = await m1Ctx();
  const z = await center(true); // membership, then deactivated
  const n = await center(true); // no membership
  const p = await center(true); // paused membership with credits
  const q = await center(true); // membership, no grant
  const k = await center(true); // membership + grant; menu checks
  await attachMember(personas, m, z.id, 2);
  await setCenterActive(admin, z.id, false);
  const pm = await attachMember(personas, m, p.id, 2);
  await pauseMembership(personas, pm);
  const qm = await attachMember(personas, m, q.id, 0);
  const km = await attachMember(personas, m, k.id, 2);
  const bal = async () => [await balanceOf(admin, pm), await balanceOf(admin, qm), await balanceOf(admin, km)];
  const balBefore = await bal();

  const cases: [string, Record<string, unknown>, number, Record<string, unknown>, 'zero' | 'idem'][] = [
    ['unknown slug (valid format)', { ...checkinBody(k), centerSlug: `e2e-tmp-${personas.runId}-none` }, 404, { ok: false, code: 'center_not_found' }, 'zero'],
    ['malformed slug', { ...checkinBody(k), centerSlug: 'BAD_slug' }, 404, { ok: false, code: 'center_not_found' }, 'zero'],
    ['reserved slug', { ...checkinBody(k), centerSlug: 'admin' }, 404, { ok: false, code: 'center_not_found' }, 'zero'],
    ['inactive center', checkinBody(z), 409, { ok: false, code: 'center_inactive' }, 'zero'],
    ['no membership', checkinBody(n), 403, { ok: false, code: 'not_member', centerName: n.name }, 'zero'],
    ['paused membership', checkinBody(p), 409, { ok: false, code: 'membership_paused', centerName: p.name }, 'idem'],
    ['balance 0', checkinBody(q), 409, { ok: false, code: 'no_credits', centerName: q.name, balance: 0 }, 'idem'],
    ['inactive tea flavor', checkinBody(k, { tea: 'oldmint' }), 409, { ok: false, code: 'menu_item_unavailable' }, 'idem'],
    ['inactive temperature', checkinBody(k, { temperature: 'iced' }), 409, { ok: false, code: 'menu_item_unavailable' }, 'idem'],
    ['other center\'s shake', { ...checkinBody(k), shakeId: a.items.vanilla }, 409, { ok: false, code: 'menu_item_unavailable' }, 'idem'],
    ['wrong kind (shake id as tea flavor)', { ...checkinBody(k), teaFlavorId: k.items.mango }, 409, { ok: false, code: 'menu_item_unavailable' }, 'idem'],
  ];
  for (const [label, body, status, expected, stored] of cases) {
    const before = await rowCounts(admin, m.id);
    assertCode(await post(m, body), status, expected, label);
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), stored === 'idem' ? IDEM_ONLY : ZERO, `${label}: rows written`);
  }
  assertEquals(await bal(), balBefore, 'balances unchanged at P, Q, K');
  for (const c of [z, n, p, q, k]) assertEquals((await visitsAt(c.id)).length, 0, `no visit at ${c.slug}`);
  await assertNoActiveVisit(admin, m.id, k.id); // K: still no active visit after the refusals
});

wtest('AC-6 table → 400, no idem row (no SQL call) — shake null → shake_required (also with temperature null); temperature null, no tea choice, flavor + surprise → invalid_order; non-boolean surprise ("true", 1, null) and non-uuid ids → invalid_request; nothing written', async () => {
  const { c, m } = await mvCtx();
  const before = await rowCounts(admin, m.id);
  const bal = await balanceOf(admin, m.memberships[c.id]);
  const cases: [string, Record<string, unknown>, number, string][] = [
    ['no shake', checkinBody(c, { shake: null }), 400, 'shake_required'],
    ['no shake, no temperature', checkinBody(c, { shake: null, temperature: null }), 400, 'shake_required'],
    ['no temperature', checkinBody(c, { temperature: null }), 400, 'invalid_order'],
    ['no tea choice (flavor null, surprise false)', checkinBody(c, { tea: null }), 400, 'invalid_order'],
    ['flavor and surprise:true', checkinBody(c, { tea: 'ginger', surprise: true }), 400, 'invalid_order'],
    ['surprise "true"', { ...checkinBody(c, { tea: null }), surprise: 'true' }, 400, 'invalid_request'],
    ['surprise 1', { ...checkinBody(c, { tea: null }), surprise: 1 }, 400, 'invalid_request'],
    ['surprise null', { ...checkinBody(c, { tea: null }), surprise: null }, 400, 'invalid_request'],
    ['teaFlavorId not a uuid', { ...checkinBody(c), teaFlavorId: 'ginger' }, 400, 'invalid_request'],
    ['shakeId a number', { ...checkinBody(c), shakeId: 123 }, 400, 'invalid_request'],
  ];
  for (const [label, body, status, code] of cases) assertCode(await post(m, body), status, { ok: false, code }, label);
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'no row of any kind (no idempotency row: SQL never called)');
  assertEquals(await balanceOf(admin, m.memberships[c.id]), bal, 'balance unchanged');
});

wtest('transport: non-JSON, JSON array/null/string, missing or non-uuid idempotencyKey → 400 invalid_request; check order key → slug → ids (bad key + bad slug → invalid_request; bad slug + no shake / bad id → center_not_found); nothing written', async () => {
  const { c, m } = await mvCtx();
  const before = await rowCounts(admin, m.id);
  const good = checkinBody(c);
  const { idempotencyKey: _k, ...noKey } = good;
  const cases: [string, Res, number, string][] = [
    ['not JSON', await post(m, null, { raw: '{"centerSlug":' }), 400, 'invalid_request'],
    ['JSON array', await post(m, [good]), 400, 'invalid_request'],
    ['JSON null', await post(m, null, { raw: 'null' }), 400, 'invalid_request'],
    ['JSON string', await post(m, 'x'), 400, 'invalid_request'],
    ['no idempotencyKey', await post(m, noKey), 400, 'invalid_request'],
    ['non-uuid idempotencyKey', await post(m, { ...good, idempotencyKey: 'abc' }), 400, 'invalid_request'],
    ['bad key + bad slug', await post(m, { ...good, idempotencyKey: 'abc', centerSlug: 'BAD_slug' }), 400, 'invalid_request'],
    ['bad slug + no shake', await post(m, { ...good, centerSlug: 'BAD_slug', shakeId: null }), 404, 'center_not_found'],
    ['bad slug + non-uuid tea id', await post(m, { ...good, centerSlug: 'BAD_slug', teaFlavorId: 'x' }), 404, 'center_not_found'],
  ];
  for (const [label, r, status, code] of cases) assertCode(r, status, { ok: false, code }, label);
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written');
});

wtest('AC-12 body > 4 KB → 400 invalid_request, nothing written (size before slug: 5 KB slug → invalid_request, 3 KB slug → center_not_found); GET and PUT → 405 method_not_allowed, also without a bearer', async () => {
  const { c, m } = await mvCtx();
  const before = await rowCounts(admin, m.id);
  const big = { ...checkinBody(c), centerSlug: 'a'.repeat(5000) };
  assert(JSON.stringify(big).length > 5000, 'self-check: body > 4 KB');
  assertCode(await post(m, big), 400, { ok: false, code: 'invalid_request' }, '5 KB body');
  const mid = { ...checkinBody(c), centerSlug: 'a'.repeat(3000) };
  assert(JSON.stringify(mid).length < 3500, 'self-check: body < 4 KB');
  assertCode(await post(m, mid), 404, { ok: false, code: 'center_not_found' }, '3 KB body passes the size check');
  for (const method of ['GET', 'PUT']) {
    await pacer.take(m.id);
    assertCode(await callCheckin(m.s.accessToken, checkinBody(c), { method }), 405, { ok: false, code: 'method_not_allowed' }, method);
  }
  assertCode(await callCheckin(null, null, { method: 'GET' }), 405, { ok: false, code: 'method_not_allowed' }, 'GET without bearer (method first)');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-12: caller

wtest('AC-12 no/malformed bearer → 401 unauthorized, nothing written — no Authorization (AC-14 smoke parity), garbage, tampered signature, anon key, non-Bearer scheme, oversized token', async () => {
  const { c, m } = await mvCtx();
  const before = await rowCounts(admin, m.id);
  const seg = (n: number) => 'A'.repeat(n);
  const oversized = `${seg(1365)}.${seg(1365)}.${seg(1365)}`;
  assertUnauthorized(await callCheckin(null, checkinBody(c)), 'no Authorization header');
  for (const [label, authorization] of [
    ['garbage', 'Bearer not-a-jwt'],
    ['tampered signature', `Bearer ${tamper(m.s.accessToken)}`],
    ['anon key', `Bearer ${ANON}`],
    ['Authorization without "Bearer "', `Token ${m.s.accessToken}`],
    ['oversized token (4097 chars)', `Bearer ${oversized}`],
  ] as const) {
    assertUnauthorized(await callCheckin(null, checkinBody(c), { authorization }), label);
  }
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written for the member whose token was tampered');
  assertEquals((await visitsAt(c.id)).length, 0, 'no visit at the center');
});

// ---- local-only: expired token (forged with the local stack's JWT secret; a control token proves the forgery is accepted)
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

gatewayTest({
  name: 'AC-12 expired bearer → 401 unauthorized, nothing written (local stack only: re-signed copy of a live token with exp in the past; control: the same copy with a future exp passes auth → 400 invalid_request)',
  ignore: !LOCAL,
  fn: async () => {
    const { c, m } = await mvCtx();
    const secret = await localJwtSecret();
    assert(secret, 'local JWT secret not found (env JWT_SECRET or JWT_SECRET= in /tmp/st.env); cannot build an expired token');
    const [h, p] = m.s.accessToken.split('.');
    // Local tokens are HS256 with the stack's JWT secret (config.jsonc sets no signing_keys_path). Should the stack
    // sign otherwise, the copy is still HS256 with that secret; the control below then proves (or disproves, as a
    // setup failure, not a product verdict) that Auth accepts such a copy.
    const orig = b64urlJson(h);
    const header = orig.alg === 'HS256' ? orig : { alg: 'HS256', typ: 'JWT' };
    const payload = b64urlJson(p);
    const now = Math.floor(Date.now() / 1000);
    const before = await rowCounts(admin, m.id);
    const control = await forge(header, { ...payload, iat: now - 60, exp: now + 600 }, secret);
    await pacer.take(m.id);
    assertCode(await callCheckin(control, { ...checkinBody(c), idempotencyKey: 'abc' }), 400, { ok: false, code: 'invalid_request' },
      'control: re-signed token with a future exp is accepted by getUser');
    const expired = await forge(header, { ...payload, iat: now - 7200, exp: now - 3600 }, secret);
    assertUnauthorized(await callCheckin(expired, checkinBody(c)), 'expired token');
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written');
  },
});

// ---- the shared center for the session-state cases (each member refused, nothing ever accepted there)
let authP: Promise<CheckinCenter> | null = null;
const authCenter = () => (authP ??= center(true));

wtest('AC-12 pass criterion: sign out, then call with the old token → 401 unauthorized, nothing written (the same token was accepted before the sign-out)', async () => {
  const x = await authCenter();
  const m = await member([{ center: x, credits: 2 }]);
  const pre = await post(m, { ...checkinBody(x), idempotencyKey: 'abc' });
  assertCode(pre, 400, { ok: false, code: 'invalid_request' }, 'precondition: the live token passes auth');
  const out = await admin.auth.admin.signOut(m.s.accessToken, 'local');
  assertEquals(out.error, null, `admin signOut(T, local): ${out.error?.message}`);
  const before = await rowCounts(admin, m.id);
  assertUnauthorized(await post(m, checkinBody(x)), 'signed-out token');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written');
  assertEquals(await balanceOf(admin, m.memberships[x.id]), 2, 'balance unchanged');
});

wtest('AC-12 session deleted by a PIN reset → old token 401 unauthorized (not 403), nothing written', async () => {
  const x = await authCenter();
  const m = await member([{ center: x, credits: 2 }]);
  const pre = await post(m, { ...checkinBody(x), idempotencyKey: 'abc' });
  assertCode(pre, 400, { ok: false, code: 'invalid_request' }, 'precondition: the live token passes auth');
  const pa = await personas.platformAdmin();
  const reset = await admin.rpc('admin_reset_pin', {
    p_actor: pa.id, p_request_id: crypto.randomUUID(), p_request_hash: await sha256Hex(crypto.randomUUID()),
    p_center_id: x.id, p_user_id: m.id, p_temp_pin_hash: bcrypt.hashSync(crypto.randomUUID(), BCRYPT_COST), p_reason: SETUP_REASON,
  });
  assertEquals([reset.error?.code ?? null, reset.data?.ok], [null, true], 'setup: platform admin resets the member (deletes its sessions)');
  const before = await rowCounts(admin, m.id);
  assertUnauthorized(await post(m, checkinBody(x)), 'token of a session deleted by the reset');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written');
  assertEquals(await balanceOf(admin, m.memberships[x.id]), 2, 'balance unchanged');
});

wtest('AC-12 PIN change pending (session issued before the flag) → 403 pin_change_required, nothing written (not stored)', async () => {
  const x = await authCenter();
  const m = await member([{ center: x, credits: 2 }]);
  const flag = await admin.from('auth_pins').update({ must_change_pin: true }).eq('user_id', m.id);
  assertEquals(flag.error, null);
  const before = await rowCounts(admin, m.id);
  assertCode(await post(m, checkinBody(x)), 403, { ok: false, code: 'pin_change_required' }, 'pending PIN change');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written, no idempotency row');
  assertEquals(await balanceOf(admin, m.memberships[x.id]), 2, 'balance unchanged');
});

// Gateway 5xx (issue #40, hosted dev run 47737679224; owner 7 Dec): a platform-made 502/503/504/546 (or 500 with a
// non-function body) restarts the whole case with a fresh pool member, max 2 restarts (test-utils/gateway.ts).
// Each attempt gets its OWN fresh center (menu included, via checkinCenter), deliberately NOT registered in
// fileCenters: call 31 is a valid check-in, so if the platform answers it with a gateway 5xx after the function
// already committed a visit, that orphan visit (unknowable, never in `accepted`) sits only at the abandoned attempt's
// center, outside the AC-2 reconciliation scope, and cannot fail it. A completed attempt proves its center has no
// visit at all. personas.cleanup() still deactivates these centers (it matches every e2e-tmp-<runId>-% slug; D-25).
wtestOwnRestart('AC-12 rate limit: one pool member, calls 1–30 with invalid bodies → 400 (none limited); the 31st within the minute (a valid check-in) → 429 rate_limited, nothing written', async () => {
  await restartOnGateway('member-checkin AC-12 rate limit', async () => {
    const x = await checkinCenter(personas, true);
    const m = await member([{ center: x, credits: 2 }]);
    const before = await rowCounts(admin, m.id);
    const started = Date.now();
    const statuses: number[] = [];
    for (let batch = 0; batch < 3; batch++) {
      const rs = await Promise.all(Array.from({ length: 10 }, () => callCheckin(m.s.accessToken, { ...checkinBody(x), idempotencyKey: 'abc' })));
      throwIfGateway(rs, batch * 10 + 1);
      statuses.push(...rs.map((r) => r.status));
    }
    assertEquals(statuses, Array(30).fill(400), 'calls 1–30: 400 invalid_request, none limited');
    const r31 = await callCheckin(m.s.accessToken, checkinBody(x));
    throwIfGateway([r31], 31);
    const elapsed = Date.now() - started;
    assert(elapsed < 55_000, `31 calls took ${elapsed} ms; the 60 s window may have rolled, so the case is inconclusive`);
    assertCode(r31, 429, { ok: false, code: 'rate_limited' }, '31st call');
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written');
    assertEquals(await balanceOf(admin, m.memberships[x.id]), 2, 'balance unchanged');
    assertEquals(await visitsAt(x.id), [], 'no visit at this attempt\'s center');
  });
});

wtest('AC-12 / O-9: one pool member who is staff at S and center_admin at C checks in on its own memberships at S and C → 200 both (active visit at S does not block C); audit actor_role self', async () => {
  const s = await center(true);
  const c = await center(true);
  const p = await personas.poolMember({ role: 'staff', centerId: s.id });
  const ra = await admin.from('role_assignments').insert({ user_id: p.id, role: 'center_admin', center_id: c.id });
  assertEquals(ra.error, null, 'setup: center_admin role at C');
  filePersonas.push(p);
  const ms = await attachMember(personas, p, s.id, 2);
  const mc = await attachMember(personas, p, c.id, 2);
  const m: Member = { ...p, memberships: { [s.id]: ms, [c.id]: mc }, s: await sessionFor(p.id, admin) };
  for (const [label, at] of [['staff, own membership', s], ['center admin, own membership', c]] as const) {
    await assertNoActiveVisit(admin, m.id, at.id);
    const body = checkinBody(at);
    const r = await post(m, body);
    assertEquals(r.status, 200, `${label}: ${r.text.slice(0, 200)}`);
    assertEquals([r.body.ok, r.body.centerId, r.body.tokenNo, r.body.balance], [true, at.id, 1, 1], label);
    const audit = await admin.from('audit_events').select('actor_id, actor_role').eq('request_id', body.idempotencyKey as string);
    assertEquals(audit.data, [{ actor_id: m.id, actor_role: 'self' }], `${label}: audit actor_role self`);
  }
});

gatewayTest({
  name: 'AC-12 / O-9: platform admin checks in on own membership → 200, audit actor_role self (local stack only: takes the single platform_admin slot for a pool member, then restores the fixture platform admin with seed-fixtures)',
  ignore: !LOCAL,
  fn: async () => {
    const x = await center(true);
    const p = await personas.poolMember();
    filePersonas.push(p);
    const mid = await attachMember(personas, p, x.id, 2); // attached + granted by the current platform admin
    const active = await admin.from('role_assignments').select('id').eq('role', 'platform_admin').is('revoked_at', null);
    assertEquals(active.error, null);
    let own: string | null = null;
    try {
      for (const row of active.data ?? []) {
        const r = await admin.from('role_assignments').update({ revoked_at: new Date().toISOString() }).eq('id', row.id);
        assertEquals(r.error, null, 'setup: free the platform_admin slot');
      }
      const ins = await admin.from('role_assignments').insert({ user_id: p.id, role: 'platform_admin', center_id: null }).select('id').single();
      assertEquals(ins.error, null, 'setup: pool member becomes platform admin');
      own = ins.data!.id as string;
      const m: Member = { ...p, memberships: { [x.id]: mid }, s: await sessionFor(p.id, admin) };
      await assertNoActiveVisit(admin, m.id, x.id);
      const body = checkinBody(x);
      const r = await post(m, body);
      assertEquals(r.status, 200, r.text.slice(0, 200));
      assertEquals([r.body.ok, r.body.tokenNo, r.body.balance], [true, 1, 1]);
      const audit = await admin.from('audit_events').select('actor_id, actor_role').eq('request_id', body.idempotencyKey as string);
      assertEquals(audit.data, [{ actor_id: m.id, actor_role: 'self' }], 'audit actor_role self');
    } finally {
      if (own) await admin.from('role_assignments').update({ revoked_at: new Date().toISOString() }).eq('id', own);
      const seed = await new Deno.Command('node', { args: ['scripts/seed-fixtures.ts'], env: { FIXTURE_PIN: '482915' } }).output();
      assertEquals(seed.code, 0, 'seed-fixtures restores the fixture platform admin');
      const after = await admin.from('role_assignments').select('id').eq('role', 'platform_admin').is('revoked_at', null);
      assertEquals(after.data?.length, 1, 'one active platform admin again');
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// AC-9, AC-16

wtest('AC-9 per-center wallets: member at A (3) and B (2) checks in at A → A 2, B 2, no row at B; then at B (A\'s active visit does not block B) → B 1, A 2; tokens 1 at both centers; scanToSubmitMs 3600001 and "abc" → stored null, never a refusal (AC-16)', async () => {
  const a = await center(true);
  const b = await center(true);
  const m = await member([{ center: a, credits: 3 }, { center: b, credits: 2 }]);
  const [ma, mb] = [m.memberships[a.id], m.memberships[b.id]];
  await assertNoActiveVisit(admin, m.id);
  const ledgerAtB = async () => (await admin.from('credit_ledger').select('id').eq('center_id', b.id)).data?.length ?? -1;
  const bRows = await ledgerAtB();

  const ra = await post(m, checkinBody(a, {}, { scanToSubmitMs: 3_600_001 }));
  assertEquals(ra.status, 200, ra.text.slice(0, 200));
  assertEquals([ra.body.tokenNo, ra.body.balance], [1, 2], 'A: token 1, balance 2');
  assertEquals([await balanceOf(admin, ma), await balanceOf(admin, mb)], [2, 2], 'A 2, B 2');
  assertEquals([await myBalance(m, a.id), await myBalance(m, b.id)], [2, 2], 'my_memberships A 2, B 2');
  assertEquals(await ledgerAtB(), bRows, 'no ledger row at B');
  assertEquals((await visitsAt(b.id)).length, 0, 'no visit at B');
  assertEquals((await visitRow(ra.body.visitId)).scan_to_submit_ms, null, 'out-of-range scanToSubmitMs → null');

  const rb = await post(m, checkinBody(b, { surprise: false, tea: 'lemon', temperature: 'warm', shake: 'mango' }, { scanToSubmitMs: 'abc' }));
  assertEquals(rb.status, 200, rb.text.slice(0, 200));
  assertEquals([rb.body.tokenNo, rb.body.balance, rb.body.tea.label, rb.body.shake.label], [1, 1, 'Lemon', 'Mango'], 'B: token 1, balance 1');
  assertEquals([await balanceOf(admin, ma), await balanceOf(admin, mb)], [2, 1], 'A 2, B 1');
  assertEquals((await visitRow(rb.body.visitId)).scan_to_submit_ms, null, 'non-number scanToSubmitMs → null');
});

// ---------------------------------------------------------------------------------------------------------------
// §3 races over HTTP, N = 3 (one pool member per race scenario; each iteration at a fresh center, O-5 guard first)

async function raceCenters(credits: number): Promise<{ cs: CheckinCenter[]; m: Member }> {
  const cs = [await center(true), await center(true), await center(true)];
  return { cs, m: await member(cs.map((c) => ({ center: c, credits }))) };
}

wtest('AC-3 race: 5× concurrent, same key + body (surprise:true) → 5 identical 200 bodies (same tokenNo, same Surprise flavor: one active flavor of the center); 1 visit, 2 orders, 1 debit, 1 audit, 1 idempotency row (3 iterations); then same key + other selection → 409 idempotency_conflict', async () => {
  const { cs, m } = await raceCenters(2);
  for (const [i, c] of cs.entries()) {
    await assertNoActiveVisit(admin, m.id, c.id);
    const before = await rowCounts(admin, m.id);
    const body = checkinBody(c, { surprise: true, temperature: 'warm', shake: 'mango' });
    const rs = await Promise.all(Array.from({ length: 5 }, () => post(m, body)));
    assertEquals(rs.map((r) => r.status), [200, 200, 200, 200, 200], `iteration ${i}: statuses (${rs.map((r) => r.text.slice(0, 80)).join(' | ')})`);
    for (const r of rs.slice(1)) assertEquals(r.body, rs[0].body, `iteration ${i}: identical bodies`);
    const tea = rs[0].body.tea;
    assert([c.items.ginger, c.items.lemon].includes(tea.flavorId), `iteration ${i}: surprise flavor is an active flavor of the center`);
    assertEquals(tea.label, tea.flavorId === c.items.ginger ? menuRow('ginger').label : menuRow('lemon').label);
    assertEquals(tea.surprise, true);
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ACCEPTED, `iteration ${i}: rows`);
    assertEquals(await balanceOf(admin, m.memberships[c.id]), 1, `iteration ${i}: balance 2 → 1`);
    if (i === 0) {
      const b2 = await rowCounts(admin, m.id);
      assertCode(await post(m, { ...body, surprise: false, teaFlavorId: c.items.ginger }), 409, { ok: false, code: 'idempotency_conflict' }, 'same key, other selection');
      assertEquals(diffCounts(b2, await rowCounts(admin, m.id)), ZERO, 'conflict writes nothing');
    }
  }
});

wtest('AC-4 race: two different keys, same member + center, concurrent → exactly one 200 and one 409 active_visit_exists with the winner\'s visitId/tokenNo; 1 visit, 1 debit, both keys stored (3 iterations)', async () => {
  const { cs, m } = await raceCenters(3);
  for (const [i, c] of cs.entries()) {
    await assertNoActiveVisit(admin, m.id, c.id);
    const before = await rowCounts(admin, m.id);
    const rs = await Promise.all([post(m, checkinBody(c)), post(m, checkinBody(c, { tea: 'lemon' }))]);
    const ok = rs.filter((r) => r.status === 200);
    const lost = rs.filter((r) => r.status !== 200);
    assertEquals([ok.length, lost.length], [1, 1], `iteration ${i}: one winner (${rs.map((r) => r.text.slice(0, 80)).join(' | ')})`);
    assertCode(lost[0], 409, { ok: false, code: 'active_visit_exists', visitId: ok[0].body.visitId, tokenNo: ok[0].body.tokenNo, centerName: c.name }, `iteration ${i}: loser`);
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), { ...ACCEPTED, idem: 2 }, `iteration ${i}: 1 visit, 1 debit, 2 idempotency rows`);
    assertEquals(await balanceOf(admin, m.memberships[c.id]), 2, `iteration ${i}: balance 3 → 2`);
  }
});

wtest('AC-33 race: balance 1, two keys concurrent → one 200 (balance 0) and one 409 active_visit_exists; 1 visit, 1 debit, balance 0, never < 0 (3 iterations)', async () => {
  const { cs, m } = await raceCenters(1);
  for (const [i, c] of cs.entries()) {
    await assertNoActiveVisit(admin, m.id, c.id);
    const before = await rowCounts(admin, m.id);
    const rs = await Promise.all([post(m, checkinBody(c)), post(m, checkinBody(c, { shake: 'mango' }))]);
    const ok = rs.filter((r) => r.status === 200);
    const lost = rs.filter((r) => r.status !== 200);
    assertEquals([ok.length, lost.length], [1, 1], `iteration ${i}: exactly one accepted (${rs.map((r) => r.text.slice(0, 80)).join(' | ')})`);
    assertEquals(ok[0].body.balance, 0, `iteration ${i}: winner balance 0`);
    assertCode(lost[0], 409, { ok: false, code: 'active_visit_exists', visitId: ok[0].body.visitId, tokenNo: ok[0].body.tokenNo, centerName: c.name }, `iteration ${i}: loser`);
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), { ...ACCEPTED, idem: 2 }, `iteration ${i}: 1 visit, 1 debit`);
    assertEquals(await balanceOf(admin, m.memberships[c.id]), 0, `iteration ${i}: balance 0, not < 0`);
    assertEquals(await myBalance(m, c.id), 0, `iteration ${i}: my_memberships balance 0`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 10 step S5: shake ice in the request (10 spec AC-17 "member-checkin", API → member-checkin, Test strategy §3/§4;
// D-68, D-48). Body gains optional `iceId`: absent | null → no ice; a UUID → p_ice_id; anything else → 400
// invalid_request before any SQL (joins the existing ids test: after the slug check, before validateOrderSelection).
// Centres (throwaway, this file's `center()`, so the AC-2 reconciliation below covers them): No-ice (0 shake_ice
// items), No-ice (only an inactive shake_ice item), Ice-2 (two active + one inactive shake_ice item), items written
// with ops_upsert_menu_item like TEST_MENU. One fresh pool member per case (D-38), own grants; no fixture wallet.
// Rule T-2 (plan A-5): these cases create centres and orders, so they run on the local stack only (`ignore: !LOCAL`),
// never on hosted dev. Expected RED before S5's code: the function ignores `iceId` (it never reaches SQL), so a UUID
// at an Ice-2 centre is refused 409 menu_item_unavailable (want 200 with shake.iceId/iceLabel), ice sent to a No-ice
// centre is accepted 200 (want 409 menu_item_unavailable), and a malformed `iceId` is accepted or refused by SQL /
// validateOrderSelection (want 400 invalid_request). Green on arrival (guards, listed in the S5 handoff): No-ice
// absent/null, old body at Ice-2, tea-only.

type IceKey = 'withIce' | 'noIce' | 'oldIce';
const ICE_MENU: readonly { key: IceKey; code: string; label: string; sortOrder: number; active: boolean }[] = [
  { key: 'withIce', code: 'with-ice', label: 'With ice', sortOrder: 10, active: true },
  { key: 'noIce', code: 'no-ice', label: 'Without ice', sortOrder: 20, active: true },
  { key: 'oldIce', code: 'old-ice', label: 'Old ice', sortOrder: 30, active: false },
];
const ICE_LABEL: Record<IceKey, string> = { withIce: 'With ice', noIce: 'Without ice', oldIce: 'Old ice' };
/** 09 audit `after` keys of visit.checked_in (AC-1 above); with ice the 10 spec adds exactly `ice_code`. */
const AUDIT_AFTER_09 = ['balance_after', 'entry_id', 'membership_id', 'service_day', 'shake_code', 'surprise', 'tea_code', 'temperature_code', 'token_no'];
const SHAKE_KEYS_09 = ['label', 'orderId', 'shakeId', 'state'];

type IceCenter = CheckinCenter & { ice: Partial<Record<IceKey, string>> };

/** Throwaway centre (this file's `center()`) plus the named shake_ice items of ICE_MENU. */
async function iceCenter(keys: IceKey[]): Promise<IceCenter> {
  const c = await center(true);
  const ice: Partial<Record<IceKey, string>> = {};
  for (const r of ICE_MENU.filter((x) => keys.includes(x.key))) {
    const res = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: c.id, p_kind: 'shake_ice', p_code: r.code, p_label: r.label, p_sort_order: r.sortOrder, p_is_active: r.active,
    });
    if (res.error || typeof res.data !== 'string') throw new Error(`setup: shake_ice item ${r.key}: ${res.error?.code ?? 'no id'}`);
    ice[r.key] = res.data;
  }
  return { ...c, ice };
}
const ICE2: IceKey[] = ['withIce', 'noIce', 'oldIce'];

/** Local stack only (rule T-2): creates centres and orders. */
function ltest(name: string, fn: () => Promise<void>): void {
  gatewayTest({ name, ignore: !LOCAL, fn });
}

async function shakeOrderIce(visitId: string) {
  const { data, error } = await admin.from('orders').select('kind, ice_id, ice_code, ice_label').eq('visit_id', visitId);
  if (error) throw new Error(`orders ice read: ${error.message}`);
  // Sorted by kind name here ('shake' < 'tea'): SQL `order by kind` follows the enum order (tea, shake).
  return (data as { kind: string; ice_id: string | null; ice_code: string | null; ice_label: string | null }[])
    .sort((x, y) => x.kind.localeCompare(y.kind));
}

async function auditAfterKeys(requestId: string): Promise<string[]> {
  const a = await admin.from('audit_events').select('after').eq('request_id', requestId).eq('action', 'visit.checked_in');
  if (a.error) throw new Error(`audit read: ${a.error.message}`);
  assertEquals(a.data.length, 1, 'one visit.checked_in audit row');
  return Object.keys(a.data[0].after).sort();
}

ltest('10 AC-17 No-ice centres, 09 contract unchanged: iceId absent at a centre with 0 shake_ice items and iceId null at a centre with only an inactive one → 200; top keys, shake keys {orderId,state,shakeId,label} (no iceId/iceLabel), audit after = the 9 09 keys (no ice_code), both orders ice_id/ice_code/ice_label null; request_hash = SHA-256 of the body as sent (the iceId:null body hashes differently from the same body without it, D-48)', async () => {
  const n0 = await iceCenter([]);
  const n1 = await iceCenter(['oldIce']);
  const m = await member([{ center: n0, credits: 2 }, { center: n1, credits: 2 }]);
  for (const [label, c, body] of [
    ['absent, 0 ice items', n0, checkinBody(n0)],
    ['null, only an inactive ice item', n1, checkinBody(n1, {}, { iceId: null })],
  ] as const) {
    await assertNoActiveVisit(admin, m.id, c.id);
    const before = await rowCounts(admin, m.id);
    const r = await post(m, body);
    assertEquals(r.status, 200, `${label}: ${r.text.slice(0, 300)}`);
    assertEquals(Object.keys(r.body).sort(), OK_KEYS, `${label}: top keys`);
    assertEquals(Object.keys(r.body.shake).sort(), SHAKE_KEYS_09, `${label}: shake keys exactly as 09`);
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ACCEPTED, `${label}: rows`);
    assertEquals(await auditAfterKeys(body.idempotencyKey as string), AUDIT_AFTER_09, `${label}: audit after keys`);
    assertEquals((await shakeOrderIce(r.body.visitId)).map((o) => [o.kind, o.ice_id, o.ice_code, o.ice_label]),
      [['shake', null, null, null], ['tea', null, null, null]], `${label}: no ice stored`);
    const idem = await idemRow(m.id, body.idempotencyKey as string);
    assertEquals(idem[0]?.request_hash, await checkinRequestHash(body as Record<string, unknown>), `${label}: hash over the body as sent`);
  }
  const withNull = { ...checkinBody(n1), iceId: null };
  const { iceId: _i, ...without } = withNull;
  assert(await checkinRequestHash(withNull) !== await checkinRequestHash(without), 'self-check: iceId:null changes the hash');
});

ltest('10 AC-17 Ice-2 centre, shake with ice: iceId = active "With ice" → 200, shake = {orderId, state locked, shakeId, label, iceId, iceLabel "With ice"}; shake order stores ice_id/ice_code/ice_label, tea none; audit after = 09 keys + ice_code; request_hash over the body as sent. Replay (same key + same body) → identical 200, nothing written; same key with iceId absent, null or "Without ice" → 409 idempotency_conflict, nothing written', async () => {
  const c = await iceCenter(ICE2);
  const m = await member([{ center: c, credits: 2 }]);
  await assertNoActiveVisit(admin, m.id, c.id);
  const before = await rowCounts(admin, m.id);
  const body = checkinBody(c, { shake: 'mango' }, { iceId: c.ice.withIce });
  const r = await post(m, body);
  assertEquals(r.status, 200, r.text.slice(0, 300));
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ACCEPTED, 'rows: 1 visit, 2 orders, 1 debit, 1 audit, 1 idempotency');
  const orders = await ordersOf(r.body.visitId);
  const shake = orders.find((o) => o.kind === 'shake')!;
  assertEquals(r.body.shake, { orderId: shake.id, state: 'locked', shakeId: c.items.mango, label: 'Mango', iceId: c.ice.withIce, iceLabel: 'With ice' }, 'shake with ice keys');
  assertEquals(Object.keys(r.body).sort(), OK_KEYS, 'top keys unchanged');
  assertEquals((await shakeOrderIce(r.body.visitId)).map((o) => [o.kind, o.ice_id, o.ice_code, o.ice_label]),
    [['shake', c.ice.withIce, 'with-ice', 'With ice'], ['tea', null, null, null]], 'ice snapshot on the shake order only');
  assertEquals(await auditAfterKeys(body.idempotencyKey as string), [...AUDIT_AFTER_09, 'ice_code'].sort(), 'audit after + ice_code');
  const a = await admin.from('audit_events').select('after').eq('request_id', body.idempotencyKey as string).single();
  assertEquals(a.data?.after.ice_code, 'with-ice', 'audit ice_code (code, no label)');
  const idem = await idemRow(m.id, body.idempotencyKey as string);
  assertEquals(idem[0]?.request_hash, await checkinRequestHash(body), 'request_hash over the body as sent (iceId included)');
  assertEquals(idem[0]?.response, r.body, 'stored response = body');

  const b2 = await rowCounts(admin, m.id);
  const replay = await post(m, { ...body });
  assertEquals([replay.status, replay.body], [200, r.body], 'replay: identical 200 body');
  const { iceId: _i, ...noIce } = body;
  for (const [label, other] of [
    ['iceId absent', noIce],
    ['iceId null', { ...body, iceId: null }],
    ['iceId "Without ice"', { ...body, iceId: c.ice.noIce }],
  ] as const) {
    assertCode(await post(m, other), 409, { ok: false, code: 'idempotency_conflict' }, `same key, ${label}`);
  }
  assertEquals(diffCounts(b2, await rowCounts(admin, m.id)), ZERO, 'replay and conflicts write nothing');
  assertEquals(await balanceOf(admin, m.memberships[c.id]), 1, 'one debit only');
});

ltest('10 AC-17 Ice-2 centre, shake without ice: iceId = active "Without ice" → 200, shake.iceId = that item, iceLabel "Without ice"; shake order stores code no-ice; audit ice_code no-ice', async () => {
  const c = await iceCenter(ICE2);
  const m = await member([{ center: c, credits: 2 }]);
  await assertNoActiveVisit(admin, m.id, c.id);
  const body = checkinBody(c, {}, { iceId: c.ice.noIce });
  const r = await post(m, body);
  assertEquals(r.status, 200, r.text.slice(0, 300));
  assertEquals([r.body.shake.iceId, r.body.shake.iceLabel, r.body.shake.label], [c.ice.noIce, ICE_LABEL.noIce, 'Vanilla'], 'shake without ice');
  assertEquals((await shakeOrderIce(r.body.visitId)).map((o) => [o.kind, o.ice_id, o.ice_code, o.ice_label]),
    [['shake', c.ice.noIce, 'no-ice', 'Without ice'], ['tea', null, null, null]], 'ice snapshot');
  const a = await admin.from('audit_events').select('after').eq('request_id', body.idempotencyKey as string).single();
  assertEquals(a.data?.after.ice_code, 'no-ice', 'audit ice_code');
});

ltest('10 AC-17 / Q-6 Ice-2 centre, no valid ice: iceId absent (old app body), null, the centre\'s inactive ice item, another centre\'s active ice item, the centre\'s own shake id → 409 {ok:false, code:"menu_item_unavailable"}; each stored (idempotency row only, same key replays the 409), no visit, balance unchanged', async () => {
  const c = await iceCenter(ICE2);
  const o = await iceCenter(['withIce']);
  const m = await member([{ center: c, credits: 2 }]);
  const { iceId: _i, ...oldBody } = checkinBody(c, {}, { iceId: null });
  const cases: [string, Record<string, unknown>][] = [
    ['iceId absent (old body)', oldBody],
    ['iceId null', checkinBody(c, {}, { iceId: null })],
    ['inactive ice item of the centre', checkinBody(c, {}, { iceId: c.ice.oldIce })],
    ['another centre\'s active ice item', checkinBody(c, {}, { iceId: o.ice.withIce })],
    ['the centre\'s shake item as iceId', checkinBody(c, {}, { iceId: c.items.mango })],
  ];
  for (const [label, body] of cases) {
    const before = await rowCounts(admin, m.id);
    assertCode(await post(m, body), 409, { ok: false, code: 'menu_item_unavailable' }, label);
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), IDEM_ONLY, `${label}: stored refusal only`);
    assertCode(await post(m, { ...body }), 409, { ok: false, code: 'menu_item_unavailable' }, `${label}: replay`);
  }
  assertEquals(await balanceOf(admin, m.memberships[c.id]), 2, 'balance unchanged');
  assertEquals((await visitsAt(c.id)).length, 0, 'no visit');
});

ltest('10 AC-17 ice sent where the centre offers none → 409 {ok:false, code:"menu_item_unavailable"}, stored, no visit: No-ice centre (0 ice items) with another centre\'s active ice item; No-ice centre (only an inactive ice item) with that inactive item; a random UUID', async () => {
  const n0 = await iceCenter([]);
  const n1 = await iceCenter(['oldIce']);
  const o = await iceCenter(['withIce']);
  const m = await member([{ center: n0, credits: 2 }, { center: n1, credits: 2 }]);
  const cases: [string, Record<string, unknown>][] = [
    ['0 ice items, another centre\'s ice item', checkinBody(n0, {}, { iceId: o.ice.withIce })],
    ['only an inactive ice item, that item', checkinBody(n1, {}, { iceId: n1.ice.oldIce })],
    ['0 ice items, random UUID', checkinBody(n0, {}, { iceId: crypto.randomUUID() })],
  ];
  for (const [label, body] of cases) {
    const before = await rowCounts(admin, m.id);
    assertCode(await post(m, body), 409, { ok: false, code: 'menu_item_unavailable' }, label);
    assertEquals(diffCounts(before, await rowCounts(admin, m.id)), IDEM_ONLY, `${label}: stored refusal only`);
  }
  assertEquals([await balanceOf(admin, m.memberships[n0.id]), await balanceOf(admin, m.memberships[n1.id])], [2, 2], 'balances unchanged');
  assertEquals([(await visitsAt(n0.id)).length, (await visitsAt(n1.id)).length], [0, 0], 'no visit');
});

ltest('10 AC-17 malformed iceId → 400 {ok:false, code:"invalid_request"} before any SQL (no idempotency row): "x", "", 1, true, {}, [], a UUID with a suffix; at a No-ice and at an Ice-2 centre. Order of checks: bad slug + bad iceId → 404 center_not_found (slug first); bad iceId + shake null → 400 invalid_request (before validateOrderSelection); nothing written', async () => {
  const n = await iceCenter([]);
  const c = await iceCenter(ICE2);
  const m = await member([{ center: n, credits: 2 }, { center: c, credits: 2 }]);
  const before = await rowCounts(admin, m.id);
  const bad: [string, unknown][] = [
    ['"x"', 'x'], ['""', ''], ['1', 1], ['true', true], ['{}', {}], ['[]', []], ['UUID + suffix', `${crypto.randomUUID()}x`],
  ];
  for (const at of [n, c]) {
    for (const [label, iceId] of bad) {
      assertCode(await post(m, checkinBody(at, {}, { iceId })), 400, { ok: false, code: 'invalid_request' }, `${at === n ? 'No-ice' : 'Ice-2'}: iceId ${label}`);
    }
  }
  assertCode(await post(m, { ...checkinBody(n, {}, { iceId: 'x' }), centerSlug: 'BAD_slug' }), 404, { ok: false, code: 'center_not_found' }, 'bad slug + bad iceId');
  assertCode(await post(m, checkinBody(c, { shake: null }, { iceId: 'x' })), 400, { ok: false, code: 'invalid_request' }, 'bad iceId + shake null');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'no row of any kind (no idempotency row: SQL never called)');
  assertEquals([(await visitsAt(n.id)).length, (await visitsAt(c.id)).length], [0, 0], 'no visit');
});

ltest('10 AC-17 tea-only still refused at an Ice-2 centre: shake null with a valid iceId → 400 shake_required; shake and temperature null with a valid iceId → 400 shake_required; nothing written', async () => {
  const c = await iceCenter(ICE2);
  const m = await member([{ center: c, credits: 2 }]);
  const before = await rowCounts(admin, m.id);
  assertCode(await post(m, checkinBody(c, { shake: null }, { iceId: c.ice.withIce })), 400, { ok: false, code: 'shake_required' }, 'no shake, iceId');
  assertCode(await post(m, checkinBody(c, { shake: null, temperature: null }, { iceId: c.ice.noIce })), 400, { ok: false, code: 'shake_required' }, 'no shake, no temperature, iceId');
  assertEquals(diffCounts(before, await rowCounts(admin, m.id)), ZERO, 'nothing written');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-17 (local), fixture wallets, AC-2 reconciliation, cleanup

const strip = (text: string) =>
  text.split('\n').map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, '')).join('\n');
const holds = (stripped: string, digits: string) => new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(stripped);
const phoneRe = (national: string) => `(?:\\+?91|0091|0)?${national}`;

gatewayTest({
  name: 'AC-17 own pool phones/names absent from /tmp/functions.log — every pool member of this file, phone in any form (E.164, 91-, 0091-, trunk-0, national) and display name (local stack only; needs this file\'s accepted check-ins)',
  ignore: !LOCAL,
  fn: async () => {
    assert(holds(strip('{"phone":"+919000061234"}'), phoneRe('9000061234')), 'self-check: matcher finds an E.164 phone');
    assert(!holds(strip('n=290000612345 x'), phoneRe('9000061234')), 'self-check: matcher ignores a longer digit run');
    assert(accepted.size >= 1, 'no check-in of this file was accepted: the log scan would prove nothing');
    assert(filePersonas.length >= 8, `expected this file's pool members (got ${filePersonas.length})`);
    const log = strip(await Deno.readTextFile('/tmp/functions.log'));
    assert(log.trim().length > 0, '/tmp/functions.log is empty');
    for (const p of filePersonas) {
      assert(!holds(log, phoneRe(p.phone.slice(3))), 'functions log holds a pool phone of this file');
      assert(!log.includes(p.displayName), 'functions log holds a pool display name of this file');
    }
  },
});

wtest('fixture wallets 10/5/3 unchanged (seed-fixtures memberships of +91 90000 00001/00002: balance and visits as at file start)', async () => {
  assert(fixtureAtStart, 'start snapshot missing');
  assertEquals(await fixtureWallets(admin), fixtureAtStart);
  assertEquals(fixtureAtStart, ['e2e-center:10:0', 'e2e-center-b:5:0', 'e2e-center:3:0']);
});

wtest('AC-2 reconciliation over this file\'s centers: visits = the accepted check-ins of this file (≥ 14); per center count(debit) = count(visits); every debit has a visit; every visit exactly one −1 debit at its membership; SUM = member_roster.balance; no balance < 0', async () => {
  assert(accepted.size >= MIN_ACCEPTED, `expected ≥ ${MIN_ACCEPTED} accepted check-ins in this file, got ${accepted.size}`);
  const rec = await reconcile(admin, fileCenters.map((c) => c.id));
  assertEquals(rec.visitIds, [...accepted].sort(), 'visits at this file\'s centers = its accepted check-ins');
  assertEquals([rec.visits, rec.debits], [accepted.size, accepted.size], 'count(visits) = count(debits)');
  assertEquals(rec.perCenterMismatch, [], 'per center count(debit) = count(visits)');
  assertEquals(rec.debitsWithoutVisit, 0, 'every debit has a visit_id');
  assertEquals(rec.visitsWithoutOneDebit, [], 'every visit: exactly one ledger row, a −1 debit at its own membership');
  assertEquals(rec.rosterMismatch, [], 'SUM(ledger) = member_roster.balance');
  assertEquals(rec.negative, [], 'no balance below 0');
});

wtest('cleanup: deactivate this run\'s e2e-tmp centers (pool members are never deleted, D-38)', async () => {
  assertEquals(await personas.cleanup(), []);
  const active = await admin.from('centers').select('slug').like('slug', `e2e-tmp-${personas.runId}-%`).eq('is_active', true);
  assertEquals(active.error, null);
  assertEquals(active.data, [], 'no active center of this run is left');
});
