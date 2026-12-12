// 03 step A8: console-admin member + ledger actions (spec API → console-admin actions, Error codes; AC-1..5, 10..13,
// 16, 18, 19, 21, 22, 25, 26 function side; A-40 member race, architect item 6; P-3 conditions 3 and 4).
// Runs on the local stack (ci.yml functions) and, once the builder adds it to regression.yml, hosted dev nightly.
// 0 pin-login calls: sessions come from test-utils/session.ts (5 token verifications: PA, CA, CA2, member, reset target).
// Data (D-38, docs/test-data.md): every user that gets a membership is a member-pool user (+91 90000 6xxxx–9xxxx,
// "E2E Tmp Member <runId> <n>") and is never deleted; memberships only at this run's throwaway centers
// e2e-tmp-<runId>-<n> (deactivated by the cleanup test). No fixture wallet is read or written. Setup writes that are
// not the subject of a case go straight to the service-role SQL functions (A5/A6) so they cost no console-admin
// rate-limit budget (120 calls/min/actor); every subject call goes through console-admin.
// Rate budget (A8 F2): personas.platformAdmin() is the one shared platform admin, and 02 console-admin.test.ts runs
// next to this file (ci.yml: right after it, `-` sorts before `.`; regression.yml: right before it) with ~65 PA
// calls of its own, possibly in the same fixed 60 s window (`console-admin:<actor>`, 120). So this file sends a PA call only
// where the case is about the platform admin (AC-5 not_found / center_inactive, AC-19 PA half, AC-18 guard, A-40 PA
// at Y): 12 PA calls in total. Cases where a center admin at X gets the same result per spec (credits checks, AC-16
// repeats, idempotency_conflict for status/ledger) use CA2, a second pool center admin at X, which also keeps CA
// (≤ 87 calls) and CA2 (88 calls) below 120 each.
// Temporary PINs are fixed literals (TEMP_PINS below): zz-functions-log.test.ts reads the quoted 6-digit literals
// of this file and checks that none reaches the functions log (D-32).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals, assertMatch, assertNotEquals } from 'jsr:@std/assert@1';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { PRIVACY_NOTICE_VERSION } from '../../functions/_shared/members.ts';
import { BCRYPT_COST, isValidPin } from '../../functions/_shared/pin.ts';
import { freshPoolPhone, Personas, POOL_FIRST, POOL_LAST, type Persona, type TmpCenter } from './test-utils/personas.ts';
import { sessionFor, syntheticEmail, type TestSession, userClient } from './test-utils/session.ts';
import { gatewayTest } from './test-utils/gateway.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const FN = `${URL_}/functions/v1/console-admin`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REASON = 'E2E console-admin members test';
/** 90 % of the 40,000-number member pool (spec Test strategy §4). */
const POOL_FAIL_AT = 36_000;

/** Valid temporary PINs sent by this file (literals on purpose, see the header). */
const TEMP_PINS = ['590317', '736204', '281946', '465093', '917528', '302685', '648172', '853920', '129847', '704361'];
/** A member's own PIN (attach / reset cases); must keep verifying after an attach. */
const OLD_PIN = '381604';
const WEAK_PINS = ['123456', '111111'];
let pinSeq = 0;
const tempPin = () => TEMP_PINS[pinSeq++ % TEMP_PINS.length];

const personas = new Personas();
const admin = personas.admin;
let nameSeq = 0;
/** Display name for a membership created through the API ("E2E Tmp Member <runId> <n>", D-38 naming). */
const memberName = () => `E2E Tmp Member ${personas.runId} ${1000 + ++nameSeq}`;

type WithSession = Persona & { s: TestSession };
type Ctx = {
  x: TmpCenter; // active; CA is center_admin here; m is a member here
  y: TmpCenter; // active; nobody of this file holds a role here except pool staff in the attach case
  pa: WithSession;
  ca: WithSession; // pool user (gets an own membership at X in the AC-18 case)
  ca2: WithSession; // second pool center admin at X (no membership): spreads the per-actor rate budget (header)
  m: WithSession & { membershipId: string }; // pool member at X, no role
};
let ctxP: Promise<Ctx> | null = null;
function ctx(): Promise<Ctx> {
  ctxP ??= (async () => {
    const x = await personas.center(true);
    const y = await personas.center(true);
    const with$ = async (p: Persona) => ({ ...p, s: await sessionFor(p.id, admin) });
    const pa = await with$(await personas.platformAdmin());
    const ca = await with$(await personas.poolMember({ role: 'center_admin', centerId: x.id }));
    const ca2 = await with$(await personas.poolMember({ role: 'center_admin', centerId: x.id }));
    const mp = await personas.poolMember();
    const membershipId = await sqlAttach(pa.id, x.id, mp);
    const m = { ...(await with$(mp)), membershipId };
    return { x, y, pa, ca, ca2, m };
  })();
  return ctxP;
}

// ---------------------------------------------------------------------------------------------------------------
// Transport and bookkeeping

// deno-lint-ignore no-explicit-any
type Res = { status: number; body: any; text: string };

async function call(token: string, body: unknown): Promise<Res> {
  const res = await fetch(FN, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text };
}

/** Response texts and idempotency keys of every console-admin call of this file (temp-PIN checks below). */
const sentTexts: string[] = [];
const sentKeys: string[] = [];
/** Pool phones handed to console-admin for new accounts. */
const apiPhones: string[] = [];

async function post(token: string, body: Record<string, unknown>): Promise<Res> {
  if (typeof body.idempotencyKey === 'string') sentKeys.push(body.idempotencyKey);
  const r = await call(token, body);
  sentTexts.push(r.text);
  return r;
}

const key = () => crypto.randomUUID();

/** A-5: lowercase hex SHA-256 of JSON with keys sorted recursively, no whitespace, idempotencyKey/tempPin removed. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function requestHash(body: Record<string, unknown>): Promise<string> {
  const { idempotencyKey: _k, tempPin: _p, ...rest } = body;
  return sha256Hex(canonical(rest));
}

async function freshPhone(): Promise<string> {
  const phone = await freshPoolPhone(admin, apiPhones);
  apiPhones.push(phone);
  return phone;
}

// ---- request bodies (spec API → console-admin actions) ----
function createBody(p: { centerId: string; phone: string; displayName?: string; tempPin?: string; consent?: unknown }) {
  return {
    action: 'member.create_or_attach', idempotencyKey: key(), centerId: p.centerId, displayName: p.displayName ?? memberName(),
    phone: p.phone, tempPin: p.tempPin ?? tempPin(), consent: 'consent' in p ? p.consent : true,
  } as Record<string, unknown>;
}
const renameBody = (membershipId: string, displayName: string) =>
  ({ action: 'member.update_name', idempotencyKey: key(), membershipId, displayName }) as Record<string, unknown>;
const statusBody = (action: 'member.pause' | 'member.resume', membershipId: string, reason: unknown = REASON) =>
  ({ action, idempotencyKey: key(), membershipId, reason }) as Record<string, unknown>;
const grantBody = (membershipId: string, credits: unknown, orderId: unknown) =>
  ({ action: 'ledger.grant', idempotencyKey: key(), membershipId, credits, orderId }) as Record<string, unknown>;
const obBody = (membershipId: string, credits: unknown, reason: unknown = REASON) =>
  ({ action: 'ledger.opening_balance', idempotencyKey: key(), membershipId, credits, reason }) as Record<string, unknown>;
const voidBody = (entryId: string, reason: unknown = REASON) =>
  ({ action: 'ledger.void', idempotencyKey: key(), entryId, reason }) as Record<string, unknown>;

let orderSeq = 0;
const orderId = (tag = 'O') => `E2E-${tag}-${personas.runId}-${++orderSeq}`;

// ---- setup through the service-role SQL functions (not the subject of any case) ----
// deno-lint-ignore no-explicit-any
async function rpcOk(fn: string, args: Record<string, unknown>): Promise<any> {
  const r = await admin.rpc(fn, { p_request_id: key(), p_request_hash: await sha256Hex(key()), ...args });
  if (r.error || r.data?.ok !== true) throw new Error(`setup ${fn}: ${r.error?.code ?? JSON.stringify(r.data)}`);
  return r.data;
}
async function sqlAttach(actor: string, centerId: string, p: Persona, displayName = p.displayName): Promise<string> {
  const d = await rpcOk('admin_create_or_attach_member', {
    p_actor: actor, p_center_id: centerId, p_phone_e164: p.phone, p_display_name: displayName, p_consent: true,
    p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
  });
  return d.membershipId as string;
}
const sqlGrant = (actor: string, membershipId: string, credits: number, order = orderId('S')) =>
  rpcOk('admin_record_grant', { p_actor: actor, p_membership_id: membershipId, p_credits: credits, p_order_ref: order });
const sqlOpening = (actor: string, membershipId: string, credits: number) =>
  rpcOk('admin_record_opening_balance', { p_actor: actor, p_membership_id: membershipId, p_credits: credits, p_reason: REASON });
const sqlVoid = (actor: string, entryId: string) => rpcOk('admin_void_entry', { p_actor: actor, p_entry_id: entryId, p_reason: REASON });
const sqlStatus = (actor: string, membershipId: string, status: 'paused' | 'active') =>
  rpcOk('admin_set_membership_status', { p_actor: actor, p_membership_id: membershipId, p_status: status, p_reason: REASON });

// ---- reads (service role) ----
async function count(table: string, eq: Record<string, string>): Promise<number> {
  let q = admin.from(table).select('*', { count: 'exact', head: true });
  for (const [k, v] of Object.entries(eq)) q = q.eq(k, v);
  const { count: n, error } = await q;
  if (error) throw new Error(`count ${table}: ${error.message}`);
  return n ?? -1;
}
const auditCount = (k: string) => count('audit_events', { request_id: k });

async function auditFor(k: string) {
  const { data, error } = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id')
    .eq('request_id', k);
  if (error) throw new Error(`audit read: ${error.message}`);
  return data;
}

/** Ids of GoTrue users whose phone is `e164` (GoTrue stores it without the leading +). */
async function authIdsByPhone(e164: string): Promise<string[]> {
  const want = e164.replace(/^\+/, '');
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`listUsers: ${error.message}`);
    for (const u of data.users) if ((u.phone ?? '').replace(/^\+/, '') === want) ids.push(u.id);
    if (data.users.length < 1000) return ids;
  }
}

async function profileIdsByPhone(phone: string): Promise<string[]> {
  const { data, error } = await admin.from('profiles').select('id').eq('phone_e164', phone);
  if (error) throw new Error(`profiles read: ${error.message}`);
  return (data ?? []).map((r) => r.id as string);
}

async function pinRow(userId: string) {
  const { data, error } = await admin.from('auth_pins')
    .select('pin_hash, must_change_pin, failed_attempts, locked_until').eq('user_id', userId).single();
  if (error) throw new Error(`auth_pins read: ${error.message}`);
  return data as { pin_hash: string; must_change_pin: boolean; failed_attempts: number; locked_until: string | null };
}

async function membershipsOf(userId: string) {
  const { data, error } = await admin.from('center_memberships')
    .select('id, user_id, center_id, phone_e164, display_name, status, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by')
    .eq('user_id', userId).order('created_at');
  if (error) throw new Error(`center_memberships read: ${error.message}`);
  return data;
}

async function membership(id: string) {
  const { data, error } = await admin.from('center_memberships').select('display_name, status').eq('id', id).single();
  if (error) throw new Error(`center_memberships read: ${error.message}`);
  return data as { display_name: string; status: string };
}

async function ledger(membershipId: string) {
  const { data, error } = await admin.from('credit_ledger')
    .select('id, entry_type, quantity, subscription_id, voids_entry_id, order_ref').eq('membership_id', membershipId);
  if (error) throw new Error(`credit_ledger read: ${error.message}`);
  return data as { id: string; entry_type: string; quantity: number; subscription_id: string | null; voids_entry_id: string | null; order_ref: string | null }[];
}
const sum = async (membershipId: string) => (await ledger(membershipId)).reduce((a, e) => a + e.quantity, 0);

async function activeRoles(userId: string) {
  const { data, error } = await admin.from('role_assignments').select('role, center_id').eq('user_id', userId).is('revoked_at', null);
  if (error) throw new Error(`role_assignments read: ${error.message}`);
  return data;
}

/** Serialised row/body must hold no temporary PIN, phone (national digits), display name or bcrypt hash. */
function assertNoPersonalData(text: string, s: { pin?: string; phone?: string; name?: string }, label: string) {
  if (s.pin) assert(!text.includes(s.pin), `${label}: holds the temporary PIN`);
  if (s.phone) assert(!text.includes(s.phone.slice(3)), `${label}: holds the phone`);
  if (s.name) assert(!text.includes(s.name), `${label}: holds the display name`);
  assert(!/\$2[aby]\$/.test(text), `${label}: holds a bcrypt hash`);
}

function assertCode(r: Res, status: number, body: Record<string, unknown>, label: string) {
  assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
  assertEquals(r.body, body, label);
}

// ---------------------------------------------------------------------------------------------------------------

gatewayTest('self-check (no network): TEMP_PINS and OLD_PIN pass isValidPin, WEAK_PINS do not; pool bounds', () => {
  for (const p of [...TEMP_PINS, OLD_PIN]) assert(isValidPin(p), `${p} must be a valid PIN`);
  for (const p of WEAK_PINS) assert(!isValidPin(p), `${p} must be weak`);
  assertEquals([POOL_FIRST, POOL_LAST], ['+919000060000', '+919000099999']);
  assertEquals(PRIVACY_NOTICE_VERSION, 'r1-draft');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-1 / AC-2: member.create_or_attach happy paths

gatewayTest('AC-1 create: GoTrue user + BCRYPT_COST hash — CA adds a new pool phone → 200 {ok,userId,membershipId,existingAccount:false}; must_change_pin; membership with consent (time, actor, role, PRIVACY_NOTICE_VERSION); 1 member.created row without PIN/phone/name; A-5 hash (tempPin excluded, consent included); replay with another tempPin → stored body, still 1 GoTrue user', async () => {
  const c = await ctx();
  const phone = await freshPhone();
  const displayName = memberName();
  const pin = tempPin();
  const body = createBody({ centerId: c.x.id, phone, displayName, tempPin: pin });
  const r = await post(c.ca.s.accessToken, body);
  assertEquals(r.status, 200, r.text.slice(0, 200));
  assertMatch(String(r.body?.userId), UUID_RE);
  assertMatch(String(r.body?.membershipId), UUID_RE);
  const userId = r.body.userId as string;
  const membershipId = r.body.membershipId as string;
  assertEquals(r.body, { ok: true, userId, membershipId, existingAccount: false });

  // GoTrue: the 01 sequence (phone confirmed, synthetic .invalid email confirmed), exactly one user for the phone
  const u = await admin.auth.admin.getUserById(userId);
  assertEquals(u.error, null);
  assertEquals((u.data.user?.phone ?? '').replace(/^\+/, ''), phone.slice(1), 'GoTrue phone');
  assertEquals(u.data.user?.email, syntheticEmail(userId), 'synthetic email');
  assert(u.data.user?.phone_confirmed_at, 'phone confirmed');
  assert(u.data.user?.email_confirmed_at, 'email confirmed');
  assertEquals(await authIdsByPhone(phone), [userId], 'exactly one GoTrue user for the phone');

  const prof = await admin.from('profiles').select('display_name, phone_e164').eq('id', userId).single();
  assertEquals(prof.data, { display_name: displayName, phone_e164: phone });
  const pins = await pinRow(userId);
  assert(bcrypt.compareSync(pin, pins.pin_hash), 'stored hash verifies the temporary PIN');
  assertEquals(bcrypt.getRounds(pins.pin_hash), BCRYPT_COST, 'bcrypt cost = BCRYPT_COST (D-26)');
  assertEquals([pins.must_change_pin, pins.failed_attempts, pins.locked_until], [true, 0, null]);

  assertEquals(await membershipsOf(userId), [{
    id: membershipId, user_id: userId, center_id: c.x.id, phone_e164: phone, display_name: displayName, status: 'active',
    consent_confirmed_by: c.ca.id, consent_actor_role: 'center_admin', consent_notice_version: PRIVACY_NOTICE_VERSION,
    created_by: c.ca.id,
  }]);
  const consentAt = await admin.from('center_memberships').select('consent_confirmed_at').eq('id', membershipId).single();
  assert(consentAt.data?.consent_confirmed_at, 'consent time recorded');
  assertEquals(await activeRoles(userId), [], 'a member gets no role');

  const audit = await auditFor(body.idempotencyKey as string);
  assertEquals(audit, [{
    actor_id: c.ca.id, actor_role: 'center_admin', action: 'member.created', object_type: 'membership', object_id: membershipId,
    center_id: c.x.id, reason: null, before: null,
    after: {
      user_id: userId, center_id: c.x.id, status: 'active', new_account: true, must_change_pin: true, consent_confirmed: true,
      notice_version: PRIVACY_NOTICE_VERSION,
    },
    request_id: body.idempotencyKey,
  }]);
  assertNoPersonalData(JSON.stringify(audit), { pin, phone, name: displayName }, 'audit row');

  const idem = await admin.from('idempotency_keys').select('action, request_hash, response')
    .eq('actor_id', c.ca.id).eq('key', body.idempotencyKey as string);
  assertEquals(idem.error, null);
  assertEquals(idem.data?.length, 1, '1 idempotency row');
  assertEquals(idem.data![0].action, 'member.create_or_attach');
  assertEquals(idem.data![0].request_hash, await requestHash(body), 'A-5 hash: tempPin excluded, consent included');
  assertNotEquals(await requestHash(body), await requestHash({ ...body, consent: undefined }), 'self-check: consent changes the hash');
  assertEquals(idem.data![0].response, r.body, 'stored response = returned body');
  assertNoPersonalData(JSON.stringify(idem.data![0].response), { pin }, 'stored response');

  const again = await post(c.ca.s.accessToken, { ...body, tempPin: tempPin() });
  assertEquals([again.status, again.body], [200, r.body], 'replay with another tempPin → stored response (A-5)');
  assertEquals(await authIdsByPhone(phone), [userId], 'the replay created no second GoTrue user');
  assertEquals(await auditCount(body.idempotencyKey as string), 1, 'still 1 audit row');
  assert(bcrypt.compareSync(pin, (await pinRow(userId)).pin_hash), 'the first request\'s temporary PIN is the stored one');
});

gatewayTest('AC-2 attach: no GoTrue user — existing account (pool user, staff at Y, own PIN, 2 failed attempts) → membership at X with the typed name; profile name, PIN, must_change_pin and lockout unchanged; existingAccount:true and nothing about Y; 1 member.attached row', async () => {
  const c = await ctx();
  const u = await personas.poolMember({ role: 'staff', centerId: c.y.id, pinHash: bcrypt.hashSync(OLD_PIN, BCRYPT_COST) });
  const lock = await admin.from('auth_pins').update({ failed_attempts: 2 }).eq('user_id', u.id);
  assertEquals(lock.error, null);
  const before = await pinRow(u.id);
  const typed = memberName();
  const pin = tempPin();
  const body = createBody({ centerId: c.x.id, phone: u.phone, displayName: typed, tempPin: pin });
  const r = await post(c.ca.s.accessToken, body);
  assertEquals(r.status, 200, r.text.slice(0, 200));
  assertMatch(String(r.body?.membershipId), UUID_RE);
  const membershipId = r.body.membershipId as string;
  assertEquals(r.body, { ok: true, userId: u.id, membershipId, existingAccount: true }, 'exact body: nothing about Y');

  assertEquals(await pinRow(u.id), before, 'auth_pins unchanged (hash, must_change_pin, counters)');
  assert(bcrypt.compareSync(OLD_PIN, before.pin_hash), 'own PIN still verifies');
  assert(!bcrypt.compareSync(pin, before.pin_hash), 'temporary PIN discarded');
  const prof = await admin.from('profiles').select('display_name').eq('id', u.id).single();
  assertEquals(prof.data, { display_name: u.displayName }, 'profiles.display_name unchanged (O-1)');
  assertEquals(await authIdsByPhone(u.phone), [u.id], 'no new GoTrue user');
  assertEquals(await activeRoles(u.id), [{ role: 'staff', center_id: c.y.id }], 'roles unchanged');
  assertEquals(await membershipsOf(u.id), [{
    id: membershipId, user_id: u.id, center_id: c.x.id, phone_e164: u.phone, display_name: typed, status: 'active',
    consent_confirmed_by: c.ca.id, consent_actor_role: 'center_admin', consent_notice_version: PRIVACY_NOTICE_VERSION,
    created_by: c.ca.id,
  }]);

  const audit = await auditFor(body.idempotencyKey as string);
  assertEquals(audit, [{
    actor_id: c.ca.id, actor_role: 'center_admin', action: 'member.attached', object_type: 'membership', object_id: membershipId,
    center_id: c.x.id, reason: null, before: null,
    after: {
      user_id: u.id, center_id: c.x.id, status: 'active', existing_account: true, consent_confirmed: true,
      notice_version: PRIVACY_NOTICE_VERSION,
    },
    request_id: body.idempotencyKey,
  }]);
  assertNoPersonalData(JSON.stringify(audit), { pin, phone: u.phone, name: typed }, 'audit row');
  assertNoPersonalData(JSON.stringify(audit), { name: u.displayName }, 'audit row (profile name)');
});

// ---------------------------------------------------------------------------------------------------------------
// member.create_or_attach refusals: nothing written, no GoTrue user

gatewayTest('weak_pin on attach (and on create): tempPin 123456 / 111111 → 400 weak_pin; new phone: no GoTrue user, no profile; existing account: no membership; nothing written', async () => {
  const c = await ctx();
  const existing = await personas.poolMember();
  for (const weak of WEAK_PINS) {
    const phone = await freshPhone();
    const b1 = createBody({ centerId: c.x.id, phone, tempPin: weak });
    assertCode(await post(c.ca.s.accessToken, b1), 400, { ok: false, code: 'weak_pin' }, `new phone ${weak}`);
    assertEquals(await authIdsByPhone(phone), [], `new phone ${weak}: no GoTrue user`);
    assertEquals(await profileIdsByPhone(phone), [], `new phone ${weak}: no profile`);
    assertEquals(await auditCount(b1.idempotencyKey as string), 0, `new phone ${weak}: no audit row`);
    assertEquals(await count('idempotency_keys', { actor_id: c.ca.id, key: b1.idempotencyKey as string }), 0, `new phone ${weak}: no idempotency row`);

    const b2 = createBody({ centerId: c.x.id, phone: existing.phone, tempPin: weak });
    assertCode(await post(c.ca.s.accessToken, b2), 400, { ok: false, code: 'weak_pin' }, `existing account ${weak}`);
    assertEquals(await membershipsOf(existing.id), [], `existing account ${weak}: no membership`);
    assertEquals(await auditCount(b2.idempotencyKey as string), 0, `existing account ${weak}: no audit row`);
  }
});

gatewayTest('AC-3 consent false/missing → 400, 0 GoTrue users — consent false, missing, "true", 1, null → 400 consent_required before any SQL or GoTrue call; new phone: no GoTrue user, no profile; existing account: no membership; no audit or idempotency row', async () => {
  const c = await ctx();
  const variants: [string, Record<string, unknown>][] = [
    ['false', { consent: false }], ['"true" (string)', { consent: 'true' }], ['1', { consent: 1 }], ['null', { consent: null }],
  ];
  const cases: [string, Record<string, unknown>][] = [];
  for (const [label, v] of variants) cases.push([label, { ...createBody({ centerId: c.x.id, phone: await freshPhone() }), ...v }]);
  const missing = createBody({ centerId: c.x.id, phone: await freshPhone() });
  delete missing.consent;
  cases.push(['missing', missing]);
  for (const [label, body] of cases) {
    assertCode(await post(c.ca.s.accessToken, body), 400, { ok: false, code: 'consent_required' }, `consent ${label}`);
    assertEquals(await authIdsByPhone(body.phone as string), [], `consent ${label}: no GoTrue user`);
    assertEquals(await profileIdsByPhone(body.phone as string), [], `consent ${label}: no profile`);
    assertEquals(await auditCount(body.idempotencyKey as string), 0, `consent ${label}: no audit row`);
    assertEquals(await count('idempotency_keys', { actor_id: c.ca.id, key: body.idempotencyKey as string }), 0, `consent ${label}: no idempotency row`);
  }
  const existing = await personas.poolMember();
  const ex = createBody({ centerId: c.x.id, phone: existing.phone, consent: false });
  assertCode(await post(c.ca.s.accessToken, ex), 400, { ok: false, code: 'consent_required' }, 'existing account, consent false');
  assertEquals(await membershipsOf(existing.id), [], 'existing account: no membership');
});

gatewayTest('AC-5 forbidden → 0 GoTrue users — CA at a center without the role, member → 403 forbidden; PA at an unknown center → 404 not_found; PA at an inactive center → 409 center_inactive; no GoTrue user, no profile, nothing written', async () => {
  const c = await ctx();
  const off = await personas.center(false);
  const cases: [string, string, string, number, string][] = [
    ['center admin at Y (no role there)', c.ca.s.accessToken, c.y.id, 403, 'forbidden'],
    ['member', c.m.s.accessToken, c.x.id, 403, 'forbidden'],
    ['platform admin, unknown center', c.pa.s.accessToken, crypto.randomUUID(), 404, 'not_found'],
    ['platform admin, inactive center', c.pa.s.accessToken, off.id, 409, 'center_inactive'],
  ];
  for (const [label, token, centerId, status, code] of cases) {
    const phone = await freshPhone();
    const body = createBody({ centerId, phone });
    assertCode(await post(token, body), status, { ok: false, code }, label);
    assertEquals(await authIdsByPhone(phone), [], `${label}: no GoTrue user`);
    assertEquals(await profileIdsByPhone(phone), [], `${label}: no profile`);
    assertEquals(await auditCount(body.idempotencyKey as string), 0, `${label}: no audit row`);
  }
});

gatewayTest('AC-19 center_inactive at throwaway center — after deactivation every 03 write there: platform admin → 409 center_inactive, center admin (role there) → 403 forbidden; nothing written, no GoTrue user', async () => {
  const c = await ctx();
  const z = await personas.center(true);
  const ra = await admin.from('role_assignments').insert({ user_id: c.ca.id, role: 'center_admin', center_id: z.id });
  assertEquals(ra.error, null, 'CA gets center_admin at Z');
  const mem = await personas.poolMember();
  const mid = await sqlAttach(c.pa.id, z.id, mem);
  const g = await sqlGrant(c.pa.id, mid, 5);
  const before = await ledger(mid);
  const deact = await admin.from('centers').update({ is_active: false }).eq('id', z.id);
  assertEquals(deact.error, null, 'Z deactivated');

  for (const [label, token, status, code] of [
    ['platform admin', c.pa.s.accessToken, 409, 'center_inactive'],
    ['center admin', c.ca.s.accessToken, 403, 'forbidden'],
  ] as const) {
    const phone = await freshPhone();
    const bodies: [string, Record<string, unknown>][] = [
      ['member.create_or_attach', createBody({ centerId: z.id, phone })],
      ['member.update_name', renameBody(mid, memberName())],
      ['member.pause', statusBody('member.pause', mid)],
      ['ledger.grant', grantBody(mid, 5, orderId('Z'))],
      ['ledger.opening_balance', obBody(mid, 5)],
      ['ledger.void', voidBody(g.entryId)],
    ];
    for (const [action, body] of bodies) {
      assertCode(await post(token, body), status, { ok: false, code }, `${label} ${action}`);
      assertEquals(await auditCount(body.idempotencyKey as string), 0, `${label} ${action}: no audit row`);
    }
    assertEquals(await authIdsByPhone(phone), [], `${label}: no GoTrue user`);
  }
  assertEquals(await ledger(mid), before, 'no ledger row written');
  assertEquals(await membership(mid), { display_name: mem.displayName, status: 'active' }, 'membership unchanged');
});

// ---------------------------------------------------------------------------------------------------------------
// P-3 condition (4): credits are checked before any SQL call

gatewayTest('credits 2.5 / "30" → invalid_quantity, no SQL — and null, missing, 0, 101 (grant), 201 (opening balance), 2147483648 (out of int4) → 400 invalid_quantity, never 500; on an unknown membershipId (SQL would answer not_found), so no SQL call; nothing stored', async () => {
  const c = await ctx();
  const unknown = crypto.randomUUID();
  const bad: [string, unknown][] = [['2.5', 2.5], ['"30"', '30'], ['null', null], ['2147483648', 2147483648], ['0', 0]];
  const cases: [string, Record<string, unknown>][] = [];
  for (const [label, credits] of [...bad, ['101', 101]] as [string, unknown][]) {
    cases.push([`grant credits ${label}`, grantBody(unknown, credits, orderId('Q'))]);
  }
  for (const [label, credits] of [...bad, ['201', 201]] as [string, unknown][]) {
    cases.push([`opening balance credits ${label}`, obBody(unknown, credits)]);
  }
  const noCredits = grantBody(unknown, 1, orderId('Q'));
  delete noCredits.credits;
  cases.push(['grant credits missing', noCredits]);
  for (const [label, body] of cases) {
    assertCode(await post(c.ca2.s.accessToken, body), 400, { ok: false, code: 'invalid_quantity' }, label);
    assertEquals(await count('idempotency_keys', { actor_id: c.ca2.id, key: body.idempotencyKey as string }), 0, `${label}: no idempotency row`);
  }
  // guard: the same unknown membership with valid credits reaches SQL and is not_found (CA2: an unknown membership
  // is not_found before any center check, as for the platform admin; CA2 instead of PA = rate budget, header)
  assertCode(await post(c.ca2.s.accessToken, grantBody(unknown, 5, orderId('Q'))), 404, { ok: false, code: 'not_found' }, 'valid credits, unknown membership');
});

gatewayTest('credits 2147483648 (out of int4) → 400 invalid_quantity, not 500, no SQL call — on a real membership, grant and opening balance; ledger unchanged', async () => {
  const c = await ctx();
  const before = await ledger(c.m.membershipId);
  for (const body of [grantBody(c.m.membershipId, 2147483648, orderId('I')), obBody(c.m.membershipId, 2147483648)]) {
    assertCode(await post(c.ca2.s.accessToken, body), 400, { ok: false, code: 'invalid_quantity' }, `${body.action} 2147483648`);
    assertEquals(await count('idempotency_keys', { actor_id: c.ca2.id, key: body.idempotencyKey as string }), 0, `${body.action}: no idempotency row`);
  }
  assertEquals(await ledger(c.m.membershipId), before, 'ledger unchanged');
});

// ---------------------------------------------------------------------------------------------------------------
// Spec API → Error codes: HTTP status per code

gatewayTest('status code per error code (spec API → Error codes): consent_required 400, invalid_quantity 400, invalid_order_id 400, already_member 409 + membershipId, order_id_taken 409 + orderId, opening_balance_exists 409, already_voided 409, not_voidable 409, no_change 409, reason_required 400, invalid_name 400, invalid_request 400, not_found 404, forbidden 403; ok bodies per action', async () => {
  const c = await ctx();
  const mem = await personas.poolMember();
  const mid = await sqlAttach(c.pa.id, c.x.id, mem);
  const ob = await sqlOpening(c.pa.id, mid, 10);
  const taken = orderId('SC');
  const g = await sqlGrant(c.pa.id, mid, 5, taken);

  // ok bodies (spec M2 Response column)
  const v = await post(c.ca.s.accessToken, voidBody(g.entryId));
  assertEquals(v.status, 200, v.text.slice(0, 200));
  assertEquals(v.body, { ok: true, entryId: v.body.entryId, voidedEntryId: g.entryId, balance: 10 }, 'ledger.void ok body');
  const gr = await post(c.ca.s.accessToken, grantBody(mid, 7, orderId('SC')));
  assertEquals(gr.status, 200, gr.text.slice(0, 200));
  assertEquals(gr.body, { ok: true, entryId: gr.body.entryId, subscriptionId: gr.body.subscriptionId, balance: 17 }, 'ledger.grant ok body');
  const newName = memberName();
  assertCode(await post(c.ca.s.accessToken, renameBody(mid, newName)), 200, { ok: true, membershipId: mid }, 'member.update_name ok body');
  assertCode(await post(c.ca.s.accessToken, statusBody('member.pause', mid)), 200, { ok: true, membershipId: mid, status: 'paused' }, 'member.pause ok body');
  assertCode(await post(c.ca.s.accessToken, statusBody('member.resume', mid)), 200, { ok: true, membershipId: mid, status: 'active' }, 'member.resume ok body');

  // AC-11: the void above freed `taken`, so it can be recorded again; the case below then hits the live ID.
  const retake = await post(c.ca.s.accessToken, grantBody(mid, 3, taken));
  assertEquals(retake.status, 200, `re-record a voided order ID (AC-11): ${retake.text.slice(0, 200)}`);

  // A8 F1: no `reason` key at all (voidBody(…, undefined) would take the REASON default and succeed).
  const voidNoReason = voidBody(ob.entryId);
  delete voidNoReason.reason;
  assert(!('reason' in voidNoReason), 'self-check: the void body has no reason');

  const cases: [string, string, Record<string, unknown>, number, Record<string, unknown>][] = [
    ['consent_required', c.ca.s.accessToken, createBody({ centerId: c.x.id, phone: await freshPhone(), consent: false }), 400, { ok: false, code: 'consent_required' }],
    ['invalid_quantity', c.ca.s.accessToken, grantBody(mid, 0, orderId('SC')), 400, { ok: false, code: 'invalid_quantity' }],
    ['invalid_order_id (empty)', c.ca.s.accessToken, grantBody(mid, 5, '   '), 400, { ok: false, code: 'invalid_order_id' }],
    ['invalid_order_id (65 chars)', c.ca.s.accessToken, grantBody(mid, 5, 'E'.repeat(65)), 400, { ok: false, code: 'invalid_order_id' }],
    ['already_member', c.ca.s.accessToken, createBody({ centerId: c.x.id, phone: c.m.phone }), 409, { ok: false, code: 'already_member', membershipId: c.m.membershipId }],
    ['order_id_taken (live ID, other case, padded)', c.ca.s.accessToken, grantBody(mid, 5, `  ${taken.toLowerCase()}  `), 409, { ok: false, code: 'order_id_taken', orderId: taken.toLowerCase() }],
    ['opening_balance_exists', c.ca.s.accessToken, obBody(mid, 5), 409, { ok: false, code: 'opening_balance_exists' }],
    ['already_voided', c.ca.s.accessToken, voidBody(g.entryId), 409, { ok: false, code: 'already_voided' }],
    ['not_voidable (a void entry)', c.ca.s.accessToken, voidBody(v.body.entryId), 409, { ok: false, code: 'not_voidable' }],
    ['no_change (rename to the same name)', c.ca.s.accessToken, renameBody(mid, newName), 409, { ok: false, code: 'no_change' }],
    ['no_change (resume an active membership)', c.ca.s.accessToken, statusBody('member.resume', mid), 409, { ok: false, code: 'no_change' }],
    ['reason_required (pause, no reason)', c.ca.s.accessToken, statusBody('member.pause', mid, null), 400, { ok: false, code: 'reason_required' }],
    ['reason_required (opening balance, 2 chars)', c.ca.s.accessToken, obBody(mid, 5, 'ab'), 400, { ok: false, code: 'reason_required' }],
    ['reason_required (void, missing)', c.ca.s.accessToken, voidNoReason, 400, { ok: false, code: 'reason_required' }],
    ['invalid_name (1 char)', c.ca.s.accessToken, renameBody(mid, 'x'), 400, { ok: false, code: 'invalid_name' }],
    ['invalid_request (membershipId not a uuid)', c.ca.s.accessToken, renameBody('not-a-uuid', memberName()), 400, { ok: false, code: 'invalid_request' }],
    ['invalid_request (entryId not a uuid)', c.ca.s.accessToken, voidBody('not-a-uuid'), 400, { ok: false, code: 'invalid_request' }],
    ['not_found (unknown membership)', c.ca.s.accessToken, statusBody('member.pause', crypto.randomUUID()), 404, { ok: false, code: 'not_found' }],
    ['not_found (unknown entry)', c.ca.s.accessToken, voidBody(crypto.randomUUID()), 404, { ok: false, code: 'not_found' }],
    ['forbidden (member calls ledger.grant)', c.m.s.accessToken, grantBody(mid, 5, orderId('SC')), 403, { ok: false, code: 'forbidden' }],
  ];
  for (const [label, token, body, status, want] of cases) {
    assertCode(await post(token, body), status, want, label);
    assertEquals(await auditCount(body.idempotencyKey as string), 0, `${label}: no audit row`);
  }
  assertEquals(await sum(mid), 20, 'balance after OB 10 + grant 5 − void 5 + grant 7 + grant 3');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-16: 5× sequential + 5× concurrent, same key and body, per action

async function fiveTimes(token: string, body: Record<string, unknown>, mode: 'sequential' | 'concurrent'): Promise<Res> {
  const rs: Res[] = [];
  if (mode === 'sequential') for (let i = 0; i < 5; i++) rs.push(await post(token, body));
  else rs.push(...(await Promise.all(Array.from({ length: 5 }, () => post(token, body)))));
  const label = `${body.action} ${mode}`;
  assertEquals(rs[0].status, 200, `${label}: first status (${rs.map((r) => r.text.slice(0, 80)).join(' | ')})`);
  for (const [i, r] of rs.entries()) assertEquals([r.status, r.body], [rs[0].status, rs[0].body], `${label}: call ${i + 1} identical`);
  assertEquals(await auditCount(body.idempotencyKey as string), 1, `${label}: exactly 1 audit row`);
  return rs[0];
}

gatewayTest('AC-16 5× sequential + 5× concurrent per action: member.create_or_attach (new pool phone) → identical bodies, 1 GoTrue user, 1 profile, 1 membership, 1 audit row', async () => {
  const c = await ctx();
  for (const mode of ['sequential', 'concurrent'] as const) {
    const phone = await freshPhone();
    const r = await fiveTimes(c.ca.s.accessToken, createBody({ centerId: c.x.id, phone }), mode);
    assertEquals(r.body.existingAccount, false, `${mode}: the stored response is the creating one`);
    assertEquals(await authIdsByPhone(phone), [r.body.userId], `${mode}: exactly 1 GoTrue user for the phone`);
    assertEquals(await profileIdsByPhone(phone), [r.body.userId], `${mode}: 1 profile`);
    assertEquals((await membershipsOf(r.body.userId)).map((x) => x.id), [r.body.membershipId], `${mode}: 1 membership`);
  }
});

gatewayTest('AC-16 5× sequential + 5× concurrent per action: member.update_name, member.pause, member.resume → identical bodies, 1 audit row per key, 1 status-change row per pause/resume key', async () => {
  const c = await ctx();
  const mem = await personas.poolMember();
  const mid = await sqlAttach(c.pa.id, c.x.id, mem);
  for (const mode of ['sequential', 'concurrent'] as const) {
    const name = memberName();
    await fiveTimes(c.ca2.s.accessToken, renameBody(mid, name), mode); // CA2: rate budget (header)
    assertEquals((await membership(mid)).display_name, name, `${mode}: renamed`);
    for (const [action, status] of [['member.pause', 'paused'], ['member.resume', 'active']] as const) {
      const body = statusBody(action, mid);
      await fiveTimes(c.ca2.s.accessToken, body, mode); // CA2: keeps CA and PA under 120 calls/min (header)
      assertEquals((await membership(mid)).status, status, `${mode} ${action}: status`);
      assertEquals(await count('membership_status_changes', { request_id: body.idempotencyKey as string }), 1, `${mode} ${action}: 1 status-change row`);
    }
  }
  assertEquals(await count('membership_status_changes', { membership_id: mid }), 4, '4 status-change rows in total');
  assertEquals(await ledger(mid), [], 'credits untouched');
});

gatewayTest('AC-16 5× sequential + 5× concurrent per action: ledger.grant, ledger.opening_balance, ledger.void → identical bodies; 1 entry, ≤ 1 subscription, 1 notes row, 1 audit row per key', async () => {
  const c = await ctx();
  const mem = await personas.poolMember();
  const mid = await sqlAttach(c.pa.id, c.x.id, mem);
  // CA2 (center admin at X) instead of PA: same results per spec, rate budget (header)
  for (const mode of ['sequential', 'concurrent'] as const) {
    // grant: 1 entry + 1 subscription
    const n0 = (await ledger(mid)).length;
    const order = orderId('ID');
    const g = await fiveTimes(c.ca2.s.accessToken, grantBody(mid, 4, order), mode);
    assertEquals((await ledger(mid)).length, n0 + 1, `${mode} grant: 1 entry`);
    assertEquals(await count('subscriptions', { membership_id: mid, order_ref: order }), 1, `${mode} grant: 1 subscription`);
    assertEquals(await count('credit_ledger', { subscription_id: g.body.subscriptionId }), 1, `${mode} grant: 1 entry for the subscription`);

    // opening balance: 1 entry, no subscription
    const s0 = await count('subscriptions', { membership_id: mid });
    const ob = obBody(mid, 6);
    const o = await fiveTimes(c.ca2.s.accessToken, ob, mode);
    assertEquals((await ledger(mid)).length, n0 + 2, `${mode} opening balance: 1 entry`);
    assertEquals(await count('subscriptions', { membership_id: mid }), s0, `${mode} opening balance: no subscription`);
    assertEquals(await count('credit_ledger_notes', { request_id: ob.idempotencyKey as string }), 1, `${mode} opening balance: 1 notes row`);

    // void (of the grant): 1 void entry, no subscription
    const vb = voidBody(g.body.entryId);
    await fiveTimes(c.ca2.s.accessToken, vb, mode);
    assertEquals((await ledger(mid)).length, n0 + 3, `${mode} void: 1 entry`);
    assertEquals(await count('credit_ledger', { voids_entry_id: g.body.entryId }), 1, `${mode} void: 1 void row`);
    assertEquals(await count('subscriptions', { membership_id: mid }), s0, `${mode} void: no subscription`);
    assertEquals(await count('credit_ledger_notes', { request_id: vb.idempotencyKey as string }), 1, `${mode} void: 1 notes row`);

    // free the opening balance for the next mode (one live per membership)
    await sqlVoid(c.pa.id, o.body.entryId);
  }
  assertEquals(await sum(mid), 0, 'every entry of this case was voided');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-18 (D-41): own membership

gatewayTest('AC-18 own membership → 403 — CA with a membership at X (attached by PA): grant, opening balance, void, pause, resume, rename on it → forbidden, nothing written; PA on the same membership → ok (guard)', async () => {
  const c = await ctx();
  const own = await sqlAttach(c.pa.id, c.x.id, c.ca);
  const guard = await post(c.pa.s.accessToken, grantBody(own, 5, orderId('OWN')));
  assertEquals(guard.status, 200, `another admin grants on it (guard): ${guard.text.slice(0, 200)}`);
  const before = await ledger(own);
  const cases: [string, Record<string, unknown>][] = [
    ['ledger.grant', grantBody(own, 5, orderId('OWN'))],
    ['ledger.opening_balance', obBody(own, 5)],
    ['ledger.void', voidBody(guard.body.entryId)],
    ['member.pause', statusBody('member.pause', own)],
    ['member.resume', statusBody('member.resume', own)],
    ['member.update_name', renameBody(own, memberName())],
  ];
  for (const [label, body] of cases) {
    assertCode(await post(c.ca.s.accessToken, body), 403, { ok: false, code: 'forbidden' }, `own ${label}`);
    assertEquals(await auditCount(body.idempotencyKey as string), 0, `own ${label}: no audit row`);
  }
  assertEquals(await ledger(own), before, 'ledger unchanged');
  assertEquals(await membership(own), { display_name: c.ca.displayName, status: 'active' }, 'membership unchanged');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-25, AC-21, AC-22: member reads

gatewayTest('AC-25 SUM = sum of response deltas — OB 20, grant 10, grant 7, void of the 10 through console-admin: each response balance = running SUM; final SUM = roster balance (CA session) = my_memberships balance (member session)', async () => {
  const c = await ctx();
  const mid = c.m.membershipId;
  const start = await sum(mid);
  let expected = start;
  const step = async (body: Record<string, unknown>, delta: number, label: string) => {
    const r = await post(c.ca.s.accessToken, body);
    assertEquals(r.status, 200, `${label}: ${r.text.slice(0, 200)}`);
    expected += delta;
    assertEquals(r.body.balance, expected, `${label}: response balance = running sum of deltas`);
    assertEquals(await sum(mid), expected, `${label}: SUM(credit_ledger) = running sum of deltas`);
    return r;
  };
  const hasLiveOb = await admin.from('member_roster').select('has_live_opening_balance').eq('id', mid).single();
  if (hasLiveOb.data?.has_live_opening_balance !== true) await step(obBody(mid, 20), 20, 'opening balance 20');
  const g10 = await step(grantBody(mid, 10, orderId('SUM')), 10, 'grant 10');
  await step(grantBody(mid, 7, orderId('SUM')), 7, 'grant 7');
  await step(voidBody(g10.body.entryId), -10, 'void of the 10');

  const roster = await userClient(c.ca.s).from('member_roster').select('balance').eq('id', mid);
  assertEquals([roster.error, roster.data], [null, [{ balance: expected }]], 'member_roster.balance (CA session)');
  const mine = await userClient(c.m.s).from('my_memberships').select('membership_id, balance');
  assertEquals(mine.error, null);
  assertEquals(mine.data, [{ membership_id: mid, balance: expected }], 'my_memberships.balance (member session)');
});

gatewayTest('AC-21 member REST subscriptions/notes/status_changes → [] — the member\'s wallet has rows in each (service role), the member reads none; ledger_history rows carry no reason/actor column; AC-22: the member reads no other membership', async () => {
  const c = await ctx();
  const mid = c.m.membershipId;
  await sqlGrant(c.pa.id, mid, 3);
  await sqlStatus(c.pa.id, mid, 'paused');
  await sqlStatus(c.pa.id, mid, 'active');
  for (const t of ['subscriptions', 'credit_ledger_notes', 'membership_status_changes'] as const) {
    assert((await count(t, t === 'credit_ledger_notes' ? { user_id: c.m.id } : { membership_id: mid })) > 0, `non-vacuous: ${t} has rows of the member`);
  }
  const uc = userClient(c.m.s);
  for (const t of ['subscriptions', 'credit_ledger_notes', 'membership_status_changes'] as const) {
    const r = await uc.from(t).select('*');
    assertEquals([r.error, r.data], [null, []], `member reads no ${t}`);
  }
  const h = await uc.from('ledger_history').select('*').eq('membership_id', mid);
  assertEquals(h.error, null);
  assert((h.data?.length ?? 0) >= 1, 'member reads own ledger_history');
  const allowed = ['id', 'membership_id', 'user_id', 'center_id', 'entry_type', 'quantity', 'order_ref', 'voids_entry_id', 'voided_by_entry_id', 'voided_at', 'created_at', 'visit_id', 'visit_token_no', 'visit_status', 'visit_credit_returned'];
  for (const row of h.data ?? []) {
    assertEquals(Object.keys(row).sort(), [...allowed].sort(), 'ledger_history columns (no reason, actor or request id)');
  }
  const ms = await uc.from('center_memberships').select('id');
  assertEquals([ms.error, (ms.data ?? []).map((r) => r.id)], [null, [mid]], 'member reads only own membership');
});

gatewayTest('rpc/can_reset_pin → 404 (schema private is not exposed by the Data API), for a center admin and a member', async () => {
  const c = await ctx();
  for (const [label, s] of [['center admin', c.ca.s], ['member', c.m.s]] as const) {
    const res = await fetch(`${URL_}/rest/v1/rpc/can_reset_pin`, {
      method: 'POST',
      headers: { apikey: ANON, authorization: `Bearer ${s.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_user_id: c.m.id, p_center_id: c.x.id }),
    });
    const text = await res.text();
    assertEquals(res.status, 404, `${label}: ${text.slice(0, 200)}`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// AC-26 (O-2): member PIN reset through console-admin

gatewayTest('AC-26 CA resets member → lockout cleared, sessions gone, must_change_pin — member at X with no role: 200 {ok,userId}; temporary hash at BCRYPT_COST; 1 account.pin_reset row; old access token reads nothing; old refresh token refused', async () => {
  const c = await ctx();
  const t = await personas.poolMember({ pinHash: bcrypt.hashSync(OLD_PIN, BCRYPT_COST) });
  const mid = await sqlAttach(c.pa.id, c.x.id, t);
  const s = await sessionFor(t.id, admin);
  const pre = await userClient(s).from('my_memberships').select('membership_id');
  assertEquals([pre.error, pre.data], [null, [{ membership_id: mid }]], 'non-vacuous: the session reads its membership before the reset');
  const lock = await admin.from('auth_pins')
    .update({ failed_attempts: 5, locked_until: new Date(Date.now() + 10 * 60_000).toISOString() }).eq('user_id', t.id);
  assertEquals(lock.error, null);

  const pin = tempPin();
  const k = key();
  const r = await post(c.ca.s.accessToken, { action: 'account.reset_pin', idempotencyKey: k, centerId: c.x.id, userId: t.id, tempPin: pin, reason: REASON });
  assertCode(r, 200, { ok: true, userId: t.id }, 'reset');
  const pins = await pinRow(t.id);
  assert(bcrypt.compareSync(pin, pins.pin_hash), 'new temporary PIN verifies');
  assert(!bcrypt.compareSync(OLD_PIN, pins.pin_hash), 'old PIN no longer verifies');
  assertEquals(bcrypt.getRounds(pins.pin_hash), BCRYPT_COST, 'bcrypt cost = BCRYPT_COST');
  assertEquals([pins.must_change_pin, pins.failed_attempts, pins.locked_until], [true, 0, null], 'pending + lockout cleared');
  assertEquals(await auditFor(k), [{
    actor_id: c.ca.id, actor_role: 'center_admin', action: 'account.pin_reset', object_type: 'account', object_id: t.id,
    center_id: c.x.id, reason: REASON, before: { must_change_pin: false, locked: true }, after: { must_change_pin: true, locked: false },
    request_id: k,
  }]);

  const uc = userClient(s);
  const mine = await uc.from('my_memberships').select('membership_id');
  assertEquals([mine.error, mine.data], [null, []], 'old access token: no membership readable');
  const prof = await uc.from('profiles').select('id');
  assertEquals([prof.error, prof.data], [null, []], 'old access token: own profile no longer readable');
  const res = await fetch(`${URL_}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: s.refreshToken }),
  });
  const text = await res.text();
  assert(res.status >= 400 && res.status < 500, `old refresh token must be refused with 4xx (got ${res.status}: ${text.slice(0, 200)})`);
  assert(!text.includes('access_token'), 'no new session issued');
});

// ---------------------------------------------------------------------------------------------------------------
// A-40 member race (architect item 6): concurrent creates of one new pool phone, different keys

gatewayTest('A-40 member race: two concurrent member.create_or_attach, different keys, same new pool phone, same center → exactly 1 ok (created) + 1 already_member; GoTrue users with that phone = 1, with a profile (0 orphans) (3 iterations)', async () => {
  const c = await ctx();
  for (let i = 0; i < 3; i++) {
    const phone = await freshPhone();
    const b1 = createBody({ centerId: c.x.id, phone });
    const b2 = createBody({ centerId: c.x.id, phone });
    const rs = await Promise.all([post(c.ca.s.accessToken, b1), post(c.ca.s.accessToken, b2)]);
    const label = `iteration ${i} (${rs[0].text.slice(0, 120)} | ${rs[1].text.slice(0, 120)})`;
    assert(rs.every((r) => r.body?.code !== 'account_conflict'), `${label}: account_conflict for a healthy concurrent create`);
    assertEquals(rs.map((r) => r.status).sort(), [200, 409], `${label}: statuses`);
    const w = rs.findIndex((r) => r.status === 200);
    const win = rs[w];
    assertEquals(win.body, { ok: true, userId: win.body.userId, membershipId: win.body.membershipId, existingAccount: false }, `${label}: winner created`);
    assertEquals(rs[1 - w].body, { ok: false, code: 'already_member', membershipId: win.body.membershipId }, `${label}: loser`);
    assertEquals(await authIdsByPhone(phone), [win.body.userId], `${label}: exactly 1 GoTrue user for the phone`);
    assertEquals(await profileIdsByPhone(phone), [win.body.userId], `${label}: it has the profile (0 orphans)`);
    assertEquals((await membershipsOf(win.body.userId)).map((m) => m.id), [win.body.membershipId], `${label}: 1 membership`);
    assertEquals((await auditFor([b1, b2][w].idempotencyKey as string)).map((a) => a.action), ['member.created'], `${label}: winner audit`);
    assertEquals(await auditCount([b1, b2][1 - w].idempotencyKey as string), 0, `${label}: 0 audit rows for the loser`);
  }
});

gatewayTest('A-40 member race: same race at two centers (CA at X ∥ PA at Y) → 1 created + 1 attached, same user; 0 orphan GoTrue users (3 iterations)', async () => {
  const c = await ctx();
  for (let i = 0; i < 3; i++) {
    const phone = await freshPhone();
    const b1 = createBody({ centerId: c.x.id, phone });
    const b2 = createBody({ centerId: c.y.id, phone });
    const rs = await Promise.all([post(c.ca.s.accessToken, b1), post(c.pa.s.accessToken, b2)]);
    const label = `iteration ${i} (${rs[0].text.slice(0, 120)} | ${rs[1].text.slice(0, 120)})`;
    assertEquals(rs.map((r) => r.status), [200, 200], `${label}: statuses`);
    const userId = rs[0].body.userId as string;
    assertMatch(String(userId), UUID_RE);
    assertEquals(rs[1].body.userId, userId, `${label}: same account`);
    assertEquals(rs.map((r) => r.body.existingAccount).sort(), [false, true], `${label}: 1 created + 1 attached`);
    assertEquals(await authIdsByPhone(phone), [userId], `${label}: exactly 1 GoTrue user for the phone`);
    assertEquals(await profileIdsByPhone(phone), [userId], `${label}: it has the profile (0 orphans)`);
    const ms = await membershipsOf(userId);
    assertEquals(ms.map((m) => m.center_id).sort(), [c.x.id, c.y.id].sort(), `${label}: one membership at each center`);
    assertEquals(ms.map((m) => m.id).sort(), [rs[0].body.membershipId, rs[1].body.membershipId].sort(), `${label}: membership ids`);
    const actions = [...(await auditFor(b1.idempotencyKey as string)), ...(await auditFor(b2.idempotencyKey as string))].map((a) => a.action).sort();
    assertEquals(actions, ['member.attached', 'member.created'], `${label}: audit rows`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// AC-16 second half (verifier gap, A8): same key + different request → 409 idempotency_conflict, per 03 action.
// Placed before the temp-PIN and cleanup cases so those still cover these calls and the centers are still active.

async function assertConflict(token: string, first: Record<string, unknown>, changed: Record<string, unknown>, label: string) {
  assertEquals(changed.idempotencyKey, first.idempotencyKey, `${label}: self-check, same key`);
  assertNotEquals(await requestHash(changed), await requestHash(first), `${label}: self-check, different request`);
  const r = await post(token, changed);
  assertCode(r, 409, { ok: false, code: 'idempotency_conflict' }, `${label}: same key, different request`);
  assertEquals(await auditCount(first.idempotencyKey as string), 1, `${label}: still exactly 1 audit row for the key`);
}

gatewayTest('AC-16 idempotency_conflict: member.create_or_attach — same key, other displayName → 409; same key, other (new pool) phone → 409, no GoTrue user or profile for it; the first membership and its name unchanged; 1 audit row', async () => {
  const c = await ctx();
  const phone = await freshPhone();
  const name = memberName();
  const body = createBody({ centerId: c.x.id, phone, displayName: name });
  const r = await post(c.ca.s.accessToken, body);
  assertEquals(r.status, 200, r.text.slice(0, 200));
  const userId = r.body.userId as string;

  await assertConflict(c.ca.s.accessToken, body, { ...body, displayName: memberName() }, 'member.create_or_attach (name)');
  const other = await freshPhone();
  await assertConflict(c.ca.s.accessToken, body, { ...body, phone: other }, 'member.create_or_attach (phone)');
  assertEquals(await authIdsByPhone(other), [], 'no GoTrue user for the second phone');
  assertEquals(await profileIdsByPhone(other), [], 'no profile for the second phone');
  assertEquals(await authIdsByPhone(phone), [userId], 'still exactly 1 GoTrue user for the first phone');
  const ms = await membershipsOf(userId);
  assertEquals(ms.map((m) => [m.id, m.display_name]), [[r.body.membershipId, name]], 'first membership and name unchanged');
});

gatewayTest('AC-16 idempotency_conflict: member.update_name, member.pause, member.resume — same key, different request → 409; name/status as after the first call; 1 audit row and 1 status-change row per key', async () => {
  const c = await ctx();
  const mem = await personas.poolMember();
  const mid = await sqlAttach(c.pa.id, c.x.id, mem);

  const name = memberName();
  const rn = renameBody(mid, name);
  assertCode(await post(c.ca.s.accessToken, rn), 200, { ok: true, membershipId: mid }, 'member.update_name first call');
  await assertConflict(c.ca.s.accessToken, rn, { ...rn, displayName: memberName() }, 'member.update_name');
  assertEquals((await membership(mid)).display_name, name, 'member.update_name: name of the first call');

  for (const [action, status] of [['member.pause', 'paused'], ['member.resume', 'active']] as const) {
    const sb = statusBody(action, mid);
    assertCode(await post(c.ca2.s.accessToken, sb), 200, { ok: true, membershipId: mid, status }, `${action} first call`);
    await assertConflict(c.ca2.s.accessToken, sb, { ...sb, reason: `${REASON} (changed)` }, action);
    assertEquals((await membership(mid)).status, status, `${action}: status of the first call`);
    assertEquals(await count('membership_status_changes', { request_id: sb.idempotencyKey as string }), 1, `${action}: 1 status-change row`);
  }
  assertEquals(await count('membership_status_changes', { membership_id: mid }), 2, '2 status-change rows in total');
});

gatewayTest('AC-16 idempotency_conflict: ledger.grant, ledger.opening_balance, ledger.void — same key, different request → 409; ledger, subscriptions and notes as after the first call; 1 audit row per key', async () => {
  const c = await ctx();
  const mem = await personas.poolMember();
  const mid = await sqlAttach(c.pa.id, c.x.id, mem);

  // CA2 (center admin at X) instead of PA: same results per spec, rate budget (header)
  const order = orderId('IC');
  const gb = grantBody(mid, 4, order);
  const g = await post(c.ca2.s.accessToken, gb);
  assertEquals(g.status, 200, g.text.slice(0, 200));
  const otherOrder = orderId('IC');
  await assertConflict(c.ca2.s.accessToken, gb, { ...gb, credits: 5 }, 'ledger.grant (credits)');
  await assertConflict(c.ca2.s.accessToken, gb, { ...gb, orderId: otherOrder }, 'ledger.grant (orderId)');
  assertEquals(await count('subscriptions', { membership_id: mid, order_ref: order }), 1, 'ledger.grant: 1 subscription');
  assertEquals(await count('subscriptions', { membership_id: mid, order_ref: otherOrder }), 0, 'ledger.grant: none for the second order ID');

  const ob = obBody(mid, 6);
  const o = await post(c.ca2.s.accessToken, ob);
  assertEquals(o.status, 200, o.text.slice(0, 200));
  await assertConflict(c.ca2.s.accessToken, ob, { ...ob, credits: 7 }, 'ledger.opening_balance (credits)');
  assertEquals(await count('credit_ledger_notes', { request_id: ob.idempotencyKey as string }), 1, 'ledger.opening_balance: 1 notes row');

  const vb = voidBody(g.body.entryId);
  const v = await post(c.ca2.s.accessToken, vb);
  assertEquals(v.status, 200, v.text.slice(0, 200));
  await assertConflict(c.ca2.s.accessToken, vb, { ...vb, entryId: o.body.entryId }, 'ledger.void (entryId)');
  await assertConflict(c.ca2.s.accessToken, vb, { ...vb, reason: `${REASON} (changed)` }, 'ledger.void (reason)');
  assertEquals(await count('credit_ledger', { voids_entry_id: o.body.entryId }), 0, 'ledger.void: the opening balance is not voided');
  assertEquals(await count('credit_ledger_notes', { request_id: vb.idempotencyKey as string }), 1, 'ledger.void: 1 notes row');

  const rows = await ledger(mid);
  assertEquals(rows.map((e) => [e.entry_type, e.quantity]).sort(), [['grant', 4], ['grant_void', -4], ['opening_balance', 6]].sort(), 'ledger = the three first calls only');
  assertEquals(await sum(mid), 6, 'balance = opening balance 6');
});

// ---------------------------------------------------------------------------------------------------------------
// invalid_phone on member.create_or_attach (verifier gap, A8): nothing written

gatewayTest('invalid_phone: member.create_or_attach with a malformed phone ("12345", "+91 90000 0", "+91 5000060000", "+91 90000 600000", "abc", "+00 90000 00000") → 400 invalid_phone; no GoTrue user, profile, membership, audit or idempotency row; guard: the same body with a new pool phone → 200', async () => {
  const c = await ctx();
  const bad = ['12345', '+91 90000 0', '+91 5000060000', '+91 90000 600000', 'abc', '+00 90000 00000'];
  const membersAtX = await count('center_memberships', { center_id: c.x.id });
  for (const phone of bad) {
    const body = createBody({ centerId: c.x.id, phone });
    assertCode(await post(c.ca.s.accessToken, body), 400, { ok: false, code: 'invalid_phone' }, `phone ${JSON.stringify(phone)}`);
    const digits = phone.replace(/\D/g, '');
    if (digits) assertEquals(await authIdsByPhone(`+${digits}`), [], `phone ${JSON.stringify(phone)}: no GoTrue user`);
    for (const p of new Set([phone, `+${digits}`])) {
      assertEquals(await profileIdsByPhone(p), [], `phone ${JSON.stringify(phone)}: no profile`);
    }
    assertEquals(await auditCount(body.idempotencyKey as string), 0, `phone ${JSON.stringify(phone)}: no audit row`);
    assertEquals(await count('idempotency_keys', { actor_id: c.ca.id, key: body.idempotencyKey as string }), 0, `phone ${JSON.stringify(phone)}: no idempotency row`);
  }
  assertEquals(await count('center_memberships', { center_id: c.x.id }), membersAtX, 'no membership written at X');

  const guard = createBody({ centerId: c.x.id, phone: await freshPhone() });
  const g = await post(c.ca.s.accessToken, guard);
  assertEquals(g.status, 200, `guard: a well-formed new pool phone is accepted (${g.text.slice(0, 200)})`);
});

// ---------------------------------------------------------------------------------------------------------------
// Temporary PIN stored nowhere; pool usage

gatewayTest('temp PIN absent from response/idempotency_keys/audit — no TEMP_PINS value in any response body, idempotency_keys row or audit_events row of this file', async () => {
  assert(sentTexts.length >= 40, `expected the cases above to have called console-admin (got ${sentTexts.length})`);
  const pins = [...TEMP_PINS, ...WEAK_PINS];
  for (const [i, text] of sentTexts.entries()) for (const p of pins) assert(!text.includes(p), `response #${i} holds a temporary PIN`);
  const rows: unknown[] = [];
  for (let i = 0; i < sentKeys.length; i += 100) {
    const chunk = sentKeys.slice(i, i + 100);
    const idem = await admin.from('idempotency_keys').select('actor_id, key, action, request_hash, response').in('key', chunk);
    assertEquals(idem.error, null);
    const audit = await admin.from('audit_events')
      .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id').in('request_id', chunk);
    assertEquals(audit.error, null);
    rows.push(...(idem.data ?? []), ...(audit.data ?? []));
  }
  assert(rows.length >= 20, `expected stored rows (got ${rows.length})`);
  for (const row of rows) {
    const text = JSON.stringify(row);
    for (const p of pins) assert(!text.includes(p), 'a stored row holds a temporary PIN');
    assert(!/\$2[aby]\$/.test(text), 'a stored row holds a bcrypt hash');
  }
});

gatewayTest('pool count logged, fail ≥ 36,000 — profiles in +91 90000 6xxxx–9xxxx (member pool, never deleted, D-38)', async () => {
  const { count: n, error } = await admin.from('profiles').select('id', { count: 'exact', head: true })
    .gte('phone_e164', POOL_FIRST).lte('phone_e164', POOL_LAST);
  assertEquals(error, null);
  assert(typeof n === 'number' && n >= 1, 'non-vacuous: this run created pool members');
  console.log(`member pool usage: ${n} of 40000 (fails at ${POOL_FAIL_AT})`);
  assert(n < POOL_FAIL_AT, `member pool ${n} ≥ ${POOL_FAIL_AT} (90 %): add a pool range before tests fail to draw numbers`);
});

// ---------------------------------------------------------------------------------------------------------------
// Change #8: teardown never deletes a user who holds a membership

gatewayTest('cleanup: membership hit → D-38 rule break, no delete, no retry — a tracked pool user with a membership is reported and kept; a tracked 5xxxx user without one is still deleted', async () => {
  const c = await ctx();
  const p2 = new Personas(admin);
  const plain = await p2.user();
  const held = await p2.poolMember();
  await sqlAttach(c.pa.id, c.x.id, held);
  p2.track(held.id); // the mistake the guard exists for
  assertEquals(await p2.cleanup(), [`D-38 rule break: user ${held.id} holds a membership; not deleted`]);
  assertEquals((await admin.auth.admin.getUserById(held.id)).error, null, 'the member is kept');
  assertEquals((await membershipsOf(held.id)).length, 1, 'membership kept');
  assert((await admin.auth.admin.getUserById(plain.id)).error !== null, 'the 5xxxx user without a membership is deleted (unchanged path)');
  assertEquals(await p2.cleanup(), [], 'second cleanup has nothing left (no retry list)');
});

gatewayTest('cleanup: deactivate this run\'s e2e-tmp centers, delete this run\'s 5xxxx users (pool members are never deleted)', async () => {
  const problems = await personas.cleanup();
  assertEquals(problems, []);
  const active = await admin.from('centers').select('slug').like('slug', `e2e-tmp-${personas.runId}-%`).eq('is_active', true);
  assertEquals(active.error, null);
  assertEquals(active.data, [], 'no active center of this run is left');
});
