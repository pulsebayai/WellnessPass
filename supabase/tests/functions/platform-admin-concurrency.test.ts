// 12 step S4: concurrency proofs for platform_admin.add / remove / reset_pin (spec Test strategy §4 races 1–7; AC-6,
// AC-11, AC-16; plan S4 + architect review I-5). Green on arrival by design (plan P-4): the behaviour exists since S2
// (12-M1) and S3 (console-admin). Non-vacuity is built into every race: each one asserts
//   (i)  that T2's backend was OBSERVED waiting on T1 before T1 ended ("waits observed" line in the job log), and
//   (ii) the final state (active set, reply codes, stored/not-stored, audit rows, GoTrue compensation).
// Method (menu-concurrency.test.ts): T1 is a transaction held open on its own direct Postgres connection; T2 is a
// console-admin HTTP call (or a SQL call on another direct connection); a poller samples every 50 ms.
// Wait detection, exact (architect I-5): a waiter is a backend whose pg_blocking_pids() contains T1's pid, whose query
// names the expected SQL function, and which has an UNGRANTED advisory lock with the expected signature in pg_locks:
//   class 12 = locktype 'advisory', classid 12, objid 0, objsubid 2 (two-int pg_advisory_xact_lock(12, 0));
//   phone lock (race 7) = objsubid 1 with T1's own classid/objid (one-bigint pg_advisory_xact_lock(hashtext(phone))).
// A case fails with "no wait observed" if no such waiter is seen within 10 s; T1 never ends before that. "Does not
// wait" (race 1) = the call returns while T1 still holds class 12 and T1's pid never appears in its blocking pids.
// The 10 free-running HTTP rounds of race 2 are supplementary, never the proof.
//
// Data rules (spec Test strategy §1): LOCAL STACK ONLY (`ignore: !LOCAL`; not in regression.yml). The fixture platform
// admin +91 90000 00004 is never an actor, target or removed/reset row: every acting, removed, reset or raced platform
// admin is a throwaway (+91 90000 5xxxx, "E2E Tmp PA <runId> <n>", personas.throwawayPlatformAdmin()) or an account
// this file created through console-admin (fresh 5xxxx phone). Baseline B (active platform-admin user ids at start)
// must be ≤ 1 (local B ∈ {0, 1}; the functions job has …0004 after bootstrap-platform-admin.test.ts). Each race
// revokes the platform_admin rows it caused in `finally` (SQL now(), never a client clock), and the last case runs
// personas.cleanup() and asserts the active set equals B again. Reasons carry the run marker `E2E pa <runId>`.
// Cap headroom (cap 3, B = 1): console-admin's read-only pre-check reads committed rows, so where a race needs more
// than 2 active admins around an HTTP add (races 6, 7), the extra throwaway rows are inserted (setup tooling, R-1)
// after the add was observed waiting, and removed again (race 7) before T1 ends.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, optional SUPABASE_DB_URL.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { Client } from 'jsr:@db/postgres@0.19.5';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { BCRYPT_COST, suggestPin } from '../../functions/_shared/pin.ts';
import { Personas, type Persona } from './test-utils/personas.ts';
import { sessionFor, type TestSession } from './test-utils/session.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const DB_URL = Deno.env.get('SUPABASE_DB_URL') ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DB_LOCAL = /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URL);
const FN = `${URL_}/functions/v1/console-admin`;
const OPTS = { ignore: !LOCAL, sanitizeOps: false, sanitizeResources: false };
/** A waiter must be seen within this (else "no wait observed"); a non-waiting call must answer within this. */
const WAIT_MS = 10_000;
const POLL_MS = 50;
const CAP = 3;

const personas = new Personas();
const admin = personas.admin;
const REASON = `E2E pa ${personas.runId}`;

// ---------------------------------------------------------------------------------------------------------------
// Baseline

let baseline: string[] | null = null;
async function base(): Promise<string[]> {
  if (baseline === null) {
    baseline = await personas.activePlatformAdminIds();
    assert(baseline.length <= 1, `precondition: local baseline must hold at most 1 active platform admin (spec §4: B ∈ {0, 1}); got ${baseline.length}`);
  }
  return baseline;
}

type Actor = Persona & { s: TestSession };
type Pa = Actor & { row: string };

/** A new throwaway platform admin (personas.throwawayPlatformAdmin) with its active row id; a session only when the
 * case needs one that may be destroyed (race 5: a reset deletes the target's sessions). */
async function throwawayPa(opts: { session?: boolean } = {}): Promise<Pa> {
  await base();
  const p = await personas.throwawayPlatformAdmin();
  const row = await platformRow(p.id);
  assert(row, `throwaway platform admin ${p.id} has no active row`);
  const s = opts.session === true ? await sessionFor(p.id, admin) : ({} as TestSession);
  return { ...p, s, row };
}

/** Three throwaway users ("E2E Tmp PA <runId> <n>", 5xxxx) with one session each, minted once for the whole file
 * (local Auth limits token verifications per IP); races re-activate them with a fresh platform_admin row (setup
 * tooling) and revoke it again in `finally`. A removal never deletes sessions, so their tokens stay valid. */
let poolP: Promise<Actor[]> | null = null;
function pool(): Promise<Actor[]> {
  poolP ??= (async () => {
    await base();
    const out: Actor[] = [];
    for (let i = 0; i < 3; i++) {
      const u = await personas.user();
      const displayName = `E2E Tmp PA ${personas.runId} p${i}`;
      const n = await admin.from('profiles').update({ display_name: displayName }).eq('id', u.id);
      if (n.error) throw new Error(`pool name: ${n.error.message}`);
      out.push({ ...u, displayName, s: await sessionFor(u.id, admin) });
    }
    return out;
  })();
  return poolP;
}
/** Pool actor i with an active platform_admin row (inserted if it has none). */
async function activePa(i: number): Promise<Pa> {
  const a = (await pool())[i];
  const row = (await platformRow(a.id)) ?? (await insertPlatformRow(a.id));
  return { ...a, row };
}

// ---------------------------------------------------------------------------------------------------------------
// Direct Postgres (local only)

const opened = new Set<Client>();
async function connect(): Promise<Client> {
  if (!DB_LOCAL) throw new Error('platform-admin-concurrency runs only against the local stack (non-local SUPABASE_DB_URL)');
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
let pollP: Promise<Client> | null = null;
const poller = () => (pollP ??= connect());
let toolP: Promise<Client> | null = null;
const tool = () => (toolP ??= connect());

type T1 = {
  pid: number;
  /** Runs one SQL function call returning jsonb inside T1. */
  run: (sql: string, ...args: unknown[]) => Promise<Record<string, unknown>>;
  exec: (sql: string, ...args: unknown[]) => Promise<void>;
  commit: () => Promise<void>;
  close: () => Promise<void>;
};

async function openT1(): Promise<T1> {
  const conn = await connect();
  await conn.queryArray('begin');
  const [{ pid }] = await q<{ pid: number }>(conn, 'select pg_backend_pid() as pid');
  let open = true;
  return {
    pid,
    async run(sql: string, ...args: unknown[]) {
      const [row] = await q<{ r: string }>(conn, `select (${sql})::text as r`, ...args);
      return JSON.parse(row.r) as Record<string, unknown>;
    },
    async exec(sql: string, ...args: unknown[]) {
      await conn.queryArray(sql, args);
    },
    async commit() {
      if (open) {
        open = false;
        await conn.queryArray('commit');
      }
    },
    async close() {
      if (open) {
        open = false;
        await conn.queryArray('rollback').catch(() => {});
      }
      await disconnect(conn);
    },
  };
}

/** T1 holding pg_advisory_xact_lock(12, 0) (and nothing else). */
async function holdClass12(): Promise<T1> {
  const t1 = await openT1();
  await t1.exec('select pg_advisory_xact_lock(12, 0)');
  return t1;
}

type Sig = { classid: string; objid: string; objsubid: number; name: string };
const CLASS12: Sig = { classid: '12', objid: '0', objsubid: 2, name: 'class 12' };

/** Signature of T1's own granted one-bigint phone lock (objsubid 1). */
async function phoneSigOf(conn: T1, phone: string): Promise<Sig> {
  await conn.exec('select pg_advisory_xact_lock(hashtext($1::text))', phone);
  const rows = await q<{ classid: string; objid: string }>(await poller(),
    `select classid::text as classid, objid::text as objid from pg_locks
      where pid = $1::int and locktype = 'advisory' and objsubid = 1 and granted`, conn.pid);
  assertEquals(rows.length, 1, 'T1 holds exactly one one-bigint advisory lock (the phone lock)');
  return { ...rows[0], objsubid: 1, name: 'phone lock' };
}

/** Pids of backends running `fn`, blocked by T1's pid, holding an ungranted advisory lock with signature `sig`. */
async function waiterPids(t1pid: number, fn: string, sig: Sig): Promise<number[]> {
  const rows = await q<{ pid: number }>(await poller(),
    `select distinct a.pid from pg_stat_activity a
       join pg_locks l on l.pid = a.pid and l.locktype = 'advisory' and not l.granted
      where $1::int = any (pg_blocking_pids(a.pid))
        and a.pid not in ($1::int, pg_backend_pid())
        and strpos(a.query, $2::text) > 0
        and l.classid::text = $3::text and l.objid::text = $4::text and l.objsubid = $5::int`,
    t1pid, fn, sig.classid, sig.objid, sig.objsubid);
  return rows.map((r) => Number(r.pid));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Res = { status: number; body: any; text: string };

/** Starts `calls` and returns once `n` distinct backends running `fn` are seen waiting on T1 with `sig` (≤ WAIT_MS);
 * none of the calls may answer before that. The caller ends T1 and then awaits `answers`. */
async function waits(t1: T1, fn: string, sig: Sig, calls: (() => Promise<Res>)[], n: number, label: string): Promise<{ answers: Promise<Res>[]; pids: number[] }> {
  const done: (Res | null)[] = calls.map(() => null);
  const answers = calls.map((c, i) => c().then((r) => {
    done[i] = r;
    return r;
  }));
  // never leave a rejection unhandled while polling
  for (const a of answers) a.catch(() => {});
  const t0 = Date.now();
  const seen = new Set<number>();
  for (;;) {
    for (const pid of await waiterPids(t1.pid, fn, sig)) seen.add(pid);
    if (seen.size >= n) break;
    const early = done.find((r) => r !== null);
    if (early) assert(false, `${label}: answered before waiting on T1 (pid ${t1.pid}): ${early.status} ${early.text.slice(0, 200)}`);
    assert(Date.now() - t0 < WAIT_MS, `${label}: no wait observed — ${seen.size}/${n} ${fn} backend(s) blocked by T1 pid ${t1.pid} on the ${sig.name} within ${WAIT_MS} ms`);
    await sleep(POLL_MS);
  }
  assert(done.every((r) => r === null), `${label}: a call answered while T1 is open`);
  console.log(`waits observed ${label}: ${seen.size} ${fn} backend(s) [${[...seen].join(',')}] waiting on the ${sig.name} held by T1 pid ${t1.pid} after ${Date.now() - t0} ms`);
  return { answers, pids: [...seen] };
}

/** "Does not wait": runs `sql` on its own direct connection while `holders` stay open; it must answer within WAIT_MS
 * and none of the holders' pids may ever appear in its blocking pids. Returns the jsonb/text result as text. */
async function notBlocked(holders: number[], sql: string, args: unknown[], label: string): Promise<string> {
  const c = await connect();
  try {
    const [{ pid }] = await q<{ pid: number }>(c, 'select pg_backend_pid() as pid');
    const st: { done: boolean; out: string | null; err: unknown } = { done: false, out: null, err: null };
    const p = q<{ r: string }>(c, `select (${sql})::text as r`, ...args)
      .then((rows) => { st.out = rows[0].r; })
      .catch((e) => { st.err = e; })
      .finally(() => { st.done = true; });
    const t0 = Date.now();
    let samples = 0;
    while (!st.done) {
      const [b] = await q<{ blocked: boolean }>(await poller(),
        `select coalesce(pg_blocking_pids($1::int) && string_to_array($2::text, ',')::int[], false) as blocked`,
        pid, holders.join(','));
      samples++;
      assert(!b.blocked, `${label}: blocked by ${holders.join(',')} (pid ${pid})`);
      assert(Date.now() - t0 < WAIT_MS, `${label}: no answer within ${WAIT_MS} ms (pid ${pid})`);
      await sleep(POLL_MS);
    }
    await p;
    if (st.err !== null) throw st.err;
    assert(st.out !== null, `${label}: no result`);
    console.log(`notBlocked ${label}: answered in ${Date.now() - t0} ms, ${samples} samples, never blocked by [${holders.join(',')}]`);
    return st.out;
  } finally {
    await disconnect(c);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP and reads

const secretPins = new Set<string>();
function newPin(): string {
  const pin = suggestPin();
  secretPins.add(pin);
  return pin;
}
const tempHash = () => bcrypt.hashSync(newPin(), BCRYPT_COST);

async function call(token: string, body: Record<string, unknown>): Promise<Res> {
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
const show = (r: Res) => `got ${r.status} ${r.text.slice(0, 200)}`;

const addBody = (phone: string) => ({
  action: 'platform_admin.add', idempotencyKey: crypto.randomUUID(),
  displayName: `E2E Tmp PA ${personas.runId} add`, phone, tempPin: newPin(), reason: REASON,
});
const removeBody = (assignmentId: string) => ({
  action: 'platform_admin.remove', idempotencyKey: crypto.randomUUID(), assignmentId, reason: REASON,
});
const resetBody = (userId: string) => ({
  action: 'platform_admin.reset_pin', idempotencyKey: crypto.randomUUID(), userId, tempPin: newPin(), reason: REASON,
});

/** Random 64-hex request hash for direct SQL calls (T1 acts as console-admin would). */
function hash64(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const SQL_REMOVE = 'public.admin_remove_platform_admin($1::uuid, $2::uuid, $3::text, $4::uuid, $5::text)';
const SQL_RESET = 'public.admin_reset_platform_admin_pin($1::uuid, $2::uuid, $3::text, $4::uuid, $5::text, $6::text)';
async function t1Remove(t1: T1, actorId: string, assignmentId: string): Promise<string> {
  const key = crypto.randomUUID();
  const r = await t1.run(SQL_REMOVE, actorId, key, hash64(), assignmentId, REASON);
  assertEquals(r.ok, true, `T1 remove: ${JSON.stringify(r)}`);
  return key;
}
async function t1Reset(t1: T1, actorId: string, userId: string): Promise<string> {
  const key = crypto.randomUUID();
  const r = await t1.run(SQL_RESET, actorId, key, hash64(), userId, tempHash(), REASON);
  assertEquals(r.ok, true, `T1 reset: ${JSON.stringify(r)}`);
  return key;
}

async function platformRow(userId: string): Promise<string | null> {
  const { data, error } = await admin.from('role_assignments').select('id')
    .eq('user_id', userId).eq('role', 'platform_admin').is('revoked_at', null);
  if (error) throw new Error(`role_assignments read: ${error.message}`);
  return data.length === 1 ? (data[0].id as string) : null;
}
async function isActive(userId: string): Promise<boolean> {
  return (await platformRow(userId)) !== null;
}
async function activeIds(): Promise<string[]> {
  return await personas.activePlatformAdminIds();
}

async function auditCount(keys: string[], action?: string): Promise<number> {
  let qb = admin.from('audit_events').select('id', { count: 'exact', head: true }).in('request_id', keys);
  if (action) qb = qb.eq('action', action);
  const { count, error } = await qb;
  if (error) throw new Error(`audit count: ${error.message}`);
  return count ?? -1;
}
async function idemResponse(actorId: string, key: string): Promise<unknown[]> {
  const { data, error } = await admin.from('idempotency_keys').select('response').eq('actor_id', actorId).eq('key', key);
  if (error) throw new Error(`idempotency read: ${error.message}`);
  return data.map((r) => r.response);
}
async function pending(userId: string): Promise<boolean> {
  const { data, error } = await admin.from('auth_pins').select('must_change_pin').eq('user_id', userId).single();
  if (error) throw new Error(`auth_pins read: ${error.message}`);
  return data.must_change_pin as boolean;
}
async function sessionCount(userId: string): Promise<number> {
  const [r] = await q<{ n: number }>(await tool(), 'select count(*)::int as n from auth.sessions where user_id = $1::uuid', userId);
  return Number(r.n);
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

const apiPhones: string[] = [];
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

/** No GoTrue user, no profile and no audit row for a refused new-phone add (GoTrue compensation, AC-18). */
async function assertCompensated(phone: string, key: string, label: string): Promise<void> {
  assertEquals(await authIdsByPhone(phone), [], `${label}: GoTrue user compensated (none for the phone)`);
  const p = await admin.from('profiles').select('id', { count: 'exact', head: true }).eq('phone_e164', phone);
  assertEquals(p.count, 0, `${label}: no profile`);
  assertEquals(await auditCount([key]), 0, `${label}: no audit row`);
}

/** Setup tooling (R-1): an active platform_admin row for an existing throwaway user (bypasses the cap on purpose). */
async function insertPlatformRow(userId: string): Promise<string> {
  const [r] = await q<{ id: string }>(await tool(),
    `insert into public.role_assignments (user_id, role, center_id) values ($1::uuid, 'platform_admin', null) returning id::text`, userId);
  return r.id;
}
/** Setup tooling: revokes the active platform_admin rows of these users (SQL now(), never before created_at). */
async function revokeRows(userIds: readonly string[]): Promise<void> {
  const ids = userIds.filter((x) => !(baseline ?? []).includes(x));
  if (ids.length === 0) return;
  await q(await tool(),
    `update public.role_assignments set revoked_at = now()
      where user_id = any (string_to_array($1::text, ',')::uuid[]) and role = 'platform_admin' and revoked_at is null`,
    ids.join(','));
}
/** Registers every GoTrue user holding one of these phones for deletion by cleanup (in case a compensation failed). */
async function trackPhones(phones: readonly string[]): Promise<void> {
  for (const ph of phones) for (const id of await authIdsByPhone(ph)) personas.track(id);
}

async function settle(ps: Promise<unknown>[]): Promise<void> {
  await Promise.allSettled(ps);
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Class-12 probe

Deno.test({
  ...OPTS,
  name: '§4.1 class-12 probe: T1 holds pg_advisory_xact_lock(12, 0); console-admin platform_admin.remove, .add and .reset_pin each wait on class 12 (T1 in their blocking pids) and answer 200 after T1 ends; admin_check_platform_admin_add and the 02 admin_remove_role (staff row at a throwaway center) answer while T1 holds class 12 and are never blocked by it',
  fn: async () => {
    const x = await activePa(0);
    const y = await throwawayPa();
    const center = await personas.center(true);
    const staff = await personas.user({ role: 'staff', centerId: center.id });
    const { data: st } = await admin.from('role_assignments').select('id').eq('user_id', staff.id).eq('role', 'staff').single();
    const phone = await freshPhone();
    const touched = [x.id, y.id];
    let pendingAns: Promise<unknown>[] = [];
    try {
      // (a) does not wait: pre-check and 02 admin_remove_role while T1 holds class 12; then remove waits
      let t1 = await holdClass12();
      try {
        const chk = await notBlocked([t1.pid], 'public.admin_check_platform_admin_add($1::uuid)', [x.id], 'admin_check_platform_admin_add ∥ class 12');
        assert(['ok', 'platform_admin_cap'].includes(chk), `pre-check answered ${chk}`);
        const rr = JSON.parse(await notBlocked([t1.pid], 'public.admin_remove_role($1::uuid, $2::uuid, $3::text, $4::uuid, $5::text)',
          [x.id, crypto.randomUUID(), hash64(), st!.id, REASON], '02 admin_remove_role ∥ class 12'));
        assertEquals(rr.ok, true, `02 admin_remove_role: ${JSON.stringify(rr)}`);
        const w = await waits(t1, 'admin_remove_platform_admin', CLASS12, [() => call(x.s.accessToken, removeBody(y.row))], 1, 'race1 remove');
        pendingAns = w.answers;
        await t1.close();
        const r = await w.answers[0];
        assertEquals([r.status, r.body], [200, { ok: true, assignmentId: y.row, userId: y.id }], `remove after T1: ${show(r)}`);
      } finally {
        await t1.close();
        await settle(pendingAns);
      }
      // (b) add waits
      t1 = await holdClass12();
      let newUser: string | null = null;
      try {
        const w = await waits(t1, 'admin_add_platform_admin', CLASS12, [() => call(x.s.accessToken, addBody(phone))], 1, 'race1 add');
        pendingAns = w.answers;
        await t1.close();
        const r = await w.answers[0];
        assertEquals(r.status, 200, `add after T1: ${show(r)}`);
        assertEquals(r.body.ok, true, 'add ok');
        newUser = r.body.userId as string;
        personas.track(newUser);
        touched.push(newUser);
        assert(await isActive(newUser), 'added platform admin active');
      } finally {
        await t1.close();
        await settle(pendingAns);
      }
      // (c) reset waits
      t1 = await holdClass12();
      try {
        const w = await waits(t1, 'admin_reset_platform_admin_pin', CLASS12, [() => call(x.s.accessToken, resetBody(newUser!))], 1, 'race1 reset_pin');
        pendingAns = w.answers;
        await t1.close();
        const r = await w.answers[0];
        assertEquals([r.status, r.body], [200, { ok: true, userId: newUser }], `reset after T1: ${show(r)}`);
      } finally {
        await t1.close();
        await settle(pendingAns);
      }
    } finally {
      await revokeRows(touched);
      await trackPhones([phone]);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 2. AC-11 cross-removal

Deno.test({
  ...OPTS,
  name: '§4.2 AC-11 cross-removal: throwaways X, Y active; T1 = X removes Y (open); T2 = Y removes X over HTTP waits on class 12; T1 commits → T2 403 forbidden, stored (replay same key → same); X active, Y revoked, exactly one role.platform_admin_removed row. Mirror: T1 rolls back → T2 200, Y active, X revoked',
  fn: async () => {
    // commit
    {
      const x = await throwawayPa();
      const y = await activePa(0);
      const t1 = await openT1();
      let ans: Promise<Res>[] = [];
      try {
        const k1 = await t1Remove(t1, x.id, y.row);
        const body = removeBody(x.row);
        const w = await waits(t1, 'admin_remove_platform_admin', CLASS12, [() => call(y.s.accessToken, body)], 1, 'race2 cross-removal (T1 commits)');
        ans = w.answers;
        await t1.commit();
        const r = await w.answers[0];
        assertEquals([r.status, r.body], [403, { ok: false, code: 'forbidden' }], `T2 after T1 commit: ${show(r)}`);
        assertEquals(await idemResponse(y.id, body.idempotencyKey), [{ ok: false, code: 'forbidden' }], 'T2 forbidden is stored');
        const replay = await call(y.s.accessToken, body);
        assertEquals([replay.status, replay.body], [403, { ok: false, code: 'forbidden' }], `replay: ${show(replay)}`);
        assertEquals(await isActive(x.id), true, 'X active');
        assertEquals(await isActive(y.id), false, 'Y revoked');
        assertEquals(await auditCount([k1, body.idempotencyKey], 'role.platform_admin_removed'), 1, 'exactly one removal audit row');
        assertEquals(await auditCount([body.idempotencyKey]), 0, 'no audit row for the refused T2');
      } finally {
        await t1.close();
        await settle(ans);
        await revokeRows([x.id, y.id]);
      }
    }
    // mirror: rollback
    {
      const x = await throwawayPa();
      const y = await activePa(0);
      const t1 = await openT1();
      let ans: Promise<Res>[] = [];
      try {
        await t1Remove(t1, x.id, y.row);
        const body = removeBody(x.row);
        const w = await waits(t1, 'admin_remove_platform_admin', CLASS12, [() => call(y.s.accessToken, body)], 1, 'race2 cross-removal (T1 rolls back)');
        ans = w.answers;
        await t1.close();
        const r = await w.answers[0];
        assertEquals([r.status, r.body], [200, { ok: true, assignmentId: x.row, userId: x.id }], `T2 after T1 rollback: ${show(r)}`);
        assertEquals(await isActive(y.id), true, 'Y active');
        assertEquals(await isActive(x.id), false, 'X revoked');
        assertEquals(await auditCount([body.idempotencyKey], 'role.platform_admin_removed'), 1, 'one removal audit row (T2)');
      } finally {
        await t1.close();
        await settle(ans);
        await revokeRows([x.id, y.id]);
      }
    }
  },
});

Deno.test({
  ...OPTS,
  name: '§4.2 supplementary (not the proof): 10 free-running rounds of X removes Y ∥ Y removes X over HTTP (Promise.all): each round exactly one 200 and one 403 forbidden, exactly one of the pair active',
  fn: async () => {
    for (let i = 1; i <= 10; i++) {
      const x = await activePa(0);
      const y = await activePa(1);
      try {
        const [rx, ry] = await Promise.all([call(x.s.accessToken, removeBody(y.row)), call(y.s.accessToken, removeBody(x.row))]);
        const st = [rx.status, ry.status].sort();
        assertEquals(st, [200, 403], `round ${i}: X ${show(rx)} / Y ${show(ry)}`);
        const loser = rx.status === 403 ? rx : ry;
        assertEquals(loser.body, { ok: false, code: 'forbidden' }, `round ${i}: refusal code`);
        const act = [await isActive(x.id), await isActive(y.id)].filter(Boolean).length;
        assertEquals(act, 1, `round ${i}: exactly one of the pair active`);
      } finally {
        await revokeRows([x.id, y.id]);
      }
    }
    console.log('race2 free-running: 10/10 rounds exactly one 200');
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Three-way

Deno.test({
  ...OPTS,
  name: '§4.3 AC-11 three-way: throwaways X, Y, Z active; T1 holds class 12; X removes Y, Y removes Z, Z removes X over HTTP all wait (3 distinct waiters); after T1 ends: successes = 3 − remaining, remaining ≥ 1, every refusal 403 forbidden',
  fn: async () => {
    const x = await activePa(0);
    const y = await activePa(1);
    const z = await activePa(2);
    const t1 = await holdClass12();
    let ans: Promise<Res>[] = [];
    try {
      const w = await waits(t1, 'admin_remove_platform_admin', CLASS12, [
        () => call(x.s.accessToken, removeBody(y.row)),
        () => call(y.s.accessToken, removeBody(z.row)),
        () => call(z.s.accessToken, removeBody(x.row)),
      ], 3, 'race3 three-way');
      ans = w.answers;
      await t1.close();
      const rs = await Promise.all(w.answers);
      const ok = rs.filter((r) => r.status === 200);
      const refused = rs.filter((r) => r.status !== 200);
      for (const r of refused) assertEquals([r.status, r.body], [403, { ok: false, code: 'forbidden' }], `refusal: ${show(r)}`);
      for (const r of ok) assertEquals(r.body.ok, true, 'success body');
      const remaining = [await isActive(x.id), await isActive(y.id), await isActive(z.id)].filter(Boolean).length;
      assert(remaining >= 1, 'at least one of the three remains active');
      assertEquals(ok.length, 3 - remaining, `successes (${ok.length}) = 3 − remaining (${remaining})`);
      console.log(`race3 three-way: ${ok.length} removed, ${remaining} remaining`);
    } finally {
      await t1.close();
      await settle(ans);
      await revokeRows([x.id, y.id, z.id]);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 4. AC-6 cap race

Deno.test({
  ...OPTS,
  name: '§4.4 AC-6 cap race: exactly 2 active (baseline + throwaways); T1 holds class 12; two HTTP adds of two new 5xxxx phones pass the pre-check, create GoTrue users and both wait (2 distinct class-12 waiters); after T1 ends exactly one 200 and the other 409 platform_admin_cap (stored), its GoTrue user compensated (no auth user, profile or audit row); active = 3, never 4',
  fn: async () => {
    const b = await base();
    const x = await activePa(0);
    const fillers: string[] = [];
    while (b.length + 1 + fillers.length < 2) fillers.push((await throwawayPa()).id);
    assertEquals((await activeIds()).length, 2, 'precondition: exactly 2 active platform admins');
    const p1 = await freshPhone();
    const p2 = await freshPhone();
    const b1 = addBody(p1);
    const b2 = addBody(p2);
    const t1 = await holdClass12();
    let ans: Promise<Res>[] = [];
    const winners: string[] = [];
    try {
      const w = await waits(t1, 'admin_add_platform_admin', CLASS12, [() => call(x.s.accessToken, b1), () => call(x.s.accessToken, b2)], 2, 'race4 cap (two adds at 2 active)');
      ans = w.answers;
      await t1.close();
      const [r1, r2] = await Promise.all(w.answers);
      assertEquals([r1.status, r2.status].sort(), [200, 409], `exactly one 200: ${show(r1)} / ${show(r2)}`);
      const firstWon = r1.status === 200;
      const win: Res = firstWon ? r1 : r2;
      const lose: Res = firstWon ? r2 : r1;
      const loseBody = firstWon ? b2 : b1;
      const losePhone = firstWon ? p2 : p1;
      assertEquals(win.body.ok, true, 'winner ok');
      winners.push(win.body.userId as string);
      personas.track(win.body.userId as string);
      assertEquals(lose.body, { ok: false, code: 'platform_admin_cap' }, 'loser code');
      assertEquals(await idemResponse(x.id, loseBody.idempotencyKey), [{ ok: false, code: 'platform_admin_cap' }], 'platform_admin_cap stored');
      await assertCompensated(losePhone, loseBody.idempotencyKey, 'loser');
      assertEquals((await activeIds()).length, CAP, 'active = 3 (never 4)');
    } finally {
      await t1.close();
      await settle(ans);
      await revokeRows([x.id, ...fillers, ...winners]);
      await trackPhones([p1, p2]);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 5. AC-16 reset vs remove

Deno.test({
  ...OPTS,
  name: '§4.5 AC-16 reset vs remove: T1 = X resets Y (T1 takes class 12, then the reset; open); T2 = Y removes X over HTTP waits on class 12; T1 commits → T2 403 forbidden (pending PIN), stored; X active, Y active with a pending PIN and no auth.sessions row. Mirror: T1 = Y removes X; T2 = X resets Y waits → 403 forbidden, stored; Y active, Y PIN not pending, X revoked',
  fn: async () => {
    {
      const x = await throwawayPa();
      const y = await throwawayPa({ session: true });
      // T1 takes class 12 before its reset statement, so Y's request is already past console-admin's GoTrue token
      // check when T1 deletes Y's sessions (the race under test is the SQL one; T1 still holds class 12 first).
      const t1 = await holdClass12();
      let ans: Promise<Res>[] = [];
      try {
        const body = removeBody(x.row);
        const w = await waits(t1, 'admin_remove_platform_admin', CLASS12, [() => call(y.s.accessToken, body)], 1, 'race5 reset ∥ remove');
        ans = w.answers;
        const k1 = await t1Reset(t1, x.id, y.id);
        await t1.commit();
        const r = await w.answers[0];
        assertEquals([r.status, r.body], [403, { ok: false, code: 'forbidden' }], `T2 after the reset: ${show(r)}`);
        assertEquals(await idemResponse(y.id, body.idempotencyKey), [{ ok: false, code: 'forbidden' }], 'T2 forbidden stored');
        assertEquals(await isActive(x.id), true, 'X active');
        assertEquals(await isActive(y.id), true, 'Y still active');
        assertEquals(await pending(y.id), true, 'Y has a pending PIN change');
        assertEquals(await sessionCount(y.id), 0, "Y's sessions deleted");
        assertEquals(await auditCount([k1], 'account.platform_admin_pin_reset'), 1, 'one reset audit row');
        assertEquals(await auditCount([body.idempotencyKey]), 0, 'no audit row for the refused remove');
      } finally {
        await t1.close();
        await settle(ans);
        await revokeRows([x.id, y.id]);
      }
    }
    {
      const x = await activePa(0);
      const y = await throwawayPa();
      const t1 = await openT1();
      let ans: Promise<Res>[] = [];
      try {
        await t1Remove(t1, y.id, x.row);
        const body = resetBody(y.id);
        const w = await waits(t1, 'admin_reset_platform_admin_pin', CLASS12, [() => call(x.s.accessToken, body)], 1, 'race5 mirror remove ∥ reset');
        ans = w.answers;
        await t1.commit();
        const r = await w.answers[0];
        assertEquals([r.status, r.body], [403, { ok: false, code: 'forbidden' }], `T2 reset after X removed: ${show(r)}`);
        assertEquals(await idemResponse(x.id, body.idempotencyKey), [{ ok: false, code: 'forbidden' }], 'T2 forbidden stored');
        assertEquals(await isActive(y.id), true, 'Y active');
        assertEquals(await isActive(x.id), false, 'X revoked');
        assertEquals(await pending(y.id), false, "Y's PIN unchanged (not pending)");
        assertEquals(await auditCount([body.idempotencyKey]), 0, 'no audit row for the refused reset');
      } finally {
        await t1.close();
        await settle(ans);
        await revokeRows([x.id, y.id]);
      }
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 6. Add vs removal of the adder

Deno.test({
  ...OPTS,
  name: '§4.6 add vs removal of the adder: T1 takes class 12; Y (active, baseline + Y ≤ 2) adds a new phone over HTTP → passes the pre-check, creates a GoTrue user and waits; X becomes active (setup row) and T1 runs X removes Y and commits → T2 403 forbidden, stored, GoTrue user compensated (no auth user, profile or audit row); Y revoked, X active',
  fn: async () => {
    await base();
    const y = await activePa(0);
    const xp = await personas.user();
    const phone = await freshPhone();
    const body = addBody(phone);
    const t1 = await holdClass12();
    let ans: Promise<Res>[] = [];
    try {
      assert((await activeIds()).length < CAP, 'precondition: the pre-check sees fewer than 3 active');
      const w = await waits(t1, 'admin_add_platform_admin', CLASS12, [() => call(y.s.accessToken, body)], 1, 'race6 add ∥ removal of the adder');
      ans = w.answers;
      await insertPlatformRow(xp.id);
      await t1Remove(t1, xp.id, y.row);
      await t1.commit();
      const r = await w.answers[0];
      assertEquals([r.status, r.body], [403, { ok: false, code: 'forbidden' }], `T2 add after Y removed: ${show(r)}`);
      assertEquals(await idemResponse(y.id, body.idempotencyKey), [{ ok: false, code: 'forbidden' }], 'forbidden stored');
      await assertCompensated(phone, body.idempotencyKey, 'refused add');
      assertEquals(await isActive(y.id), false, 'Y revoked');
      assertEquals(await isActive(xp.id), true, 'X active');
    } finally {
      await t1.close();
      await settle(ans);
      await revokeRows([y.id, xp.id]);
      await trackPhones([phone]);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 7. Lock order, no deadlock

Deno.test({
  ...OPTS,
  name: '§4.7 lock order: T1 holds the phone lock of P; X adds P over HTTP and waits on the phone lock (objsubid 1), holding no class 12; meanwhile W removes Z on a direct connection (class 12) and answers ok, never blocked by T1 or the waiting add; after T1 ends the add answers 200; no 40P01 anywhere',
  fn: async () => {
    await base();
    const x = await activePa(0);
    const wU = await personas.user();
    const zU = await personas.user();
    const phone = await freshPhone();
    const body = addBody(phone);
    const t1 = await openT1();
    let ans: Promise<Res>[] = [];
    const added: string[] = [];
    try {
      const sig = await phoneSigOf(t1, phone);
      assert((await activeIds()).length < CAP, 'precondition: the pre-check sees fewer than 3 active');
      const w = await waits(t1, 'admin_add_platform_admin', sig, [() => call(x.s.accessToken, body)], 1, 'race7 add waits on the phone lock');
      ans = w.answers;
      const [waiter] = w.pids;
      const held = await q<{ n: number }>(await poller(),
        `select count(*)::int as n from pg_locks where pid = $1::int and locktype = 'advisory'
           and classid = 12 and objid = 0 and objsubid = 2`, waiter);
      assertEquals(Number(held[0].n), 0, 'the waiting add holds and requests no class-12 lock while it waits on the phone lock');
      // another actor's class-12 write completes during the wait
      await insertPlatformRow(wU.id);
      const zRow = await insertPlatformRow(zU.id);
      const rr = JSON.parse(await notBlocked([t1.pid, waiter], SQL_REMOVE, [wU.id, crypto.randomUUID(), hash64(), zRow, REASON], 'race7 W removes Z ∥ add waiting on the phone lock'));
      assertEquals(rr, { ok: true, assignmentId: zRow, userId: zU.id }, `W removes Z: ${JSON.stringify(rr)}`);
      await revokeRows([wU.id]);
      const still = await waiterPids(t1.pid, 'admin_add_platform_admin', sig);
      assertEquals(still, [waiter], 'the add is still waiting on the phone lock after the remove completed');
      await t1.commit();
      const r = await w.answers[0];
      assertEquals(r.status, 200, `add after T1: ${show(r)} (no 40P01)`);
      assertEquals(r.body.ok, true, 'add ok');
      added.push(r.body.userId as string);
      personas.track(r.body.userId as string);
      assert(!r.text.includes('40P01') && !r.text.includes('deadlock'), 'no deadlock');
    } finally {
      await t1.close();
      await settle(ans);
      await revokeRows([x.id, wU.id, zU.id, ...added]);
      await trackPhones([phone]);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// End state, cleanup

Deno.test({
  ...OPTS,
  name: 'cleanup: connections closed; throwaway platform admins revoked, this run\'s users and every GoTrue user holding a phone this file sent deleted; the active platform-admin set equals the baseline again',
  fn: async () => {
    await trackPhones(apiPhones);
    if (poolP) await revokeRows((await poolP).map((a) => a.id));
    for (const c of [...opened]) await disconnect(c);
    pollP = null;
    toolP = null;
    assertEquals(await personas.cleanup(), [], 'cleanup problems');
    const b = await base();
    assertEquals((await activeIds()).sort(), [...b].sort(), 'active platform admins = baseline');
    for (const ph of apiPhones) assertEquals(await authIdsByPhone(ph), [], `no GoTrue user left for a phone this file sent`);
  },
});
