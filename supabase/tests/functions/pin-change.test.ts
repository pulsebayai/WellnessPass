// 02 step 28: pin-change (AC-14, AC-15; D-21, D-26; spec API → "pin-change" steps 1–8 and Error codes; plan A-7).
// POST {phone, currentPin, newPin}. A correct temporary PIN + a valid new PIN stores the new hash, clears the
// pending flag and the counters, writes one account.pin_changed row (actor_role 'self') and returns a session.
// weak_pin / same_as_temporary / invalid_request are decided before any lookup and never counted; a wrong current
// PIN is 401 invalid and shares the 5-attempt lockout with pin-login (pin_attempt); unknown phone = same 401 body.
// Runs on the local stack (ci.yml functions) and, once wired (step 31), hosted dev nightly after console-admin.
// The per-IP 429 case is local only and last before cleanup (it fills the runner's pin-change bucket, then
// deletes that bucket row again).
// Budget (plan T-2): 5 pin-login calls (bucket pin-login:<runner IP>) and 26 pin-change calls (+2 in the local 429
// case, bucket pin-change:<runner IP>), every one through the pacer (test-utils/ip-budget.ts); an unexpected 429
// fails naming the bucket and is never retried. Step 33b (A-45 / A-46, section 8b) adds 2 of those pin-change calls
// plus 3 test sessions (session.ts verifyOtp, hosted Auth limit 30 per 5 min per IP) and 2 refresh grants.
// Data: throwaway users from test-utils/personas.ts (+91 90000 5xxxx, "E2E Tmp <runId> <n>", synthetic `.invalid`
// auth email so sessions can be minted), deleted by the cleanup test. No fixture user is touched. PINs below are
// test-only values.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { BCRYPT_COST } from '../../functions/_shared/pin.ts';
import { IpBudget, type OpenWindow } from './test-utils/ip-budget.ts';
import { type Persona, Personas } from './test-utils/personas.ts';
import { sessionFor, userClient } from './test-utils/session.ts';
import { gatewayTest } from './test-utils/gateway.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';

const TEMP = '590284'; // temporary PIN handed over in person (test-only)
const NEW_PIN = '736152'; // valid new PIN (isValidPin)
const NEW_PIN_B = '615843'; // second valid new PIN (concurrency case)
const WRONG = '907316';
const PLANNED_LOGIN = 5;
const PLANNED_CHANGE = 28;

const personas = new Personas();
const admin = personas.admin;

// ---------------------------------------------------------------------------------------------------------------
// Pacers: one per server bucket (pin-login:<ip>, pin-change:<ip>; spec NFR "Rate limits", plan T-2).

/** Busiest open window among keys with this prefix (same reader as pin-login-pending.test.ts). */
function windowReader(prefix: 'pin-login:' | 'pin-change:') {
  return async (): Promise<OpenWindow | null> => {
    const { data, error } = await admin.from('auth_rate_limits')
      .select('key, count, window_start')
      .like('key', `${prefix}%`)
      .order('window_start', { ascending: false })
      .limit(20);
    if (error) throw new Error(`pin-change test: read auth_rate_limits failed: ${error.message}`);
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
let loginPrepared = false;
let changePrepared = false;

type Res = { status: number; body: Record<string, unknown> | null; text: string };

async function post(fn: 'pin-login' | 'pin-change', body: string): Promise<Res> {
  const res = await fetch(`${URL_}/functions/v1/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}` },
    body,
  });
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try { parsed = JSON.parse(text); } catch { /* non-JSON body: reported via text */ }
  return { status: res.status, body: parsed, text };
}

/** One paced pin-login call (phone as national digits, as the apps send it). */
async function login(phoneE164: string, pin: string): Promise<Res> {
  if (!loginPrepared) {
    await loginBudget.prepare(PLANNED_LOGIN);
    loginPrepared = true;
  }
  await loginBudget.take();
  const r = await post('pin-login', JSON.stringify({ phone: phoneE164.slice(3), pin }));
  if (r.status === 429) throw loginBudget.rateLimited('pin-change.test pin-login');
  return r;
}

/** One paced pin-change call with a raw body. A 429 fails naming the bucket unless `allow429` (local 429 case). */
async function changeRaw(body: string, allow429 = false): Promise<Res> {
  if (!changePrepared) {
    await changeBudget.prepare(PLANNED_CHANGE);
    changePrepared = true;
  }
  await changeBudget.take();
  const r = await post('pin-change', body);
  if (r.status === 429 && !allow429) throw changeBudget.rateLimited('pin-change.test');
  return r;
}

/** One paced pin-change call (phone as national digits). */
function change(phoneE164: string, currentPin: string, newPin: string): Promise<Res> {
  return changeRaw(JSON.stringify({ phone: phoneE164.slice(3), currentPin, newPin }));
}

/** Status line used in every assertion so a red run reads "expected 200, got 404". */
const got = (r: Res, want: number) =>
  `expected ${want}, got ${r.status} (body keys: ${r.body ? JSON.stringify(Object.keys(r.body)) : r.text.slice(0, 120)})`;

// ---------------------------------------------------------------------------------------------------------------
// Service-role reads and setup

type PinRow = { pin_hash: string; failed_attempts: number; locked_until: string | null; must_change_pin: boolean };

async function pinRow(userId: string): Promise<PinRow> {
  const { data, error } = await admin.from('auth_pins')
    .select('pin_hash, failed_attempts, locked_until, must_change_pin').eq('user_id', userId).single();
  if (error) throw new Error(`pin-change test: auth_pins read failed: ${error.message}`);
  return data as PinRow;
}

/** Every audit row about or by this user. */
async function auditRows(userId: string) {
  const { data, error } = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id')
    .or(`actor_id.eq.${userId},object_id.eq.${userId}`);
  if (error) throw new Error(`pin-change test: audit read failed: ${error.message}`);
  return data ?? [];
}

/** Pending user (must_change_pin) whose temporary PIN is TEMP, hashed at BCRYPT_COST. */
function pendingUser(): Promise<Persona> {
  return personas.user({ mustChangePin: true, pinHash: bcrypt.hashSync(TEMP, BCRYPT_COST) });
}

async function lockFor(userId: string, minutes: number): Promise<void> {
  const until = new Date(Date.now() + minutes * 60_000).toISOString();
  const r = await admin.from('auth_pins').update({ failed_attempts: 5, locked_until: until }).eq('user_id', userId);
  if (r.error) throw new Error(`pin-change test: lock setup failed: ${r.error.message}`);
}

/** A +91 90000 5xxxx test number no profile holds. */
async function unknownPhone(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const phone = `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    const { count, error } = await admin.from('profiles').select('id', { count: 'exact', head: true }).eq('phone_e164', phone);
    if (error) throw new Error(`pin-change test: profiles count failed: ${error.message}`);
    if ((count ?? 0) === 0) return phone;
  }
  throw new Error('pin-change test: no free +91 90000 5xxxx test number after 20 draws');
}

/** Serialised text must hold no PIN, phone (national or E.164), display name or bcrypt hash. */
function assertNoSecrets(text: string, s: { pins: string[]; phone: string; name?: string }, label: string) {
  for (const pin of s.pins) assert(!new RegExp(`(?<!\\d)${pin}(?!\\d)`).test(text), `${label}: holds a PIN`);
  assert(!text.includes(s.phone.slice(3)), `${label}: holds the phone`);
  if (s.name) assert(!text.includes(s.name), `${label}: holds the display name`);
  assert(!/\$2[aby]\$/.test(text), `${label}: holds a bcrypt hash`);
}

const noTokens = (r: Res, label: string) =>
  assert(!/access_token|refresh_token/.test(r.text), `${label}: no tokens in the response`);

// ---------------------------------------------------------------------------------------------------------------
// 1. AC-14 happy path

gatewayTest('AC-14: happy path → 200 tokens; session reads own profile; old PIN 401 and new PIN 200 on pin-login; 1 account.pin_changed row', async () => {
  const u = await pendingUser();
  const pre = await admin.from('auth_pins').update({ failed_attempts: 2 }).eq('user_id', u.id);
  if (pre.error) throw pre.error;

  const r = await change(u.phone, TEMP, NEW_PIN);
  assertEquals(r.status, 200, got(r, 200));
  assert(r.body, 'JSON body');
  assertEquals(Object.keys(r.body).sort(), ['access_token', 'expires_at', 'refresh_token'], 'body is the session, as pin-login');
  assert(typeof r.body.access_token === 'string' && r.body.access_token.length > 20, 'access_token');
  assert(typeof r.body.refresh_token === 'string' && r.body.refresh_token.length > 0, 'refresh_token');
  assertNoSecrets(r.text, { pins: [TEMP, NEW_PIN], phone: u.phone, name: u.displayName }, 'response');

  // The session belongs to the user and reads their own profile (pending gate lifted, RLS applies).
  const own = await userClient({ userId: u.id, accessToken: r.body.access_token as string, refreshToken: '' })
    .from('profiles').select('id, display_name').eq('id', u.id);
  assertEquals(own.error, null, `own profile read: ${own.error?.message}`);
  assertEquals(own.data, [{ id: u.id, display_name: u.displayName }], 'own profile visible through the new session');

  const row = await pinRow(u.id);
  assertEquals(row.must_change_pin, false, 'pending flag cleared');
  assertEquals(row.failed_attempts, 0, 'counter cleared');
  assertEquals(row.locked_until, null, 'no lock');
  assertEquals(bcrypt.getRounds(row.pin_hash), BCRYPT_COST, 'new hash at BCRYPT_COST (D-26)');
  assert(bcrypt.compareSync(NEW_PIN, row.pin_hash), 'stored hash verifies the new PIN');
  assert(!bcrypt.compareSync(TEMP, row.pin_hash), 'stored hash no longer verifies the temporary PIN');

  const old = await login(u.phone, TEMP);
  assertEquals(old.status, 401, `old PIN on pin-login: ${got(old, 401)}`);
  assertEquals(old.body, { code: 'invalid' });
  const fresh = await login(u.phone, NEW_PIN);
  assertEquals(fresh.status, 200, `new PIN on pin-login: ${got(fresh, 200)}`);
  assert(typeof fresh.body?.access_token === 'string', 'pin-login returns a session for the new PIN');

  const audit = await auditRows(u.id);
  assertEquals(audit.length, 1, `exactly 1 audit row for the user (got ${audit.length})`);
  assertEquals(audit[0], {
    actor_id: u.id,
    actor_role: 'self',
    action: 'account.pin_changed',
    object_type: 'account',
    object_id: u.id,
    center_id: null,
    reason: null,
    before: { must_change_pin: true },
    after: { must_change_pin: false },
    request_id: null,
  });
  assertNoSecrets(JSON.stringify(audit[0]), { pins: [TEMP, NEW_PIN], phone: u.phone, name: u.displayName }, 'audit row');
  assert(!JSON.stringify(audit[0]).includes(u.phone), 'audit row: holds the E.164 phone');
});

// ---------------------------------------------------------------------------------------------------------------
// 2. AC-15 weak_pin / same_as_temporary: before any lookup, never counted

gatewayTest('AC-15: weak_pin (123456, 111111) and same_as_temporary → 400, not counted (failed_attempts 0), no user lookup (unknown phone gives the same 400)', async () => {
  const u = await pendingUser();
  const before = await pinRow(u.id);
  const locked = await pendingUser();
  await lockFor(locked.id, 10);
  const nobody = await unknownPhone();

  // A wrong current PIN with a weak new PIN: decided before the PIN is checked, so nothing is counted.
  const weakWrong = await change(u.phone, WRONG, '123456');
  assertEquals(weakWrong.status, 400, got(weakWrong, 400));
  assertEquals(weakWrong.body, { code: 'weak_pin' });
  const weakRight = await change(u.phone, TEMP, '111111');
  assertEquals(weakRight.status, 400, got(weakRight, 400));
  assertEquals(weakRight.body, { code: 'weak_pin' });
  const same = await change(u.phone, TEMP, TEMP);
  assertEquals(same.status, 400, got(same, 400));
  assertEquals(same.body, { code: 'same_as_temporary' });

  // No lookup: an unknown phone gives byte-identical answers, and a locked account is not reported as locked.
  const weakNobody = await change(nobody, WRONG, '123456');
  assertEquals([weakNobody.status, weakNobody.text], [weakWrong.status, weakWrong.text], 'unknown phone: same weak_pin answer');
  const sameNobody = await change(nobody, TEMP, TEMP);
  assertEquals([sameNobody.status, sameNobody.text], [same.status, same.text], 'unknown phone: same same_as_temporary answer');
  const weakLocked = await change(locked.phone, TEMP, '123456');
  assertEquals(weakLocked.status, 400, `locked account: ${got(weakLocked, 400)} (validation precedes the lock check)`);
  assertEquals(weakLocked.body, { code: 'weak_pin' });

  for (const r of [weakWrong, weakRight, same, weakNobody, sameNobody, weakLocked]) noTokens(r, `${r.status} ${r.text}`);
  const after = await pinRow(u.id);
  assertEquals(after.failed_attempts, 0, 'not counted');
  assertEquals(after.must_change_pin, true, 'still pending');
  assertEquals(after.pin_hash, before.pin_hash, 'hash untouched');
  const lockedAfter = await pinRow(locked.id);
  assertEquals(lockedAfter.failed_attempts, 5, 'locked account: counter untouched');
  assertEquals(lockedAfter.must_change_pin, true, 'locked account: still pending');
  assertEquals(await auditRows(u.id), [], 'no audit row');
  assertEquals(await auditRows(locked.id), [], 'locked account: no audit row');
});

// ---------------------------------------------------------------------------------------------------------------
// 3. malformed body

gatewayTest('AC-15: malformed body (not JSON, empty object, bad phone, short / non-digit / missing currentPin) → 400 invalid_request, nothing counted or changed', async () => {
  const u = await pendingUser();
  const before = await pinRow(u.id);
  const national = u.phone.slice(3);
  const bodies: [string, string][] = [
    ['not JSON', 'not json'],
    ['empty object', '{}'],
    ['bad phone', JSON.stringify({ phone: '12345', currentPin: TEMP, newPin: NEW_PIN })],
    ['currentPin 5 digits', JSON.stringify({ phone: national, currentPin: TEMP.slice(1), newPin: NEW_PIN })],
    ['currentPin non-digit', JSON.stringify({ phone: national, currentPin: 'abcdef', newPin: NEW_PIN })],
    ['currentPin missing', JSON.stringify({ phone: national, newPin: NEW_PIN })],
  ];
  for (const [label, body] of bodies) {
    const r = await changeRaw(body);
    assertEquals(r.status, 400, `${label}: ${got(r, 400)}`);
    assertEquals(r.body, { code: 'invalid_request' }, `${label}: body`);
    noTokens(r, label);
  }
  const after = await pinRow(u.id);
  assertEquals(after.failed_attempts, 0, 'not counted');
  assertEquals(after.must_change_pin, true, 'still pending');
  assertEquals(after.pin_hash, before.pin_hash, 'hash untouched');
  assertEquals(await auditRows(u.id), [], 'no audit row');
});

// ---------------------------------------------------------------------------------------------------------------
// 4. unknown phone = wrong PIN

gatewayTest('AC-15: unknown phone → the same 401 body as a wrong PIN (which is counted)', async () => {
  const u = await pendingUser();
  const nobody = await unknownPhone();

  const wrong = await change(u.phone, WRONG, NEW_PIN);
  assertEquals(wrong.status, 401, got(wrong, 401));
  assertEquals(wrong.body, { code: 'invalid' }, 'pin-login\'s 01 {code} shape');
  const unknown = await change(nobody, WRONG, NEW_PIN);
  assertEquals(unknown.status, 401, `unknown phone: ${got(unknown, 401)}`);
  assertEquals(unknown.text, wrong.text, 'byte-identical body');
  noTokens(wrong, 'wrong PIN');
  noTokens(unknown, 'unknown phone');

  const after = await pinRow(u.id);
  assertEquals(after.failed_attempts, 1, 'wrong current PIN counted (shared pin_attempt counter)');
  assertEquals(after.must_change_pin, true, 'still pending');
  assertEquals(await auditRows(u.id), [], 'no audit row');
});

// ---------------------------------------------------------------------------------------------------------------
// 5. shared lockout with pin-login

gatewayTest('AC-15: shared counter — 3 wrong on pin-change + 2 wrong on pin-login → 423 locked (correct PIN refused)', async () => {
  const u = await pendingUser();
  const before = await pinRow(u.id);
  for (let i = 1; i <= 3; i++) {
    const r = await change(u.phone, WRONG, NEW_PIN);
    assertEquals(r.status, 401, `pin-change wrong #${i}: ${got(r, 401)}`);
    assertEquals(r.body, { code: 'invalid' });
  }
  assertEquals((await pinRow(u.id)).failed_attempts, 3, 'pin-change counted 3');
  for (let i = 4; i <= 5; i++) {
    const r = await login(u.phone, WRONG);
    assertEquals(r.status, 401, `pin-login wrong #${i}: ${got(r, 401)}`);
    assertEquals(r.body, { code: 'invalid' });
  }
  const mid = await pinRow(u.id);
  assert(mid.locked_until !== null && Date.parse(mid.locked_until) > Date.now(), 'the 5th wrong PIN (any function) locks');

  const r = await change(u.phone, TEMP, NEW_PIN);
  assertEquals(r.status, 423, `correct temporary PIN while locked: ${got(r, 423)}`);
  assertEquals(r.body?.code, 'locked');
  const n = r.body?.retryAfterMin;
  assert(typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 15, `retryAfterMin 1..15 (got ${n})`);
  noTokens(r, 'locked');

  const after = await pinRow(u.id);
  assertEquals(after.must_change_pin, true, 'still pending');
  assertEquals(after.pin_hash, before.pin_hash, 'hash untouched');
  assertEquals(await auditRows(u.id), [], 'no audit row');
});

// ---------------------------------------------------------------------------------------------------------------
// 6. locked account

gatewayTest('AC-15: locked account → 423 locked + retryAfterMin, for the correct and a wrong current PIN; nothing changes', async () => {
  const u = await pendingUser();
  await lockFor(u.id, 10);
  const before = await pinRow(u.id);

  const right = await change(u.phone, TEMP, NEW_PIN);
  assertEquals(right.status, 423, got(right, 423));
  assert(right.body, 'JSON body');
  assertEquals(Object.keys(right.body).sort(), ['code', 'retryAfterMin'], 'body {code, retryAfterMin}');
  assertEquals(right.body.code, 'locked');
  const n = right.body.retryAfterMin;
  assert(typeof n === 'number' && n >= 9 && n <= 11, `retryAfterMin ≈ 10 for a 10-minute lock (got ${n})`);
  const wrong = await change(u.phone, WRONG, NEW_PIN);
  assertEquals(wrong.status, 423, `wrong PIN while locked: ${got(wrong, 423)}`);
  assertEquals(wrong.body?.code, 'locked');
  noTokens(right, 'correct PIN');
  noTokens(wrong, 'wrong PIN');

  const after = await pinRow(u.id);
  assertEquals(after, before, 'auth_pins row unchanged (counter, lock, flag, hash)');
  assertEquals(await auditRows(u.id), [], 'no audit row');
});

// ---------------------------------------------------------------------------------------------------------------
// 7. no pending change

gatewayTest('AC-15: no pending change, correct PIN → 409 not_required; hash unchanged, no session, no audit row', async () => {
  const hash = bcrypt.hashSync(TEMP, BCRYPT_COST);
  const u = await personas.user({ mustChangePin: false, pinHash: hash });

  const r = await change(u.phone, TEMP, NEW_PIN);
  assertEquals(r.status, 409, got(r, 409));
  assertEquals(r.body, { code: 'not_required' });
  noTokens(r, 'not_required');

  const after = await pinRow(u.id);
  assertEquals(after.pin_hash, hash, 'hash unchanged');
  assertEquals(after.must_change_pin, false);
  assertEquals(after.failed_attempts, 0, 'a correct PIN is not counted');
  assertEquals(await auditRows(u.id), [], 'no audit row');
});

// ---------------------------------------------------------------------------------------------------------------
// 8. concurrency

gatewayTest('AC-14: two concurrent changes → one 200, the other 409 not_required or 401 invalid; one audit row; the winner\'s PIN signs in', async () => {
  const u = await pendingUser();
  const [a, b] = await Promise.all([change(u.phone, TEMP, NEW_PIN), change(u.phone, TEMP, NEW_PIN_B)]);
  const results = [{ r: a, pin: NEW_PIN }, { r: b, pin: NEW_PIN_B }];
  const winners = results.filter((x) => x.r.status === 200);
  const losers = results.filter((x) => x.r.status !== 200);
  assertEquals(winners.length, 1, `exactly one 200 (got ${a.status} and ${b.status}: ${a.text.slice(0, 80)} | ${b.text.slice(0, 80)})`);
  const loser = losers[0]!.r;
  assert(
    (loser.status === 409 && loser.body?.code === 'not_required') || (loser.status === 401 && loser.body?.code === 'invalid'),
    `the other: 409 not_required or 401 invalid (got ${loser.status} ${loser.text.slice(0, 120)})`,
  );
  noTokens(loser, 'loser');
  const winner = winners[0]!;

  const row = await pinRow(u.id);
  assertEquals(row.must_change_pin, false, 'pending flag cleared once');
  assert(bcrypt.compareSync(winner.pin, row.pin_hash), 'stored hash is the winner\'s new PIN');
  assert(!bcrypt.compareSync(losers[0]!.pin, row.pin_hash), 'the loser\'s new PIN was not stored');
  const audit = await auditRows(u.id);
  assertEquals(audit.length, 1, `exactly 1 account.pin_changed row (got ${audit.length})`);
  assertEquals(audit[0]!.action, 'account.pin_changed');
  assertNoSecrets(JSON.stringify(audit[0]), { pins: [TEMP, NEW_PIN, NEW_PIN_B], phone: u.phone, name: u.displayName }, 'audit row');

  const signIn = await login(u.phone, winner.pin);
  assertEquals(signIn.status, 200, `winner's new PIN on pin-login: ${got(signIn, 200)}`);
});

// ---------------------------------------------------------------------------------------------------------------
// 8b. A-45 / A-46 (02 step 33b): sessions and access tokens after a reset and a completed change.
// Local + hosted. Budget: 3 sessionFor (verifyOtp), 2 pin-change calls, 2 refresh grants, 1 admin signOut.

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Refresh-token grant (Auth API); returns status + body text. */
async function refreshGrant(refreshToken: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${URL_}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  return { status: res.status, text: await res.text() };
}

gatewayTest('A-45: a successful change deletes sessions minted while pending; the returned session works', async () => {
  const u = await pendingUser();
  const r0 = await sessionFor(u.id, admin); // a session minted while the change is pending
  const r = await change(u.phone, TEMP, NEW_PIN);
  assertEquals(r.status, 200, got(r, 200));
  const old = await refreshGrant(r0.refreshToken);
  assert(old.status >= 400 && old.status < 500,
    `refresh token minted while pending must be refused with 4xx after the change (got ${old.status}: ${old.text.slice(0, 200)})`);
  assert(!old.text.includes('access_token'), 'no new session from the pending-time refresh token');
  const fresh = await refreshGrant(String(r.body?.refresh_token ?? ''));
  assertEquals(fresh.status, 200, `the refresh token returned by pin-change works (got ${fresh.status}: ${fresh.text.slice(0, 200)})`);
});

gatewayTest('A-46: an access token issued before a reset reads nothing after the change completes', async () => {
  const center = await personas.center();
  const ca = await personas.user({ role: 'center_admin', centerId: center.id });
  const st = await personas.user({ role: 'staff', centerId: center.id });
  const t0 = await sessionFor(st.id, admin);
  const pre = await userClient(t0).from('profiles').select('id').eq('id', st.id);
  assertEquals([pre.error, pre.data], [null, [{ id: st.id }]], 'precondition: T0 reads its own profile');

  const key = crypto.randomUUID();
  const reset = await admin.rpc('admin_reset_pin', {
    p_actor: ca.id, p_request_id: key, p_request_hash: await sha256Hex(`e2e-a46-${key}`), p_center_id: center.id,
    p_user_id: st.id, p_temp_pin_hash: bcrypt.hashSync(TEMP, BCRYPT_COST), p_reason: 'E2E forgot PIN',
  });
  assertEquals([reset.error, reset.data], [null, { ok: true, userId: st.id }], 'CA resets the staff PIN');
  const r = await change(st.phone, TEMP, NEW_PIN);
  assertEquals(r.status, 200, got(r, 200));

  const old = userClient(t0);
  const prof = await old.from('profiles').select('id');
  assertEquals([prof.error, prof.data], [null, []], 'T0 (issued before the reset): no profile row after the change');
  const my = await old.from('my_role_assignments').select('id');
  assertEquals([my.error, my.data], [null, []], 'T0: no my_role_assignments row after the change');
  const own = await userClient({ userId: st.id, accessToken: String(r.body?.access_token ?? ''), refreshToken: '' })
    .from('profiles').select('id').eq('id', st.id);
  assertEquals([own.error, own.data], [null, [{ id: st.id }]], 'the token returned by pin-change reads its own profile');
});

gatewayTest('A-46: signing out a session kills its access token at once', async () => {
  const u = await personas.user();
  const t = await sessionFor(u.id, admin);
  const pre = await userClient(t).from('profiles').select('id').eq('id', u.id);
  assertEquals([pre.error, pre.data], [null, [{ id: u.id }]], 'precondition: T reads its own profile');
  const out = await admin.auth.admin.signOut(t.accessToken, 'local');
  assertEquals(out.error, null, `admin signOut(T, local): ${out.error?.message}`);
  const after = await userClient(t).from('profiles').select('id').eq('id', u.id);
  assertEquals([after.error, after.data], [null, []], 'T reads nothing right after its session was signed out');
});

// ---------------------------------------------------------------------------------------------------------------
// 9. per-IP limit (local only, last before cleanup)

gatewayTest({
  name: 'per-IP pin-change:<ip> limit → 429 rate_limited before any validation (local stack only)',
  ignore: !LOCAL,
  fn: async () => {
    type Bucket = { key: string; count: number; window_start: string };
    const snapshot = async (): Promise<Map<string, Bucket>> => {
      const { data, error } = await admin.from('auth_rate_limits').select('key, count, window_start').like('key', 'pin-change:%');
      if (error) throw new Error(`pin-change test: bucket read failed: ${error.message}`);
      return new Map((data as Bucket[]).map((b) => [b.key, b]));
    };
    const nobody = await unknownPhone();
    const weakBody = JSON.stringify({ phone: nobody.slice(3), currentPin: WRONG, newPin: '123456' });

    // One call under the limit identifies this runner's bucket: the only pin-change:* key it created or bumped.
    const before = await snapshot();
    const first = await changeRaw(weakBody);
    assertEquals(first.status, 400, `under the limit: ${got(first, 400)}`);
    assertEquals(first.body, { code: 'weak_pin' });
    const after = await snapshot();
    const bumped = [...after.values()].filter((b) => {
      const p = before.get(b.key);
      return !p || p.count !== b.count || p.window_start !== b.window_start;
    });
    assertEquals(bumped.length, 1, `exactly one pin-change:<ip> bucket hit by the call (got ${JSON.stringify(bumped.map((b) => b.key))})`);
    const key = bumped[0]!.key;

    // Fill that bucket past any configured PIN_LOGIN_IP_LIMIT (ci.env 1000, default 60) in an open window.
    const fill = await admin.from('auth_rate_limits')
      .update({ count: 1_000_000, window_start: new Date().toISOString() }).eq('key', key);
    if (fill.error) throw new Error(`pin-change test: bucket fill failed: ${fill.error.message}`);
    try {
      const limited = await changeRaw(weakBody, true);
      assertEquals(limited.status, 429, `bucket ${key} full: ${got(limited, 429)} (the limit precedes validation)`);
      assertEquals(limited.body, { code: 'rate_limited' });
      noTokens(limited, 'rate_limited');
    } finally {
      // Restore: later local suites on this stack must not inherit a full pin-change bucket.
      const del = await admin.from('auth_rate_limits').delete().eq('key', key);
      if (del.error) throw new Error(`pin-change test: bucket restore failed: ${del.error.message}`);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------

gatewayTest('cleanup: delete this run\'s users', async () => {
  assertEquals(await personas.cleanup(), []);
});
