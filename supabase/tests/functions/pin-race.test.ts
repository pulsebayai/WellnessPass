// 02 step 33b (A-45 / D-33, A-46 / D-34): PIN reset races, made deterministic with a held transaction.
// LOCAL STACK ONLY (ci.yml functions job; not in the hosted regression list): it opens direct Postgres connections
// to SUPABASE_DB_URL ?? postgresql://postgres:postgres@127.0.0.1:54322/postgres and refuses any host other than
// 127.0.0.1 / localhost (as supabase/tests/migrations/02_app_role.test.sh does).
// Driver: jsr:@db/postgres (deno-postgres), not the planned npm:postgres@3.4.7: the repo root package.json puts
// Deno in node_modules "manual" mode, so an npm: package that is not a root devDependency fails module resolution
// for the whole functions job (seen on CI run 47028063136). One Client = one connection; T1, the waiting call
// and the poller each get their own.
// Harness: T1 = a transaction held open on its own connection. "Blocked" = pg_stat_activity shows, within 5 s
// (polled every 50 ms), a backend whose pg_blocking_pids holds T1's pid; otherwise the case fails with
// `harness: request never blocked on T1` (no retry). Only after that does T1 commit, so the interleaving is fixed:
//   S1 / S2 / R2b: T1 = an uncommitted admin_reset_pin (row lock on auth_pins) while the SQL call / request waits.
//   R2a / R1: T1 = `select 1 from auth.users where id = target for update`, which GoTrue's session minting waits
//     for (it updates the user row); T1 then runs the reset and commits, so the reset lands between the function's
//     PIN check and the end of its mint — the window the post-mint re-check (pin_still_current) closes.
// Expected red before the build: S1 / S2 fail on the missing SQL functions; R2b, R2a, R1 return 200 with a session.
// R1 control and the A-46 session_id case are guards (green before and after the build).
// If R1 / R2a fail with the harness message (GoTrue does not touch auth.users while minting), log
// `Blocked - needs architect`; never loosen the assertions (plan A-45 "Tester").
// Data: throwaway center + users from test-utils/personas.ts (+91 90000 5xxxx, "E2E Tmp <runId> <n>"), deleted by
// the cleanup test. PINs and hashes below are test-only values. Pacing: every pin-login / pin-change call goes
// through the T-2 pacer (local bucket); a 429 fails naming the bucket.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, optional SUPABASE_DB_URL.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { Client } from 'jsr:@db/postgres@0.19.5';
import { BCRYPT_COST } from '../../functions/_shared/pin.ts';
import { IpBudget, type OpenWindow } from './test-utils/ip-budget.ts';
import { type Persona, Personas } from './test-utils/personas.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const DB_URL = Deno.env.get('SUPABASE_DB_URL') ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DB_LOCAL = /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URL);

const PIN_P = '482915'; // a signed-in user's PIN (test-only)
const TEMP_A = '590284'; // temporary PIN handed over first (test-only)
const TEMP_B = '613970'; // temporary PIN of the racing reset (test-only)
const NEW_PIN = '736152'; // the PIN the user tries to set (isValidPin)
const PLANNED_LOGIN = 4;
const PLANNED_CHANGE = 4;
const POLL_MS = 50;
const BLOCK_WAIT_MS = 5_000;

const personas = new Personas();
const admin = personas.admin;
const T = { ignore: !LOCAL, sanitizeOps: false, sanitizeResources: false };

// ---------------------------------------------------------------------------------------------------------------
// Direct DB (local only)

const opened = new Set<Client>();
/** A new connection (local only). */
async function connect(): Promise<Client> {
  if (!DB_LOCAL) throw new Error('pin-race.test.ts writes data and runs only against the local stack (got a non-local SUPABASE_DB_URL)');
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
let mainP: Promise<Client> | null = null;
/** Shared connection for autocommit reads and the blocked-backend poll. */
const main = () => (mainP ??= connect());
/** Rows of a parameterised query ($1, $2, …). */
async function q<T>(c: Client, text: string, ...args: unknown[]): Promise<T[]> {
  return (await c.queryObject<T>(text, args)).rows;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Holds a transaction open on its own connection; T1 in the plan. */
async function openT1() {
  const conn = await connect();
  await conn.queryArray('begin');
  const [{ pid }] = await q<{ pid: number }>(conn, 'select pg_backend_pid() as pid');
  let open = true;
  return {
    conn,
    pid,
    async commit() { if (open) { open = false; await conn.queryArray('commit'); } },
    async close() {
      if (open) { open = false; await conn.queryArray('rollback').catch(() => {}); }
      await disconnect(conn);
    },
  };
}

/** Waits until some backend is blocked by `pid`; fails if `pending` settles first or nothing blocks within 5 s. */
async function waitBlockedOn(pid: number, pending: Promise<unknown>, label: string): Promise<void> {
  const settled: { done: boolean; v?: unknown } = { done: false };
  pending.then((v) => { settled.done = true; settled.v = v; }, (e) => { settled.done = true; settled.v = e; });
  const deadline = Date.now() + BLOCK_WAIT_MS;
  while (Date.now() < deadline) {
    if (settled.done) {
      const v = settled.v;
      const code = (v as { fields?: { code?: string } } | null)?.fields?.code ?? '';
      const what = v instanceof Error ? `error ${code} ${v.message}` : JSON.stringify(v)?.slice(0, 200);
      throw new Error(`harness: request never blocked on T1 (${label} finished first: ${what})`);
    }
    const rows = await q(await main(), 'select pid from pg_stat_activity where $1::int = any (pg_blocking_pids(pid))', pid);
    if (rows.length > 0) return;
    await sleep(POLL_MS);
  }
  throw new Error(`harness: request never blocked on T1 (${label})`);
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** admin_reset_pin(CA → target at the center, temp hash) on the given connection (T1 or autocommit). */
async function resetOn(conn: Client, actor: string, centerId: string, target: string, tempHash: string) {
  const key = crypto.randomUUID();
  const hash = await sha256Hex(`e2e-pin-race-${key}`);
  const [{ r }] = await q<{ r: Record<string, unknown> }>(conn,
    `select public.admin_reset_pin($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, $6::text, 'E2E race reset') as r`,
    actor, key, hash, centerId, target, tempHash);
  assertEquals(r, { ok: true, userId: target }, 'admin_reset_pin in T1 → ok');
}

async function pinRow(userId: string) {
  const [row] = await q<{ pin_hash: string; must_change_pin: boolean }>(await main(),
    'select pin_hash, must_change_pin from public.auth_pins where user_id = $1::uuid', userId);
  assert(row, 'auth_pins row exists');
  return row;
}

async function auditActions(userId: string): Promise<string[]> {
  const rows = await q<{ action: string }>(await main(),
    'select action from public.audit_events where object_id = $1::uuid order by occurred_at, id', userId);
  return rows.map((r) => r.action).sort();
}

async function sessionCount(userId: string, sessionId?: string): Promise<number> {
  const [{ n }] = sessionId
    ? await q<{ n: number }>(await main(), 'select count(*)::int as n from auth.sessions where user_id = $1::uuid and id = $2::uuid', userId, sessionId)
    : await q<{ n: number }>(await main(), 'select count(*)::int as n from auth.sessions where user_id = $1::uuid', userId);
  return n;
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP (paced, T-2)

function windowReader(prefix: 'pin-login:' | 'pin-change:') {
  return async (): Promise<OpenWindow | null> => {
    const { data, error } = await admin.from('auth_rate_limits')
      .select('key, count, window_start').like('key', `${prefix}%`)
      .order('window_start', { ascending: false }).limit(20);
    if (error) throw new Error(`pin-race test: read auth_rate_limits failed: ${error.message}`);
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

async function post(fn: 'pin-login' | 'pin-change', body: Record<string, string>): Promise<Res> {
  const res = await fetch(`${URL_}/functions/v1/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try { parsed = JSON.parse(text); } catch { /* non-JSON: reported via text */ }
  return { status: res.status, body: parsed, text };
}

/** Takes a pacer slot, then starts the request and returns it in flight ({res}, not awaited: an async function
 *  would adopt a returned promise), so the caller can hold T1 while it runs. */
async function startLogin(u: Persona, pin: string): Promise<{ res: Promise<Res> }> {
  if (!loginPrepared) { await loginBudget.prepare(PLANNED_LOGIN); loginPrepared = true; }
  await loginBudget.take();
  const res = post('pin-login', { phone: u.phone.slice(3), pin }).then((r) => {
    if (r.status === 429) throw loginBudget.rateLimited('pin-race.test pin-login');
    return r;
  });
  return { res };
}
async function startChange(u: Persona, currentPin: string, newPin: string): Promise<{ res: Promise<Res> }> {
  if (!changePrepared) { await changeBudget.prepare(PLANNED_CHANGE); changePrepared = true; }
  await changeBudget.take();
  const res = post('pin-change', { phone: u.phone.slice(3), currentPin, newPin }).then((r) => {
    if (r.status === 429) throw changeBudget.rateLimited('pin-race.test pin-change');
    return r;
  });
  return { res };
}

const got = (r: Res, want: number) =>
  `expected ${want}, got ${r.status} (body keys: ${r.body ? JSON.stringify(Object.keys(r.body)) : r.text.slice(0, 120)})`;
const noTokens = (r: Res, label: string) =>
  assert(!/access_token|refresh_token/.test(r.text), `${label}: no tokens in the response`);

/** Payload of a JWT (no signature check; the claim shape is what is tested). */
function jwtPayload(token: string): Record<string, unknown> {
  const part = token.split('.')[1] ?? '';
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------------------------------------------
// Personas: one center, its center admin (the resetting actor), a fresh target per case

let ctxP: Promise<{ centerId: string; ca: Persona }> | null = null;
function ctx() {
  ctxP ??= (async () => {
    const c = await personas.center();
    const ca = await personas.user({ role: 'center_admin', centerId: c.id });
    return { centerId: c.id, ca };
  })();
  return ctxP;
}
const hashOf = (pin: string) => bcrypt.hashSync(pin, BCRYPT_COST);
async function pendingTarget(centerId: string) {
  return await personas.user({ role: 'staff', centerId, mustChangePin: true, pinHash: hashOf(TEMP_A) });
}
async function signedInTarget(centerId: string) {
  return await personas.user({ role: 'staff', centerId, mustChangePin: false, pinHash: hashOf(PIN_P) });
}

// ---------------------------------------------------------------------------------------------------------------
// S1, S2: the SQL functions wait for an uncommitted reset

Deno.test({
  ...T,
  name: 'S1 SQL: complete_pin_change_checked waits for an uncommitted reset and returns stale',
  fn: async () => {
    const { centerId, ca } = await ctx();
    const u = await pendingTarget(centerId);
    const hashA = (await pinRow(u.id)).pin_hash;
    const t1 = await openT1();
    const other = await connect();
    let pending: Promise<{ r: string }[]> | null = null;
    try {
      await resetOn(t1.conn, ca.id, centerId, u.id, hashOf(TEMP_B));
      pending = q<{ r: string }>(other, 'select public.complete_pin_change_checked($1::uuid, $2::text, $3::text) as r',
        u.id, hashA, hashOf(NEW_PIN));
      await waitBlockedOn(t1.pid, pending, 'complete_pin_change_checked');
      await t1.commit();
      const [{ r }] = await pending;
      assertEquals(r, 'stale', 'the CAS re-evaluates on the reset row: expected hash A is gone → stale');
      const row = await pinRow(u.id);
      assert(bcrypt.compareSync(TEMP_B, row.pin_hash), 'stored hash is the reset\'s temp B');
      assertEquals(row.must_change_pin, true, 'still pending');
    } finally {
      await t1.close();
      await pending?.catch(() => {});
      await disconnect(other);
    }
  },
});

Deno.test({
  ...T,
  name: 'S2 SQL: pin_still_current waits for an uncommitted reset and returns false',
  fn: async () => {
    const { centerId, ca } = await ctx();
    // Not pending with hash P, so a read that did not wait for the reset would answer true.
    const u = await signedInTarget(centerId);
    const hashP = (await pinRow(u.id)).pin_hash;
    const t1 = await openT1();
    const other = await connect();
    let pending: Promise<{ r: boolean }[]> | null = null;
    try {
      await resetOn(t1.conn, ca.id, centerId, u.id, hashOf(TEMP_B));
      pending = q<{ r: boolean }>(other, 'select public.pin_still_current($1::uuid, array[$2::text]) as r', u.id, hashP);
      await waitBlockedOn(t1.pid, pending, 'pin_still_current');
      await t1.commit();
      const [{ r }] = await pending;
      assertEquals(r, false, 'after the reset commits: pending + temp hash → false');
    } finally {
      await t1.close();
      await pending?.catch(() => {});
      await disconnect(other);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// R2b, R2a: pin-change

Deno.test({
  ...T,
  name: 'R2b pin-change: reset to temp B while the change waits → 401 invalid, reset kept',
  fn: async () => {
    const { centerId, ca } = await ctx();
    const u = await pendingTarget(centerId);
    const t1 = await openT1();
    let pending: Promise<Res> | null = null;
    try {
      await resetOn(t1.conn, ca.id, centerId, u.id, hashOf(TEMP_B));
      pending = (await startChange(u, TEMP_A, NEW_PIN)).res;
      await waitBlockedOn(t1.pid, pending, 'pin-change (A → N)');
      await t1.commit();
      const r = await pending;
      assertEquals(r.status, 401, `the verified temp A was replaced before the store: ${got(r, 401)}`);
      assertEquals(r.body, { code: 'invalid' });
      noTokens(r, 'R2b');
      const row = await pinRow(u.id);
      assert(bcrypt.compareSync(TEMP_B, row.pin_hash), 'the reset is kept: stored hash verifies temp B');
      assert(!bcrypt.compareSync(NEW_PIN, row.pin_hash), 'the PIN set with temp A was not stored');
      assertEquals(row.must_change_pin, true, 'still pending');
      assertEquals((await auditActions(u.id)).filter((a) => a === 'account.pin_changed'), [], '0 account.pin_changed rows');
    } finally {
      await t1.close();
      await pending?.catch(() => {});
    }
    const again = await (await startChange(u, TEMP_B, NEW_PIN)).res;
    assertEquals(again.status, 200, `temp B → N afterwards: ${got(again, 200)}`);
  },
});

Deno.test({
  ...T,
  name: 'R2a pin-change: reset during session minting → 401 invalid, no live session',
  fn: async () => {
    const { centerId, ca } = await ctx();
    const u = await pendingTarget(centerId);
    const t1 = await openT1();
    let pending: Promise<Res> | null = null;
    try {
      await q(t1.conn, 'select 1 from auth.users where id = $1::uuid for update', u.id);
      pending = (await startChange(u, TEMP_A, NEW_PIN)).res;
      await waitBlockedOn(t1.pid, pending, 'pin-change (A → N) session mint');
      await resetOn(t1.conn, ca.id, centerId, u.id, hashOf(TEMP_B));
      await t1.commit();
      const r = await pending;
      assertEquals(r.status, 401, `a reset landed after the change, before the session left: ${got(r, 401)}`);
      assertEquals(r.body, { code: 'invalid' });
      noTokens(r, 'R2a');
      const row = await pinRow(u.id);
      assert(bcrypt.compareSync(TEMP_B, row.pin_hash), 'stored hash verifies temp B (the reset won)');
      assertEquals(row.must_change_pin, true, 'pending again');
      assertEquals(await auditActions(u.id), ['account.pin_changed', 'account.pin_reset'],
        '1 account.pin_changed + 1 account.pin_reset row');
      assertEquals(await sessionCount(u.id), 0, 'no auth.sessions row left for the target (minted session revoked)');
    } finally {
      await t1.close();
      await pending?.catch(() => {});
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// R1: pin-login

Deno.test({
  ...T,
  name: 'R1 pin-login: reset during session minting → 401 invalid, no live session',
  fn: async () => {
    const { centerId, ca } = await ctx();
    const u = await signedInTarget(centerId);
    const t1 = await openT1();
    let pending: Promise<Res> | null = null;
    try {
      await q(t1.conn, 'select 1 from auth.users where id = $1::uuid for update', u.id);
      pending = (await startLogin(u, PIN_P)).res;
      await waitBlockedOn(t1.pid, pending, 'pin-login (P) session mint');
      await resetOn(t1.conn, ca.id, centerId, u.id, hashOf(TEMP_B));
      await t1.commit();
      const r = await pending;
      assertEquals(r.status, 401, `a reset landed after the PIN check, before the session left: ${got(r, 401)}`);
      assertEquals(r.body, { code: 'invalid' });
      noTokens(r, 'R1');
      assertEquals(await sessionCount(u.id), 0, 'no auth.sessions row left for the target (minted session revoked)');
    } finally {
      await t1.close();
      await pending?.catch(() => {});
    }
    const again = await (await startLogin(u, PIN_P)).res;
    assertEquals(again.status, 401, `the old PIN P after the reset: ${got(again, 401)}`);
    noTokens(again, 'R1 again');
  },
});

Deno.test({
  ...T,
  name: 'R1 control: sign-in before the reset → the reset kills its refresh token',
  fn: async () => {
    const { centerId, ca } = await ctx();
    const u = await signedInTarget(centerId);
    const r = await (await startLogin(u, PIN_P)).res;
    assertEquals(r.status, 200, got(r, 200));
    const refresh = String(r.body?.refresh_token ?? '');
    assert(refresh.length > 0, 'refresh_token');
    await resetOn(await main(), ca.id, centerId, u.id, hashOf(TEMP_B));
    const res = await fetch(`${URL_}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: ANON, 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: refresh }),
    });
    const text = await res.text();
    assert(res.status >= 400 && res.status < 500, `refresh after the reset must be refused with 4xx (got ${res.status}: ${text.slice(0, 200)})`);
    assert(!text.includes('access_token'), 'no new session issued');
  },
});

// ---------------------------------------------------------------------------------------------------------------
// A-46: tokens carry a live session_id

Deno.test({
  ...T,
  name: 'A-46: pin-login and pin-change tokens carry a session_id that exists in auth.sessions',
  fn: async () => {
    const { centerId } = await ctx();
    const a = await signedInTarget(centerId);
    const login = await (await startLogin(a, PIN_P)).res;
    assertEquals(login.status, 200, `pin-login: ${got(login, 200)}`);
    const lp = jwtPayload(String(login.body?.access_token ?? ''));
    assertEquals(lp.sub, a.id, 'pin-login token sub');
    assert(typeof lp.session_id === 'string' && UUID_RE.test(lp.session_id), `pin-login token session_id is a UUID (got ${lp.session_id})`);
    assertEquals(await sessionCount(a.id, lp.session_id as string), 1, 'pin-login session_id names an auth.sessions row of the user');

    const b = await pendingTarget(centerId);
    const change = await (await startChange(b, TEMP_A, NEW_PIN)).res;
    assertEquals(change.status, 200, `pin-change: ${got(change, 200)}`);
    const cp = jwtPayload(String(change.body?.access_token ?? ''));
    assertEquals(cp.sub, b.id, 'pin-change token sub');
    assert(typeof cp.session_id === 'string' && UUID_RE.test(cp.session_id), `pin-change token session_id is a UUID (got ${cp.session_id})`);
    assertEquals(await sessionCount(b.id, cp.session_id as string), 1, 'pin-change session_id names an auth.sessions row of the user');
  },
});

// ---------------------------------------------------------------------------------------------------------------

Deno.test({
  ...T,
  name: 'cleanup: delete this run\'s users, close the DB connection',
  fn: async () => {
    try {
      assertEquals(await personas.cleanup(), []);
    } finally {
      for (const c of [...opened]) await disconnect(c);
    }
  },
});
