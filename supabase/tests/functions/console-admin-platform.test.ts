// 12 step S3: console-admin actions platform_admin.add / platform_admin.remove / platform_admin.reset_pin over HTTP
// (spec AC-3..AC-10, AC-13, AC-14, AC-17, AC-18; API §1; plan S3 + architect review I-3; Test strategy §4).
//
// Data rules (spec Test strategy §1, plan T-2):
// - Every case that writes runs on the local/ephemeral stack only (`ignore: !LOCAL`); it never runs on hosted dev or
//   staging (cap 3 is network-wide and the owner's real second admin lives on staging, R-4).
// - The fixture platform admin +91 90000 00004 is never used here, not even as an actor: the acting platform admin is
//   a throwaway ("E2E Tmp PA <runId> <n>", +91 90000 5xxxx) from personas.throwawayPlatformAdmin(). Every platform
//   admin that is added, removed, reset or made pending is a throwaway or an account this file created.
// - The active platform-admin set at the start (baseline B) is restored: each write case revokes the platform_admin
//   rows it caused in `finally`, and the last case runs personas.cleanup() and asserts the active set equals B again.
// - New-phone accounts created through console-admin use fresh +91 90000 5xxxx phones and are deleted by cleanup.
// - H cases (token-less 401; staff / center admin / member / pending actor refused) write nothing and are hosted-safe;
//   this file is not in regression.yml's hosted list (owner decision 12, Q-T2 (a)), so they run on PRs only.
// 1 pin-login and 1 pin-change call (AC-3 end to end), both paced (test-utils/ip-budget.ts).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { BCRYPT_COST, suggestPin } from '../../functions/_shared/pin.ts';
import { IpBudget, type OpenWindow } from './test-utils/ip-budget.ts';
import { Personas, type Persona, type TmpCenter } from './test-utils/personas.ts';
import { sessionFor, syntheticEmail, type TestSession, userClient } from './test-utils/session.ts';
import { gatewayTest } from './test-utils/gateway.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const FN = `${URL_}/functions/v1/console-admin`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REASON = 'E2E pa console-admin test';
const CAP = 3;

const personas = new Personas();
const admin = personas.admin;

type WithSession = Persona & { s: TestSession };
const withSession = async (p: Persona): Promise<WithSession> => ({ ...p, s: await sessionFor(p.id, admin) });

// ---------------------------------------------------------------------------------------------------------------
// Context. Baseline B is read before this file creates any platform admin.

let baseline: string[] | null = null;

type Ctx = { x: TmpCenter; ca: WithSession; st: WithSession; m: WithSession; caPending: WithSession };
let ctxP: Promise<Ctx> | null = null;
function ctx(): Promise<Ctx> {
  ctxP ??= (async () => {
    baseline ??= await personas.activePlatformAdminIds();
    const x = await personas.center(true);
    return {
      x,
      ca: await withSession(await personas.user({ role: 'center_admin', centerId: x.id })),
      st: await withSession(await personas.user({ role: 'staff', centerId: x.id })),
      m: await withSession(await personas.user()),
      caPending: await withSession(await personas.user({ role: 'center_admin', centerId: x.id, mustChangePin: true })),
    };
  })();
  return ctxP;
}

/** Local only: the acting platform admin X (a throwaway, never the fixture). */
let actorP: Promise<WithSession> | null = null;
function actor(): Promise<WithSession> {
  actorP ??= (async () => {
    await ctx();
    return withSession(await personas.throwawayPlatformAdmin());
  })();
  return actorP;
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP and reads

type Res = { status: number; body: any; text: string; headers: Headers };

/** Temporary PINs sent by this file (none may appear in a response, row or log). */
const secretPins = new Set<string>();
/** Phones sent to console-admin for new accounts (fresh 5xxxx; their GoTrue users are deleted by cleanup). */
const apiPhones: string[] = [];
const sentTexts: string[] = [];
const sentKeys: string[] = [];

function newPin(): string {
  const pin = suggestPin();
  secretPins.add(pin);
  return pin;
}

async function call(token: string | null, body: Record<string, unknown>): Promise<Res> {
  if (typeof body.idempotencyKey === 'string') sentKeys.push(body.idempotencyKey);
  const headers: Record<string, string> = { apikey: ANON, 'content-type': 'application/json' };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await fetch(FN, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  sentTexts.push(text);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

const show = (r: Res) => `got ${r.status} ${r.text.slice(0, 200)}`;

function addBody(p: Record<string, unknown>) {
  return { ...p, action: 'platform_admin.add', idempotencyKey: crypto.randomUUID() };
}
function removeBody(p: Record<string, unknown>) {
  return { ...p, action: 'platform_admin.remove', idempotencyKey: crypto.randomUUID() };
}
function resetBody(p: Record<string, unknown>) {
  return { ...p, action: 'platform_admin.reset_pin', idempotencyKey: crypto.randomUUID() };
}

/** A-5: lowercase hex SHA-256 of JSON with keys sorted recursively, no whitespace, idempotencyKey/tempPin removed. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
async function requestHash(body: Record<string, unknown>): Promise<string> {
  const { idempotencyKey: _k, tempPin: _p, ...rest } = body;
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(rest)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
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

/** A +91 90000 5xxxx phone with no profile and no GoTrue user yet (recorded for cleanup). */
async function freshPhone(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const phone = `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    if (apiPhones.includes(phone)) continue;
    const p = await admin.from('profiles').select('id', { count: 'exact', head: true }).eq('phone_e164', phone);
    if (p.error) throw new Error(`freshPhone: ${p.error.message}`);
    if ((p.count ?? 0) === 0 && (await authIdsByPhone(phone)).length === 0) {
      apiPhones.push(phone);
      return phone;
    }
  }
  throw new Error('freshPhone: no free +91 90000 5xxxx test number after 20 draws');
}

async function count(table: 'audit_events' | 'idempotency_keys' | 'profiles', eq: Record<string, string>): Promise<number> {
  let q = admin.from(table).select('*', { count: 'exact', head: true });
  for (const [k, v] of Object.entries(eq)) q = q.eq(k, v);
  const { count: n, error } = await q;
  if (error) throw new Error(`count ${table}: ${error.message}`);
  return n ?? -1;
}

async function auditFor(key: string) {
  const { data, error } = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id')
    .eq('request_id', key);
  if (error) throw new Error(`audit read: ${error.message}`);
  return data;
}

async function idemRow(actorId: string, key: string) {
  const { data, error } = await admin.from('idempotency_keys').select('action, request_hash, response')
    .eq('actor_id', actorId).eq('key', key);
  if (error) throw new Error(`idempotency read: ${error.message}`);
  return data as { action: string; request_hash: string; response: unknown }[];
}

type PinRow = { pin_hash: string; must_change_pin: boolean; failed_attempts: number; locked_until: string | null };
async function pinRow(userId: string): Promise<PinRow> {
  const { data, error } = await admin.from('auth_pins')
    .select('pin_hash, must_change_pin, failed_attempts, locked_until').eq('user_id', userId).single();
  if (error) throw new Error(`auth_pins read: ${error.message}`);
  return data as PinRow;
}

type RoleRow = { id: string; role: string; center_id: string | null };
async function activeRoles(userId: string): Promise<RoleRow[]> {
  const { data, error } = await admin.from('role_assignments').select('id, role, center_id')
    .eq('user_id', userId).is('revoked_at', null).order('role');
  if (error) throw new Error(`role_assignments read: ${error.message}`);
  return data as RoleRow[];
}

async function platformRow(userId: string): Promise<{ id: string } | null> {
  const rows = (await activeRoles(userId)).filter((r) => r.role === 'platform_admin');
  return rows.length === 1 ? { id: rows[0].id } : null;
}

async function activeCount(): Promise<number> {
  return (await personas.activePlatformAdminIds()).length;
}

/**
 * Test tooling (R-1, service role): revokes the active platform_admin row of each user (restores the active set).
 * `revoked_at` = greatest(row `created_at`, runner now): the runner clock (ms) can trail a just-created row's
 * `created_at` (µs, DB clock), which `role_assignments_revoked_after` refuses; the row's own value keeps it valid.
 */
async function revokePlatformRows(userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  const rows = await admin.from('role_assignments').select('id, created_at')
    .in('user_id', [...userIds]).eq('role', 'platform_admin').is('revoked_at', null);
  if (rows.error) throw new Error(`revoke platform rows (read): ${rows.error.message}`);
  for (const row of rows.data as { id: string; created_at: string }[]) {
    const now = new Date();
    const revokedAt = Date.parse(row.created_at) >= now.getTime() ? row.created_at : now.toISOString();
    const r = await admin.from('role_assignments').update({ revoked_at: revokedAt })
      .eq('id', row.id).is('revoked_at', null);
    if (r.error) throw new Error(`revoke platform rows: ${r.error.message}`);
  }
}

/** Serialised row/body must hold no temporary PIN, phone (national digits), display name or bcrypt hash. */
function assertNoPersonalData(text: string, s: { pin?: string; phone?: string; name?: string }, label: string) {
  if (s.pin) assert(!text.includes(s.pin), `${label}: holds the temporary PIN`);
  if (s.phone) assert(!text.includes(s.phone.slice(3)), `${label}: holds the phone`);
  if (s.name) assert(!text.includes(s.name), `${label}: holds the display name`);
  assert(!/\$2[aby]\$/.test(text), `${label}: holds a bcrypt hash`);
}

/** Nothing for this phone and key: no GoTrue user, no profile, no audit row, no idempotency row. */
async function assertNothingFor(actorId: string, phone: string, key: string, label: string) {
  assertEquals(await authIdsByPhone(phone), [], `${label}: no GoTrue user for the phone`);
  assertEquals(await count('profiles', { phone_e164: phone }), 0, `${label}: no profile`);
  assertEquals(await count('audit_events', { request_id: key }), 0, `${label}: no audit row`);
  assertEquals(await count('idempotency_keys', { actor_id: actorId, key }), 0, `${label}: no idempotency row (not stored)`);
}

// pin-login / pin-change pacers (AC-3 end to end only: 1 call each).
function windowReader(prefix: 'pin-login:' | 'pin-change:') {
  return async (): Promise<OpenWindow | null> => {
    const { data, error } = await admin.from('auth_rate_limits').select('key, count, window_start')
      .like('key', `${prefix}%`).order('window_start', { ascending: false }).limit(20);
    if (error) throw new Error(`console-admin-platform: read auth_rate_limits failed: ${error.message}`);
    const openSince = Date.now() - 60_000;
    const open = (data ?? [])
      .map((r) => ({ count: Number(r.count), windowStart: new Date(String(r.window_start)) }))
      .filter((r) => r.windowStart.getTime() > openSince)
      .sort((a, b) => b.count - a.count);
    return open[0] ?? null;
  };
}
const loginBudget = new IpBudget({ bucket: 'pin-login:<runner IP> (function tests)', readWindow: windowReader('pin-login:') });
const changeBudget = new IpBudget({ bucket: 'pin-change:<runner IP> (function tests)', readWindow: windowReader('pin-change:') });

async function pinFn(fn: 'pin-login' | 'pin-change', body: Record<string, unknown>): Promise<Res> {
  const budget = fn === 'pin-login' ? loginBudget : changeBudget;
  await budget.prepare(1);
  await budget.take();
  const res = await fetch(`${URL_}/functions/v1/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status === 429) throw budget.rateLimited(`console-admin-platform ${fn}`);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

// ---------------------------------------------------------------------------------------------------------------
// H: hosted-safe refusals (nothing written, no GoTrue user)

gatewayTest('AC-18 (H): token-less POST of platform_admin.add / remove / reset_pin → 401 unauthorized before any GoTrue or DB call; nothing written', async () => {
  const phone = `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
  const bodies = [
    addBody({ displayName: 'E2E Tmp PA nobody', phone, tempPin: newPin(), reason: REASON }),
    removeBody({ assignmentId: crypto.randomUUID(), reason: REASON }),
    resetBody({ userId: crypto.randomUUID(), tempPin: newPin(), reason: REASON }),
  ];
  for (const body of bodies) {
    const r = await call(null, body);
    assertEquals(r.status, 401, `${body.action}: ${show(r)}`);
    assertEquals(r.body, { ok: false, code: 'unauthorized' }, body.action);
    assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${body.action}: no audit row`);
  }
  assertEquals(await count('profiles', { phone_e164: phone }), 0, 'no profile for the phone');
});

gatewayTest('AC-8 / AC-10 / AC-14 (H): center admin, staff, member → 403 forbidden and a pending-PIN actor → 403 pin_change_required for all three actions (valid reason); no GoTrue user, nothing stored or written', async () => {
  const c = await ctx();
  const actors: [string, WithSession, string][] = [
    ['center_admin', c.ca, 'forbidden'],
    ['staff', c.st, 'forbidden'],
    ['member', c.m, 'forbidden'],
    ['pending-PIN center_admin', c.caPending, 'pin_change_required'],
  ];
  const [stRole] = await activeRoles(c.st.id);
  for (const [label, p, code] of actors) {
    const phone = await freshPhone();
    const add = addBody({ displayName: `E2E Tmp PA ${personas.runId} h`, phone, tempPin: newPin(), reason: REASON });
    const ra = await call(p.s.accessToken, add);
    assertEquals(ra.status, 403, `${label} add: ${show(ra)}`);
    assertEquals(ra.body, { ok: false, code }, `${label} add`);
    await assertNothingFor(p.id, phone, add.idempotencyKey, `${label} add`);

    const rm = removeBody({ assignmentId: stRole.id, reason: REASON });
    const rr = await call(p.s.accessToken, rm);
    assertEquals(rr.status, 403, `${label} remove: ${show(rr)}`);
    assertEquals(rr.body, { ok: false, code }, `${label} remove`);
    assertEquals(await count('idempotency_keys', { actor_id: p.id, key: rm.idempotencyKey }), 0, `${label} remove: not stored`);

    const rs = resetBody({ userId: c.st.id, tempPin: newPin(), reason: REASON });
    const before = await pinRow(c.st.id);
    const rp = await call(p.s.accessToken, rs);
    assertEquals(rp.status, 403, `${label} reset_pin: ${show(rp)}`);
    assertEquals(rp.body, { ok: false, code }, `${label} reset_pin`);
    assertEquals(await count('idempotency_keys', { actor_id: p.id, key: rs.idempotencyKey }), 0, `${label} reset_pin: not stored`);
    assertEquals(await pinRow(c.st.id), before, `${label} reset_pin: target auth_pins unchanged`);

    assertEquals(await count('audit_events', { actor_id: p.id }), 0, `${label}: 0 audit rows by this actor`);
  }
  assertEquals((await activeRoles(c.st.id)).map((x) => x.id), [stRole.id], 'staff role untouched');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-3 / AC-4 / AC-5: platform_admin.add (local only)

gatewayTest({
  name: 'AC-3 / AC-17 / AC-18: platform admin adds a new phone → 200 {ok,userId,assignmentId,existingAccount:false}; GoTrue user (synthetic email), temporary hash at BCRYPT_COST + must_change_pin, platform_admin row (center null, created_by actor), 1 account.platform_admin_created row; A-5 hash stored; pin-login → pin_change_required, pin-change → session admitted as platform admin (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const x = await actor();
    assertEquals(await activeCount(), 2, 'precondition: exactly 2 active platform admins (baseline + actor) before the add');
    const phone = await freshPhone();
    const displayName = `E2E Tmp PA ${personas.runId} new`;
    const tempPin = newPin();
    const body = addBody({ displayName, phone, tempPin, reason: REASON });
    let userId: string | null = null;
    try {
      const r = await call(x.s.accessToken, body);
      if (typeof r.body?.userId === 'string') {
        userId = r.body.userId as string;
        personas.track(r.body.userId as string);
      }
      assertEquals(r.status, 200, show(r));
      assertMatch(String(r.body?.userId), UUID_RE);
      assertMatch(String(r.body?.assignmentId), UUID_RE);
      const assignmentId = r.body.assignmentId as string;
      assertEquals(r.body, { ok: true, userId, assignmentId, existingAccount: false });

      const u = await admin.auth.admin.getUserById(userId!);
      assertEquals(u.error, null);
      assertEquals((u.data.user?.phone ?? '').replace(/^\+/, ''), phone.slice(1), 'GoTrue phone');
      assertEquals(u.data.user?.email, syntheticEmail(userId!), 'synthetic email');
      assertEquals(await authIdsByPhone(phone), [userId], 'exactly one GoTrue user for the phone');

      const prof = await admin.from('profiles').select('display_name, phone_e164').eq('id', userId!).single();
      assertEquals(prof.data, { display_name: displayName, phone_e164: phone });
      const pins = await pinRow(userId!);
      assert(bcrypt.compareSync(tempPin, pins.pin_hash), 'stored hash verifies the temporary PIN');
      assertEquals(bcrypt.getRounds(pins.pin_hash), BCRYPT_COST, 'bcrypt cost = BCRYPT_COST');
      assertEquals([pins.must_change_pin, pins.failed_attempts, pins.locked_until], [true, 0, null]);

      const ra = await admin.from('role_assignments').select('id, user_id, role, center_id, created_by, revoked_at').eq('user_id', userId!);
      assertEquals(ra.data, [{ id: assignmentId, user_id: userId, role: 'platform_admin', center_id: null, created_by: x.id, revoked_at: null }]);

      const audit = await auditFor(body.idempotencyKey);
      assertEquals(audit, [{
        actor_id: x.id, actor_role: 'platform_admin', action: 'account.platform_admin_created', object_type: 'account',
        object_id: userId, center_id: null, reason: REASON, before: null,
        after: { user_id: userId, role: 'platform_admin', center_id: null, must_change_pin: true }, request_id: body.idempotencyKey,
      }]);
      assertNoPersonalData(JSON.stringify(audit), { pin: tempPin, phone, name: displayName }, 'audit row');

      const idem = await idemRow(x.id, body.idempotencyKey);
      assertEquals(idem.length, 1, '1 idempotency row');
      assertEquals(idem[0].action, 'platform_admin.add', 'idempotency action name');
      assertEquals(idem[0].request_hash, await requestHash(body), 'A-5 hash (tempPin and idempotencyKey excluded)');
      assertEquals(idem[0].response, r.body, 'stored response = returned body');
      assertNoPersonalData(JSON.stringify(idem[0].response), { pin: tempPin, phone, name: displayName }, 'stored response');

      // The new admin signs in: temporary PIN → pin_change_required, then pin-change → a session.
      const login = await pinFn('pin-login', { phone: phone.slice(3), pin: tempPin });
      assertEquals(login.status, 403, `pin-login: ${show(login)}`);
      assertEquals(login.body, { code: 'pin_change_required' }, 'pin-login with the temporary PIN');
      let newPin2 = suggestPin();
      while (newPin2 === tempPin) newPin2 = suggestPin();
      secretPins.add(newPin2);
      const change = await pinFn('pin-change', { phone: phone.slice(3), currentPin: tempPin, newPin: newPin2 });
      assertEquals(change.status, 200, `pin-change: ${show(change)}`);
      const token = change.body?.access_token as string;
      assert(typeof token === 'string' && token.length > 20, 'pin-change returns a session');

      // Admission as platform admin, no write: own PIN reset passes the platform-admin gate and answers cannot_reset_self.
      const own = resetBody({ userId, tempPin: newPin(), reason: REASON });
      const ro = await call(token, own);
      assertEquals(ro.status, 403, `new admin, own reset_pin: ${show(ro)}`);
      assertEquals(ro.body, { ok: false, code: 'cannot_reset_self' }, 'the new account acts as a platform admin');
    } finally {
      if (userId) await revokePlatformRows([userId]);
    }
  },
});

gatewayTest({
  name: 'AC-4: existing account (staff throwaway) → 200 existingAccount:true; PIN, name and counters unchanged (old PIN still verifies, typed name and temporary PIN ignored), no new GoTrue user, staff role kept + platform_admin row, 1 role.platform_admin_added row (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const x = await actor();
    assertEquals(await activeCount(), 2, 'precondition: 2 active platform admins');
    const OLD = newPin();
    const s = await personas.user({ role: 'staff', centerId: c.x.id, pinHash: bcrypt.hashSync(OLD, BCRYPT_COST) });
    const before = await pinRow(s.id);
    const [staffRow] = await activeRoles(s.id);
    const tempPin = newPin();
    const typedName = `E2E Tmp PA ${personas.runId} typed`;
    const body = addBody({ displayName: typedName, phone: s.phone, tempPin, reason: REASON });
    try {
      const r = await call(x.s.accessToken, body);
      assertEquals(r.status, 200, show(r));
      assertMatch(String(r.body?.assignmentId), UUID_RE);
      const assignmentId = r.body.assignmentId as string;
      assertEquals(r.body, { ok: true, userId: s.id, assignmentId, existingAccount: true });

      const after = await pinRow(s.id);
      assertEquals(after, before, 'auth_pins unchanged (hash, must_change_pin, counters)');
      assert(bcrypt.compareSync(OLD, after.pin_hash), 'old PIN still verifies');
      assert(!bcrypt.compareSync(tempPin, after.pin_hash), 'temporary PIN ignored');
      const prof = await admin.from('profiles').select('display_name').eq('id', s.id).single();
      assertEquals(prof.data, { display_name: s.displayName }, 'name unchanged (typed name ignored)');
      assertEquals(await authIdsByPhone(s.phone), [s.id], 'no new GoTrue user');
      assertEquals(
        (await activeRoles(s.id)).map((x2) => [x2.id, x2.role, x2.center_id]).sort(),
        [[assignmentId, 'platform_admin', null], [staffRow.id, 'staff', c.x.id]].sort(),
        'staff role kept, one platform_admin row',
      );

      const audit = await auditFor(body.idempotencyKey);
      assertEquals(audit, [{
        actor_id: x.id, actor_role: 'platform_admin', action: 'role.platform_admin_added', object_type: 'role_assignment',
        object_id: assignmentId, center_id: null, reason: REASON, before: null,
        after: { user_id: s.id, role: 'platform_admin', center_id: null, existing_account: true }, request_id: body.idempotencyKey,
      }]);
      assertNoPersonalData(JSON.stringify(audit), { pin: tempPin, phone: s.phone, name: typedName }, 'audit row');
    } finally {
      await revokePlatformRows([s.id]);
    }
  },
});

gatewayTest({
  name: 'AC-5 / AC-17: adding one\'s own phone → 409 already_platform_admin, stored (replay → same answer), nothing else written; no GoTrue user, PIN and roles unchanged (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const x = await actor();
    const before = await pinRow(x.id);
    const rolesBefore = await activeRoles(x.id);
    const body = addBody({ displayName: `E2E Tmp PA ${personas.runId} self`, phone: x.phone, tempPin: newPin(), reason: REASON });
    const r = await call(x.s.accessToken, body);
    assertEquals(r.status, 409, show(r));
    assertEquals(r.body, { ok: false, code: 'already_platform_admin' });
    const idem = await idemRow(x.id, body.idempotencyKey);
    assertEquals(idem.map((i) => [i.action, i.response]), [['platform_admin.add', r.body]], 'stored (decided after the claim)');
    const again = await call(x.s.accessToken, { ...body, tempPin: newPin() });
    assertEquals([again.status, again.body], [409, r.body], 'replay (other tempPin) → stored answer');
    assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, 'no audit row');
    assertEquals(await authIdsByPhone(x.phone), [x.id], 'no new GoTrue user');
    assertEquals(await pinRow(x.id), before, 'auth_pins unchanged');
    assertEquals(await activeRoles(x.id), rolesBefore, 'roles unchanged');
  },
});

gatewayTest({
  name: 'AC-6: 3 active platform admins (one pending) → add of a new phone and of an existing account → 409 platform_admin_cap from the pre-check: no GoTrue user, not stored, nothing written (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const x = await actor();
    const fill: string[] = [];
    try {
      let first = true;
      while ((await activeCount()) < CAP) {
        fill.push((await personas.throwawayPlatformAdmin({ pending: first })).id);
        first = false;
      }
      assertEquals(await activeCount(), CAP, 'precondition: exactly 3 active platform admins (pending one included)');

      const phone = await freshPhone();
      const nb = addBody({ displayName: `E2E Tmp PA ${personas.runId} cap`, phone, tempPin: newPin(), reason: REASON });
      const rn = await call(x.s.accessToken, nb);
      assertEquals(rn.status, 409, `new phone: ${show(rn)}`);
      assertEquals(rn.body, { ok: false, code: 'platform_admin_cap' }, 'new phone');
      await assertNothingFor(x.id, phone, nb.idempotencyKey, 'new phone at cap');

      const s = await personas.user({ role: 'staff', centerId: c.x.id });
      const eb = addBody({ displayName: `E2E Tmp PA ${personas.runId} cap2`, phone: s.phone, tempPin: newPin(), reason: REASON });
      const re = await call(x.s.accessToken, eb);
      assertEquals(re.status, 409, `existing account: ${show(re)}`);
      assertEquals(re.body, { ok: false, code: 'platform_admin_cap' }, 'existing account');
      assertEquals((await activeRoles(s.id)).map((r) => r.role), ['staff'], 'existing account got no platform_admin row');
      assertEquals(await count('audit_events', { request_id: eb.idempotencyKey }), 0, 'existing account: no audit row');
      assertEquals(await count('idempotency_keys', { actor_id: x.id, key: eb.idempotencyKey }), 0, 'existing account: not stored');
      assertEquals(await activeCount(), CAP, 'still exactly 3 active');
    } finally {
      await revokePlatformRows(fill);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// AC-7 / AC-18: Edge input codes for platform_admin.add (before any GoTrue call; architect review I-3)

gatewayTest({
  name: 'AC-7 / I-3: platform_admin.add edge checks — non-string params → 400 invalid_request; reason missing / 2 chars / blank / 201 chars → 400 reason_required (also for a center admin: checked before the pre-check); weak tempPin → 400 weak_pin; bad phone → 400 invalid_phone; new phone with a 1-char name → 400 invalid_name with the GoTrue user compensated; none stored except invalid_name (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const x = await actor();
    const name = `E2E Tmp PA ${personas.runId} in`;
    const cases: [string, string, (phone: string) => Record<string, unknown>, number, string][] = [
      ['displayName a number', x.s.accessToken, (phone) => ({ displayName: 42, phone, tempPin: newPin(), reason: REASON }), 400, 'invalid_request'],
      ['phone a number', x.s.accessToken, (_phone) => ({ displayName: name, phone: 919000050000, tempPin: newPin(), reason: REASON }), 400, 'invalid_request'],
      ['tempPin a number', x.s.accessToken, (phone) => ({ displayName: name, phone, tempPin: 482913, reason: REASON }), 400, 'invalid_request'],
      ['reason a number', x.s.accessToken, (phone) => ({ displayName: name, phone, tempPin: newPin(), reason: 123 }), 400, 'invalid_request'],
      ['reason missing', x.s.accessToken, (phone) => ({ displayName: name, phone, tempPin: newPin() }), 400, 'reason_required'],
      ['reason 2 chars', x.s.accessToken, (phone) => ({ displayName: name, phone, tempPin: newPin(), reason: 'ab' }), 400, 'reason_required'],
      ['reason blank', x.s.accessToken, (phone) => ({ displayName: name, phone, tempPin: newPin(), reason: '      ' }), 400, 'reason_required'],
      ['reason 201 chars', x.s.accessToken, (phone) => ({ displayName: name, phone, tempPin: newPin(), reason: 'r'.repeat(201) }), 400, 'reason_required'],
      ['center admin, reason 2 chars (edge check before the pre-check)', c.ca.s.accessToken, (phone) => ({ displayName: name, phone, tempPin: newPin(), reason: 'ab' }), 400, 'reason_required'],
      ['tempPin 123456', x.s.accessToken, (phone) => ({ displayName: name, phone, tempPin: '123456', reason: REASON }), 400, 'weak_pin'],
      ['tempPin missing', x.s.accessToken, (phone) => ({ displayName: name, phone, reason: REASON }), 400, 'weak_pin'],
      ['phone 12345', x.s.accessToken, (_phone) => ({ displayName: name, phone: '12345', tempPin: newPin(), reason: REASON }), 400, 'invalid_phone'],
    ];
    for (const [label, token, make, status, code] of cases) {
      const phone = await freshPhone();
      const body = addBody(make(phone));
      const actorId = token === c.ca.s.accessToken ? c.ca.id : x.id;
      const r = await call(token, body);
      assertEquals(r.status, status, `${label}: ${show(r)}`);
      assertEquals(r.body, { ok: false, code }, label);
      await assertNothingFor(actorId, phone, body.idempotencyKey, label);
    }
    assertEquals(await activeCount(), 2, 'no platform admin added');

    // invalid_name is decided by SQL after the claim (stored), after GoTrue created the user: compensated.
    for (const [label, displayName] of [['1-char name', 'x'], ['81-char name', 'n'.repeat(81)]] as const) {
      const phone = await freshPhone();
      const body = addBody({ displayName, phone, tempPin: newPin(), reason: REASON });
      const r = await call(x.s.accessToken, body);
      assertEquals(r.status, 400, `${label}: ${show(r)}`);
      assertEquals(r.body, { ok: false, code: 'invalid_name' }, label);
      assertEquals(await authIdsByPhone(phone), [], `${label}: the GoTrue user created for this request is deleted`);
      assertEquals(await count('profiles', { phone_e164: phone }), 0, `${label}: no profile`);
      assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${label}: no audit row`);
      assertEquals((await idemRow(x.id, body.idempotencyKey)).map((i) => i.response), [r.body], `${label}: stored`);
    }
  },
});

gatewayTest({
  name: 'AC-17: platform_admin.add replay — same key + same body → stored 200 body, no second GoTrue user or audit row; same key with another tempPin → stored body (tempPin not hashed); same key with another reason → 409 idempotency_conflict (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const x = await actor();
    assertEquals(await activeCount(), 2, 'precondition: 2 active platform admins');
    const phone = await freshPhone();
    const tempPin = newPin();
    const body = addBody({ displayName: `E2E Tmp PA ${personas.runId} replay`, phone, tempPin, reason: REASON });
    let userId: string | null = null;
    try {
      const first = await call(x.s.accessToken, body);
      if (typeof first.body?.userId === 'string') {
        userId = first.body.userId as string;
        personas.track(first.body.userId as string);
      }
      assertEquals(first.status, 200, show(first));
      const again = await call(x.s.accessToken, body);
      assertEquals([again.status, again.body], [200, first.body], 'replay → stored response');
      const otherPin = await call(x.s.accessToken, { ...body, tempPin: newPin() });
      assertEquals([otherPin.status, otherPin.body], [200, first.body], 'A-5: tempPin is not part of the hash');
      const otherReason = await call(x.s.accessToken, { ...body, reason: `${REASON} other` });
      assertEquals(otherReason.status, 409, show(otherReason));
      assertEquals(otherReason.body, { ok: false, code: 'idempotency_conflict' });
      assertEquals(await authIdsByPhone(phone), [userId], 'replays create no second GoTrue user');
      assertEquals((await auditFor(body.idempotencyKey)).length, 1, '1 audit row for the key');
      assert(bcrypt.compareSync(tempPin, (await pinRow(userId!)).pin_hash), 'the first request\'s temporary PIN is stored');
    } finally {
      if (userId) await revokePlatformRows([userId]);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// AC-9 / AC-10: platform_admin.remove (local only)

gatewayTest({
  name: 'AC-9 / AC-17 / AC-18: platform_admin.remove of another platform admin → 200 {ok,assignmentId,userId}; row kept with revoked_at/revoked_by, 1 role.platform_admin_removed row; the removed admin\'s same token is refused (forbidden) but its session and PIN are unchanged; replay → stored body; other reason → idempotency_conflict; then already_removed (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const x = await actor();
    const y = await withSession(await personas.throwawayPlatformAdmin());
    try {
      const yRow = await platformRow(y.id);
      assert(yRow, 'precondition: Y has an active platform_admin row');
      const yPin = await pinRow(y.id);
      const body = removeBody({ assignmentId: yRow.id, reason: REASON });
      const r = await call(x.s.accessToken, body);
      assertEquals(r.status, 200, show(r));
      assertEquals(r.body, { ok: true, assignmentId: yRow.id, userId: y.id });
      const row = await admin.from('role_assignments').select('revoked_at, revoked_by').eq('id', yRow.id).single();
      assert(row.data?.revoked_at, 'revoked_at set, row kept');
      assertEquals(row.data?.revoked_by, x.id, 'revoked_by = actor');
      assertEquals(await auditFor(body.idempotencyKey), [{
        actor_id: x.id, actor_role: 'platform_admin', action: 'role.platform_admin_removed', object_type: 'role_assignment',
        object_id: yRow.id, center_id: null, reason: REASON,
        before: { user_id: y.id, role: 'platform_admin', center_id: null, revoked: false }, after: { revoked: true },
        request_id: body.idempotencyKey,
      }]);
      assertEquals((await idemRow(x.id, body.idempotencyKey)).map((i) => [i.action, i.request_hash]), [['platform_admin.remove', await requestHash(body)]]);

      const again = await call(x.s.accessToken, body);
      assertEquals([again.status, again.body], [200, r.body], 'replay → stored response');
      const other = await call(x.s.accessToken, { ...body, reason: `${REASON} other` });
      assertEquals([other.status, other.body], [409, { ok: false, code: 'idempotency_conflict' }], 'same key, other reason');
      assertEquals((await auditFor(body.idempotencyKey)).length, 1, 'still 1 audit row');

      // D-20: Y is no longer a platform admin on its next request; its session and PIN are untouched (R-8).
      const yTry = await call(y.s.accessToken, resetBody({ userId: crypto.randomUUID(), tempPin: newPin(), reason: REASON }));
      assertEquals([yTry.status, yTry.body], [403, { ok: false, code: 'forbidden' }], 'removed admin, same token');
      const own = await userClient(y.s).from('profiles').select('id').eq('id', y.id);
      assertEquals([own.error, own.data], [null, [{ id: y.id }]], 'Y\'s session still alive (remove signs nobody out)');
      assertEquals(await pinRow(y.id), yPin, 'Y\'s auth_pins unchanged');

      const gone = await call(x.s.accessToken, removeBody({ assignmentId: yRow.id, reason: REASON }));
      assertEquals([gone.status, gone.body], [409, { ok: false, code: 'already_removed' }], 'already revoked row');
    } finally {
      await revokePlatformRows([y.id]);
    }
  },
});

gatewayTest({
  name: 'AC-10 / AC-18: platform_admin.remove refusals — own assignment → 403 cannot_remove_self (stored); staff row and unknown id → 404 not_found (stored); non-uuid id or non-string reason → 400 invalid_request; reason 2 chars / blank → 400 reason_required (not stored); nothing revoked (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const x = await actor();
    const xRow = await platformRow(x.id);
    assert(xRow, 'precondition: X has an active platform_admin row');
    const [stRow] = await activeRoles(c.st.id);
    const cases: [string, Record<string, unknown>, number, string, boolean][] = [
      ['own assignment', { assignmentId: xRow.id, reason: REASON }, 403, 'cannot_remove_self', true],
      ['staff assignment', { assignmentId: stRow.id, reason: REASON }, 404, 'not_found', true],
      ['unknown id', { assignmentId: crypto.randomUUID(), reason: REASON }, 404, 'not_found', true],
      ['assignmentId not a uuid', { assignmentId: 'not-a-uuid', reason: REASON }, 400, 'invalid_request', false],
      ['reason a number', { assignmentId: stRow.id, reason: 7 }, 400, 'invalid_request', false],
      ['reason 2 chars', { assignmentId: stRow.id, reason: 'ab' }, 400, 'reason_required', false],
      ['reason blank', { assignmentId: stRow.id, reason: '     ' }, 400, 'reason_required', false],
    ];
    for (const [label, p, status, code, stored] of cases) {
      const body = removeBody(p);
      const r = await call(x.s.accessToken, body);
      assertEquals(r.status, status, `${label}: ${show(r)}`);
      assertEquals(r.body, { ok: false, code }, label);
      assertEquals(await count('idempotency_keys', { actor_id: x.id, key: body.idempotencyKey }), stored ? 1 : 0, `${label}: stored = ${stored}`);
      assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${label}: no audit row`);
    }
    assertEquals(await platformRow(x.id), xRow, 'own platform_admin row kept');
    assertEquals((await activeRoles(c.st.id)).map((r) => r.id), [stRow.id], 'staff row kept');
  },
});

// ---------------------------------------------------------------------------------------------------------------
// AC-13 / AC-14: platform_admin.reset_pin (local only)

gatewayTest({
  name: 'AC-13 / AC-17 / AC-18: platform_admin.reset_pin of a locked platform admin → 200 {ok,userId}; new temporary hash at BCRYPT_COST, must_change_pin, lockout cleared, 1 account.platform_admin_pin_reset row; its old access token → 401 (sessions revoked); replay with another tempPin → stored body; other reason → idempotency_conflict (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const x = await actor();
    const OLD = newPin();
    const y = await personas.throwawayPlatformAdmin();
    try {
      const setPin = await admin.from('auth_pins').update({
        pin_hash: bcrypt.hashSync(OLD, BCRYPT_COST), failed_attempts: 5,
        locked_until: new Date(Date.now() + 10 * 60_000).toISOString(),
      }).eq('user_id', y.id);
      if (setPin.error) throw new Error(`lock Y: ${setPin.error.message}`);
      const ys = await sessionFor(y.id, admin);
      const tempPin = newPin();
      const body = resetBody({ userId: y.id, tempPin, reason: REASON });
      const r = await call(x.s.accessToken, body);
      assertEquals(r.status, 200, show(r));
      assertEquals(r.body, { ok: true, userId: y.id });

      const pins = await pinRow(y.id);
      assert(bcrypt.compareSync(tempPin, pins.pin_hash), 'new temporary PIN verifies');
      assert(!bcrypt.compareSync(OLD, pins.pin_hash), 'old PIN no longer verifies');
      assertEquals(bcrypt.getRounds(pins.pin_hash), BCRYPT_COST, 'bcrypt cost = BCRYPT_COST');
      assertEquals([pins.must_change_pin, pins.failed_attempts, pins.locked_until], [true, 0, null], 'pending + lockout cleared');

      const audit = await auditFor(body.idempotencyKey);
      assertEquals(audit, [{
        actor_id: x.id, actor_role: 'platform_admin', action: 'account.platform_admin_pin_reset', object_type: 'account',
        object_id: y.id, center_id: null, reason: REASON,
        before: { must_change_pin: false, locked: true }, after: { must_change_pin: true, locked: false },
        request_id: body.idempotencyKey,
      }]);
      assertNoPersonalData(JSON.stringify(audit), { pin: tempPin, phone: y.phone, name: y.displayName }, 'audit row');
      const idem = await idemRow(x.id, body.idempotencyKey);
      assertEquals(idem.map((i) => [i.action, i.request_hash]), [['platform_admin.reset_pin', await requestHash(body)]], 'A-5 hash (tempPin excluded)');

      // D-33/D-34: every session of Y deleted, so its old access token is refused by console-admin's getUser.
      const old = await call(ys.accessToken, resetBody({ userId: crypto.randomUUID(), tempPin: newPin(), reason: REASON }));
      assertEquals([old.status, old.body], [401, { ok: false, code: 'unauthorized' }], 'old access token after the reset');
      const prof = await userClient(ys).from('profiles').select('id');
      assertEquals([prof.error, prof.data], [null, []], 'old token reads nothing');

      const again = await call(x.s.accessToken, { ...body, tempPin: newPin() });
      assertEquals([again.status, again.body], [200, r.body], 'replay with another tempPin → stored response');
      assert(bcrypt.compareSync(tempPin, (await pinRow(y.id)).pin_hash), 'replay did not reset again');
      const other = await call(x.s.accessToken, { ...body, reason: `${REASON} other` });
      assertEquals([other.status, other.body], [409, { ok: false, code: 'idempotency_conflict' }], 'same key, other reason');
      assertEquals((await auditFor(body.idempotencyKey)).length, 1, 'still 1 audit row');
    } finally {
      await revokePlatformRows([y.id]);
    }
  },
});

gatewayTest({
  name: 'AC-14 / AC-18: platform_admin.reset_pin refusals — own userId → 403 cannot_reset_self (not stored); staff, member, removed platform admin, unknown id → 404 not_found (stored); weak / missing tempPin → 400 weak_pin; non-uuid userId or non-string tempPin → 400 invalid_request; reason 2 chars → 400 reason_required; no PIN changes (local only)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const x = await actor();
    const removed = await personas.throwawayPlatformAdmin();
    await revokePlatformRows([removed.id]);
    const targets = [x.id, c.st.id, c.m.id, removed.id];
    const before = await Promise.all(targets.map(pinRow));
    const cases: [string, Record<string, unknown>, number, string, boolean][] = [
      ['own userId', { userId: x.id, tempPin: newPin(), reason: REASON }, 403, 'cannot_reset_self', false],
      ['staff target', { userId: c.st.id, tempPin: newPin(), reason: REASON }, 404, 'not_found', true],
      ['member target', { userId: c.m.id, tempPin: newPin(), reason: REASON }, 404, 'not_found', true],
      ['removed platform admin', { userId: removed.id, tempPin: newPin(), reason: REASON }, 404, 'not_found', true],
      ['unknown id', { userId: crypto.randomUUID(), tempPin: newPin(), reason: REASON }, 404, 'not_found', true],
      ['tempPin 111111', { userId: c.st.id, tempPin: '111111', reason: REASON }, 400, 'weak_pin', false],
      ['tempPin missing', { userId: c.st.id, reason: REASON }, 400, 'weak_pin', false],
      ['userId not a uuid', { userId: 'not-a-uuid', tempPin: newPin(), reason: REASON }, 400, 'invalid_request', false],
      ['tempPin a number', { userId: c.st.id, tempPin: 482913, reason: REASON }, 400, 'invalid_request', false],
      ['reason 2 chars', { userId: c.st.id, tempPin: newPin(), reason: 'ab' }, 400, 'reason_required', false],
    ];
    for (const [label, p, status, code, stored] of cases) {
      const body = resetBody(p);
      const r = await call(x.s.accessToken, body);
      assertEquals(r.status, status, `${label}: ${show(r)}`);
      assertEquals(r.body, { ok: false, code }, label);
      assertEquals(await count('idempotency_keys', { actor_id: x.id, key: body.idempotencyKey }), stored ? 1 : 0, `${label}: stored = ${stored}`);
      assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${label}: no audit row`);
    }
    assertEquals(await Promise.all(targets.map(pinRow)), before, 'no target\'s auth_pins changed');
  },
});

// ---------------------------------------------------------------------------------------------------------------
// AC-18 / AC-33: no temporary PIN, phone or name leaves through responses, stored rows or the functions log

gatewayTest({
  name: 'AC-18 / AC-33: no temporary PIN or bcrypt hash in any response, idempotency_keys row or audit_events row of this file; none of its PINs or phones in the local functions log (local only)',
  ignore: !LOCAL,
  fn: async () => {
    assert(secretPins.size >= 10, `expected temporary PINs from this file (got ${secretPins.size})`);
    for (const [i, text] of sentTexts.entries()) {
      for (const pin of secretPins) assert(!text.includes(pin), `response #${i} holds a temporary PIN`);
      assert(!/\$2[aby]\$/.test(text), `response #${i} holds a bcrypt hash`);
    }
    const idem = await admin.from('idempotency_keys').select('actor_id, key, action, response').in('key', sentKeys);
    assertEquals(idem.error, null);
    assert((idem.data?.length ?? 0) >= 5, `expected stored idempotency rows (got ${idem.data?.length})`);
    const audit = await admin.from('audit_events')
      .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id')
      .in('request_id', sentKeys);
    assertEquals(audit.error, null);
    assert((audit.data?.length ?? 0) >= 4, `expected audit rows (got ${audit.data?.length})`);
    for (const [label, rows] of [['idempotency_keys', idem.data], ['audit_events', audit.data]] as const) {
      for (const row of rows ?? []) {
        const text = JSON.stringify(row);
        for (const pin of secretPins) assert(!text.includes(pin), `${label} row holds a temporary PIN`);
        for (const phone of apiPhones) assert(!text.includes(phone.slice(3)), `${label} row holds a phone`);
        assert(!/\$2[aby]\$/.test(text), `${label} row holds a bcrypt hash`);
      }
    }
    // AC-33 strict matcher (copy of console-admin.test.ts, owner-approved 2026-12-02).
    const strip = (text: string) =>
      text.split('\n').map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, '')).join('\n');
    const holds = (stripped: string, digits: string) => new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(stripped);
    const phoneRe = (national: string) => `(?:\\+?91|0091|0)?${national}`;
    const log = strip(await Deno.readTextFile('/tmp/functions.log'));
    for (const pin of secretPins) assert(!holds(log, pin), 'functions log holds a temporary PIN');
    for (const phone of apiPhones) assert(!holds(log, phoneRe(phone.slice(3))), 'functions log holds a phone number');
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Cleanup: restore the active platform-admin set to the baseline

gatewayTest('cleanup: revoke throwaway platform admins, delete this run\'s users and every GoTrue user holding a phone this file sent; the active platform-admin set equals the baseline again', async () => {
  for (const phone of apiPhones) for (const id of await authIdsByPhone(phone)) personas.track(id);
  const problems = await personas.cleanup();
  assertEquals(problems, [], 'cleanup problems');
  if (baseline !== null) {
    assertEquals((await personas.activePlatformAdminIds()).sort(), [...baseline].sort(), 'active platform admins = baseline');
  }
});
