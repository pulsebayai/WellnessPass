// 02 step 7b (architect A-11): real concurrency on public.admin_set_center_active. pgTAP runs in one session, so
// two transactions racing on the same center go through PostgREST (each RPC runs on its own pooled connection).
// Local stack only (ci.yml functions job); not in the hosted regression list. Service key; no pin-login calls.
// Data: throwaway centers e2e-tmp-<runId>-<n> inserted by the service role, left deactivated, never deleted.
// Actor (deterministic, 12 spec R-4): the fixture platform admin +91 90000 00004 when it is active and not pending a
// PIN change, else (this file runs on the local stack only, LOCAL; architect N-1) the oldest active non-pending
// platform admin (role row created_at, id); withPlatformAdmin() refuses off the local stack. Several may be active:
// the partial unique index role_assignments_one_active_platform is per user, not global. If none qualifies, a
// throwaway one (+91 90000 5xxxx, "E2E Tmp PA <runId>") whose assignment is revoked in finally and whose user is
// then deleted.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 3).toString(36)}`;
let seq = 0;

function client(): SupabaseClient {
  return createClient(URL_, SERVICE, { auth: { persistSession: false } });
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function newCenter(admin: SupabaseClient): Promise<string> {
  const n = ++seq;
  const { data, error } = await admin.from('centers')
    .insert({ slug: `e2e-tmp-${runId}-${n}`, name: `E2E Tmp ${runId} ${n}`, is_active: true })
    .select('id').single();
  if (error) throw error;
  return data.id as string;
}

async function withPlatformAdmin(admin: SupabaseClient, fn: (actor: string) => Promise<void>): Promise<void> {
  if (!LOCAL) throw new Error('withPlatformAdmin: local stack only (fixture-or-oldest fallback, architect N-1)');
  const existing = await admin.from('role_assignments').select('user_id')
    .eq('role', 'platform_admin').is('revoked_at', null)
    .order('created_at', { ascending: true }).order('id', { ascending: true });
  if (existing.error) throw existing.error;
  const ids = existing.data.map((r) => r.user_id as string);
  if (ids.length > 0) {
    const pins = await admin.from('auth_pins').select('user_id, must_change_pin').in('user_id', ids);
    if (pins.error) throw pins.error;
    const pending = new Set(pins.data.filter((p) => p.must_change_pin === true).map((p) => p.user_id as string));
    const ready = ids.filter((id) => !pending.has(id));
    if (ready.length > 0) {
      const fx = await admin.from('profiles').select('id').in('id', ready).eq('phone_e164', '+919000000004');
      if (fx.error) throw fx.error;
      const actor = (fx.data[0]?.id as string | undefined) ?? ready[0];
      const pin = await admin.from('auth_pins').select('must_change_pin').eq('user_id', actor).maybeSingle();
      if (pin.error) throw pin.error;
      assert(pin.data?.must_change_pin !== true, 'the active platform admin has a pending PIN change; cannot act');
      return fn(actor);
    }
  }
  // throwaway platform admin
  let created: { id: string; phone: string } | null = null;
  for (let i = 0; i < 4 && !created; i++) {
    const phone = `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    const res = await admin.auth.admin.createUser({ phone, phone_confirm: true });
    if (!res.error) created = { id: res.data.user.id, phone };
  }
  if (!created) throw new Error('could not create a throwaway platform admin user');
  const actor = created.id;
  let assignmentId: string | null = null;
  try {
    const p = await admin.from('profiles').insert({ id: actor, display_name: `E2E Tmp PA ${runId}`, phone_e164: created.phone });
    if (p.error) throw p.error;
    const pin = await admin.from('auth_pins').insert({ user_id: actor, pin_hash: 'x', must_change_pin: false });
    if (pin.error) throw pin.error;
    const ra = await admin.from('role_assignments').insert({ user_id: actor, role: 'platform_admin', center_id: null })
      .select('id').single();
    if (ra.error) throw ra.error;
    assignmentId = ra.data.id as string;
    await fn(actor);
  } finally {
    if (assignmentId) {
      const r = await admin.from('role_assignments').update({ revoked_at: new Date().toISOString() }).eq('id', assignmentId);
      if (r.error) console.error('cleanup: revoking the throwaway platform admin failed:', r.error.message);
    }
    const d = await admin.auth.admin.deleteUser(actor);
    if (d.error) console.error('cleanup: deleting the throwaway platform admin failed:', d.error.message);
  }
}

function setActive(admin: SupabaseClient, actor: string, key: string, hash: string, center: string, active: boolean) {
  return admin.rpc('admin_set_center_active', {
    p_actor: actor, p_request_id: key, p_request_hash: hash, p_center_id: center, p_active: active,
    p_reason: 'E2E concurrency test',
  });
}

async function deactivationRows(admin: SupabaseClient, center: string): Promise<number> {
  const { count, error } = await admin.from('audit_events').select('id', { count: 'exact', head: true })
    .eq('object_id', center).eq('action', 'center.deactivated');
  if (error) throw error;
  return count ?? -1;
}

async function isActive(admin: SupabaseClient, center: string): Promise<boolean> {
  const { data, error } = await admin.from('centers').select('is_active').eq('id', center).single();
  if (error) throw error;
  return data.is_active as boolean;
}

Deno.test({
  name: 'A-11: two concurrent admin_set_center_active(false) with different keys → {ok:true} + {no_change}, 1 audit row (10 iterations, local stack only)',
  ignore: !LOCAL,
  fn: async () => {
    const admin = client();
    await withPlatformAdmin(admin, async (actor) => {
      for (let i = 0; i < 10; i++) {
        const center = await newCenter(admin);
        const [k1, k2] = [crypto.randomUUID(), crypto.randomUUID()];
        const [a, b] = await Promise.all([
          setActive(admin, actor, k1, await sha256Hex(`${k1}-deactivate`), center, false),
          setActive(admin, actor, k2, await sha256Hex(`${k2}-deactivate`), center, false),
        ]);
        assertEquals([a.error, b.error], [null, null], `iteration ${i}: no RPC error`);
        const bodies = [a.data, b.data].sort((x, y) => Number(y.ok) - Number(x.ok));
        assertEquals(bodies, [
          { ok: true, centerId: center, isActive: false },
          { ok: false, code: 'no_change' },
        ], `iteration ${i}: one write, one no_change`);
        assertEquals(await isActive(admin, center), false, `iteration ${i}: center is inactive`);
        assertEquals(await deactivationRows(admin, center), 1, `iteration ${i}: exactly 1 center.deactivated row`);
      }
    });
  },
});

Deno.test({
  name: 'A-11: two concurrent identical calls (same key + hash) → both return the identical {ok:true} body, 1 audit row (local stack only)',
  ignore: !LOCAL,
  fn: async () => {
    const admin = client();
    await withPlatformAdmin(admin, async (actor) => {
      for (let i = 0; i < 5; i++) {
        const center = await newCenter(admin);
        const key = crypto.randomUUID();
        const hash = await sha256Hex(`${key}-deactivate`);
        const [a, b] = await Promise.all([
          setActive(admin, actor, key, hash, center, false),
          setActive(admin, actor, key, hash, center, false),
        ]);
        assertEquals([a.error, b.error], [null, null], `iteration ${i}: no RPC error`);
        assertEquals(a.data, { ok: true, centerId: center, isActive: false }, `iteration ${i}: first body`);
        assertEquals(b.data, a.data, `iteration ${i}: the retry gets the identical stored body`);
        assertEquals(await isActive(admin, center), false, `iteration ${i}: center is inactive`);
        assertEquals(await deactivationRows(admin, center), 1, `iteration ${i}: exactly 1 center.deactivated row`);
        const idem = await admin.from('idempotency_keys').select('key', { count: 'exact', head: true })
          .eq('actor_id', actor).eq('key', key);
        assertEquals(idem.count, 1, `iteration ${i}: 1 idempotency row for the key`);
      }
    });
  },
});

// ===============================================================================================================
// 03 step A8 (appended): AC-14 non-negative under concurrency, on the A6 ledger functions (spec AC-14; Test strategy
// row 14). Same harness as above: each RPC runs on its own pooled PostgREST connection, so the calls race for real;
// local stack only, 20 iterations per race (sampled, plan Risks). Wallets belong to member-pool users
// (+91 90000 6xxxx–9xxxx, "E2E Tmp Member <runId> <n>", D-38: never deleted) at throwaway centers e2e-tmp-<runId>-<n>,
// which are deactivated afterwards. The actor is the platform admin from withPlatformAdmin(); it holds no membership.
import { PRIVACY_NOTICE_VERSION } from '../../functions/_shared/members.ts';
import { Personas } from './test-utils/personas.ts';

// deno-lint-ignore no-explicit-any
type Rpc = { data: any; error: { code?: string; message?: string } | null };

/** One 03 SQL write with a fresh idempotency key and a valid A-5-shaped hash. */
async function rpc03(admin: SupabaseClient, fn: string, actor: string, args: Record<string, unknown>, k: string = crypto.randomUUID()): Promise<Rpc> {
  return await admin.rpc(fn, { p_actor: actor, p_request_id: k, p_request_hash: await sha256Hex(`${k}-${fn}`), ...args });
}

/** A fresh member-pool user attached at a fresh throwaway center (the wallet under test starts empty). */
async function poolWallet(admin: SupabaseClient, actor: string): Promise<{ center: string; membershipId: string }> {
  const center = await newCenter(admin);
  const u = await new Personas(admin).poolMember();
  const r = await rpc03(admin, 'admin_create_or_attach_member', actor, {
    p_center_id: center, p_phone_e164: u.phone, p_display_name: u.displayName, p_consent: true,
    p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
  });
  assertEquals([r.error, r.data?.ok, r.data?.existingAccount], [null, true, true], 'pool member attached');
  return { center, membershipId: r.data.membershipId as string };
}

async function ledgerSum(admin: SupabaseClient, membershipId: string): Promise<number> {
  const { data, error } = await admin.from('credit_ledger').select('quantity').eq('membership_id', membershipId);
  if (error) throw error;
  return (data ?? []).reduce((a, e) => a + (e.quantity as number), 0);
}

async function deactivateCenter(admin: SupabaseClient, center: string): Promise<void> {
  const { error } = await admin.from('centers').update({ is_active: false }).eq('id', center);
  if (error) console.error('cleanup: deactivating a throwaway center failed:', error.message);
}

const grant03 = (admin: SupabaseClient, actor: string, membershipId: string, credits: number, order: string, k?: string) =>
  rpc03(admin, 'admin_record_grant', actor, { p_membership_id: membershipId, p_credits: credits, p_order_ref: order }, k);
const void03 = (admin: SupabaseClient, actor: string, entryId: string, k?: string) =>
  rpc03(admin, 'admin_void_entry', actor, { p_entry_id: entryId, p_reason: 'E2E concurrency test' }, k);
const opening03 = (admin: SupabaseClient, actor: string, membershipId: string, credits: number) =>
  rpc03(admin, 'admin_record_opening_balance', actor, { p_membership_id: membershipId, p_credits: credits, p_reason: 'E2E concurrency test' });

Deno.test({
  name: 'AC-14: two voids → ok + already_voided — two concurrent admin_void_entry of one grant, different keys → exactly one ok, one already_voided, 1 void row, SUM never < 0 (20 iterations, local stack only)',
  ignore: !LOCAL,
  fn: async () => {
    const admin = client();
    await withPlatformAdmin(admin, async (actor) => {
      const w = await poolWallet(admin, actor);
      try {
        for (let i = 0; i < 20; i++) {
          const g = await grant03(admin, actor, w.membershipId, 5, `E2E-CC-V-${runId}-${i}`);
          assertEquals([g.error, g.data?.ok], [null, true], `iteration ${i}: grant`);
          const [a, b] = await Promise.all([void03(admin, actor, g.data.entryId), void03(admin, actor, g.data.entryId)]);
          assertEquals([a.error, b.error], [null, null], `iteration ${i}: no RPC error`);
          const bodies = [a.data, b.data].sort((x, y) => Number(y.ok) - Number(x.ok));
          assertEquals(bodies, [
            { ok: true, entryId: bodies[0].entryId, voidedEntryId: g.data.entryId, balance: 0 },
            { ok: false, code: 'already_voided' },
          ], `iteration ${i}: one void, one already_voided`);
          const voids = await admin.from('credit_ledger').select('id', { count: 'exact', head: true }).eq('voids_entry_id', g.data.entryId);
          assertEquals(voids.count, 1, `iteration ${i}: exactly 1 void row`);
          assertEquals(await ledgerSum(admin, w.membershipId), 0, `iteration ${i}: SUM = 0, never < 0`);
        }
      } finally {
        await deactivateCenter(admin, w.center);
      }
    });
  },
});

/** True when some commit order of `ops` turns `start` into each op's returned balance (serialisable outcome). */
function serialisable(start: number, ops: { delta: number; balance: number }[]): boolean {
  const perms = (xs: number[]): number[][] => xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
  return perms(ops.map((_, i) => i)).some((order) => {
    let s = start;
    return order.every((i) => (s += ops[i].delta) === ops[i].balance);
  });
}

Deno.test({
  name: 'AC-14: grant ∥ void ∥ OB → SUM never < 0 — concurrent grant 2, void of a live grant 3 and opening balance 4 on one wallet → all ok, response balances fit one commit order, SUM = sum of committed entries, never < 0 (20 iterations, local stack only)',
  ignore: !LOCAL,
  fn: async () => {
    const admin = client();
    await withPlatformAdmin(admin, async (actor) => {
      const w = await poolWallet(admin, actor);
      try {
        let committed = 0;
        for (let i = 0; i < 20; i++) {
          const g = await grant03(admin, actor, w.membershipId, 3, `E2E-CC-M-${runId}-${i}-a`);
          assertEquals([g.error, g.data?.ok], [null, true], `iteration ${i}: setup grant`);
          committed += 3;
          const [gr, vd, ob] = await Promise.all([
            grant03(admin, actor, w.membershipId, 2, `E2E-CC-M-${runId}-${i}-b`),
            void03(admin, actor, g.data.entryId),
            opening03(admin, actor, w.membershipId, 4),
          ]);
          const label = `iteration ${i} (${JSON.stringify([gr.data, vd.data, ob.data])})`;
          assertEquals([gr.error, vd.error, ob.error], [null, null, null], `${label}: no RPC error (no deadlock, no trigger error)`);
          assertEquals([gr.data.ok, vd.data.ok, ob.data.ok], [true, true, true], `${label}: all three commit`);
          const ops = [{ delta: 2, balance: gr.data.balance }, { delta: -3, balance: vd.data.balance }, { delta: 4, balance: ob.data.balance }];
          for (const o of ops) assert(o.balance >= 0, `${label}: a committed balance < 0`);
          assert(serialisable(committed, ops), `${label}: response balances fit no commit order from ${committed}`);
          committed += 2 - 3 + 4;
          assertEquals(await ledgerSum(admin, w.membershipId), committed, `${label}: SUM = sum of committed entries`);
          // one live opening balance per membership: void it before the next iteration
          const vo = await void03(admin, actor, ob.data.entryId);
          assertEquals([vo.error, vo.data?.ok], [null, true], `${label}: void the opening balance`);
          committed -= 4;
          assertEquals(vo.data.balance, committed, `${label}: balance after voiding the opening balance`);
        }
        assert(committed >= 0, 'final SUM never < 0');
      } finally {
        await deactivateCenter(admin, w.center);
      }
    });
  },
});

Deno.test({
  name: 'AC-14: 5 identical grants → 1 row — five concurrent admin_record_grant with the same key + hash → identical {ok:true} bodies, 1 subscription, 1 grant entry, 1 audit row (20 iterations, local stack only)',
  ignore: !LOCAL,
  fn: async () => {
    const admin = client();
    await withPlatformAdmin(admin, async (actor) => {
      const w = await poolWallet(admin, actor);
      try {
        for (let i = 0; i < 20; i++) {
          const k = crypto.randomUUID();
          const order = `E2E-CC-I-${runId}-${i}`;
          const rs = await Promise.all(Array.from({ length: 5 }, () => grant03(admin, actor, w.membershipId, 1, order, k)));
          assertEquals(rs.map((r) => r.error), [null, null, null, null, null], `iteration ${i}: no RPC error`);
          assertEquals(rs[0].data?.ok, true, `iteration ${i}: ok`);
          for (const r of rs) assertEquals(r.data, rs[0].data, `iteration ${i}: identical bodies`);
          const subs = await admin.from('subscriptions').select('id').eq('membership_id', w.membershipId).eq('order_ref', order);
          assertEquals(subs.data?.map((s) => s.id), [rs[0].data.subscriptionId], `iteration ${i}: 1 subscription`);
          const entries = await admin.from('credit_ledger').select('id').eq('subscription_id', rs[0].data.subscriptionId);
          assertEquals(entries.data?.map((e) => e.id), [rs[0].data.entryId], `iteration ${i}: 1 grant entry`);
          const audit = await admin.from('audit_events').select('id', { count: 'exact', head: true }).eq('request_id', k);
          assertEquals(audit.count, 1, `iteration ${i}: 1 audit row`);
          assertEquals(await ledgerSum(admin, w.membershipId), i + 1, `iteration ${i}: SUM = one credit per iteration`);
        }
      } finally {
        await deactivateCenter(admin, w.center);
      }
    });
  },
});

// ===============================================================================================================
// 04 step A10 (appended): races on public.member_check_in (spec Test strategy §3, L = 20 via SQL; AC-2, AC-3, AC-4,
// AC-8, AC-33; A7 verifier note: step-5 center_inactive under the lock, the visits_one_active backstop, check-in ∥
// center deactivate). Written after the A7 code (owner ruling 6 Dec: green on arrival, recorded under D-44). Before
// A7 every case fails on the missing function (PGRST202 / 42883), and each one asserts an exact outcome set plus row
// deltas, so none can pass on a missing or no-op function.
// Harness: each RPC runs on its own pooled PostgREST connection (as above), so concurrent calls race for real.
// "Two sessions" uses two direct Postgres connections (distinct backends). The forced interleavings (D1–D4) hold a
// transaction T1 open on a direct connection (pin-race.test.ts pattern: jsr:@db/postgres, local host only) and
// release it only after pg_stat_activity shows the other call blocked on T1, so the order is fixed, not sampled.
// Data (H-1, H-2, D-38): one fresh member-pool user (+91 90000 6xxxx–9xxxx, "E2E Tmp Member <runId> <n>", never
// deleted) per scenario iteration, at a fresh throwaway center e2e-tmp-<runId>-<n> with the test-owned placeholder
// menu (checkin.ts, ops_upsert_menu_item), own grants written through the 03 SQL functions by the platform admin of
// withPlatformAdmin(); O-5 guard (assertNoActiveVisit) before each member's first check-in; the AC-2 reconciliation
// over the iteration's centers after every iteration; centers deactivated by the last case; fixture wallets are
// never touched (checked unchanged at the end). Local stack only (ci.yml functions job).
import { Client } from 'jsr:@db/postgres@0.19.5';
import {
  ACCEPTED, assertNoActiveVisit, balanceOf, checkinBody, checkinCenter, type CheckinCenter, checkinRequestHash,
  diffCounts, fixtureWallets, IDEM_ONLY, reconcile, rowCounts, type Selection, ZERO,
} from './test-utils/checkin.ts';

const DB_URL = Deno.env.get('SUPABASE_DB_URL') ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DB_LOCAL = /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URL);
const L = 20; // sampled races (spec Test strategy §3)
const FORCED = 5; // forced interleavings: the order is fixed by T1, so fewer iterations prove the same thing
const T04 = { ignore: !LOCAL, sanitizeOps: false, sanitizeResources: false };

// #76 guard (owner option A, 10 Dec; t10-fix.md "architect · PR #83 functions red diagnosis"): the A10 and A16
// clients count their POSTs to /rest/v1/rpc/* by p_request_id, so every forced case can assert that its waiter's key
// was sent exactly once. A supabase-js builder is a lazy thenable: each .then() sends a new POST, so a harness that
// both observes (`pending.then`) and awaits the same builder sends the call twice with the same key, and the answer
// asserted is the second execution's, not the blocked waiter's. Delegates to the global fetch unchanged.
const rpcSends = new Map<string, number>();
const countingFetch: typeof fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (method === 'POST' && new URL(url).pathname.includes('/rest/v1/rpc/') && typeof init?.body === 'string') {
    let key: unknown = undefined;
    try {
      key = (JSON.parse(init.body) as { p_request_id?: unknown }).p_request_id;
    } catch { /* not JSON: no key, not counted */ }
    if (typeof key === 'string') rpcSends.set(key, (rpcSends.get(key) ?? 0) + 1);
  }
  return fetch(input, init);
};
function countingClient(): SupabaseClient {
  return createClient(URL_, SERVICE, { auth: { persistSession: false }, global: { fetch: countingFetch } });
}
/** #76 guard: after a forced call has settled, its key was POSTed exactly once (0 = not counted, 2 = sent twice). */
function assertSentOnce(key: string, label: string): void {
  const n = rpcSends.get(key) ?? 0;
  assertEquals(n, 1, `${label}: HTTP sends for key = ${n} (want 1, #76)`);
}

const p04 = new Personas(countingClient());
const a10 = p04.admin;
let orderSeq04 = 0;
let fixtureAtStart04: string[] | null = null;

// --- direct Postgres (local only) -------------------------------------------------------------------------------
const opened04 = new Set<Client>();
async function connect04(): Promise<Client> {
  if (!DB_LOCAL) throw new Error('admin-sql-concurrency A10 runs only against the local stack (non-local SUPABASE_DB_URL)');
  const u = new URL(DB_URL);
  const c = new Client({
    hostname: u.hostname, port: Number(u.port || '5432'), user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password), database: u.pathname.slice(1) || 'postgres', tls: { enabled: false },
  });
  await c.connect();
  opened04.add(c);
  return c;
}
async function disconnect04(c: Client): Promise<void> {
  opened04.delete(c);
  await c.end().catch(() => {});
}
async function q04<R>(c: Client, text: string, ...args: unknown[]): Promise<R[]> {
  return (await c.queryObject<R>(text, args)).rows;
}
let poll04: Promise<Client> | null = null;
const poller = () => (poll04 ??= connect04());

/** T1: a transaction held open on its own connection. */
async function openT1() {
  const conn = await connect04();
  await conn.queryArray('begin');
  const [{ pid }] = await q04<{ pid: number }>(conn, 'select pg_backend_pid() as pid');
  let open = true;
  return {
    conn,
    pid,
    async commit() { if (open) { open = false; await conn.queryArray('commit'); } },
    async close() {
      if (open) { open = false; await conn.queryArray('rollback').catch(() => {}); }
      await disconnect04(conn);
    },
  };
}

/** 05 A16h (architect race flake diagnosis, 9 Dec; #76): the matched waiter must be past its idempotency claim. A
 * backend counts only when, besides being in a heavyweight-lock wait that T1 blocks with `fn` in its statement, it
 * (a) waits on a row (`wait_event` transactionid or tuple: a row lock held by T1), (b) holds a GRANTED
 * RowExclusiveLock on public.idempotency_keys (steps (0)–(3) take only AccessShareLock there, so this proves the
 * claim INSERT ran, i.e. the authZ / center read of step (3) is behind it) and (c) has a transaction id (assigned by
 * that INSERT). The waiter's pid and backend_xid are returned so the caller can prove afterwards that the stored
 * idempotency row (whose xmin is the xid of the transaction that inserted and completed it) comes from this very
 * execution (waiterProof). */
const WAITER_SQL = `select a.pid, a.wait_event, a.backend_xid::text as xid, left(a.query, 60) as q
     from pg_stat_activity a
    where $1::int = any (pg_blocking_pids(a.pid))
      and a.wait_event_type = 'Lock'
      and a.wait_event in ('transactionid', 'tuple')
      and a.pid not in ($1::int, pg_backend_pid())
      and strpos(a.query, $2::text) > 0
      and a.backend_xid is not null
      and exists (select 1 from pg_locks l
                   where l.pid = a.pid and l.locktype = 'relation'
                     and l.relation = 'public.idempotency_keys'::regclass
                     and l.mode = 'RowExclusiveLock' and l.granted)
    order by a.pid`;
/** The waiter matched before T1 was released: its pid, its top-level xid, its wait_event, and how many further
 * backends matched as well (0 expected: only one call is pending). */
type Waiter = { pid: number; xid: string; waitEvent: string; more: number };

async function matchWaiter(conn: Client, pid: number, fn: string): Promise<Waiter | null> {
  const rows = await q04<{ pid: number; wait_event: string; xid: string; q: string }>(conn, WAITER_SQL, pid, fn);
  if (rows.length === 0) return null;
  return { pid: rows[0].pid, xid: rows[0].xid, waitEvent: rows[0].wait_event, more: rows.length - 1 };
}

/** Database-wide xact_rollback / deadlocks counters (pg_stat_database; autocommit read, so a fresh stats snapshot).
 * Reported only, never asserted: other sessions add to them and a backend flushes its counters lazily
 * (PGSTAT_MIN_INTERVAL 1 s, idle flush up to 10 s), so a delta is evidence, not proof; the xmin check is the proof. */
type DbStats = { rollback: number; deadlocks: number };
async function dbStats(conn: Client): Promise<DbStats> {
  const [r] = await q04<{ rb: string; dl: string }>(conn,
    'select xact_rollback::text as rb, deadlocks::text as dl from pg_stat_database where datname = current_database()');
  return { rollback: Number(r.rb), deadlocks: Number(r.dl) };
}

/** After the pending call settled: reads the xmin of its stored idempotency row (actor, key) and the pg_stat_database
 * deltas since `s0`, and asserts stored xmin = the waiter's xid ("the response comes from the blocked execution":
 * a second execution, or a rolled-back first one, leaves a different xmin or no row). Returns the evidence line
 * (waiter pid/xid/wait_event, stored xmin or "none", rollback/deadlock deltas) for the callers' assertion labels and
 * the JUnit step names. */
async function waiterProof(
  conn: Client, w: Waiter, claim: { actor: string; key: string }, s0: DbStats, label: string, settled: unknown,
): Promise<string> {
  const rows = await q04<{ xmin: string }>(conn,
    'select xmin::text as xmin from public.idempotency_keys where actor_id = $1::uuid and key = $2::uuid', claim.actor, claim.key);
  const s1 = await dbStats(conn);
  const xmin = rows[0]?.xmin ?? 'none';
  const ev = `waiter pid ${w.pid} xid ${w.xid} (${w.waitEvent}${w.more > 0 ? `, +${w.more} more matched` : ''}); ` +
    `stored xmin ${xmin}; xact_rollback +${s1.rollback - s0.rollback}, deadlocks +${s1.deadlocks - s0.deadlocks}`;
  assertEquals(xmin, w.xid,
    `${label}: the response comes from the blocked execution (stored idempotency xmin = waiter xid) [${ev}; response ${JSON.stringify(settled)?.slice(0, 300)}]`);
  return ev;
}

/** Waits until the pending call's own session is blocked by `pid`: a backend in a heavyweight-lock wait
 * (`wait_event_type = 'Lock'`) that `pid` blocks and whose running statement calls `fn` (the SQL function the pending
 * RPC runs, e.g. `member_check_in`), and (05 A16h) which waits on a row lock (transactionid | tuple) after its
 * idempotency claim (granted RowExclusiveLock on public.idempotency_keys, xid assigned; WAITER_SQL). Any other
 * session blocked by T1 is ignored, so T1 never proceeds before the pending call has reached its post-claim lock
 * wait. The PostgREST backend's pid cannot be learned from the client, so the statement text is the narrowest
 * available match; the poller's and T1's own connections are excluded. Logs the matched pid, xid, wait_event and the
 * first 60 characters of its statement (no bodies; parameters are not in the text). Returns the waiter.
 * Fails if `pending` settles first or no such session is seen within 5 s. */
async function waitBlockedOn04(pid: number, pending: Promise<unknown>, label: string, fn: string): Promise<Waiter> {
  if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error(`harness: bad function name for waitBlockedOn04 (${label})`);
  const settled: { done: boolean; v?: unknown } = { done: false };
  pending.then((v) => { settled.done = true; settled.v = v; }, (e) => { settled.done = true; settled.v = e; });
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (settled.done) throw new Error(`harness: call never blocked on T1 (${label} finished first: ${JSON.stringify(settled.v)?.slice(0, 200)})`);
    const w = await matchWaiter(await poller(), pid, fn);
    if (w) {
      console.log(`waitBlockedOn04 ${label} (${fn}): pid ${w.pid} xid ${w.xid} wait_event ${w.waitEvent}${w.more > 0 ? ` (+${w.more} more)` : ''}`);
      return w;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`harness: call never blocked on T1 (${label}: no ${fn} session past its claim in a row-lock wait on T1 within 5 s)`);
}

/** A10 waiter evidence lines, emitted as t.step names at the end of each forced A10 case (the junit reporter drops
 * console.log; step names reach the job log and the XML). */
const proofs04: string[] = [];
async function proofSteps04(t: Deno.TestContext): Promise<void> {
  const lines = proofs04.splice(0);
  for (const line of lines) await t.step(`A16h waiter proof: ${line}`, () => {});
}

// --- check-in calls ---------------------------------------------------------------------------------------------
type CheckInArgs = {
  p_actor: string; p_request_id: string; p_request_hash: string; p_center_slug: string; p_tea_flavor_id: unknown;
  p_surprise: unknown; p_temperature_id: unknown; p_shake_id: unknown; p_scan_to_submit_ms: number | null;
};

/** member_check_in arguments as the Edge Function builds them (spec API: hash of the canonical body without
 * idempotencyKey and scanToSubmitMs). */
async function ciArgs(actor: string, c: CheckinCenter, sel: Selection = {}, key: string = crypto.randomUUID(), ms: number | null = null): Promise<CheckInArgs> {
  const body = checkinBody(c, sel, { idempotencyKey: key });
  return {
    p_actor: actor, p_request_id: key, p_request_hash: await checkinRequestHash(body), p_center_slug: c.slug,
    p_tea_flavor_id: body.teaFlavorId, p_surprise: body.surprise, p_temperature_id: body.temperatureId,
    p_shake_id: body.shakeId, p_scan_to_submit_ms: ms,
  };
}
// #76: Promise.resolve calls the builder's .then exactly once, so the call is sent once however often the returned
// Promise is observed or awaited (a bare PostgrestBuilder re-sends its POST on every .then()).
const checkIn = (a: CheckInArgs): Promise<Rpc> => Promise.resolve(a10.rpc('member_check_in', a)) as Promise<Rpc>;

const CHECKIN_SQL = 'select public.member_check_in($1::uuid, $2::uuid, $3::text, $4::text, $5::uuid, $6::boolean, $7::uuid, $8::uuid, $9::integer) as r';
// deno-lint-ignore no-explicit-any
async function checkInOn(conn: Client, a: CheckInArgs): Promise<any> {
  const [{ r }] = await q04<{ r: unknown }>(conn, CHECKIN_SQL, a.p_actor, a.p_request_id, a.p_request_hash, a.p_center_slug,
    a.p_tea_flavor_id, a.p_surprise, a.p_temperature_id, a.p_shake_id, a.p_scan_to_submit_ms);
  return typeof r === 'string' ? JSON.parse(r) : r;
}
// deno-lint-ignore no-explicit-any
async function rpcOn(conn: Client, sql: string, ...args: unknown[]): Promise<any> {
  const [{ r }] = await q04<{ r: unknown }>(conn, sql, ...args);
  return typeof r === 'string' ? JSON.parse(r) : r;
}

// --- data -------------------------------------------------------------------------------------------------------
type Wallets = { id: string; ms: Record<string, string>; grants: Record<string, string> }; // centerId → membership / grant entry

/** Fresh pool member with a membership + own grant (credits 0 = none) at each center, through the 03 SQL functions. */
async function poolAt(actor: string, grants: { c: CheckinCenter; credits: number }[]): Promise<Wallets> {
  const u = await p04.poolMember();
  const w: Wallets = { id: u.id, ms: {}, grants: {} };
  for (const g of grants) {
    const r = await rpc03(a10, 'admin_create_or_attach_member', actor, {
      p_center_id: g.c.id, p_phone_e164: u.phone, p_display_name: u.displayName, p_consent: true,
      p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
    });
    assertEquals([r.error, r.data?.ok], [null, true], 'setup: pool member attached');
    w.ms[g.c.id] = r.data.membershipId as string;
    if (g.credits > 0) {
      const gr = await grant03(a10, actor, w.ms[g.c.id], g.credits, `E2E-A10-${p04.runId}-${++orderSeq04}`);
      assertEquals([gr.error, gr.data?.ok], [null, true], 'setup: own grant');
      w.grants[g.c.id] = gr.data.entryId as string;
    }
  }
  for (const g of grants) await assertNoActiveVisit(a10, u.id, g.c.id); // H-2 / O-5
  return w;
}

const okBody = (r: Rpc, label: string) => {
  assertEquals(r.error, null, `${label}: no RPC error`);
  assertEquals(r.data?.ok, true, `${label}: accepted (${JSON.stringify(r.data)})`);
  return r.data;
};

/** AC-2 reconciliation over `centers`: visits = exactly `visitIds`; one −1 debit per visit at its membership;
 * per center count(debit) = count(visits); no debit without a visit; SUM = member_roster.balance; none < 0. */
async function reconciled(label: string, centers: string[], visitIds: string[]): Promise<void> {
  const rec = await reconcile(a10, centers);
  assertEquals(rec.visitIds, [...visitIds].sort(), `${label}: visits = the accepted check-ins`);
  assertEquals([rec.visits, rec.debits], [visitIds.length, visitIds.length], `${label}: count(visits) = count(debits)`);
  assertEquals(rec.perCenterMismatch, [], `${label}: per center count(debit) = count(visits)`);
  assertEquals(rec.debitsWithoutVisit, 0, `${label}: every debit has a visit`);
  assertEquals(rec.visitsWithoutOneDebit, [], `${label}: every visit exactly one −1 debit at its membership`);
  assertEquals(rec.rosterMismatch, [], `${label}: SUM(ledger) = member_roster.balance`);
  assertEquals(rec.negative, [], `${label}: no balance < 0`);
}

/** Tokens of accepted bodies, per service day: each day's set is exactly 1..n (no duplicate, no gap). */
// deno-lint-ignore no-explicit-any
function assertGapless(bodies: any[], label: string): void {
  const byDay = new Map<string, number[]>();
  for (const b of bodies) byDay.set(b.serviceDay, [...(byDay.get(b.serviceDay) ?? []), b.tokenNo]);
  for (const [day, ts] of byDay) {
    assertEquals([...ts].sort((x, y) => x - y), Array.from({ length: ts.length }, (_, i) => i + 1), `${label}: tokens on ${day} = 1..${ts.length}`);
  }
}

async function visitScanMs(visitId: string): Promise<number | null> {
  const { data, error } = await a10.from('visits').select('scan_to_submit_ms').eq('id', visitId).single();
  if (error) throw error;
  return data.scan_to_submit_ms as number | null;
}

async function idemRows(actor: string, key: string): Promise<number> {
  const r = await a10.from('idempotency_keys').select('key', { count: 'exact', head: true }).eq('actor_id', actor).eq('key', key);
  if (r.error) throw r.error;
  return r.count ?? -1;
}

const tally = new Map<string, number>();
const note = (race: string, outcome: string) => tally.set(`${race}: ${outcome}`, (tally.get(`${race}: ${outcome}`) ?? 0) + 1);

const SET_ACTIVE_SQL = "select public.admin_set_center_active($1::uuid, $2::uuid, $3::text, $4::uuid, false, 'E2E A10 race') as r";
const PAUSE_SQL = "select public.admin_set_membership_status($1::uuid, $2::uuid, $3::text, $4::uuid, 'paused', 'E2E A10 race') as r";
const VOID_SQL = "select public.admin_void_entry($1::uuid, $2::uuid, $3::text, $4::uuid, 'E2E A10 race') as r";
const pause03 = (actor: string, membershipId: string, k?: string) =>
  rpc03(a10, 'admin_set_membership_status', actor, { p_membership_id: membershipId, p_status: 'paused', p_reason: 'E2E A10 race' }, k);
const deactivate03 = (actor: string, center: string) =>
  rpc03(a10, 'admin_set_center_active', actor, { p_center_id: center, p_active: false, p_reason: 'E2E A10 race' });
async function keyHash(tag: string): Promise<[string, string]> {
  const k = crypto.randomUUID();
  return [k, await sha256Hex(`${k}-${tag}`)];
}

// --- cases ------------------------------------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: 'A10 setup: fixture wallets snapshot (seed-fixtures memberships of +91 90000 00001/00002: not seeded yet, or 10/5/3 with no visits)',
  fn: async () => {
    fixtureAtStart04 = await fixtureWallets(a10);
    assert(
      ['e2e-center:missing,e2e-center-b:missing,e2e-center:missing', 'e2e-center:10:0,e2e-center-b:5:0,e2e-center:3:0'].includes(fixtureAtStart04.join(',')),
      `unexpected fixture wallets at start: ${fixtureAtStart04.join(',')}`,
    );
  },
});

Deno.test({
  ...T04,
  name: 'A10 AC-3 same key ×5 — five concurrent member_check_in, same key + hash → five identical {ok:true} bodies (token 1, balance 1), 1 visit, 2 orders, 1 debit, 1 audit, 1 idempotency row; reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 2 }]);
      const before = await rowCounts(a10, m.id);
      const args = await ciArgs(m.id, c, { surprise: true, temperature: 'warm', shake: 'mango' });
      const rs = await Promise.all(Array.from({ length: 5 }, () => checkIn(args)));
      assertEquals(rs.map((r) => r.error), [null, null, null, null, null], `iteration ${i}: no RPC error`);
      const b = okBody(rs[0], `iteration ${i}`);
      for (const r of rs.slice(1)) assertEquals(r.data, b, `iteration ${i}: identical bodies (same token, same Surprise flavor)`);
      assertEquals([b.tokenNo, b.balance, b.centerId], [1, 1, c.id], `iteration ${i}: token 1, balance 2 → 1`);
      assert([c.items.ginger, c.items.lemon].includes(b.tea.flavorId), `iteration ${i}: Surprise = an active flavor`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), ACCEPTED, `iteration ${i}: 1 visit, 2 orders, 1 debit, 1 audit, 1 idem row`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 1, `iteration ${i}: SUM 1`);
      await reconciled(`iteration ${i}`, [c.id], [b.visitId]);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 AC-3 two sessions, same key — the same member\'s key + hash from two Postgres sessions at once (scanToSubmitMs 1200 vs 3400, outside the hash) → identical bodies, 1 visit (scan_to_submit_ms one of the two), 1 debit; reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    const [s1, s2] = [await connect04(), await connect04()];
    try {
      const [p1] = await q04<{ pid: number }>(s1, 'select pg_backend_pid() as pid');
      const [p2] = await q04<{ pid: number }>(s2, 'select pg_backend_pid() as pid');
      assert(p1.pid !== p2.pid, 'two distinct backends');
      for (let i = 0; i < L; i++) {
        const c = await checkinCenter(p04);
        const m = await poolAt(actor, [{ c, credits: 2 }]);
        const before = await rowCounts(a10, m.id);
        const a1 = await ciArgs(m.id, c, {}, crypto.randomUUID(), 1200);
        const a2 = { ...a1, p_scan_to_submit_ms: 3400 };
        const [r1, r2] = await Promise.all([checkInOn(s1, a1), checkInOn(s2, a2)]);
        assertEquals(r1.ok, true, `iteration ${i}: accepted (${JSON.stringify(r1)})`);
        assertEquals(r2, r1, `iteration ${i}: identical bodies (the key is per actor, not per session)`);
        assertEquals(diffCounts(before, await rowCounts(a10, m.id)), ACCEPTED, `iteration ${i}: one visit, one debit`);
        const ms = await visitScanMs(r1.visitId);
        assert(ms === 1200 || ms === 3400, `iteration ${i}: stored scan_to_submit_ms is the winner's (${ms})`);
        note('two sessions', `stored ${ms}`);
        assertEquals(await balanceOf(a10, m.ms[c.id]), 1, `iteration ${i}: SUM 1`);
        await reconciled(`iteration ${i}`, [c.id], [r1.visitId]);
      }
    } finally {
      await disconnect04(s1);
      await disconnect04(s2);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 same UUID, two members — two members use one idempotency key at one center at once → two independent {ok:true} visits (tokens {1,2}), each 1 visit + 1 debit on its own membership; reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const c = await checkinCenter(p04);
      const [x, y] = [await poolAt(actor, [{ c, credits: 2 }]), await poolAt(actor, [{ c, credits: 2 }])];
      const [bx, by] = [await rowCounts(a10, x.id), await rowCounts(a10, y.id)];
      const key = crypto.randomUUID();
      const [rx, ry] = await Promise.all([checkIn(await ciArgs(x.id, c, {}, key)), checkIn(await ciArgs(y.id, c, {}, key))]);
      const [ox, oy] = [okBody(rx, `iteration ${i} X`), okBody(ry, `iteration ${i} Y`)];
      assert(ox.visitId !== oy.visitId, `iteration ${i}: two visits`);
      assertGapless([ox, oy], `iteration ${i}`);
      assertEquals(diffCounts(bx, await rowCounts(a10, x.id)), ACCEPTED, `iteration ${i}: X rows`);
      assertEquals(diffCounts(by, await rowCounts(a10, y.id)), ACCEPTED, `iteration ${i}: Y rows`);
      assertEquals([await balanceOf(a10, x.ms[c.id]), await balanceOf(a10, y.ms[c.id])], [1, 1], `iteration ${i}: each own wallet 2 → 1`);
      await reconciled(`iteration ${i}`, [c.id], [ox.visitId, oy.visitId]);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 AC-4 two keys, same member + center — concurrent → exactly one {ok:true} and one stored {ok:false, code:"active_visit_exists", visitId, tokenNo (the winner\'s), centerName}; 1 visit, 1 debit, 2 idempotency rows; loser key replays the same refusal; reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 3 }]);
      const before = await rowCounts(a10, m.id);
      const [a1, a2] = [await ciArgs(m.id, c), await ciArgs(m.id, c, { tea: 'lemon' })];
      const rs = await Promise.all([checkIn(a1), checkIn(a2)]);
      assertEquals(rs.map((r) => r.error), [null, null], `iteration ${i}: no RPC error`);
      const win = rs.findIndex((r) => r.data?.ok === true);
      assert(win >= 0 && rs[1 - win].data?.ok === false, `iteration ${i}: exactly one winner (${JSON.stringify(rs.map((r) => r.data))})`);
      const w = rs[win].data;
      const lost = { ok: false, code: 'active_visit_exists', visitId: w.visitId, tokenNo: w.tokenNo, centerName: c.name };
      assertEquals(rs[1 - win].data, lost, `iteration ${i}: loser`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), { ...ACCEPTED, idem: 2 }, `iteration ${i}: 1 visit, 1 debit, both keys stored`);
      assertEquals((await checkIn([a1, a2][1 - win])).data, lost, `iteration ${i}: loser key replays the stored refusal`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 2, `iteration ${i}: SUM 3 → 2`);
      await reconciled(`iteration ${i}`, [c.id], [w.visitId]);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 AC-9 two keys, centers A and B — one member checks in at A and B at once → two {ok:true} visits, each debit on its own membership (A 2 → 1, B 2 → 1); reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const [a, b] = [await checkinCenter(p04), await checkinCenter(p04)];
      const m = await poolAt(actor, [{ c: a, credits: 2 }, { c: b, credits: 2 }]);
      const before = await rowCounts(a10, m.id);
      const [ra, rb] = await Promise.all([checkIn(await ciArgs(m.id, a)), checkIn(await ciArgs(m.id, b))]);
      const [oa, ob] = [okBody(ra, `iteration ${i} A`), okBody(rb, `iteration ${i} B`)];
      assertEquals([oa.centerId, ob.centerId, oa.tokenNo, ob.tokenNo, oa.balance, ob.balance], [a.id, b.id, 1, 1, 1, 1], `iteration ${i}: own center, token 1, balance 1 each`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), { visits: 2, orders: 4, ledger: 2, audit: 2, idem: 2 }, `iteration ${i}: 2 visits, 2 debits`);
      const debits = await a10.from('credit_ledger').select('membership_id, visit_id').eq('entry_type', 'debit').in('visit_id', [oa.visitId, ob.visitId]);
      assertEquals(debits.error, null);
      assertEquals(new Map(debits.data!.map((d) => [d.visit_id, d.membership_id])), new Map([[oa.visitId, m.ms[a.id]], [ob.visitId, m.ms[b.id]]]), `iteration ${i}: each debit on its own membership`);
      assertEquals([await balanceOf(a10, m.ms[a.id]), await balanceOf(a10, m.ms[b.id])], [1, 1], `iteration ${i}: A 1, B 1`);
      await reconciled(`iteration ${i}`, [a.id, b.id], [oa.visitId, ob.visitId]);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 AC-33 balance 1, two keys — concurrent → exactly one {ok:true, balance 0} and one stored active_visit_exists (the winner\'s visit), 1 visit, 1 debit, SUM 0, never < 0; reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 1 }]);
      const before = await rowCounts(a10, m.id);
      const rs = await Promise.all([checkIn(await ciArgs(m.id, c)), checkIn(await ciArgs(m.id, c, { shake: 'mango' }))]);
      assertEquals(rs.map((r) => r.error), [null, null], `iteration ${i}: no RPC error (no trigger error, no deadlock)`);
      const win = rs.findIndex((r) => r.data?.ok === true);
      assert(win >= 0 && rs[1 - win].data?.ok === false, `iteration ${i}: exactly one accepted (${JSON.stringify(rs.map((r) => r.data))})`);
      const w = rs[win].data;
      assertEquals(w.balance, 0, `iteration ${i}: winner balance 0`);
      assertEquals(rs[1 - win].data, { ok: false, code: 'active_visit_exists', visitId: w.visitId, tokenNo: w.tokenNo, centerName: c.name }, `iteration ${i}: loser`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), { ...ACCEPTED, idem: 2 }, `iteration ${i}: the loser wrote only its idempotency row`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 0, `iteration ${i}: SUM 0, not < 0`);
      await reconciled(`iteration ${i}`, [c.id], [w.visitId]);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 AC-8 tokens — 20 members at one fresh center check in at once → 20 {ok:true}, tokens exactly {1..20} (no duplicate, no gap); reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const c = await checkinCenter(p04);
      const ms = await Promise.all(Array.from({ length: 20 }, () => poolAt(actor, [{ c, credits: 1 }])));
      const rs = await Promise.all(ms.map(async (m) => checkIn(await ciArgs(m.id, c))));
      const bodies = rs.map((r, j) => okBody(r, `iteration ${i} member ${j}`));
      assertGapless(bodies, `iteration ${i}`);
      assertEquals(new Set(bodies.map((b) => b.visitId)).size, 20, `iteration ${i}: 20 visits`);
      await reconciled(`iteration ${i}`, [c.id], bodies.map((b) => b.visitId));
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 AC-8 tokens, two centers in parallel — 10 members at each of two fresh centers check in at once → each center\'s tokens exactly {1..10}; reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const [x, y] = [await checkinCenter(p04), await checkinCenter(p04)];
      const cs = Array.from({ length: 20 }, (_, j) => (j % 2 === 0 ? x : y));
      const ms = await Promise.all(cs.map((c) => poolAt(actor, [{ c, credits: 1 }])));
      const rs = await Promise.all(ms.map(async (m, j) => checkIn(await ciArgs(m.id, cs[j]))));
      const bodies = rs.map((r, j) => okBody(r, `iteration ${i} member ${j}`));
      for (const c of [x, y]) {
        const own = bodies.filter((b) => b.centerId === c.id);
        assertEquals(own.length, 10, `iteration ${i}: 10 accepted at ${c.slug}`);
        assertGapless(own, `iteration ${i} ${c.slug}`);
      }
      await reconciled(`iteration ${i}`, [x.id, y.id], bodies.map((b) => b.visitId));
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 check-in ∥ admin pause — concurrent → pause always {ok:true}; check-in either {ok:true} (then paused, 1 visit, SUM 1) or stored {ok:false, code:"membership_paused", centerName} with 0 visit/order/debit/audit rows; reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 2 }]);
      const before = await rowCounts(a10, m.id);
      const [ci, pa] = await Promise.all([checkIn(await ciArgs(m.id, c)), pause03(actor, m.ms[c.id])]);
      assertEquals([ci.error, pa.error], [null, null], `iteration ${i}: no RPC error`);
      assertEquals(pa.data, { ok: true, membershipId: m.ms[c.id], status: 'paused' }, `iteration ${i}: pause`);
      const rows = diffCounts(before, await rowCounts(a10, m.id));
      if (ci.data?.ok === true) {
        note('pause', 'check-in first');
        assertEquals(rows, ACCEPTED, `iteration ${i}: accepted rows`);
        assertEquals(await balanceOf(a10, m.ms[c.id]), 1, `iteration ${i}: SUM 1`);
        await reconciled(`iteration ${i}`, [c.id], [ci.data.visitId]);
      } else {
        note('pause', 'pause first');
        assertEquals(ci.data, { ok: false, code: 'membership_paused', centerName: c.name }, `iteration ${i}: refused`);
        assertEquals(rows, IDEM_ONLY, `iteration ${i}: refusal stored, nothing else`);
        assertEquals(await balanceOf(a10, m.ms[c.id]), 2, `iteration ${i}: SUM 2`);
        await reconciled(`iteration ${i}`, [c.id], []);
      }
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 check-in ∥ void of the only grant (balance 1) — concurrent → either check-in {ok:true, balance 0} + void {ok:false, code:"would_go_negative", balance:0}, or void {ok:true, balance 0} + stored check-in {ok:false, code:"no_credits", centerName, balance:0}; SUM 0, never < 0; reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 1 }]);
      const before = await rowCounts(a10, m.id);
      const [ci, vd] = await Promise.all([checkIn(await ciArgs(m.id, c)), void03(a10, actor, m.grants[c.id])]);
      assertEquals([ci.error, vd.error], [null, null], `iteration ${i}: no RPC error`);
      const rows = diffCounts(before, await rowCounts(a10, m.id));
      if (ci.data?.ok === true) {
        note('void', 'check-in first');
        assertEquals(ci.data.balance, 0, `iteration ${i}: check-in balance 0`);
        assertEquals(vd.data, { ok: false, code: 'would_go_negative', balance: 0 }, `iteration ${i}: void refused`);
        assertEquals(rows, ACCEPTED, `iteration ${i}: accepted rows`);
        await reconciled(`iteration ${i}`, [c.id], [ci.data.visitId]);
      } else {
        note('void', 'void first');
        assertEquals([vd.data?.ok, vd.data?.voidedEntryId, vd.data?.balance], [true, m.grants[c.id], 0], `iteration ${i}: void ok`);
        assertEquals(ci.data, { ok: false, code: 'no_credits', centerName: c.name, balance: 0 }, `iteration ${i}: check-in refused`);
        assertEquals(rows, { ...IDEM_ONLY, ledger: 1 }, `iteration ${i}: the void row + the stored refusal, no visit/debit`);
        await reconciled(`iteration ${i}`, [c.id], []);
      }
      assertEquals(await balanceOf(a10, m.ms[c.id]), 0, `iteration ${i}: SUM 0, never < 0`);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 check-in ∥ center deactivate — concurrent → deactivation always {ok:true}; check-in either {ok:true} (1 visit, 1 debit) or {ok:false, code:"center_inactive"} with 0 visit/order/debit/audit rows (step 3: not stored; step 5: stored, replays); reconciled (20 iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < L; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 2 }]);
      const before = await rowCounts(a10, m.id);
      const args = await ciArgs(m.id, c);
      const [ci, dz] = await Promise.all([checkIn(args), deactivate03(actor, c.id)]);
      assertEquals([ci.error, dz.error], [null, null], `iteration ${i}: no RPC error`);
      assertEquals(dz.data, { ok: true, centerId: c.id, isActive: false }, `iteration ${i}: deactivated`);
      const rows = diffCounts(before, await rowCounts(a10, m.id));
      if (ci.data?.ok === true) {
        note('deactivate', 'check-in first');
        assertEquals(rows, ACCEPTED, `iteration ${i}: accepted rows`);
        assertEquals(await balanceOf(a10, m.ms[c.id]), 1, `iteration ${i}: SUM 1`);
        await reconciled(`iteration ${i}`, [c.id], [ci.data.visitId]);
      } else {
        assertEquals(ci.data, { ok: false, code: 'center_inactive' }, `iteration ${i}: refused`);
        const stored = await idemRows(m.id, args.p_request_id);
        note('deactivate', stored === 1 ? 'center_inactive at step 5 (stored)' : 'center_inactive at step 3 (not stored)');
        assertEquals(rows, stored === 1 ? IDEM_ONLY : ZERO, `iteration ${i}: nothing but the (step-5) idempotency row`);
        assertEquals(await balanceOf(a10, m.ms[c.id]), 2, `iteration ${i}: SUM 2`);
        await reconciled(`iteration ${i}`, [c.id], []);
      }
    }
  }),
});

// Forced interleavings (T1 held until the other call is seen blocked on it).

Deno.test({
  ...T04,
  name: 'A10 D1 step-5 center_inactive under the lock — T1 holds the membership row (FOR UPDATE); check-in passes step 3 (center active), claims its key and blocks at step 5; T1 deactivates the center (admin_set_center_active) and commits → check-in {ok:false, code:"center_inactive"}, stored (1 idempotency row, replays), 0 visit/order/debit/audit rows (5 forced iterations)',
  fn: (t) => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 2 }]);
      const before = await rowCounts(a10, m.id);
      const args = await ciArgs(m.id, c);
      const s0 = await dbStats(await poller());
      const t1 = await openT1();
      try {
        await q04(t1.conn, 'select 1 from public.center_memberships where id = $1::uuid for update', m.ms[c.id]);
        const pending = checkIn(args);
        const w = await waitBlockedOn04(t1.pid, pending, 'check-in', 'member_check_in');
        const [k, h] = await keyHash('deactivate');
        assertEquals(await rpcOn(t1.conn, SET_ACTIVE_SQL, actor, k, h, c.id), { ok: true, centerId: c.id, isActive: false }, `iteration ${i}: T1 deactivates`);
        await t1.commit();
        const r = await pending;
        assertSentOnce(args.p_request_id, `D1 iteration ${i}`);
        const ev = await waiterProof(await poller(), w, { actor: m.id, key: args.p_request_id }, s0, `D1 iteration ${i}`, r.error ?? r.data);
        proofs04.push(`D1 iteration ${i}: ${ev}`);
        assertEquals([r.error, r.data], [null, { ok: false, code: 'center_inactive' }], `iteration ${i}: refused at step 5 [${ev}]`);
      } finally {
        await t1.close();
      }
      assertEquals(await idemRows(m.id, args.p_request_id), 1, `iteration ${i}: the step-5 refusal is stored`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), IDEM_ONLY, `iteration ${i}: nothing but the idempotency row`);
      assertEquals((await checkIn(args)).data, { ok: false, code: 'center_inactive' }, `iteration ${i}: same key replays`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 2, `iteration ${i}: SUM 2`);
      await reconciled(`iteration ${i}`, [c.id], []);
    }
    await proofSteps04(t);
  }),
});

Deno.test({
  ...T04,
  name: 'A10 D2 AC-33 / visits_one_active backstop — balance 1; T1 = an uncommitted check-in with key 1 (holds the membership lock and its visit\'s visits_one_active entry); check-in with key 2 blocks; T1 commits → key 2 stored {ok:false, code:"active_visit_exists"} with T1\'s visitId/tokenNo, 1 visit, 1 debit, SUM 0, never < 0 (5 forced iterations)',
  fn: (t) => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 1 }]);
      const before = await rowCounts(a10, m.id);
      const a2 = await ciArgs(m.id, c, { tea: 'lemon' });
      const s0 = await dbStats(await poller());
      const t1 = await openT1();
      // deno-lint-ignore no-explicit-any
      let w: any = null;
      try {
        w = await checkInOn(t1.conn, await ciArgs(m.id, c));
        assertEquals([w.ok, w.balance], [true, 0], `iteration ${i}: T1 check-in accepted (uncommitted)`);
        const pending = checkIn(a2);
        const wt = await waitBlockedOn04(t1.pid, pending, 'second check-in', 'member_check_in');
        await t1.commit();
        const r = await pending;
        assertSentOnce(a2.p_request_id, `D2 iteration ${i}`);
        const ev = await waiterProof(await poller(), wt, { actor: m.id, key: a2.p_request_id }, s0, `D2 iteration ${i}`, r.error ?? r.data);
        proofs04.push(`D2 iteration ${i}: ${ev}`);
        assertEquals([r.error, r.data], [null, { ok: false, code: 'active_visit_exists', visitId: w.visitId, tokenNo: w.tokenNo, centerName: c.name }], `iteration ${i}: key 2 refused [${ev}]`);
      } finally {
        await t1.close();
      }
      assertEquals(await idemRows(m.id, a2.p_request_id), 1, `iteration ${i}: refusal stored`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), { ...ACCEPTED, idem: 2 }, `iteration ${i}: 1 visit, 1 debit, 2 keys`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 0, `iteration ${i}: SUM 0, not < 0`);
      await reconciled(`iteration ${i}`, [c.id], [w.visitId]);
    }
    await proofSteps04(t);
  }),
});

Deno.test({
  ...T04,
  name: 'A10 D3 check-in ∥ pause, both orders forced — (a) T1 = uncommitted check-in, pause blocks, commit → pause {ok:true}, visit kept, SUM 1; (b) T1 = uncommitted pause, check-in blocks at step 5, commit → stored {ok:false, code:"membership_paused", centerName}, 0 visit/order/debit/audit rows (5 forced iterations each)',
  fn: (t) => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      // (a) check-in first
      const ca = await checkinCenter(p04);
      const ma = await poolAt(actor, [{ c: ca, credits: 2 }]);
      const ba = await rowCounts(a10, ma.id);
      const kp = crypto.randomUUID();
      const sa = await dbStats(await poller());
      const t1 = await openT1();
      // deno-lint-ignore no-explicit-any
      let w: any = null;
      try {
        w = await checkInOn(t1.conn, await ciArgs(ma.id, ca));
        assertEquals(w.ok, true, `iteration ${i} (a): T1 check-in accepted`);
        const pending = pause03(actor, ma.ms[ca.id], kp);
        const wa = await waitBlockedOn04(t1.pid, pending, 'pause', 'admin_set_membership_status');
        await t1.commit();
        const p = await pending;
        assertSentOnce(kp, `D3 iteration ${i} (a)`);
        const ev = await waiterProof(await poller(), wa, { actor, key: kp }, sa, `D3 iteration ${i} (a)`, p.error ?? p.data);
        proofs04.push(`D3 iteration ${i} (a): ${ev}`);
        assertEquals([p.error, p.data], [null, { ok: true, membershipId: ma.ms[ca.id], status: 'paused' }], `iteration ${i} (a): pause after [${ev}]`);
      } finally {
        await t1.close();
      }
      assertEquals(diffCounts(ba, await rowCounts(a10, ma.id)), ACCEPTED, `iteration ${i} (a): accepted rows`);
      assertEquals(await balanceOf(a10, ma.ms[ca.id]), 1, `iteration ${i} (a): SUM 1`);
      await reconciled(`iteration ${i} (a)`, [ca.id], [w.visitId]);

      // (b) pause first
      const cb = await checkinCenter(p04);
      const mb = await poolAt(actor, [{ c: cb, credits: 2 }]);
      const bb = await rowCounts(a10, mb.id);
      const args = await ciArgs(mb.id, cb);
      const sb = await dbStats(await poller());
      const t2 = await openT1();
      try {
        const [k, h] = await keyHash('pause');
        assertEquals(await rpcOn(t2.conn, PAUSE_SQL, actor, k, h, mb.ms[cb.id]), { ok: true, membershipId: mb.ms[cb.id], status: 'paused' }, `iteration ${i} (b): T1 pauses`);
        const pending = checkIn(args);
        const wb = await waitBlockedOn04(t2.pid, pending, 'check-in', 'member_check_in');
        await t2.commit();
        const r = await pending;
        assertSentOnce(args.p_request_id, `D3 iteration ${i} (b)`);
        const ev = await waiterProof(await poller(), wb, { actor: mb.id, key: args.p_request_id }, sb, `D3 iteration ${i} (b)`, r.error ?? r.data);
        proofs04.push(`D3 iteration ${i} (b): ${ev}`);
        assertEquals([r.error, r.data], [null, { ok: false, code: 'membership_paused', centerName: cb.name }], `iteration ${i} (b): refused [${ev}]`);
      } finally {
        await t2.close();
      }
      assertEquals(diffCounts(bb, await rowCounts(a10, mb.id)), IDEM_ONLY, `iteration ${i} (b): stored refusal only`);
      assertEquals(await balanceOf(a10, mb.ms[cb.id]), 2, `iteration ${i} (b): SUM 2`);
      await reconciled(`iteration ${i} (b)`, [cb.id], []);
    }
    await proofSteps04(t);
  }),
});

Deno.test({
  ...T04,
  name: 'A10 D4 check-in ∥ void of the only grant (balance 1), both orders forced — (a) T1 = uncommitted check-in, void blocks, commit → void {ok:false, code:"would_go_negative", balance:0} (reachable end to end); (b) T1 = uncommitted void, check-in blocks at step 5, commit → stored {ok:false, code:"no_credits", centerName, balance:0}; SUM 0, never < 0 (5 forced iterations each)',
  fn: (t) => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      // (a) check-in first
      const ca = await checkinCenter(p04);
      const ma = await poolAt(actor, [{ c: ca, credits: 1 }]);
      const ba = await rowCounts(a10, ma.id);
      const kv = crypto.randomUUID();
      const sa = await dbStats(await poller());
      const t1 = await openT1();
      // deno-lint-ignore no-explicit-any
      let w: any = null;
      try {
        w = await checkInOn(t1.conn, await ciArgs(ma.id, ca));
        assertEquals([w.ok, w.balance], [true, 0], `iteration ${i} (a): T1 check-in accepted`);
        const pending = void03(a10, actor, ma.grants[ca.id], kv);
        const wa = await waitBlockedOn04(t1.pid, pending, 'void', 'admin_void_entry');
        await t1.commit();
        const v = await pending;
        assertSentOnce(kv, `D4 iteration ${i} (a)`);
        const ev = await waiterProof(await poller(), wa, { actor, key: kv }, sa, `D4 iteration ${i} (a)`, v.error ?? v.data);
        proofs04.push(`D4 iteration ${i} (a): ${ev}`);
        assertEquals([v.error, v.data], [null, { ok: false, code: 'would_go_negative', balance: 0 }], `iteration ${i} (a): void refused [${ev}]`);
      } finally {
        await t1.close();
      }
      assertEquals(diffCounts(ba, await rowCounts(a10, ma.id)), ACCEPTED, `iteration ${i} (a): accepted rows, no void row`);
      assertEquals(await balanceOf(a10, ma.ms[ca.id]), 0, `iteration ${i} (a): SUM 0`);
      await reconciled(`iteration ${i} (a)`, [ca.id], [w.visitId]);

      // (b) void first
      const cb = await checkinCenter(p04);
      const mb = await poolAt(actor, [{ c: cb, credits: 1 }]);
      const bb = await rowCounts(a10, mb.id);
      const args = await ciArgs(mb.id, cb);
      const sb = await dbStats(await poller());
      const t2 = await openT1();
      try {
        const [k, h] = await keyHash('void');
        const v = await rpcOn(t2.conn, VOID_SQL, actor, k, h, mb.grants[cb.id]);
        assertEquals([v.ok, v.voidedEntryId, v.balance], [true, mb.grants[cb.id], 0], `iteration ${i} (b): T1 voids`);
        const pending = checkIn(args);
        const wb = await waitBlockedOn04(t2.pid, pending, 'check-in', 'member_check_in');
        await t2.commit();
        const r = await pending;
        assertSentOnce(args.p_request_id, `D4 iteration ${i} (b)`);
        const ev = await waiterProof(await poller(), wb, { actor: mb.id, key: args.p_request_id }, sb, `D4 iteration ${i} (b)`, r.error ?? r.data);
        proofs04.push(`D4 iteration ${i} (b): ${ev}`);
        assertEquals([r.error, r.data], [null, { ok: false, code: 'no_credits', centerName: cb.name, balance: 0 }], `iteration ${i} (b): refused [${ev}]`);
      } finally {
        await t2.close();
      }
      assertEquals(diffCounts(bb, await rowCounts(a10, mb.id)), { ...IDEM_ONLY, ledger: 1 }, `iteration ${i} (b): the void row + the stored refusal`);
      assertEquals(await balanceOf(a10, mb.ms[cb.id]), 0, `iteration ${i} (b): SUM 0`);
      await reconciled(`iteration ${i} (b)`, [cb.id], []);
    }
    await proofSteps04(t);
  }),
});

// 04 A17 (appended before the end case, which closes the connections and deactivates the run's centers): reviewer #2,
// spec M2 step (5) center FOR SHARE, Test strategy "Forced D5", risk 15. Red on the A7 code: the step-5 center re-read
// is unlocked and sees is_active = true; the visits insert's FK check (FOR KEY SHARE on the center) waits for T1's
// FOR UPDATE; after T1 commits the debit insert's D-45 trigger raises 22023, so the RPC errors (no stored refusal).
Deno.test({
  ...T04,
  name: 'A10 D5 check-in ∥ uncommitted center deactivation — T1 runs admin_set_center_active(false) uncommitted; check-in passes step 3 (center still active), claims its key and blocks on T1; T1 commits → check-in exactly {ok:false, code:"center_inactive"}, no RPC error, stored (1 idempotency row, same key replays the identical body), 0 visit/order/debit/audit rows, SUM unchanged; reconciled (5 forced iterations)',
  fn: (t) => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 2 }]);
      const before = await rowCounts(a10, m.id);
      const args = await ciArgs(m.id, c);
      const s0 = await dbStats(await poller());
      const t1 = await openT1();
      let r: Rpc | null = null;
      let w: Waiter | null = null;
      try {
        const [k, h] = await keyHash('deactivate');
        assertEquals(await rpcOn(t1.conn, SET_ACTIVE_SQL, actor, k, h, c.id), { ok: true, centerId: c.id, isActive: false }, `iteration ${i}: T1 deactivates (uncommitted)`);
        const pending = checkIn(args);
        w = await waitBlockedOn04(t1.pid, pending, 'check-in', 'member_check_in');
        await t1.commit();
        r = await pending;
      } finally {
        await t1.close();
      }
      assertSentOnce(args.p_request_id, `D5 iteration ${i}`);
      const ev = await waiterProof(await poller(), w!, { actor: m.id, key: args.p_request_id }, s0, `D5 iteration ${i}`, r!.error ?? r!.data);
      proofs04.push(`D5 iteration ${i}: ${ev}`);
      assertEquals([r!.error, r!.data], [null, { ok: false, code: 'center_inactive' }], `iteration ${i}: refused with center_inactive, not an error [${ev}]`);
      assertEquals(await idemRows(m.id, args.p_request_id), 1, `iteration ${i}: the refusal is stored [${ev}]`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), IDEM_ONLY, `iteration ${i}: nothing but the idempotency row`);
      const replay = await checkIn(args);
      assertEquals([replay.error, replay.data], [null, r!.data], `iteration ${i}: same key replays the identical body`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), IDEM_ONLY, `iteration ${i}: the replay wrote nothing`);
      assertEquals(await isActive(a10, c.id), false, `iteration ${i}: center inactive`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 2, `iteration ${i}: SUM 2 (unchanged)`);
      await reconciled(`iteration ${i}`, [c.id], []);
    }
    await proofSteps04(t);
  }),
});

Deno.test({
  ...T04,
  name: 'A10 end: fixture wallets 10/5/3 unchanged (as at the A10 start: balance and visits); every A10 center reconciled; this run\'s e2e-tmp centers deactivated (pool members never deleted, D-38)',
  fn: async () => {
    try {
      assert(fixtureAtStart04, 'start snapshot missing');
      assertEquals(await fixtureWallets(a10), fixtureAtStart04, 'fixture wallets unchanged');
      const cs = await a10.from('centers').select('id').like('slug', `e2e-tmp-${p04.runId}-%`);
      assertEquals(cs.error, null);
      assert((cs.data ?? []).length > 0, 'A10 created centers');
      // 5 centers per read (CI run 47626710955: one .in() over ~290 ids failed): ≤ 40 ledger rows per center
      // (token race), so each read stays far below PostgREST max_rows 1000 and nothing is truncated.
      const ids = cs.data!.map((c) => c.id as string);
      for (let k = 0; k < ids.length; k += 5) {
        const rec = await reconcile(a10, ids.slice(k, k + 5));
        assertEquals([rec.perCenterMismatch, rec.debitsWithoutVisit, rec.visitsWithoutOneDebit, rec.rosterMismatch, rec.negative], [[], 0, [], [], []], `AC-2 reconciliation over A10 centers ${k}..${k + 4}`);
      }
      console.log(`A10 outcome tally: ${JSON.stringify(Object.fromEntries(tally))}`);
    } finally {
      for (const c of [...opened04]) await disconnect04(c);
      // One UPDATE per center: centers_before_write reads pg_timezone_names per row (~30 ms), so a single bulk
      // UPDATE over this run's ~290 centers exceeds the service-role statement timeout (CI run 47626211253).
      const live = await a10.from('centers').select('id').like('slug', `e2e-tmp-${p04.runId}-%`).eq('is_active', true);
      assertEquals(live.error, null);
      for (const c of live.data ?? []) await deactivateCenter(a10, c.id as string);
      assertEquals(await p04.cleanup(), []);
    }
  },
});

// ===============================================================================================================
// 05 step A16 (appended): races on the 05 queue writers (spec Test strategy §3; AC-5, AC-6, AC-11 concurrency,
// AC-14/AC-15 visit end incl. SKIP LOCKED; lock order). Written after the A8–A13 code: GREEN ON ARRIVAL under the
// owner's conditions (plan Owner decision 4): every forced case asserts that the waiter is in pg_blocking_pids of T1
// before T1 is released (waitBlocked05); every case asserts exact outcome sets and row deltas (never "no error"); the
// 05 reconciliation (AC-2 + refunds + order-state consistency, reconcile05 = spec NFR (1)–(4)) runs after every
// iteration; forced cases run 5 iterations and every AC-5/AC-11 bullet also keeps a sampled run of ≥ 20 iterations;
// each case prints "A16 iterations: <case>: sampled=<n> forced=<n> outcomes=…" for the verifier.
// Before A8 every case fails on the missing functions (PGRST202 / 42883 through setup), and the exact outcome sets and
// row deltas mean none can pass on a missing or no-op function.
// Harness: as A10 (each RPC on its own PostgREST connection; T1 = a transaction held open on a direct local Postgres
// connection; waiters matched by their own statement text). The A10 end case has closed A10's connections, so A16
// uses its own poller and connection set. Data (H-1, H-2, D-38): own Personas run (throwaway centers
// e2e-tmp-<runId>-<n> with the test menu; deactivated by the A16 end case); every member AND every staff / center
// admin / extra platform admin is a member-pool user (+91 90000 6xxxx–9xxxx, never deleted: they write audit rows);
// grants and attaches through the 03 SQL functions by the platform admin of withPlatformAdmin(); fixture wallets
// never touched (checked unchanged at the end). Stale visits: the timezone trick (§8, throwaway centers only); before
// each stale setup every other stale visit is closed by one direct private.close_stale_visits() call (flush), so the
// counts the job returns in a case are exact. platform_settings: restored to the defaults in finally.
import {
  cancelBody, queueRequestHash, reconcile05, refundBody, rpcAdvance, startBody, stepBody, teaDoneBody, visitState,
} from './test-utils/queue.ts';
// 11 A5 (E-4, owner 21 Dec 18:59): adv16 sends a start (queue_start_order) for expectedState queued and a step
// (queue_advance_order) otherwise; start/step bodies carry ownerId; a person holds one open order, so every iteration
// frees its owner (cancel or a step to served) before the next; the "consecutive edges" race is two phones of the
// same staff member (a step by another person is not_owner, 11 AC-12); the same-edge race loser now gets
// state_changed (11 AC-9); stale-visit races start the tea before the day moves on and race a step (preparing → ready).
// key-order-independent JSON (jsonb returns keys in its own order)
import { canonical } from './test-utils/checkin.ts';

const p05 = new Personas(countingClient());
const a16 = p05.admin;
const REASON16 = 'E2E A16 race';
let seq16 = 0;
const all16: QC[] = [];

// --- direct Postgres (own set; local only) ----------------------------------------------------------------------
const opened05 = new Set<Client>();
async function conn05(): Promise<Client> {
  const c = await connect04();
  opened04.delete(c); // owned by A16 (A10's end case has already run)
  opened05.add(c);
  return c;
}
async function disconnect05(c: Client): Promise<void> {
  opened05.delete(c);
  await c.end().catch(() => {});
}
let poll05: Promise<Client> | null = null;
const poller05 = () => (poll05 ??= conn05());

/** As waitBlockedOn04, on the A16 poller: the pending call's own session (statement text contains `fn`) is in a
 * heavyweight-lock wait, T1's pid is in its pg_blocking_pids and (05 A16h) it is past its idempotency claim, waiting
 * on a row lock (WAITER_SQL: wait_event transactionid | tuple, granted RowExclusiveLock on public.idempotency_keys,
 * backend_xid set). Logs and returns the waiter (pid, xid). Fails if `pending` settles first or nothing is seen
 * within 5 s. */
async function waitBlocked05(pid: number, pending: Promise<unknown>, label: string, fn: string): Promise<Waiter> {
  if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error(`harness: bad function name for waitBlocked05 (${label})`);
  const settled: { done: boolean; v?: unknown } = { done: false };
  pending.then((v) => { settled.done = true; settled.v = v; }, (e) => { settled.done = true; settled.v = e; });
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (settled.done) throw new Error(`harness: call never blocked on T1 (${label} finished first: ${JSON.stringify(settled.v)?.slice(0, 200)})`);
    const w = await matchWaiter(await poller05(), pid, fn);
    if (w) {
      console.log(`waitBlocked05 ${label} (${fn}): pid ${w.pid} xid ${w.xid} in pg_blocking_pids of T1 ${pid}, wait_event ${w.waitEvent}${w.more > 0 ? ` (+${w.more} more)` : ''}`);
      return w;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`harness: call never blocked on T1 (${label}: no ${fn} session past its claim in a row-lock wait on T1 within 5 s)`);
}

/** The PostgREST call a forced case releases: a 05 queue call or a check-in (CheckInArgs). Its (actor, key) names
 * the idempotency row the waiter's claim inserted. */
type Pending16 = QCall | CheckInArgs;
const isQCall = (c: Pending16): c is QCall => 'rpc' in c;
const claimOf = (c: Pending16) => isQCall(c) ? { actor: c.rpc.p_actor as string, key: c.key } : { actor: c.p_actor, key: c.p_request_id };

/** A16 waiter evidence lines (waiterProof), emitted as t.step names by report16. */
const proofs16: string[] = [];

/** Forced order: T1 runs `first` (uncommitted); `second` (PostgREST) must be seen in T1's pg_blocking_pids, past its
 * idempotency claim, before T1 commits. `between` runs on T1 after the waiter is seen and before the commit. After
 * the call settles (05 A16h), waiterProof asserts that its stored idempotency row's xmin is the waiter's xid and
 * returns the evidence (`ev`: waiter pid/xid, stored xmin, xact_rollback/deadlocks deltas) for the caller's labels. */
async function forced16<T>(
  label: string,
  first: (t1: Client) => Promise<T>,
  second: Pending16,
  fn: string,
  between?: (t1: Client) => Promise<void>,
): Promise<{ t1: T; r: Rpc; ev: string }> {
  const s0 = await dbStats(await poller05());
  const t1 = await openT1();
  let b1!: T;
  let r!: Rpc;
  let w!: Waiter;
  try {
    b1 = await first(t1.conn);
    const pending = isQCall(second) ? viaRpc(second) : checkIn(second);
    w = await waitBlocked05(t1.pid, pending, label, fn);
    waiters16++;
    if (between) await between(t1.conn);
    await t1.commit();
    r = await pending;
  } finally {
    await t1.close();
  }
  assertSentOnce(claimOf(second).key, label);
  const ev = await waiterProof(await poller05(), w, claimOf(second), s0, label, r.error ?? r.data);
  proofs16.push(`${label}: ${ev}`);
  return { t1: b1, r, ev };
}

// --- queue calls (request hash as the Edge Function computes it: spec API step 6) ---------------------------------
type QCall = { fn: string; key: string; rpc: Record<string, unknown>; sql: string; params: unknown[] };
async function adv16(actor: string, orderId: string, expected: string, key: string = crypto.randomUUID()): Promise<QCall> {
  if (expected === 'queued') {
    const hs = await queueRequestHash(startBody(orderId, key));
    return {
      fn: 'queue_start_order', key,
      rpc: { p_actor: actor, p_request_id: key, p_request_hash: hs, p_order_id: orderId },
      sql: 'select public.queue_start_order($1::uuid, $2::uuid, $3::text, $4::uuid) as r',
      params: [actor, key, hs, orderId],
    };
  }
  const h = await queueRequestHash(stepBody(orderId, expected, key));
  return {
    fn: 'queue_advance_order', key,
    rpc: { p_actor: actor, p_request_id: key, p_request_hash: h, p_order_id: orderId, p_expected_state: expected },
    sql: 'select public.queue_advance_order($1::uuid, $2::uuid, $3::text, $4::uuid, $5::public.order_state) as r',
    params: [actor, key, h, orderId, expected],
  };
}
async function teaDone16(actor: string, visitId: string, key: string = crypto.randomUUID()): Promise<QCall> {
  const h = await queueRequestHash(teaDoneBody(visitId, key));
  return {
    fn: 'member_complete_tea', key,
    rpc: { p_actor: actor, p_request_id: key, p_request_hash: h, p_visit_id: visitId },
    sql: 'select public.member_complete_tea($1::uuid, $2::uuid, $3::text, $4::uuid) as r',
    params: [actor, key, h, visitId],
  };
}
async function cancel16(actor: string, visitId: string, refund: boolean, key: string = crypto.randomUUID()): Promise<QCall> {
  const h = await queueRequestHash(cancelBody(visitId, REASON16, refund, key));
  return {
    fn: 'queue_cancel_visit', key,
    rpc: { p_actor: actor, p_request_id: key, p_request_hash: h, p_visit_id: visitId, p_reason: REASON16, p_refund: refund },
    sql: 'select public.queue_cancel_visit($1::uuid, $2::uuid, $3::text, $4::uuid, $5::text, $6::boolean) as r',
    params: [actor, key, h, visitId, REASON16, refund],
  };
}
async function refund16(actor: string, visitId: string, key: string = crypto.randomUUID()): Promise<QCall> {
  const h = await queueRequestHash(refundBody(visitId, REASON16, key));
  return {
    fn: 'queue_refund_visit', key,
    rpc: { p_actor: actor, p_request_id: key, p_request_hash: h, p_visit_id: visitId, p_reason: REASON16 },
    sql: 'select public.queue_refund_visit($1::uuid, $2::uuid, $3::text, $4::uuid, $5::text) as r',
    params: [actor, key, h, visitId, REASON16],
  };
}
// #76: a real Promise sent once (see checkIn).
const viaRpc = (c: QCall): Promise<Rpc> => Promise.resolve(a16.rpc(c.fn, c.rpc)) as Promise<Rpc>;
// deno-lint-ignore no-explicit-any
const viaConn = (conn: Client, c: QCall): Promise<any> => rpcOn(conn, c.sql, ...c.params);
const CLOSE_STALE_SQL = 'select private.close_stale_visits() as r';
async function closeStale(conn: Client): Promise<number> {
  const [{ r }] = await q04<{ r: number }>(conn, CLOSE_STALE_SQL);
  return Number(r);
}

// --- expected bodies --------------------------------------------------------------------------------------------
type QV = { visitId: string; teaId: string; shakeId: string; tokenNo: number; userId: string; membershipId: string };
/** 11 A5: start/step bodies carry ownerId (string while preparing/ready, else null); member tea_done bodies have none
 * (owner undefined → no key). */
const advOk = (v: QV, kind: 'tea' | 'shake', state: string, noop: boolean, visitStatus: string, teaState: string, shakeState: string,
  owner?: string | null) =>
  ({ ok: true, noop, orderId: kind === 'tea' ? v.teaId : v.shakeId, kind, state, visitId: v.visitId, visitStatus, tokenNo: v.tokenNo, teaState, shakeState,
     ...(owner === undefined ? {} : { ownerId: owner }) });
const cancelOk = (v: QV, teaState: string, shakeState: string, refundEntryId: string | null) =>
  ({ ok: true, visitId: v.visitId, tokenNo: v.tokenNo, visitStatus: 'cancelled', endReason: 'staff_cancelled', teaState, shakeState, refundEntryId });
const notActive = (visitStatus: string, endReason: string) => ({ ok: false, code: 'visit_not_active', visitStatus, endReason });
const stateChanged = (v: QV, currentState: string, visitStatus = 'active') =>
  ({ ok: false, code: 'state_changed', currentState, tokenNo: v.tokenNo, visitStatus });
const CENTER_INACTIVE = { ok: false, code: 'center_inactive' };
const noErr = (rs: Rpc[], label: string) =>
  assertEquals(rs.map((r) => r.error), rs.map(() => null), `${label}: no RPC error (no 40P01, no trigger error) ${JSON.stringify(rs.map((r) => r.error))}`);

// --- data -------------------------------------------------------------------------------------------------------
type QC = { c: CheckinCenter; s1: string; s2: string; ca: string | null; visits: string[]; refunds: number };

async function setTz(centerId: string, tz: string): Promise<void> {
  const u = await a16.from('centers').update({ timezone: tz }).eq('id', centerId);
  assertEquals(u.error, null, `setup: timezone ${tz}`);
}

/** Throwaway center with the test menu and two pool staff (and a pool center admin when asked). */
async function qCenter(opts: { tz?: string; ca?: boolean } = {}): Promise<QC> {
  const c = await checkinCenter(p05);
  if (opts.tz) await setTz(c.id, opts.tz);
  const s1 = (await p05.poolMember({ role: 'staff', centerId: c.id })).id;
  const s2 = (await p05.poolMember({ role: 'staff', centerId: c.id })).id;
  const ca = opts.ca ? (await p05.poolMember({ role: 'center_admin', centerId: c.id })).id : null;
  const q: QC = { c, s1, s2, ca, visits: [], refunds: 0 };
  all16.push(q);
  return q;
}

/** Fresh pool member with a membership + own grant at q, without a visit. */
async function qMember(pa: string, q: QC, credits: number): Promise<{ userId: string; membershipId: string }> {
  const u = await p05.poolMember();
  const r = await rpc03(a16, 'admin_create_or_attach_member', pa, {
    p_center_id: q.c.id, p_phone_e164: u.phone, p_display_name: u.displayName, p_consent: true,
    p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
  });
  assertEquals([r.error, r.data?.ok], [null, true], 'setup: pool member attached');
  const ms = r.data.membershipId as string;
  const g = await grant03(a16, pa, ms, credits, `E2E-A16-${p05.runId}-${++seq16}`);
  assertEquals([g.error, g.data?.ok], [null, true], 'setup: own grant');
  await assertNoActiveVisit(a16, u.id, q.c.id); // H-2 / O-5
  return { userId: u.id, membershipId: ms };
}

/** Fresh pool member checked in at q (real member_check_in): tea queued, shake locked. */
async function qVisit(pa: string, q: QC, credits = 1): Promise<QV> {
  const m = await qMember(pa, q, credits);
  const b = okBody(await checkIn(await ciArgs(m.userId, q.c)), 'setup check-in');
  q.visits.push(b.visitId);
  return { visitId: b.visitId, teaId: b.tea.orderId, shakeId: b.shake.orderId, tokenNo: b.tokenNo, ...m };
}

const TEA_PATH = ['queued', 'preparing', 'ready', 'served', 'completed'];
/** Setup walk through the real writers (not under test): tea up to `tea`; then the shake up to `shake` (11: start, then
 * owner steps; `staff` owns what it leaves preparing/ready). */
async function walk(staff: string, v: QV, tea: string, shake?: 'queued' | 'preparing' | 'ready'): Promise<void> {
  for (let i = 0; i < TEA_PATH.indexOf(tea); i++) await rpcAdvance(a16, staff, v.teaId, TEA_PATH[i]);
  if (shake === 'preparing' || shake === 'ready') await rpcAdvance(a16, staff, v.shakeId, 'queued');
  if (shake === 'ready') await rpcAdvance(a16, staff, v.shakeId, 'preparing');
}
async function setupCancel(staff: string, v: QV): Promise<void> {
  const r = await viaRpc(await cancel16(staff, v.visitId, false));
  assertEquals([r.error, r.data?.ok], [null, true], 'setup: cancel (no refund)');
}

type Snap = { adv: number; cancelled: number; refunded: number; dayClosed: number; refunds: number; notes: number; visits: number; idem: number };
const ZERO16: Snap = { adv: 0, cancelled: 0, refunded: 0, dayClosed: 0, refunds: 0, notes: 0, visits: 0, idem: 0 };
async function snap(centerId: string, actors: string[]): Promise<Snap> {
  // deno-lint-ignore no-explicit-any
  const n = async (q: PromiseLike<{ count: number | null; error: any }>) => {
    const { count, error } = await q;
    if (error) throw new Error(`A16 count failed: ${error.message}`);
    return count ?? -1;
  };
  const audit = (action: string) =>
    n(a16.from('audit_events').select('id', { count: 'exact', head: true }).eq('center_id', centerId).eq('action', action));
  return {
    adv: await audit('order.advanced'),
    cancelled: await audit('visit.cancelled'),
    refunded: await audit('credit.refunded'),
    dayClosed: await audit('visit.day_closed'),
    refunds: await n(a16.from('credit_ledger').select('id', { count: 'exact', head: true }).eq('center_id', centerId).eq('entry_type', 'refund')),
    notes: await n(a16.from('credit_ledger_notes').select('entry_id', { count: 'exact', head: true }).eq('center_id', centerId)),
    visits: await n(a16.from('visits').select('id', { count: 'exact', head: true }).eq('center_id', centerId)),
    idem: await n(a16.from('idempotency_keys').select('key', { count: 'exact', head: true }).in('actor_id', actors)),
  };
}
async function expectDelta(before: Snap, centerId: string, actors: string[], exp: Partial<Snap>, label: string): Promise<void> {
  const after = await snap(centerId, actors);
  const d = Object.fromEntries(Object.keys(ZERO16).map((k) => [k, after[k as keyof Snap] - before[k as keyof Snap]]));
  assertEquals(d, { ...ZERO16, ...exp }, `${label}: row deltas`);
}

/** order.advanced audit rows of one order as "before>after", sorted by the state path (never a skipped edge). */
async function chain(orderId: string): Promise<string[]> {
  const r = await a16.from('audit_events').select('before, after').eq('action', 'order.advanced').eq('object_id', orderId);
  assertEquals(r.error, null);
  const order = ['locked', 'queued', 'preparing', 'ready', 'served', 'completed'];
  return (r.data as { before: { state: string }; after: { state: string } }[])
    .sort((x, y) => order.indexOf(x.before.state) - order.indexOf(y.before.state))
    .map((x) => `${x.before.state}>${x.after.state}`);
}

async function idemRow(actor: string, key: string): Promise<number> {
  return await idemRows(actor, key);
}

/** 05 reconciliation (spec NFR (1)–(4)) over the case's center: visits = exactly the accepted check-ins; per center
 * count(debit) = count(visits); one −1 debit per visit; refunds = expected and each valid (+1, cancelled visit with a
 * cancelled shake and its debit, notes row, audit row, ≤ 1 per visit); every visit's order states consistent;
 * SUM = member_roster.balance; none < 0. */
async function reconciled05(label: string, q: QC): Promise<void> {
  const r = await reconcile05(a16, [q.c.id]);
  assertEquals(r.visitIds, [...q.visits].sort(), `${label}: visits = the accepted check-ins`);
  assertEquals(r.refunds, q.refunds, `${label}: refund rows = the accepted refunds`);
  assertEquals({
    perCenterDebitMismatch: r.perCenterDebitMismatch, visitsWithoutOneDebit: r.visitsWithoutOneDebit, badRefunds: r.badRefunds,
    visitsWithTwoRefunds: r.visitsWithTwoRefunds, refundsWithoutNotes: r.refundsWithoutNotes, refundsWithoutAudit: r.refundsWithoutAudit,
    centersMoreRefundsThanCancelled: r.centersMoreRefundsThanCancelled, inconsistentVisits: r.inconsistentVisits,
    rosterMismatch: r.rosterMismatch, negative: r.negative,
  }, {
    perCenterDebitMismatch: [], visitsWithoutOneDebit: [], badRefunds: [], visitsWithTwoRefunds: [], refundsWithoutNotes: [],
    refundsWithoutAudit: [], centersMoreRefundsThanCancelled: [], inconsistentVisits: [], rosterMismatch: [], negative: [],
  }, `${label}: 05 reconciliation 0 mismatches`);
}

// --- iteration counts for the verifier ---------------------------------------------------------------------------
const runs16 = new Map<string, { sampled: number; forced: number; outcomes: Record<string, number> }>();
function it16(race: string, mode: 'sampled' | 'forced', outcome: string): void {
  const r = runs16.get(race) ?? { sampled: 0, forced: 0, outcomes: {} };
  r[mode]++;
  r.outcomes[`${mode}: ${outcome}`] = (r.outcomes[`${mode}: ${outcome}`] ?? 0) + 1;
  runs16.set(race, r);
}
/** Waiter evidence for the verifier: forced16 increments waiters16 when the pending call was seen in T1's
 * pg_blocking_pids; closeStaleNotBlocked increments skipLocked16 when close_stale_visits returned without ever
 * appearing there. report16 consumes both (cases run one at a time). */
let waiters16 = 0;
let skipLocked16 = 0;
const reset16 = () => { waiters16 = 0; skipLocked16 = 0; proofs16.length = 0; };
/** Prints and asserts the iteration counts. CI runs Deno with the junit reporter, which drops console.log, so the
 * counts are also emitted as a t.step name (job log + junit artifact). */
async function report16(
  t: Deno.TestContext, race: string,
  want: { sampled?: number; forced?: number; waiters?: number; skipLocked?: number },
): Promise<void> {
  const r = runs16.get(race) ?? { sampled: 0, forced: 0, outcomes: {} };
  const seen = { waiters: waiters16, skipLocked: skipLocked16 };
  waiters16 = 0;
  skipLocked16 = 0;
  const wantWaiters = want.waiters ?? want.forced ?? 0;
  const wantSkip = want.skipLocked ?? 0;
  const line = `A16 iterations: ${race}: sampled=${r.sampled} forced=${r.forced}; waiter seen in pg_blocking_pids before T1 commit ${seen.waiters}/${wantWaiters}` +
    (wantSkip ? `; SKIP LOCKED never in pg_blocking_pids ${seen.skipLocked}/${wantSkip}` : '') + `; outcomes=${JSON.stringify(r.outcomes)}`;
  console.log(line);
  await t.step(line, () => {});
  for (const p of proofs16.splice(0)) await t.step(`A16h waiter proof: ${p}`, () => {});
  assertEquals({ sampled: r.sampled, forced: r.forced, waiters: seen.waiters, skipLocked: seen.skipLocked },
    { sampled: want.sampled ?? 0, forced: want.forced ?? 0, waiters: wantWaiters, skipLocked: wantSkip }, `${race}: iteration counts`);
}

/** Stale visit (timezone trick, §8): check-in at Pacific/Pago_Pago, flush every other stale visit, then the center
 * moves to Pacific/Kiritimati, so the visit's service_day is before the center's current day. */
async function staleVisit(pa: string, credits: number, startTea = false): Promise<{ q: QC; v: QV }> {
  const q = await qCenter({ tz: 'Pacific/Pago_Pago' });
  const v = await qVisit(pa, q, credits);
  if (startTea) await rpcAdvance(a16, q.s1, v.teaId, 'queued'); // 11 A5: started while current (FIFO), owner s1
  const flushed = await closeStale(await poller05());
  if (flushed > 0) console.log(`A16 flush: close_stale_visits closed ${flushed} stale visit(s) of earlier cases/files before the stale setup`);
  await setTz(q.c.id, 'Pacific/Kiritimati');
  const [{ stale }] = await q04<{ stale: boolean }>(await poller05(),
    `select v.service_day < private.service_day(c.timezone, pg_catalog.now()) as stale
       from public.visits v join public.centers c on c.id = v.center_id where v.id = $1::uuid`, v.visitId);
  assertEquals(stale, true, 'setup: the visit is stale');
  return { q, v };
}

/** SKIP LOCKED proof: private.close_stale_visits() on a second session (lock_timeout 3 s) while T1 holds the
 * membership; its pid is sampled in pg_blocking_pids until it returns and T1 must never appear there. */
async function closeStaleNotBlocked(t1pid: number, label: string): Promise<number> {
  const s2 = await conn05();
  try {
    await s2.queryArray("set lock_timeout = '3s'");
    const [{ pid }] = await q04<{ pid: number }>(s2, 'select pg_backend_pid() as pid');
    const t0 = Date.now();
    let settled = false;
    let blocked = false;
    let samples = 0;
    const p = closeStale(s2).finally(() => { settled = true; });
    while (!settled) {
      const [row] = await q04<{ b: boolean }>(await poller05(), 'select $1::int = any (pg_blocking_pids($2::int)) as b', t1pid, pid);
      samples++;
      if (row?.b) blocked = true;
      await new Promise((r) => setTimeout(r, 5));
    }
    const n = await p;
    console.log(`closeStaleNotBlocked ${label}: pid ${pid} returned ${n} in ${Date.now() - t0} ms; ${samples} pg_blocking_pids samples, T1 ${t1pid} seen: ${blocked}`);
    assertEquals(blocked, false, `${label}: close_stale_visits never in a lock wait on T1 (SKIP LOCKED)`);
    skipLocked16++;
    return n;
  } finally {
    await disconnect05(s2);
  }
}

async function dayClosedSources(visitId: string): Promise<string[]> {
  const r = await a16.from('audit_events').select('after').eq('action', 'visit.day_closed').eq('object_id', visitId);
  assertEquals(r.error, null);
  return (r.data as { after: { source: string } }[]).map((x) => x.after.source);
}

// --- cases: AC-5 ------------------------------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: 'A16 AC-5 same edge, different keys (11 AC-9) — two staff send start(tea) at once → exactly one {ok, noop:false, ownerId = the winner} and one state_changed {currentState preparing}, 1 transition, 1 audit, 2 idempotency rows, one owner; forced: T1 = staff 1 start uncommitted, staff 2 blocks, commit → staff 2 state_changed; the visit is then cancelled (owner freed); reconciled (sampled 20 + forced 5)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-5 same edge';
    const q = await qCenter();
    for (let i = 0; i < L + FORCED; i++) {
      const mode = i < L ? 'sampled' : 'forced';
      const label = `${race} ${mode} iteration ${i}`;
      const v = await qVisit(pa, q);
      const before = await snap(q.c.id, [q.s1, q.s2]);
      const [c1, c2] = [await adv16(q.s1, v.teaId, 'queued'), await adv16(q.s2, v.teaId, 'queued')];
      let bodies: unknown[];
      if (mode === 'sampled') {
        const rs = await Promise.all([viaRpc(c1), viaRpc(c2)]);
        noErr(rs, label);
        bodies = rs.map((r) => r.data);
      } else {
        const { t1, r } = await forced16(label, (t) => viaConn(t, c1), c2, c2.fn);
        noErr([r], label);
        assertEquals(t1, advOk(v, 'tea', 'preparing', false, 'active', 'preparing', 'locked', q.s1), `${label}: T1 transition`);
        assertEquals(r.data, stateChanged(v, 'preparing'), `${label}: the waiter gets state_changed (owned by staff 1)`);
        bodies = [t1, r.data];
      }
      // deno-lint-ignore no-explicit-any
      const okb = bodies.filter((b: any) => b.ok === true) as any[];
      // deno-lint-ignore no-explicit-any
      const nob = bodies.filter((b: any) => b.ok !== true);
      assertEquals(okb.length, 1, `${label}: exactly one start wins (${JSON.stringify(bodies)})`);
      assert([q.s1, q.s2].includes(okb[0].ownerId), `${label}: ownerId is one of the two staff`);
      assertEquals(okb[0], advOk(v, 'tea', 'preparing', false, 'active', 'preparing', 'locked', okb[0].ownerId), `${label}: the winner`);
      assertEquals(nob, [stateChanged(v, 'preparing')], `${label}: the loser gets state_changed`);
      await expectDelta(before, q.c.id, [q.s1, q.s2], { adv: 1, idem: 2 }, label);
      assertEquals(await chain(v.teaId), ['queued>preparing'], `${label}: audit rows = transitions`);
      const own = await a16.from('orders').select('owner_id').eq('id', v.teaId).single();
      assertEquals(own.data?.owner_id, okb[0].ownerId, `${label}: one owner = the winner`);
      it16(race, mode, okb[0].ownerId === q.s1 ? 'staff 1 wrote' : 'staff 2 wrote');
      await setupCancel(q.s1, v); // frees the owner for the next iteration
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L, forced: FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-5 stale vs current expected — (i) tea served: staff A step(served) ∥ staff B start (stale) → A ok completed (shake unlocked), B state_changed {currentState served|completed} in every order, nothing written for B but its stored refusal; (ii) tea preparing (owner A): A step(preparing) ∥ B start → A ok ready; B state_changed {preparing} (B first) or {ready} (after A) — 11: B is not the owner, so never a noop; 1 transition per visit; reconciled (sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-5 stale vs current';
    const q = await qCenter();
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      // (i) strictly stale
      const v = await qVisit(pa, q);
      await walk(q.s1, v, 'served');
      let before = await snap(q.c.id, [q.s1, q.s2]);
      const [ra, rb] = await Promise.all([viaRpc(await adv16(q.s1, v.teaId, 'served')), viaRpc(await adv16(q.s2, v.teaId, 'queued'))]);
      noErr([ra, rb], `${label} (i)`);
      assertEquals(ra.data, advOk(v, 'tea', 'completed', false, 'active', 'completed', 'queued', null), `${label} (i): A ok`);
      assert([canonical(stateChanged(v, 'served')), canonical(stateChanged(v, 'completed'))].includes(canonical(rb.data)),
        `${label} (i): B state_changed (${JSON.stringify(rb.data)})`);
      await expectDelta(before, q.c.id, [q.s1, q.s2], { adv: 1, idem: 2 }, `${label} (i)`);
      assertEquals(await chain(v.teaId), ['queued>preparing', 'preparing>ready', 'ready>served', 'served>completed'], `${label} (i): never a skipped edge`);
      it16(`${race} (i) strictly stale`, 'sampled', `B state_changed ${rb.data.currentState}`);
      // (ii) the spec §3 example
      const w = await qVisit(pa, q);
      await walk(q.s1, w, 'preparing');
      before = await snap(q.c.id, [q.s1, q.s2]);
      const [rc, rd] = await Promise.all([viaRpc(await adv16(q.s1, w.teaId, 'preparing')), viaRpc(await adv16(q.s2, w.teaId, 'queued'))]);
      noErr([rc, rd], `${label} (ii)`);
      assertEquals(rc.data, advOk(w, 'tea', 'ready', false, 'active', 'ready', 'locked', q.s1), `${label} (ii): A ok`);
      assert([canonical(stateChanged(w, 'preparing')), canonical(stateChanged(w, 'ready'))].includes(canonical(rd.data)),
        `${label} (ii): B state_changed {preparing} (first) or {ready} (after A) (${JSON.stringify(rd.data)})`);
      await expectDelta(before, q.c.id, [q.s1, q.s2], { adv: 1, idem: 2 }, `${label} (ii)`);
      assertEquals(await chain(w.teaId), ['queued>preparing', 'preparing>ready'], `${label} (ii): audit rows = transitions`);
      it16(`${race} (ii) spec example`, 'sampled', `B state_changed ${rd.data.currentState}`);
      await rpcAdvance(a16, q.s1, w.teaId, 'ready'); // frees A (the owner) for the next iteration
      await reconciled05(label, q);
    }
    await report16(t, `${race} (i) strictly stale`, { sampled: L });
    await report16(t, `${race} (ii) spec example`, { sampled: L });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-5 consecutive edges, two phones of one staff member (11: a step by another person is not_owner) — tea queued; phone A start and phone B step(preparing): forced A first (T1 = A, B blocks) → both ok, 2 transitions, chain queued>preparing>ready; forced B first (T1 = B → state_changed {queued}, A blocks) → A ok, 1 transition; sampled: one of those two outcomes, never a skipped edge, audit rows = transitions; the visit is then cancelled (owner freed); reconciled (forced 5 + 5, sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-5 consecutive edges';
    const q = await qCenter();
    for (let i = 0; i < L + 2 * FORCED; i++) {
      const mode = i < L ? 'sampled' : 'forced';
      const way = i < L ? null : i < L + FORCED ? 'A first' : 'B first';
      const label = `${race} ${mode}${way ? ` (${way})` : ''} iteration ${i}`;
      const v = await qVisit(pa, q);
      const before = await snap(q.c.id, [q.s1, q.s2]);
      const [ca, cb] = [await adv16(q.s1, v.teaId, 'queued'), await adv16(q.s1, v.teaId, 'preparing')];
      // deno-lint-ignore no-explicit-any
      let a: any, b: any;
      if (way === 'A first') {
        const f = await forced16(label, (t) => viaConn(t, ca), cb, cb.fn);
        noErr([f.r], label);
        [a, b] = [f.t1, f.r.data];
      } else if (way === 'B first') {
        const f = await forced16(label, (t) => viaConn(t, cb), ca, ca.fn);
        noErr([f.r], label);
        [a, b] = [f.r.data, f.t1];
      } else {
        const rs = await Promise.all([viaRpc(ca), viaRpc(cb)]);
        noErr(rs, label);
        [a, b] = [rs[0].data, rs[1].data];
      }
      assertEquals(a, advOk(v, 'tea', 'preparing', false, 'active', 'preparing', 'locked', q.s1), `${label}: A ok`);
      if (b.ok === true) {
        assert(way !== 'B first', `${label}: B cannot succeed when it ran first`);
        assertEquals(b, advOk(v, 'tea', 'ready', false, 'active', 'ready', 'locked', q.s1), `${label}: B ok after A`);
        await expectDelta(before, q.c.id, [q.s1, q.s2], { adv: 2, idem: 2 }, label);
        assertEquals(await chain(v.teaId), ['queued>preparing', 'preparing>ready'], `${label}: 2 transitions, no skipped edge`);
        it16(race, mode, 'A then B: both ok');
      } else {
        assert(way !== 'A first', `${label}: B must succeed after A`);
        assertEquals(b, stateChanged(v, 'queued'), `${label}: B state_changed`);
        await expectDelta(before, q.c.id, [q.s1, q.s2], { adv: 1, idem: 2 }, label);
        assertEquals(await chain(v.teaId), ['queued>preparing'], `${label}: 1 transition`);
        it16(race, mode, 'B first: state_changed, A ok');
      }
      await setupCancel(q.s2, v); // frees the owner for the next iteration
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L, forced: 2 * FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-6 same key ×5 concurrent — staff sends one start(tea) 5× at once with one key + body → five identical {noop:false, ownerId} bodies, 1 transition, 1 audit, 1 idempotency row; the visit is then cancelled (owner freed); reconciled (sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-6 same key x5';
    const q = await qCenter();
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const v = await qVisit(pa, q);
      const before = await snap(q.c.id, [q.s1, q.s2]);
      const c = await adv16(q.s1, v.teaId, 'queued');
      const rs = await Promise.all(Array.from({ length: 5 }, () => viaRpc(c)));
      noErr(rs, label);
      for (const r of rs) assertEquals(r.data, advOk(v, 'tea', 'preparing', false, 'active', 'preparing', 'locked', q.s1), `${label}: identical bodies`);
      await expectDelta(before, q.c.id, [q.s1, q.s2], { adv: 1, idem: 1 }, label);
      assertEquals(await chain(v.teaId), ['queued>preparing'], `${label}: 1 transition`);
      it16(race, 'sampled', 'identical x5');
      await setupCancel(q.s2, v); // frees the owner for the next iteration
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-5 member tea_done ∥ staff served→completed — tea served; both at once → both ok with the same state, exactly one noop:false, 1 transition (1 audit, shake_unlocked true once), shake queued once with queued_at = tea completed_at; forced both ways (T1 = member / T1 = staff, the other blocks → noop:true); reconciled (sampled 20 + forced 5 + 5)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-5 tea_done vs staff';
    const q = await qCenter();
    for (let i = 0; i < L + 2 * FORCED; i++) {
      const mode = i < L ? 'sampled' : 'forced';
      const way = i < L ? null : i < L + FORCED ? 'member first' : 'staff first';
      const label = `${race} ${mode}${way ? ` (${way})` : ''} iteration ${i}`;
      const v = await qVisit(pa, q);
      await walk(q.s1, v, 'served');
      const before = await snap(q.c.id, [q.s1, v.userId]);
      const [cm, cs] = [await teaDone16(v.userId, v.visitId), await adv16(q.s1, v.teaId, 'served')];
      // deno-lint-ignore no-explicit-any
      let m: any, s: any;
      if (way === 'member first') {
        const f = await forced16(label, (t) => viaConn(t, cm), cs, 'queue_advance_order');
        noErr([f.r], label);
        [m, s] = [f.t1, f.r.data];
        assertEquals(s.noop, true, `${label}: staff waiter is the noop`);
      } else if (way === 'staff first') {
        const f = await forced16(label, (t) => viaConn(t, cs), cm, 'member_complete_tea');
        noErr([f.r], label);
        [m, s] = [f.r.data, f.t1];
        assertEquals(m.noop, true, `${label}: member waiter is the noop`);
      } else {
        const rs = await Promise.all([viaRpc(cm), viaRpc(cs)]);
        noErr(rs, label);
        [m, s] = [rs[0].data, rs[1].data];
      }
      assertEquals([m.noop, s.noop].sort(), [false, true], `${label}: exactly one write`);
      assertEquals(m, advOk(v, 'tea', 'completed', m.noop, 'active', 'completed', 'queued'), `${label}: member body (tea_done: no ownerId)`);
      assertEquals(s, advOk(v, 'tea', 'completed', s.noop, 'active', 'completed', 'queued', null), `${label}: staff body (ownerId null)`);
      await expectDelta(before, q.c.id, [q.s1, v.userId], { adv: 1, idem: 2 }, label);
      const au = await a16.from('audit_events').select('actor_id, actor_role, after').eq('action', 'order.advanced').eq('object_id', v.teaId).eq('before->>state', 'served');
      assertEquals(au.error, null);
      assertEquals(au.data!.length, 1, `${label}: 1 audit row for served>completed`);
      assertEquals([au.data![0].actor_id, au.data![0].actor_role, au.data![0].after.shake_unlocked],
        m.noop ? [q.s1, 'staff', true] : [v.userId, 'self', true], `${label}: the writer's audit row unlocks the shake`);
      const os = await a16.from('orders').select('kind, state, queued_at, completed_at').eq('visit_id', v.visitId);
      assertEquals(os.error, null);
      const by = Object.fromEntries(os.data!.map((o) => [o.kind, o]));
      assertEquals([by.tea.state, by.shake.state], ['completed', 'queued'], `${label}: shake unlocked once`);
      assertEquals(new Date(by.shake.queued_at).getTime(), new Date(by.tea.completed_at).getTime(), `${label}: one queued_at = the tea completion`);
      it16(race, mode, m.noop ? 'staff wrote' : 'member wrote');
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L, forced: 2 * FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-5 start/step ∥ cancel — forced: T1 = start(tea) → cancel blocks → cancel ok, tea preparing→cancelled (owner freed); T1 = cancel → start blocks → visit_not_active {cancelled, staff_cancelled}; sampled (tea start and shake ready→served step alternately): advance first → cancel cancels the rest (or visit_not_active {completed, served} after a served shake), cancel first → advance visit_not_active; never a cancelled visit with an open order or a completed visit with an unserved shake; reconciled (forced 5 + 5, sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-5 advance vs cancel';
    const q = await qCenter();
    for (let i = 0; i < L + 2 * FORCED; i++) {
      const mode = i < L ? 'sampled' : 'forced';
      const way = i < L ? null : i < L + FORCED ? 'advance first' : 'cancel first';
      const shakeEdge = mode === 'sampled' && i % 2 === 1;
      const label = `${race} ${mode}${way ? ` (${way})` : ''}${shakeEdge ? ' shake edge' : ''} iteration ${i}`;
      const v = await qVisit(pa, q);
      if (shakeEdge) await walk(q.s1, v, 'completed', 'ready');
      const before = await snap(q.c.id, [q.s1, q.s2]);
      const ca = shakeEdge ? await adv16(q.s1, v.shakeId, 'ready') : await adv16(q.s1, v.teaId, 'queued');
      const cc = await cancel16(q.s2, v.visitId, false);
      // deno-lint-ignore no-explicit-any
      let a: any, c: any;
      if (way === 'advance first') {
        const f = await forced16(label, (t) => viaConn(t, ca), cc, 'queue_cancel_visit');
        noErr([f.r], label);
        [a, c] = [f.t1, f.r.data];
      } else if (way === 'cancel first') {
        const f = await forced16(label, (t) => viaConn(t, cc), ca, ca.fn);
        noErr([f.r], label);
        [a, c] = [f.r.data, f.t1];
      } else {
        const rs = await Promise.all([viaRpc(ca), viaRpc(cc)]);
        noErr(rs, label);
        [a, c] = [rs[0].data, rs[1].data];
      }
      const st = await visitState(a16, v.visitId);
      if (a.ok === true) {
        assert(way !== 'cancel first', `${label}: advance cannot win after the cancel`);
        if (shakeEdge) {
          assertEquals(a, advOk(v, 'shake', 'served', false, 'completed', 'completed', 'served', null), `${label}: shake served`);
          assertEquals(c, notActive('completed', 'served'), `${label}: cancel after a completed visit`);
          assertEquals(st, { status: 'completed', endReason: 'served', tea: 'completed', shake: 'served' }, `${label}: completed visit`);
          await expectDelta(before, q.c.id, [q.s1, q.s2], { adv: 1, idem: 2 }, label);
        } else {
          assertEquals(a, advOk(v, 'tea', 'preparing', false, 'active', 'preparing', 'locked', q.s1), `${label}: start ok`);
          assertEquals(c, cancelOk(v, 'cancelled', 'cancelled', null), `${label}: cancel cancels the remaining open orders`);
          assertEquals(st, { status: 'cancelled', endReason: 'staff_cancelled', tea: 'cancelled', shake: 'cancelled' }, `${label}: cancelled visit`);
          const au = await a16.from('audit_events').select('before').eq('action', 'visit.cancelled').eq('object_id', v.visitId);
          assertEquals(au.data?.map((x) => x.before.tea_state), ['preparing'], `${label}: cancel saw the advanced tea`);
          await expectDelta(before, q.c.id, [q.s1, q.s2], { adv: 1, cancelled: 1, idem: 2 }, label);
        }
        it16(race, mode, `advance first${shakeEdge ? ' (shake)' : ''}`);
      } else {
        assert(way !== 'advance first', `${label}: advance must win when it ran first`);
        assertEquals(a, notActive('cancelled', 'staff_cancelled'), `${label}: advance after the cancel`);
        assertEquals(c, shakeEdge ? cancelOk(v, 'completed', 'cancelled', null) : cancelOk(v, 'cancelled', 'cancelled', null), `${label}: cancel ok`);
        assertEquals(st, { status: 'cancelled', endReason: 'staff_cancelled', tea: shakeEdge ? 'completed' : 'cancelled', shake: 'cancelled' }, `${label}: cancelled visit`);
        await expectDelta(before, q.c.id, [q.s1, q.s2], { cancelled: 1, idem: 2 }, label);
        it16(race, mode, `cancel first${shakeEdge ? ' (shake)' : ''}`);
      }
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L, forced: 2 * FORCED });
  }),
});

// --- cases: AC-11 refunds ---------------------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: 'A16 AC-11 refund same key ×5 — visit staff-cancelled; staff 2 sends one refund 5× at once (same key + body) → five identical {ok, entryId, visitId, tokenNo}, 1 refund +1, 1 notes row, 1 credit.refunded audit, 1 idempotency row, balance +1 exactly; reconciled (sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-11 refund same key x5';
    const q = await qCenter();
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const v = await qVisit(pa, q);
      await setupCancel(q.s1, v);
      const bal = await balanceOf(a16, v.membershipId);
      const before = await snap(q.c.id, [q.s1, q.s2]);
      const c = await refund16(q.s2, v.visitId);
      const rs = await Promise.all(Array.from({ length: 5 }, () => viaRpc(c)));
      noErr(rs, label);
      const b = rs[0].data;
      assertEquals(b, { ok: true, entryId: b.entryId, visitId: v.visitId, tokenNo: v.tokenNo }, `${label}: ok`);
      for (const r of rs) assertEquals(r.data, b, `${label}: identical bodies`);
      await expectDelta(before, q.c.id, [q.s1, q.s2], { refunded: 1, refunds: 1, notes: 1, idem: 1 }, label);
      assertEquals(await balanceOf(a16, v.membershipId), bal + 1, `${label}: balance +1 exactly`);
      q.refunds++;
      it16(race, 'sampled', 'identical x5');
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-11 refunds, different keys and actors — visit staff-cancelled; staff 1 (2 keys), staff 2 and the center admin refund at once → exactly one ok, three {already_refunded, entryId = the winner\'s}, 1 refund, 1 notes row, 1 audit, 4 idempotency rows, balance +1 exactly; reconciled (sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-11 refunds different keys and actors';
    const q = await qCenter({ ca: true });
    const actors = [q.s1, q.s2, q.ca!];
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const v = await qVisit(pa, q);
      await setupCancel(q.s1, v);
      const bal = await balanceOf(a16, v.membershipId);
      const before = await snap(q.c.id, actors);
      const calls = [await refund16(q.s1, v.visitId), await refund16(q.s1, v.visitId), await refund16(q.s2, v.visitId), await refund16(q.ca!, v.visitId)];
      const rs = await Promise.all(calls.map(viaRpc));
      noErr(rs, label);
      const wins = rs.filter((r) => r.data?.ok === true);
      assertEquals(wins.length, 1, `${label}: exactly one refund (${JSON.stringify(rs.map((r) => r.data))})`);
      const w = wins[0].data;
      assertEquals(w, { ok: true, entryId: w.entryId, visitId: v.visitId, tokenNo: v.tokenNo }, `${label}: winner`);
      for (const r of rs.filter((x) => x.data?.ok !== true)) {
        assertEquals(r.data, { ok: false, code: 'already_refunded', entryId: w.entryId }, `${label}: the others already_refunded`);
      }
      await expectDelta(before, q.c.id, actors, { refunded: 1, refunds: 1, notes: 1, idem: 4 }, label);
      assertEquals(await balanceOf(a16, v.membershipId), bal + 1, `${label}: balance +1 exactly`);
      q.refunds++;
      it16(race, 'sampled', `winner call ${rs.findIndex((r) => r.data?.ok === true)}`);
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-11 cancel(refund:true) ∥ refund — forced: T1 = cancel+refund → refund blocks → {already_refunded, entryId = the cancel\'s refundEntryId}; T1 = refund (visit active → stored not_refundable {active}) → cancel+refund blocks → ok with a refund; sampled: one of those; always exactly 1 refund, 1 visit.cancelled audit (with refund_entry_id), 0 credit.refunded; reconciled (forced 5 + 5, sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'AC-11 cancel+refund vs refund';
    const q = await qCenter();
    for (let i = 0; i < L + 2 * FORCED; i++) {
      const mode = i < L ? 'sampled' : 'forced';
      const way = i < L ? null : i < L + FORCED ? 'cancel first' : 'refund first';
      const label = `${race} ${mode}${way ? ` (${way})` : ''} iteration ${i}`;
      const v = await qVisit(pa, q);
      const bal = await balanceOf(a16, v.membershipId);
      const before = await snap(q.c.id, [q.s1, q.s2]);
      const [cc, cr] = [await cancel16(q.s1, v.visitId, true), await refund16(q.s2, v.visitId)];
      // deno-lint-ignore no-explicit-any
      let c: any, r: any;
      if (way === 'cancel first') {
        const f = await forced16(label, (t) => viaConn(t, cc), cr, 'queue_refund_visit');
        noErr([f.r], label);
        [c, r] = [f.t1, f.r.data];
      } else if (way === 'refund first') {
        const f = await forced16(label, (t) => viaConn(t, cr), cc, 'queue_cancel_visit');
        noErr([f.r], label);
        [c, r] = [f.r.data, f.t1];
      } else {
        const rs = await Promise.all([viaRpc(cc), viaRpc(cr)]);
        noErr(rs, label);
        [c, r] = [rs[0].data, rs[1].data];
      }
      assertEquals(c, cancelOk(v, 'cancelled', 'cancelled', c.refundEntryId), `${label}: cancel ok`);
      assert(typeof c.refundEntryId === 'string', `${label}: the cancel refunded`);
      if (r.code === 'already_refunded') {
        assert(way !== 'refund first', `${label}: refund ran first`);
        assertEquals(r, { ok: false, code: 'already_refunded', entryId: c.refundEntryId }, `${label}: refund after the cancel`);
        it16(race, mode, 'cancel first: already_refunded');
      } else {
        assert(way !== 'cancel first', `${label}: cancel ran first`);
        assertEquals(r, { ok: false, code: 'not_refundable', visitStatus: 'active' }, `${label}: refund before the cancel`);
        it16(race, mode, 'refund first: not_refundable');
      }
      await expectDelta(before, q.c.id, [q.s1, q.s2], { cancelled: 1, refunds: 1, notes: 1, idem: 2 }, label);
      assertEquals(await balanceOf(a16, v.membershipId), bal + 1, `${label}: balance +1 exactly`);
      q.refunds++;
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L, forced: 2 * FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 two staff cancel one visit — both at once (refund:false) → exactly one ok, one stored {visit_not_active, cancelled, staff_cancelled}; 1 visit.cancelled audit, 2 idempotency rows, 0 refunds; reconciled (sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'two staff cancel';
    const q = await qCenter();
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const v = await qVisit(pa, q);
      const before = await snap(q.c.id, [q.s1, q.s2]);
      const rs = await Promise.all([viaRpc(await cancel16(q.s1, v.visitId, false)), viaRpc(await cancel16(q.s2, v.visitId, false))]);
      noErr(rs, label);
      const win = rs.findIndex((r) => r.data?.ok === true);
      assert(win >= 0 && rs[1 - win].data?.ok === false, `${label}: exactly one cancel (${JSON.stringify(rs.map((r) => r.data))})`);
      assertEquals(rs[win].data, cancelOk(v, 'cancelled', 'cancelled', null), `${label}: winner`);
      assertEquals(rs[1 - win].data, notActive('cancelled', 'staff_cancelled'), `${label}: loser`);
      await expectDelta(before, q.c.id, [q.s1, q.s2], { cancelled: 1, idem: 2 }, label);
      it16(race, 'sampled', `staff ${win + 1} won`);
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L });
  }),
});

// --- cases: center deactivation (claim-to-lock center_inactive; tester A-8, A8 verifier) -------------------------

async function deactivateRace(pa: string, kind: 'advance' | 'cancel' | 'refund', way: 'a' | 'b', i: number): Promise<void> {
  const label = `${kind} ∥ center deactivate forced (${way === 'a' ? 'T1 = uncommitted deactivation' : 'T1 holds the membership, deactivates after the claim'}) iteration ${i}`;
  const q = await qCenter();
  const v = await qVisit(pa, q);
  if (kind === 'refund') await setupCancel(q.s1, v);
  const call = kind === 'advance' ? await adv16(q.s1, v.teaId, 'queued') : kind === 'cancel' ? await cancel16(q.s2, v.visitId, true) : await refund16(q.s2, v.visitId);
  const actor = kind === 'advance' ? q.s1 : q.s2;
  const stBefore = await visitState(a16, v.visitId);
  const bal = await balanceOf(a16, v.membershipId);
  const before = await snap(q.c.id, [q.s1, q.s2]);
  const [k, h] = await keyHash('deactivate');
  const deactivate = async (t: Client) =>
    assertEquals(await rpcOn(t, SET_ACTIVE_SQL, pa, k, h, q.c.id), { ok: true, centerId: q.c.id, isActive: false }, `${label}: T1 deactivates`);
  const f = way === 'a'
    ? await forced16(label, deactivate, call, call.fn)
    : await forced16(label, (t) => q04(t, 'select 1 from public.center_memberships where id = $1::uuid for update', v.membershipId), call, call.fn, deactivate);
  assertEquals([f.r.error, f.r.data], [null, CENTER_INACTIVE], `${label}: stored center_inactive [${f.ev}]`);
  assertEquals(await idemRow(actor, call.key), 1, `${label}: the refusal is stored [${f.ev}]`);
  await expectDelta(before, q.c.id, [q.s1, q.s2], { idem: 1 }, `${label}: 0 writes`);
  const replay = await viaRpc(call);
  assertEquals([replay.error, replay.data], [null, CENTER_INACTIVE], `${label}: same key replays`);
  await expectDelta(before, q.c.id, [q.s1, q.s2], { idem: 1 }, `${label}: replay wrote nothing`);
  assertEquals(await visitState(a16, v.visitId), stBefore, `${label}: visit and orders untouched`);
  assertEquals(await balanceOf(a16, v.membershipId), bal, `${label}: balance unchanged (0 refund rows)`);
  assertEquals(await isActive(a16, q.c.id), false, `${label}: center inactive`);
  it16(`${kind} vs center deactivate`, 'forced', `(${way}) center_inactive stored`);
  await reconciled05(label, q);
}

Deno.test({
  ...T04,
  name: 'A16 advance ∥ center deactivate (forced, 5 + 5) — (a) T1 = admin_set_center_active(false) uncommitted, advance passes authZ, claims and blocks at the center FOR SHARE; (b) A8 verifier: T1 holds the membership, advance claims and blocks, T1 deactivates and commits → stored {center_inactive}, replays, 0 transitions/audit, order untouched; reconciled',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    for (let i = 0; i < FORCED; i++) await deactivateRace(pa, 'advance', 'a', i);
    for (let i = 0; i < FORCED; i++) await deactivateRace(pa, 'advance', 'b', i);
    await report16(t, 'advance vs center deactivate', { forced: 2 * FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 cancel ∥ center deactivate (forced, 5 + 5; 04 D5 analogue) — cancel with refund:true; (a) T1 = uncommitted deactivation; (b) T1 holds the membership, deactivates after the claim → stored {center_inactive}, replays, 0 writes (visit still active, no refund, no audit); reconciled',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    for (let i = 0; i < FORCED; i++) await deactivateRace(pa, 'cancel', 'a', i);
    for (let i = 0; i < FORCED; i++) await deactivateRace(pa, 'cancel', 'b', i);
    await report16(t, 'cancel vs center deactivate', { forced: 2 * FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-11 refund ∥ center deactivate — forced (5 + 5): (a) T1 = uncommitted deactivation; (b) T1 holds the membership, deactivates after the claim → stored {center_inactive}, 0 refund rows; sampled (20): refund ∥ admin_set_center_active(false) → deactivation always ok; refund ok (1 refund) or forbidden before the claim (not stored) or stored center_inactive (0 refund rows); reconciled',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    for (let i = 0; i < FORCED; i++) await deactivateRace(pa, 'refund', 'a', i);
    for (let i = 0; i < FORCED; i++) await deactivateRace(pa, 'refund', 'b', i);
    const race = 'refund vs center deactivate';
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const q = await qCenter();
      const v = await qVisit(pa, q);
      await setupCancel(q.s1, v);
      const bal = await balanceOf(a16, v.membershipId);
      const before = await snap(q.c.id, [q.s1, q.s2]);
      const call = await refund16(q.s2, v.visitId);
      const [r, d] = await Promise.all([viaRpc(call), deactivate03(pa, q.c.id)]);
      noErr([r, d], label);
      assertEquals(d.data, { ok: true, centerId: q.c.id, isActive: false }, `${label}: deactivated`);
      if (r.data?.ok === true) {
        assertEquals(r.data, { ok: true, entryId: r.data.entryId, visitId: v.visitId, tokenNo: v.tokenNo }, `${label}: refund ok`);
        await expectDelta(before, q.c.id, [q.s1, q.s2], { refunded: 1, refunds: 1, notes: 1, idem: 1 }, label);
        assertEquals(await balanceOf(a16, v.membershipId), bal + 1, `${label}: +1`);
        q.refunds++;
        it16(race, 'sampled', 'refund first: ok');
      } else if (r.data?.code === 'forbidden') {
        assertEquals(r.data, { ok: false, code: 'forbidden' }, `${label}: forbidden before the claim`);
        await expectDelta(before, q.c.id, [q.s1, q.s2], {}, `${label}: not stored, 0 writes`);
        assertEquals(await balanceOf(a16, v.membershipId), bal, `${label}: unchanged`);
        it16(race, 'sampled', 'deactivate first: forbidden (step 3)');
      } else {
        assertEquals(r.data, CENTER_INACTIVE, `${label}: center_inactive after the claim`);
        await expectDelta(before, q.c.id, [q.s1, q.s2], { idem: 1 }, `${label}: stored, 0 refund rows`);
        assertEquals(await balanceOf(a16, v.membershipId), bal, `${label}: unchanged`);
        it16(race, 'sampled', 'deactivate between claim and lock: center_inactive (step 5)');
      }
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L, forced: 2 * FORCED });
  }),
});

// --- cases: visit end (AC-14 lazy close, AC-15 close_stale_visits incl. SKIP LOCKED) -----------------------------

Deno.test({
  ...T04,
  name: 'A16 AC-14 lazy close (check-in) ∥ staff cancel of the stale visit, forced both ways (5 + 5) — check-in first (T1 = check-in that closed V1, cancel blocks) → cancel stored {visit_not_active, cancelled, day_closed}, 1 day_closed row (source check_in), 0 visit.cancelled, V2 accepted; cancel first (T1 = cancel, check-in blocks) → check-in accepts, 0 day_closed rows, 1 visit.cancelled; reconciled',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'lazy close vs staff cancel';
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'check-in first' : 'cancel first';
      const label = `${race} forced (${way}) iteration ${i}`;
      const { q, v } = await staleVisit(pa, 2);
      const before = await snap(q.c.id, [q.s1, v.userId]);
      const ci = await ciArgs(v.userId, q.c);
      const cc = await cancel16(q.s1, v.visitId, false);
      // deno-lint-ignore no-explicit-any
      let checkin: any, cancel: any;
      if (way === 'check-in first') {
        const f = await forced16(label, (t) => checkInOn(t, ci), cc, 'queue_cancel_visit');
        noErr([f.r], label);
        [checkin, cancel] = [f.t1, f.r.data];
        assertEquals(cancel, notActive('cancelled', 'day_closed'), `${label}: cancel after the lazy close`);
        assertEquals(await dayClosedSources(v.visitId), ['check_in'], `${label}: 1 day_closed row`);
        await expectDelta(before, q.c.id, [q.s1, v.userId], { dayClosed: 1, visits: 1, idem: 2 }, label);
      } else {
        const f = await forced16(label, (t) => viaConn(t, cc), ci, 'member_check_in');
        noErr([f.r], label);
        [checkin, cancel] = [f.r.data, f.t1];
        assertEquals(cancel, cancelOk(v, 'cancelled', 'cancelled', null), `${label}: cancel ok`);
        assertEquals(await dayClosedSources(v.visitId), [], `${label}: 0 day_closed rows`);
        await expectDelta(before, q.c.id, [q.s1, v.userId], { cancelled: 1, visits: 1, idem: 2 }, label);
      }
      assertEquals([checkin.ok, checkin.balance], [true, 0], `${label}: V2 accepted (2 credits − 2 debits)`);
      assert(checkin.visitId !== v.visitId, `${label}: a new visit`);
      q.visits.push(checkin.visitId);
      assertEquals(await visitState(a16, v.visitId), {
        status: 'cancelled', endReason: way === 'check-in first' ? 'day_closed' : 'staff_cancelled', tea: 'cancelled', shake: 'cancelled',
      }, `${label}: V1 ended once`);
      it16(race, 'forced', way);
      await reconciled05(label, q);
    }
    await report16(t, race, { forced: 2 * FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-15 close_stale_visits ∥ staff action, SKIP LOCKED with two sessions (forced 5 + 5) — (11: the tea is started while current) T1 = the owner\'s step (preparing → ready) of the stale visit uncommitted: close_stale_visits() on a second session returns 0 and is never in T1\'s pg_blocking_pids (lock_timeout 3 s), visit untouched; after commit the next call returns 1 (day_closed, source schedule). Reverse: T1 = close_stale_visits() uncommitted (returns 1), advance blocks → stored {visit_not_active, cancelled, day_closed}; reconciled',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'close_stale_visits vs staff action';
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'advance holds the membership' : 'close_stale_visits holds it';
      const label = `${race} forced (${way}) iteration ${i}`;
      const { q, v } = await staleVisit(pa, 1, true);
      const before = await snap(q.c.id, [q.s1]);
      const ca = await adv16(q.s1, v.teaId, 'preparing');
      if (i < FORCED) {
        const t1 = await openT1();
        try {
          assertEquals(await viaConn(t1.conn, ca), advOk(v, 'tea', 'ready', false, 'active', 'ready', 'locked', q.s1), `${label}: T1 step (uncommitted)`);
          assertEquals(await closeStaleNotBlocked(t1.pid, label), 0, `${label}: SKIP LOCKED → 0`);
          assertEquals(await visitState(a16, v.visitId), { status: 'active', endReason: null, tea: 'preparing', shake: 'locked' }, `${label}: visit untouched`);
          await t1.commit();
        } finally {
          await t1.close();
        }
        assertEquals(await closeStale(await poller05()), 1, `${label}: after commit the next call closes it`);
        assertEquals(await visitState(a16, v.visitId), { status: 'cancelled', endReason: 'day_closed', tea: 'cancelled', shake: 'cancelled' }, `${label}: day_closed`);
        await expectDelta(before, q.c.id, [q.s1], { adv: 1, dayClosed: 1, idem: 1 }, label);
      } else {
        const f = await forced16(label, async (t) => assertEquals(await closeStale(t), 1, `${label}: T1 closes the stale visit`), ca, 'queue_advance_order');
        assertEquals([f.r.error, f.r.data], [null, notActive('cancelled', 'day_closed')], `${label}: advance after the close`);
        assertEquals(await idemRow(q.s1, ca.key), 1, `${label}: stored`);
        assertEquals((await viaRpc(ca)).data, notActive('cancelled', 'day_closed'), `${label}: replays`);
        assertEquals(await visitState(a16, v.visitId), { status: 'cancelled', endReason: 'day_closed', tea: 'cancelled', shake: 'cancelled' }, `${label}: day_closed`);
        await expectDelta(before, q.c.id, [q.s1], { dayClosed: 1, idem: 1 }, label);
      }
      assertEquals(await dayClosedSources(v.visitId), ['schedule'], `${label}: exactly 1 day_closed row (schedule)`);
      it16(race, 'forced', way);
      await reconciled05(label, q);
    }
    await report16(t, race, { forced: 2 * FORCED, waiters: FORCED, skipLocked: FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 AC-15 close_stale_visits ∥ lazy close (forced 5 + 5) — T1 = close_stale_visits() (returns 1), check-in blocks → check-in accepts, 1 day_closed row (schedule); T1 = check-in (lazy close), close_stale_visits() on a second session returns 0 without waiting (SKIP LOCKED), after commit again 0 → 1 day_closed row (check_in); exactly one visit.day_closed row either way; reconciled',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'close_stale_visits vs lazy close';
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'job first' : 'check-in first';
      const label = `${race} forced (${way}) iteration ${i}`;
      const { q, v } = await staleVisit(pa, 2);
      const before = await snap(q.c.id, [v.userId]);
      const ci = await ciArgs(v.userId, q.c);
      // deno-lint-ignore no-explicit-any
      let checkin: any;
      if (i < FORCED) {
        const f = await forced16(label, async (t) => assertEquals(await closeStale(t), 1, `${label}: T1 job closes it`), ci, 'member_check_in');
        noErr([f.r], label);
        checkin = f.r.data;
        assertEquals(await dayClosedSources(v.visitId), ['schedule'], `${label}: exactly 1 day_closed row`);
      } else {
        const t1 = await openT1();
        try {
          checkin = await checkInOn(t1.conn, ci);
          assertEquals(checkin.ok, true, `${label}: T1 check-in (lazy close)`);
          assertEquals(await closeStaleNotBlocked(t1.pid, label), 0, `${label}: SKIP LOCKED → 0`);
          await t1.commit();
        } finally {
          await t1.close();
        }
        assertEquals(await closeStale(await poller05()), 0, `${label}: after commit nothing left`);
        assertEquals(await dayClosedSources(v.visitId), ['check_in'], `${label}: exactly 1 day_closed row`);
      }
      assertEquals([checkin.ok, checkin.balance], [true, 0], `${label}: V2 accepted`);
      q.visits.push(checkin.visitId);
      await expectDelta(before, q.c.id, [v.userId], { dayClosed: 1, visits: 1, idem: 1 }, label);
      assertEquals(await visitState(a16, v.visitId), { status: 'cancelled', endReason: 'day_closed', tea: 'cancelled', shake: 'cancelled' }, `${label}: V1 day_closed once`);
      it16(race, 'forced', way);
      await reconciled05(label, q);
    }
    await report16(t, race, { forced: 2 * FORCED, waiters: FORCED, skipLocked: FORCED });
  }),
});

// --- cases: platform settings, lock order ----------------------------------------------------------------------

Deno.test({
  ...T04,
  name: 'A16 AC-19b two platform admins platform.settings at once — even iterations different values: both {ok, noop:false}, 2 platform.settings_changed rows, the first before = the row before the race, the second before = the first after, final row = the second after; odd iterations identical values: one noop:false + one noop:true, 1 audit row (before = the row before); audit rows = non-noop calls; defaults (2000, 2000, 60) restored in finally (sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'platform.settings two PAs';
    const ids: string[] = [];
    const assignments: string[] = [];
    const read = async () => {
      const r = await a16.from('platform_settings').select('staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s').single();
      assertEquals(r.error, null);
      return r.data as { staff_poll_interval_ms: number; tv_poll_interval_ms: number; tv_served_linger_s: number };
    };
    const set = async (actor: string, v: [number, number, number], k = crypto.randomUUID()) =>
      await a16.rpc('admin_set_platform_settings', {
        p_actor: actor, p_request_id: k, p_request_hash: await sha256Hex(`${k}-settings-${v.join('-')}`),
        p_staff_poll_interval_ms: v[0], p_tv_poll_interval_ms: v[1], p_tv_served_linger_s: v[2],
      }) as unknown as Rpc;
    const row = (v: [number, number, number]) => ({ staff_poll_interval_ms: v[0], tv_poll_interval_ms: v[1], tv_served_linger_s: v[2] });
    try {
      for (let n = 0; n < 2; n++) {
        const u = await p05.poolMember();
        const ra = await a16.from('role_assignments').insert({ user_id: u.id, role: 'platform_admin', center_id: null }).select('id').single();
        assertEquals(ra.error, null, 'setup: extra platform admin');
        ids.push(u.id);
        assignments.push(ra.data!.id as string);
      }
      for (let i = 0; i < L; i++) {
        const label = `${race} sampled iteration ${i}`;
        const prev = await read();
        const x: [number, number, number] = [3000 + i * 10, 4000 + i * 10, 100 + i];
        const same = i % 2 === 1;
        const y: [number, number, number] = same ? x : [5000 + i * 10, 6000 + i * 10, 300 + i];
        const [k1, k2] = [crypto.randomUUID(), crypto.randomUUID()];
        const rs = await Promise.all([set(ids[0], x, k1), set(ids[1], y, k2)]);
        noErr(rs, label);
        const body = (v: [number, number, number], noop: boolean) => ({ ok: true, noop, staffPollIntervalMs: v[0], tvPollIntervalMs: v[1], tvServedLingerS: v[2] });
        const au = await a16.from('audit_events').select('actor_id, request_id, before, after')
          .eq('action', 'platform.settings_changed').in('request_id', [k1, k2]);
        assertEquals(au.error, null);
        const rows = au.data as { actor_id: string; request_id: string; before: unknown; after: unknown }[];
        const nonNoop = rs.filter((r) => r.data?.noop === false).length;
        assertEquals(rows.length, nonNoop, `${label}: audit rows = non-noop calls`);
        for (const a of rows) assertEquals(a.actor_id, a.request_id === k1 ? ids[0] : ids[1], `${label}: audit actor`);
        if (!same) {
          assertEquals([rs[0].data, rs[1].data], [body(x, false), body(y, false)], `${label}: both write`);
          // jsonb orders keys differently from the select list: compare the three values, not JSON text
          // deno-lint-ignore no-explicit-any
          const key3 = (o: any) => `${o?.staff_poll_interval_ms}/${o?.tv_poll_interval_ms}/${o?.tv_served_linger_s}`;
          const first = rows.find((a) => key3(a.before) === key3(prev));
          assert(first, `${label}: one audit before = the row before the race (${JSON.stringify(rows)})`);
          const second = rows.find((a) => a !== first)!;
          assertEquals(second.before, first.after, `${label}: the later call's before = the row it locked (no lost before)`);
          assertEquals(first.after, row(first.request_id === k1 ? x : y), `${label}: first after`);
          assertEquals(second.after, row(second.request_id === k1 ? x : y), `${label}: second after`);
          assertEquals(await read(), second.after, `${label}: final row = the later commit`);
          it16(race, 'sampled', `different values: ${first.request_id === k1 ? 'PA1' : 'PA2'} first`);
        } else {
          const noops = rs.map((r) => r.data?.noop);
          assertEquals([...noops].sort(), [false, true], `${label}: one write, one noop`);
          for (const r of rs) assertEquals(r.data, body(x, r.data.noop), `${label}: body`);
          assertEquals(rows.length, 1, `${label}: 1 audit row`);
          assertEquals([rows[0].before, rows[0].after], [prev, row(x)], `${label}: before = the row before, after = the values`);
          assertEquals(rows[0].request_id, noops[0] === false ? k1 : k2, `${label}: the audit row is the writer's`);
          assertEquals(await read(), row(x), `${label}: final row`);
          it16(race, 'sampled', `identical values: ${noops[0] === false ? 'PA1' : 'PA2'} wrote`);
        }
      }
    } finally {
      const cur = await read();
      if (cur.staff_poll_interval_ms !== 2000 || cur.tv_poll_interval_ms !== 2000 || cur.tv_served_linger_s !== 60) {
        const r = await set(ids[0] ?? pa, [2000, 2000, 60]);
        assertEquals([r.error, r.data?.ok], [null, true], 'restore defaults');
      }
      assertEquals(await read(), row([2000, 2000, 60]), 'defaults restored');
      for (const id of assignments) {
        const r = await a16.from('role_assignments').update({ revoked_at: new Date().toISOString() }).eq('id', id);
        assertEquals(r.error, null, 'cleanup: revoke the extra platform admin');
      }
    }
    await report16(t, race, { sampled: L });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 lock order — advance, tea_done, cancel, refund, a check-in and admin_set_center_active(false) at one center at once → no RPC error in any iteration (no 40P01); deactivation ok; each writer ok, forbidden (before the claim, not stored) or stored center_inactive (tea_done ok|center_inactive; check-in ok|center_inactive); row deltas = the accepted calls; reconciled (sampled 20)',
  fn: (t) => withPlatformAdmin(a16, async (pa) => {
    reset16();
    const race = 'lock order (any 05 writer vs deactivate and check-in)';
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const q = await qCenter();
      // 11 A5 fix (strict FIFO, AC-7): v3 is checked in and walked first, so its start is FIFO-first; v1's tea is then
      // the FIFO-first queued tea when the race starts it (order swap only; same visits, same race)
      const v3 = await qVisit(pa, q); // tea_done (tea served)
      await walk(q.s1, v3, 'served');
      const v1 = await qVisit(pa, q); // advance tea queued
      const v2 = await qVisit(pa, q); // refund (staff-cancelled)
      await setupCancel(q.s1, v2);
      const v5 = await qVisit(pa, q); // cancel
      const m4 = await qMember(pa, q, 1); // check-in
      const actors = [q.s1, q.s2, v3.userId];
      const before = await snap(q.c.id, actors);
      const [ca, ct, cc, cr] = [await adv16(q.s1, v1.teaId, 'queued'), await teaDone16(v3.userId, v3.visitId), await cancel16(q.s2, v5.visitId, false), await refund16(q.s1, v2.visitId)];
      const rs = await Promise.all([viaRpc(ca), viaRpc(ct), viaRpc(cc), viaRpc(cr), checkIn(await ciArgs(m4.userId, q.c)), deactivate03(pa, q.c.id)]);
      noErr(rs, label);
      const [a, td, c, r, ci, d] = rs.map((x) => x.data);
      assertEquals(d, { ok: true, centerId: q.c.id, isActive: false }, `${label}: deactivated`);
      const outcome = (x: { ok: boolean; code?: string }) => (x.ok ? 'ok' : x.code!);
      assert(['ok', 'forbidden', 'center_inactive'].includes(outcome(a)), `${label}: advance ${JSON.stringify(a)}`);
      assert(['ok', 'center_inactive'].includes(outcome(td)), `${label}: tea_done ${JSON.stringify(td)}`);
      assert(['ok', 'forbidden', 'center_inactive'].includes(outcome(c)), `${label}: cancel ${JSON.stringify(c)}`);
      assert(['ok', 'forbidden', 'center_inactive'].includes(outcome(r)), `${label}: refund ${JSON.stringify(r)}`);
      assert(['ok', 'center_inactive'].includes(outcome(ci)), `${label}: check-in ${JSON.stringify(ci)}`);
      if (a.ok) assertEquals(a, advOk(v1, 'tea', 'preparing', false, 'active', 'preparing', 'locked', q.s1), `${label}: start body`);
      else assertEquals(a, { ok: false, code: a.code }, `${label}: advance refusal`);
      if (td.ok) assertEquals(td, advOk(v3, 'tea', 'completed', false, 'active', 'completed', 'queued'), `${label}: tea_done body`);
      else assertEquals(td, CENTER_INACTIVE, `${label}: tea_done refusal`);
      if (c.ok) assertEquals(c, cancelOk(v5, 'cancelled', 'cancelled', null), `${label}: cancel body`);
      else assertEquals(c, { ok: false, code: c.code }, `${label}: cancel refusal`);
      if (r.ok) assertEquals(r, { ok: true, entryId: r.entryId, visitId: v2.visitId, tokenNo: v2.tokenNo }, `${label}: refund body`);
      else assertEquals(r, { ok: false, code: r.code }, `${label}: refund refusal`);
      if (ci.ok) q.visits.push(ci.visitId);
      else assertEquals(ci, CENTER_INACTIVE, `${label}: check-in refusal`);
      if (r.ok) q.refunds++;
      const stored = [a, td, c, r].filter((x) => x.ok || x.code === 'center_inactive').length;
      await expectDelta(before, q.c.id, actors, {
        adv: Number(a.ok) + Number(td.ok), cancelled: Number(c.ok), refunded: Number(r.ok), refunds: Number(r.ok), notes: Number(r.ok),
        visits: Number(ci.ok), idem: stored,
      }, label);
      it16(race, 'sampled', `advance ${outcome(a)} / tea_done ${outcome(td)} / cancel ${outcome(c)} / refund ${outcome(r)} / check-in ${outcome(ci)}`);
      await reconciled05(label, q);
    }
    await report16(t, race, { sampled: L });
  }),
});

Deno.test({
  ...T04,
  name: 'A16 end: fixture wallets unchanged since the A10 start; every A16 center reconciled (05 parts); this run\'s A16 centers deactivated; iteration counts printed (pool members never deleted, D-38)',
  fn: async (t) => {
    try {
      assert(fixtureAtStart04, 'start snapshot missing');
      assertEquals(await fixtureWallets(a16), fixtureAtStart04, 'fixture wallets unchanged');
      assert(all16.length > 0, 'A16 created centers');
      for (let k = 0; k < all16.length; k += 5) {
        const chunk = all16.slice(k, k + 5);
        const r = await reconcile05(a16, chunk.map((q) => q.c.id));
        assertEquals(r.visitIds, chunk.flatMap((q) => q.visits).sort(), `A16 centers ${k}..${k + 4}: visits`);
        assertEquals(r.refunds, chunk.reduce((s, q) => s + q.refunds, 0), `A16 centers ${k}..${k + 4}: refunds`);
        assertEquals([r.perCenterDebitMismatch, r.visitsWithoutOneDebit, r.badRefunds, r.visitsWithTwoRefunds, r.refundsWithoutNotes,
          r.refundsWithoutAudit, r.centersMoreRefundsThanCancelled, r.inconsistentVisits, r.rosterMismatch, r.negative],
          [[], [], [], [], [], [], [], [], [], []], `A16 centers ${k}..${k + 4}: 05 reconciliation`);
      }
      for (const [race, r] of runs16) {
        const line = `A16 iterations (summary): ${race}: sampled=${r.sampled} forced=${r.forced}`;
        console.log(line);
        await t.step(line, () => {});
      }
    } finally {
      for (const c of [...opened05]) await disconnect05(c);
      const live = await a16.from('centers').select('id').like('slug', `e2e-tmp-${p05.runId}-%`).eq('is_active', true);
      assertEquals(live.error, null);
      for (const c of live.data ?? []) await deactivateCenter(a16, c.id as string);
      assertEquals(await p05.cleanup(), []);
    }
  },
});

// ===============================================================================================================
// 07 step A7 (appended): races on admin_adjust_credits (AC-6; spec Test strategy §4 (a)–(g); L only). Written after
// the A3/A4 code: GREEN ON ARRIVAL under owner ruling R-2 (plan gate 12 Dec 11:49) = the 05 owner decision 4
// conditions, plus the tester's own condition:
//   - every forced case asserts the waiter is in T1's pg_blocking_pids, past its idempotency claim (05 A16h
//     WAITER_SQL), before T1 is released, and afterwards that the stored idempotency row's xmin is the waiter's xid
//     (waiterProof);
//   - every forced case also asserts WHICH row the blocked call waits on (pg_locks, waitedOn07): exactly one ungranted
//     lock (the transactionid of T1's xid, or the tuple lock), exactly one tuple lock, whose relation and ctid resolve
//     to the expected row (the membership for every lock-order case; the center row when T1 is an uncommitted
//     deactivation);
//   - exact outcome sets and row deltas (never "no error"); forced cases 5 iterations per order, sampled 20;
//   - after every iteration the reconciliation of parts 1–6 over the case's center returns 0 mismatches (parts 1–4 =
//     reconcile05; part 5 = no stale active visit; part 6 = PART6_SQL, spec NFR 6a–6d) and no RPC error (no 40P01);
//   - each case prints "A7 iterations: <case>: sampled=<n> forced=<n>; waiter … ; outcomes=…" as a t.step name.
// Harness: as A16 (each RPC on its own PostgREST connection; T1 = a transaction held open on a direct local Postgres
// connection). The A16 end case has closed A16's connections and deactivated its centers, so A7 has its own Personas
// run, poller and connection set, and its own end case. Data (spec Test strategy §10, D-38): throwaway centers
// e2e-tmp-<runId>-<n> with the test menu; every member, staff and center admin is a member-pool user (+91 90000
// 6xxxx–9xxxx, never deleted); adjustments only on pool members at these throwaway centers; reasons carry the run
// marker "E2E adjust <runId>"; fixture wallets never touched (checked unchanged at the end).

const p07 = new Personas(countingClient());
const a07 = p07.admin;
const REASON07 = `E2E adjust ${p07.runId}`;
let seq07 = 0;
const all07: Q7[] = [];

// --- direct Postgres (own set; local only) ----------------------------------------------------------------------
const opened07 = new Set<Client>();
async function conn07(): Promise<Client> {
  const c = await connect04();
  opened04.delete(c); // owned by A7
  opened07.add(c);
  return c;
}
async function disconnect07(c: Client): Promise<void> {
  opened07.delete(c);
  await c.end().catch(() => {});
}
let poll07: Promise<Client> | null = null;
const poller07 = () => (poll07 ??= conn07());

/** As waitBlocked05, on the A7 poller (WAITER_SQL: in T1's pg_blocking_pids, row-lock wait, past its claim). */
async function waitBlocked07(pid: number, pending: Promise<unknown>, label: string, fn: string): Promise<Waiter> {
  if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error(`harness: bad function name for waitBlocked07 (${label})`);
  const settled: { done: boolean; v?: unknown } = { done: false };
  pending.then((v) => { settled.done = true; settled.v = v; }, (e) => { settled.done = true; settled.v = e; });
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (settled.done) throw new Error(`harness: call never blocked on T1 (${label} finished first: ${JSON.stringify(settled.v)?.slice(0, 200)})`);
    const w = await matchWaiter(await poller07(), pid, fn);
    if (w) {
      console.log(`waitBlocked07 ${label} (${fn}): pid ${w.pid} xid ${w.xid} in pg_blocking_pids of T1 ${pid}, wait_event ${w.waitEvent}${w.more > 0 ? ` (+${w.more} more)` : ''}`);
      return w;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`harness: call never blocked on T1 (${label}: no ${fn} session past its claim in a row-lock wait on T1 within 5 s)`);
}

/** Relations a forced waiter may be found waiting on; the name is interpolated only from this allow-list. */
const REL07: Record<string, string> = {
  'public.center_memberships': 'public.center_memberships',
  'public.centers': 'public.centers',
  'public.visits': 'public.visits',
  'public.orders': 'public.orders',
  'public.credit_ledger': 'public.credit_ledger',
  'public.subscriptions': 'public.subscriptions',
};
type Expect07 = { rel: string; rowId: string };

/** Tester's condition (plan AC-6 row, 12 Dec): while T1 still holds, the waiter's pg_locks show exactly one
 * ungranted lock — the transactionid of one of T1's own xids (or, behind another waiter, the tuple lock itself) — and exactly
 * one tuple lock (heap_lock_tuple / heap_update take it before waiting on the xmax), whose relation and ctid resolve
 * to `expect` (the row the lock order says the call must wait on). Returns the evidence line. */
async function waitedOn07(w: Waiter, t1pid: number, expect: Expect07, label: string): Promise<string> {
  const conn = await poller07();
  // T1's own transaction ids: its top-level xid and any subtransaction xids (a plpgsql exception block) whose row
  // locks it holds; each has a granted transactionid lock of T1's pid.
  const t1x = (await q04<{ xid: string }>(conn,
    "select transactionid::text as xid from pg_locks where pid = $1::int and locktype = 'transactionid' and granted", t1pid)).map((r) => r.xid);
  const locks = await q04<{ locktype: string; rel: string | null; page: number | null; tuple: number | null; txid: string | null; granted: boolean }>(conn,
    `select l.locktype, case when l.relation is null then null else n.nspname || '.' || c.relname end as rel,
            l.page, l.tuple::int as tuple, l.transactionid::text as txid, l.granted
       from pg_locks l
       left join pg_class c on c.oid = l.relation
       left join pg_namespace n on n.oid = c.relnamespace
      where l.pid = $1::int and (l.locktype = 'tuple' or not l.granted)`, w.pid);
  const desc = JSON.stringify(locks);
  const waiting = locks.filter((l) => !l.granted);
  const tuples = locks.filter((l) => l.locktype === 'tuple');
  assertEquals(waiting.length, 1, `${label}: the waiter waits on exactly one lock (${desc})`);
  assertEquals(tuples.length, 1, `${label}: the waiter holds or awaits exactly one tuple lock (${desc})`);
  const wl = waiting[0];
  if (wl.locktype === 'transactionid') {
    assert(wl.txid !== null && t1x.includes(wl.txid), `${label}: the awaited transaction ${wl.txid} is T1's (T1 holds ${JSON.stringify(t1x)}; ${desc})`);
  } else {
    assertEquals(wl.locktype, 'tuple', `${label}: the ungranted lock is a transactionid or a tuple lock (${desc})`);
  }
  const tl = tuples[0];
  const relName = REL07[tl.rel ?? ''];
  assert(relName, `${label}: the waited row is in a known relation (got ${tl.rel}; ${desc})`);
  const rows = await q04<{ id: string }>(conn, `select id::text as id from ${relName} where ctid = $1::tid`, `(${tl.page},${tl.tuple})`);
  const rowId = rows[0]?.id ?? 'none';
  const line = `pg_locks: waits on ${tl.rel} row ${rowId} (ctid (${tl.page},${tl.tuple}); ungranted ${wl.locktype}` +
    `${wl.locktype === 'transactionid' ? ` = T1 xid ${wl.txid}` : ''}; T1 xids ${t1x.join(',')})`;
  console.log(`waitedOn07 ${label}: ${line}`);
  assertEquals([tl.rel, rowId], [expect.rel, expect.rowId], `${label}: the blocked call waits on the expected row [${line}]`);
  return line;
}

// --- calls --------------------------------------------------------------------------------------------------------
/** admin_adjust_credits as console-admin calls it (request hash over the canonical body; any 64-hex hash is valid). */
async function adj07(actor: string, centerId: string, membershipId: string, quantity: number, visitId: string | null, key: string = crypto.randomUUID()): Promise<QCall> {
  const h = await sha256Hex(canonical({ action: 'ledger.adjust', centerId, membershipId, quantity, reason: REASON07, visitId }));
  return {
    fn: 'admin_adjust_credits', key,
    rpc: { p_actor: actor, p_request_id: key, p_request_hash: h, p_center_id: centerId, p_membership_id: membershipId, p_quantity: quantity, p_reason: REASON07, p_visit_id: visitId },
    sql: 'select public.admin_adjust_credits($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, $6::integer, $7::text, $8::uuid) as r',
    params: [actor, key, h, centerId, membershipId, quantity, REASON07, visitId],
  };
}
// #76: real Promises, each sent once.
const via07 = (c: QCall): Promise<Rpc> => Promise.resolve(a07.rpc(c.fn, c.rpc)) as Promise<Rpc>;
const checkIn07 = (a: CheckInArgs): Promise<Rpc> => Promise.resolve(a07.rpc('member_check_in', a)) as Promise<Rpc>;

const adjOk = (entryId: string, balance: number, visitId: string | null) => ({ ok: true, entryId, balance, visitId });
const ALREADY = (entryId: string) => ({ ok: false, code: 'already_refunded', entryId });
const NOT_REFUNDABLE_ACTIVE = { ok: false, code: 'not_refundable', visitStatus: 'active' };
const NEG = (balance: number) => ({ ok: false, code: 'would_go_negative', balance });

/** Forced order (A16 forced16 + the pg_locks relation check): T1 runs `first` (uncommitted); `second` (PostgREST) must
 * be seen in T1's pg_blocking_pids past its claim, and waiting on `expect`, before T1 commits. */
async function forced07<T>(
  label: string,
  first: (t1: Client) => Promise<T>,
  second: QCall | CheckInArgs,
  fn: string,
  expect: Expect07,
  between?: (t1: Client) => Promise<void>,
): Promise<{ t1: T; r: Rpc; ev: string }> {
  const s0 = await dbStats(await poller07());
  const t1 = await openT1();
  let b1!: T;
  let r!: Rpc;
  let w!: Waiter;
  let on!: string;
  try {
    b1 = await first(t1.conn);
    const pending = isQCall(second) ? via07(second) : checkIn07(second);
    w = await waitBlocked07(t1.pid, pending, label, fn);
    on = await waitedOn07(w, t1.pid, expect, label);
    waiters07++;
    if (between) await between(t1.conn);
    await t1.commit();
    r = await pending;
  } finally {
    await t1.close();
  }
  assertSentOnce(claimOf(second).key, label);
  const ev = `${await waiterProof(await poller07(), w, claimOf(second), s0, label, r.error ?? r.data)}; ${on}`;
  proofs07.push(`${label}: ${ev}`);
  return { t1: b1, r, ev };
}

// --- data -----------------------------------------------------------------------------------------------------------
type Q7 = { c: CheckinCenter; s1: string; s2: string; ca: string; visits: string[]; refunds: number; adjustments: number; linked: number };

async function q7Center(tz?: string): Promise<Q7> {
  const c = await checkinCenter(p07);
  if (tz) {
    const u = await a07.from('centers').update({ timezone: tz }).eq('id', c.id);
    assertEquals(u.error, null, `setup: timezone ${tz}`);
  }
  const s1 = (await p07.poolMember({ role: 'staff', centerId: c.id })).id;
  const s2 = (await p07.poolMember({ role: 'staff', centerId: c.id })).id;
  const ca = (await p07.poolMember({ role: 'center_admin', centerId: c.id })).id;
  const q: Q7 = { c, s1, s2, ca, visits: [], refunds: 0, adjustments: 0, linked: 0 };
  all07.push(q);
  return q;
}

/** Fresh pool member with a membership + own grant (credits 0 = none) at q, no visit. */
async function m07(pa: string, q: Q7, credits: number): Promise<{ userId: string; membershipId: string; grantId: string | null }> {
  const u = await p07.poolMember();
  const r = await rpc03(a07, 'admin_create_or_attach_member', pa, {
    p_center_id: q.c.id, p_phone_e164: u.phone, p_display_name: u.displayName, p_consent: true,
    p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
  });
  assertEquals([r.error, r.data?.ok], [null, true], 'setup: pool member attached');
  const ms = r.data.membershipId as string;
  let grantId: string | null = null;
  if (credits > 0) {
    const g = await grant03(a07, pa, ms, credits, `E2E-A7-${p07.runId}-${++seq07}`);
    assertEquals([g.error, g.data?.ok], [null, true], 'setup: own grant');
    grantId = g.data.entryId as string;
  }
  await assertNoActiveVisit(a07, u.id, q.c.id); // H-2 / O-5
  return { userId: u.id, membershipId: ms, grantId };
}

/** Fresh pool member checked in at q (real member_check_in): tea queued, shake locked. */
async function v07(pa: string, q: Q7, credits = 1): Promise<QV> {
  const m = await m07(pa, q, credits);
  const b = okBody(await checkIn07(await ciArgs(m.userId, q.c)), 'setup check-in');
  q.visits.push(b.visitId);
  return { visitId: b.visitId, teaId: b.tea.orderId, shakeId: b.shake.orderId, tokenNo: b.tokenNo, userId: m.userId, membershipId: m.membershipId };
}
async function cancel07(staff: string, v: QV): Promise<void> {
  const r = await via07(await cancel16(staff, v.visitId, false));
  assertEquals([r.error, r.data?.ok], [null, true], 'setup: staff cancel (no refund)');
}

type Snap7 = {
  adjustments: number; linked: number; adjusted: number; refunds: number; refunded: number; cancelled: number; dayClosed: number;
  notes: number; visits: number; grants: number; voids: number; idem: number;
};
const ZERO7: Snap7 = { adjustments: 0, linked: 0, adjusted: 0, refunds: 0, refunded: 0, cancelled: 0, dayClosed: 0, notes: 0, visits: 0, grants: 0, voids: 0, idem: 0 };
async function snap07(centerId: string, actors: string[]): Promise<Snap7> {
  const [s] = await q04<Snap7>(await poller07(), `select
      (select count(*) from public.credit_ledger where center_id = $1::uuid and entry_type = 'adjustment')::int as adjustments,
      (select count(*) from public.credit_ledger where center_id = $1::uuid and entry_type = 'adjustment' and visit_id is not null)::int as linked,
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'credit.adjusted')::int as adjusted,
      (select count(*) from public.credit_ledger where center_id = $1::uuid and entry_type = 'refund')::int as refunds,
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'credit.refunded')::int as refunded,
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'visit.cancelled')::int as cancelled,
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'visit.day_closed')::int as "dayClosed",
      (select count(*) from public.credit_ledger_notes where center_id = $1::uuid)::int as notes,
      (select count(*) from public.visits where center_id = $1::uuid)::int as visits,
      (select count(*) from public.credit_ledger where center_id = $1::uuid and entry_type = 'grant')::int as grants,
      (select count(*) from public.credit_ledger where center_id = $1::uuid and entry_type = 'grant_void')::int as voids,
      (select count(*) from public.idempotency_keys where actor_id::text = any (pg_catalog.string_to_array($2::text, ',')))::int as idem`,
    centerId, actors.join(','));
  return s;
}
async function delta07(before: Snap7, centerId: string, actors: string[], exp: Partial<Snap7>, label: string): Promise<void> {
  const after = await snap07(centerId, actors);
  const d = Object.fromEntries(Object.keys(ZERO7).map((k) => [k, after[k as keyof Snap7] - before[k as keyof Snap7]]));
  assertEquals(d, { ...ZERO7, ...exp }, `${label}: row deltas`);
}

/** Part 5 (no stale active visit) + part 6 (spec NFR 6a–6d), scoped to one center; read-only. Part 6 is the same
 * text A12's reconcile07 runs over all of dev, minus the center filter. */
const PART56_SQL = `with adj as (
    select e.id, e.user_id, e.membership_id, e.quantity, e.visit_id
      from public.credit_ledger e where e.entry_type = 'adjustment' and e.center_id = $1::uuid)
  select
    (select count(*) from public.visits v join public.centers c on c.id = v.center_id
      where v.center_id = $1::uuid and v.status = 'active'
        and v.service_day < private.service_day(c.timezone, pg_catalog.now()))::int as p5,
    (select count(*) from adj e
      where e.quantity not between -100 and 100 or e.quantity = 0
         or not exists (select 1 from public.credit_ledger_notes n
                         where n.entry_id = e.id and n.reason is not null
                           and n.actor_role in ('center_admin', 'platform_admin') and n.actor_id <> e.user_id)
         or not exists (select 1 from public.audit_events a
                         where a.object_type = 'ledger_entry' and a.object_id = e.id and a.action = 'credit.adjusted'))::int as p6a,
    (select count(*) from adj e
      where e.visit_id is not null
        and (e.quantity <> 1 or not exists (
              select 1 from public.visits v
               where v.id = e.visit_id and v.membership_id = e.membership_id and v.status in ('completed', 'cancelled')
                 and exists (select 1 from public.credit_ledger d
                              where d.entry_type = 'debit' and d.quantity = -1 and d.visit_id = v.id
                                and d.membership_id = e.membership_id))))::int as p6b,
    (select count(*) from (select e.visit_id from public.credit_ledger e
                            where e.center_id = $1::uuid and e.visit_id is not null and e.entry_type in ('refund', 'adjustment')
                            group by e.visit_id having count(*) > 1) x)::int as p6c,
    ((select count(*) from public.credit_ledger e
       where e.center_id = $1::uuid and (e.entry_type = 'refund' or (e.entry_type = 'adjustment' and e.visit_id is not null)))
     > (select count(*) from public.visits v where v.center_id = $1::uuid))::int as p6d,
    (select count(*) from adj)::int as adjustments,
    (select count(*) from adj where visit_id is not null)::int as linked`;

/** Parts 1–6 over q's center, 0 mismatches each; visits, refunds and adjustments = the accepted calls. */
async function reconciled07(label: string, q: Q7): Promise<void> {
  const r = await reconcile05(a07, [q.c.id]);
  assertEquals(r.visitIds, [...q.visits].sort(), `${label}: visits = the accepted check-ins`);
  assertEquals(r.refunds, q.refunds, `${label}: refund rows = the accepted refunds`);
  assertEquals({
    perCenterDebitMismatch: r.perCenterDebitMismatch, visitsWithoutOneDebit: r.visitsWithoutOneDebit, badRefunds: r.badRefunds,
    visitsWithTwoRefunds: r.visitsWithTwoRefunds, refundsWithoutNotes: r.refundsWithoutNotes, refundsWithoutAudit: r.refundsWithoutAudit,
    centersMoreRefundsThanCancelled: r.centersMoreRefundsThanCancelled, inconsistentVisits: r.inconsistentVisits,
    rosterMismatch: r.rosterMismatch, negative: r.negative,
  }, {
    perCenterDebitMismatch: [], visitsWithoutOneDebit: [], badRefunds: [], visitsWithTwoRefunds: [], refundsWithoutNotes: [],
    refundsWithoutAudit: [], centersMoreRefundsThanCancelled: [], inconsistentVisits: [], rosterMismatch: [], negative: [],
  }, `${label}: parts 1–4 (05 reconciliation) 0 mismatches`);
  const [p] = await q04<{ p5: number; p6a: number; p6b: number; p6c: number; p6d: number; adjustments: number; linked: number }>(
    await poller07(), PART56_SQL, q.c.id);
  assertEquals(p, { p5: 0, p6a: 0, p6b: 0, p6c: 0, p6d: 0, adjustments: q.adjustments, linked: q.linked },
    `${label}: part 5 + part 6 (6a–6d) 0 mismatches; adjustment rows = the accepted adjustments`);
}

// --- iteration counts for the verifier ---------------------------------------------------------------------------
const runs07 = new Map<string, { sampled: number; forced: number; outcomes: Record<string, number> }>();
function it07(race: string, mode: 'sampled' | 'forced', outcome: string): void {
  const r = runs07.get(race) ?? { sampled: 0, forced: 0, outcomes: {} };
  r[mode]++;
  r.outcomes[`${mode}: ${outcome}`] = (r.outcomes[`${mode}: ${outcome}`] ?? 0) + 1;
  runs07.set(race, r);
}
let waiters07 = 0;
let skipLocked07 = 0;
const proofs07: string[] = [];
const reset07 = () => { waiters07 = 0; skipLocked07 = 0; proofs07.length = 0; };
async function report07(
  t: Deno.TestContext, race: string,
  want: { sampled?: number; forced?: number; waiters?: number; skipLocked?: number },
): Promise<void> {
  const r = runs07.get(race) ?? { sampled: 0, forced: 0, outcomes: {} };
  const seen = { waiters: waiters07, skipLocked: skipLocked07 };
  waiters07 = 0;
  skipLocked07 = 0;
  const wantWaiters = want.waiters ?? want.forced ?? 0;
  const wantSkip = want.skipLocked ?? 0;
  const line = `A7 iterations: ${race}: sampled=${r.sampled} forced=${r.forced}; waiter seen in pg_blocking_pids (past its claim, pg_locks row checked) before T1 commit ${seen.waiters}/${wantWaiters}` +
    (wantSkip ? `; SKIP LOCKED never in pg_blocking_pids ${seen.skipLocked}/${wantSkip}` : '') + `; outcomes=${JSON.stringify(r.outcomes)}`;
  console.log(line);
  await t.step(line, () => {});
  for (const p of proofs07.splice(0)) await t.step(`A7 waiter proof: ${p}`, () => {});
  assertEquals({ sampled: r.sampled, forced: r.forced, waiters: seen.waiters, skipLocked: seen.skipLocked },
    { sampled: want.sampled ?? 0, forced: want.forced ?? 0, waiters: wantWaiters, skipLocked: wantSkip }, `${race}: iteration counts`);
}

/** Stale visit (timezone trick, 05 §8) at a fresh center: check-in at Pacific/Pago_Pago, flush every other stale
 * visit, then the center moves to Pacific/Kiritimati. */
async function stale07(pa: string, credits: number): Promise<{ q: Q7; v: QV }> {
  const q = await q7Center('Pacific/Pago_Pago');
  const v = await v07(pa, q, credits);
  const flushed = await closeStale(await poller07());
  if (flushed > 0) console.log(`A7 flush: close_stale_visits closed ${flushed} stale visit(s) of earlier cases/files before the stale setup`);
  const u = await a07.from('centers').update({ timezone: 'Pacific/Kiritimati' }).eq('id', q.c.id);
  assertEquals(u.error, null, 'setup: timezone Pacific/Kiritimati');
  const [{ stale }] = await q04<{ stale: boolean }>(await poller07(),
    `select v.service_day < private.service_day(c.timezone, pg_catalog.now()) as stale
       from public.visits v join public.centers c on c.id = v.center_id where v.id = $1::uuid`, v.visitId);
  assertEquals(stale, true, 'setup: the visit is stale');
  return { q, v };
}

/** SKIP LOCKED proof (as closeStaleNotBlocked, on A7 connections): close_stale_visits() on a second session
 * (lock_timeout 3 s) while T1 holds the membership; T1 never appears in its pg_blocking_pids. */
async function closeStaleNotBlocked07(t1pid: number, label: string): Promise<number> {
  const s2 = await conn07();
  try {
    await s2.queryArray("set lock_timeout = '3s'");
    const [{ pid }] = await q04<{ pid: number }>(s2, 'select pg_backend_pid() as pid');
    const t0 = Date.now();
    let settled = false;
    let blocked = false;
    let samples = 0;
    const p = closeStale(s2).finally(() => { settled = true; });
    while (!settled) {
      const [row] = await q04<{ b: boolean }>(await poller07(), 'select $1::int = any (pg_blocking_pids($2::int)) as b', t1pid, pid);
      samples++;
      if (row?.b) blocked = true;
      await new Promise((r) => setTimeout(r, 5));
    }
    const n = await p;
    console.log(`closeStaleNotBlocked07 ${label}: pid ${pid} returned ${n} in ${Date.now() - t0} ms; ${samples} pg_blocking_pids samples, T1 ${t1pid} seen: ${blocked}`);
    assertEquals(blocked, false, `${label}: close_stale_visits never in a lock wait on T1 (SKIP LOCKED)`);
    skipLocked07++;
    return n;
  } finally {
    await disconnect07(s2);
  }
}

const MEMBERSHIP = (membershipId: string): Expect07 => ({ rel: 'public.center_memberships', rowId: membershipId });

// --- (a) staff refund of cancelled V ∥ linked adjustment of V -------------------------------------------------------

Deno.test({
  ...T04,
  name: 'A7 AC-6 (a) staff refund ∥ linked adjustment of one cancelled visit — forced refund first (T1 = queue_refund_visit, adjustment waits on the membership row) → adjustment {already_refunded, entryId = the refund}; forced adjustment first (T1 = +1 linked adjustment, refund waits on the membership row) → refund {already_refunded, entryId = the adjustment}; sampled: one of those; always exactly 1 credit-back row for V, balance +1 once; reconciled parts 1–6 (forced 5 + 5, sampled 20)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(a) refund vs linked adjustment';
    const q = await q7Center();
    const actors = [q.s1, q.ca];
    for (let i = 0; i < L + 2 * FORCED; i++) {
      const mode = i < L ? 'sampled' : 'forced';
      const way = i < L ? null : i < L + FORCED ? 'refund first' : 'adjustment first';
      const label = `${race} ${mode}${way ? ` (${way})` : ''} iteration ${i}`;
      const v = await v07(pa, q);
      await cancel07(q.s2, v);
      const bal = await balanceOf(a07, v.membershipId);
      const before = await snap07(q.c.id, actors);
      const [cr, ca] = [await refund16(q.s1, v.visitId), await adj07(q.ca, q.c.id, v.membershipId, 1, v.visitId)];
      // deno-lint-ignore no-explicit-any
      let r: any, a: any;
      if (way === 'refund first') {
        const f = await forced07(label, (t) => viaConn(t, cr), ca, 'admin_adjust_credits', MEMBERSHIP(v.membershipId));
        noErr([f.r], label);
        [r, a] = [f.t1, f.r.data];
      } else if (way === 'adjustment first') {
        const f = await forced07(label, (t) => viaConn(t, ca), cr, 'queue_refund_visit', MEMBERSHIP(v.membershipId));
        noErr([f.r], label);
        [r, a] = [f.r.data, f.t1];
      } else {
        const rs = await Promise.all([via07(cr), via07(ca)]);
        noErr(rs, label);
        [r, a] = [rs[0].data, rs[1].data];
      }
      if (r.ok === true) {
        assert(way !== 'adjustment first', `${label}: the refund cannot win after the adjustment`);
        assertEquals(r, { ok: true, entryId: r.entryId, visitId: v.visitId, tokenNo: v.tokenNo }, `${label}: refund ok`);
        assertEquals(a, ALREADY(r.entryId), `${label}: adjustment already_refunded (the refund)`);
        await delta07(before, q.c.id, actors, { refunds: 1, refunded: 1, notes: 1, idem: 2 }, label);
        q.refunds++;
        it07(race, mode, 'refund won');
      } else {
        assert(way !== 'refund first', `${label}: the adjustment cannot win after the refund`);
        assertEquals(a, adjOk(a.entryId, bal + 1, v.visitId), `${label}: linked adjustment ok`);
        assertEquals(r, ALREADY(a.entryId), `${label}: refund already_refunded (the adjustment)`);
        await delta07(before, q.c.id, actors, { adjustments: 1, linked: 1, adjusted: 1, notes: 1, idem: 2 }, label);
        q.adjustments++;
        q.linked++;
        it07(race, mode, 'adjustment won');
      }
      assertEquals(await balanceOf(a07, v.membershipId), bal + 1, `${label}: balance +1 exactly once`);
      await reconciled07(label, q);
    }
    await report07(t, race, { sampled: L, forced: 2 * FORCED });
  }),
});

// --- (a2) staff cancel(refund:true) of active V ∥ linked adjustment of V ---------------------------------------------

Deno.test({
  ...T04,
  name: 'A7 AC-6 (a2) cancel(refund:true) ∥ linked adjustment of one active visit — forced cancel first (T1 = cancel+refund, adjustment waits on the membership row) → adjustment {already_refunded, entryId = the cancel\'s refundEntryId}; forced adjustment first (T1 = adjustment → stored {not_refundable, visitStatus:active}, cancel waits on the membership row) → cancel ok with a refund; always exactly 1 credit-back (the refund), balance +1; reconciled parts 1–6 (forced 5 + 5)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(a2) cancel+refund vs linked adjustment';
    const q = await q7Center();
    const actors = [q.s1, q.ca];
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'cancel first' : 'adjustment first';
      const label = `${race} forced (${way}) iteration ${i}`;
      const v = await v07(pa, q);
      const bal = await balanceOf(a07, v.membershipId);
      const before = await snap07(q.c.id, actors);
      const [cc, ca] = [await cancel16(q.s1, v.visitId, true), await adj07(q.ca, q.c.id, v.membershipId, 1, v.visitId)];
      // deno-lint-ignore no-explicit-any
      let c: any, a: any;
      if (way === 'cancel first') {
        const f = await forced07(label, (t) => viaConn(t, cc), ca, 'admin_adjust_credits', MEMBERSHIP(v.membershipId));
        noErr([f.r], label);
        [c, a] = [f.t1, f.r.data];
        assertEquals(a, ALREADY(c.refundEntryId), `${label}: adjustment after the cancel+refund [${f.ev}]`);
      } else {
        const f = await forced07(label, (t) => viaConn(t, ca), cc, 'queue_cancel_visit', MEMBERSHIP(v.membershipId));
        noErr([f.r], label);
        [c, a] = [f.r.data, f.t1];
        assertEquals(a, NOT_REFUNDABLE_ACTIVE, `${label}: adjustment saw the active visit (stored) [${f.ev}]`);
      }
      assertEquals(c, cancelOk(v, 'cancelled', 'cancelled', c.refundEntryId), `${label}: cancel ok`);
      assert(typeof c.refundEntryId === 'string', `${label}: the cancel refunded`);
      await delta07(before, q.c.id, actors, { cancelled: 1, refunds: 1, notes: 1, idem: 2 }, label);
      assertEquals(await balanceOf(a07, v.membershipId), bal + 1, `${label}: balance +1 exactly`);
      q.refunds++;
      it07(race, 'forced', way === 'cancel first' ? 'cancel first: already_refunded' : 'adjustment first: not_refundable, cancel refunds');
      await reconciled07(label, q);
    }
    await report07(t, race, { forced: 2 * FORCED });
  }),
});

// --- (b) two −adjustments whose sum exceeds the balance; (b2) two +adjustments ------------------------------------

Deno.test({
  ...T04,
  name: 'A7 AC-6 (b) two −2 adjustments at balance 3 (center admin and platform admin, different keys) — exactly one {ok, balance 1}, the other stored {would_go_negative, balance 1}; balance 1, never < 0; forced: T1 = the center admin\'s, the platform admin\'s waits on the membership row → would_go_negative {balance 1}; reconciled parts 1–6 (sampled 20 + forced 5)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(b) two -adjustments over the balance';
    const q = await q7Center();
    const actors = [q.ca, pa];
    for (let i = 0; i < L + FORCED; i++) {
      const mode = i < L ? 'sampled' : 'forced';
      const label = `${race} ${mode} iteration ${i}`;
      const m = await m07(pa, q, 3);
      const before = await snap07(q.c.id, actors);
      const [c1, c2] = [await adj07(q.ca, q.c.id, m.membershipId, -2, null), await adj07(pa, q.c.id, m.membershipId, -2, null)];
      // deno-lint-ignore no-explicit-any
      let b1: any, b2: any;
      if (mode === 'forced') {
        const f = await forced07(label, (t) => viaConn(t, c1), c2, 'admin_adjust_credits', MEMBERSHIP(m.membershipId));
        noErr([f.r], label);
        [b1, b2] = [f.t1, f.r.data];
        assertEquals(b2, NEG(1), `${label}: the waiter sees the committed balance [${f.ev}]`);
      } else {
        const rs = await Promise.all([via07(c1), via07(c2)]);
        noErr(rs, label);
        [b1, b2] = [rs[0].data, rs[1].data];
      }
      const win = b1.ok === true ? b1 : b2;
      const lose = b1.ok === true ? b2 : b1;
      assertEquals(win, adjOk(win.entryId, 1, null), `${label}: one ok (${JSON.stringify([b1, b2])})`);
      assertEquals(lose, NEG(1), `${label}: the other would_go_negative {balance = the committed balance}`);
      await delta07(before, q.c.id, actors, { adjustments: 1, adjusted: 1, notes: 1, idem: 2 }, label);
      assertEquals(await balanceOf(a07, m.membershipId), 1, `${label}: balance 1, never < 0`);
      q.adjustments++;
      it07(race, mode, b1.ok === true ? 'center admin won' : 'platform admin won');
      await reconciled07(label, q);
    }
    await report07(t, race, { sampled: L, forced: FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A7 AC-6 (b2) two +adjustments (+2 center admin, +3 platform admin, different keys) at balance 1 — both ok; each response balance = SUM at its own commit (one commit order fits both); final balance 6; reconciled parts 1–6 (sampled 20)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(b2) two +adjustments';
    const q = await q7Center();
    const actors = [q.ca, pa];
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const m = await m07(pa, q, 1);
      const before = await snap07(q.c.id, actors);
      const rs = await Promise.all([via07(await adj07(q.ca, q.c.id, m.membershipId, 2, null)), via07(await adj07(pa, q.c.id, m.membershipId, 3, null))]);
      noErr(rs, label);
      const [b1, b2] = [rs[0].data, rs[1].data];
      assertEquals([b1, b2], [adjOk(b1.entryId, b1.balance, null), adjOk(b2.entryId, b2.balance, null)], `${label}: both ok`);
      assert(b1.entryId !== b2.entryId, `${label}: two entries`);
      assert(serialisable(1, [{ delta: 2, balance: b1.balance }, { delta: 3, balance: b2.balance }]),
        `${label}: response balances fit one commit order (${b1.balance}, ${b2.balance})`);
      await delta07(before, q.c.id, actors, { adjustments: 2, adjusted: 2, notes: 2, idem: 2 }, label);
      assertEquals(await balanceOf(a07, m.membershipId), 6, `${label}: final balance = 1 + 2 + 3`);
      q.adjustments += 2;
      it07(race, 'sampled', b1.balance === 3 ? 'center admin committed first' : 'platform admin committed first');
      await reconciled07(label, q);
    }
    await report07(t, race, { sampled: L });
  }),
});

// --- (c) linked adjustment of a stale V ∥ close_stale_visits(); (c2) ∥ the member's lazy close ----------------------

Deno.test({
  ...T04,
  name: 'A7 AC-6 (c) linked adjustment of a stale active visit ∥ close_stale_visits() — T1 = the adjustment (stored {not_refundable, active}, membership held): close_stale_visits() on a second session returns 0 and is never in T1\'s pg_blocking_pids (SKIP LOCKED); after commit the job closes V (day_closed), no credit-back. Reverse: T1 = close_stale_visits() (returns 1), the adjustment waits on the membership row → ok +1 on the day_closed visit. Never a deadlock, ≤ 1 credit-back; reconciled parts 1–6 (forced 5 + 5)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(c) linked adjustment vs close_stale_visits';
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'adjustment holds the membership' : 'close_stale_visits holds it';
      const label = `${race} forced (${way}) iteration ${i}`;
      const { q, v } = await stale07(pa, 1);
      const bal = await balanceOf(a07, v.membershipId);
      const before = await snap07(q.c.id, [q.ca]);
      const ca = await adj07(q.ca, q.c.id, v.membershipId, 1, v.visitId);
      if (i < FORCED) {
        const t1 = await openT1();
        try {
          assertEquals(await viaConn(t1.conn, ca), NOT_REFUNDABLE_ACTIVE, `${label}: T1 adjustment sees V active (uncommitted)`);
          assertEquals(await closeStaleNotBlocked07(t1.pid, label), 0, `${label}: SKIP LOCKED → 0`);
          assertEquals(await visitState(a07, v.visitId), { status: 'active', endReason: null, tea: 'queued', shake: 'locked' }, `${label}: visit untouched`);
          await t1.commit();
        } finally {
          await t1.close();
        }
        assertEquals(await idemRows(q.ca, ca.key), 1, `${label}: the refusal is stored`);
        assertEquals((await via07(ca)).data, NOT_REFUNDABLE_ACTIVE, `${label}: replays`);
        assertEquals(await closeStale(await poller07()), 1, `${label}: after commit the job closes V`);
        await delta07(before, q.c.id, [q.ca], { dayClosed: 1, idem: 1 }, label);
        assertEquals(await balanceOf(a07, v.membershipId), bal, `${label}: no credit-back`);
        it07(race, 'forced', 'adjustment first: not_refundable, job 0 then 1');
      } else {
        const f = await forced07(label, async (t) => assertEquals(await closeStale(t), 1, `${label}: T1 job closes V`), ca,
          'admin_adjust_credits', MEMBERSHIP(v.membershipId));
        noErr([f.r], label);
        assertEquals(f.r.data, adjOk(f.r.data.entryId, bal + 1, v.visitId), `${label}: adjustment ok on the day_closed visit [${f.ev}]`);
        await delta07(before, q.c.id, [q.ca], { dayClosed: 1, adjustments: 1, linked: 1, adjusted: 1, notes: 1, idem: 1 }, label);
        assertEquals(await balanceOf(a07, v.membershipId), bal + 1, `${label}: +1 once`);
        q.adjustments++;
        q.linked++;
        it07(race, 'forced', 'job first: adjustment ok');
      }
      assertEquals(await visitState(a07, v.visitId), { status: 'cancelled', endReason: 'day_closed', tea: 'cancelled', shake: 'cancelled' }, `${label}: V day_closed`);
      await reconciled07(label, q);
    }
    await report07(t, race, { forced: 2 * FORCED, waiters: FORCED, skipLocked: FORCED });
  }),
});

Deno.test({
  ...T04,
  name: 'A7 AC-6 (c2) linked adjustment of a stale visit ∥ the member\'s member_check_in (lazy close), forced both ways — check-in first (T1 = check-in that closes V and accepts V2, the adjustment waits on the membership row) → adjustment ok +1 on the day_closed V; adjustment first (T1 = adjustment → stored {not_refundable, active}, the check-in waits on the membership row) → check-in closes V and accepts; 1 day_closed row (check_in) either way; reconciled parts 1–6 (forced 5 + 5)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(c2) linked adjustment vs lazy close';
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'check-in first' : 'adjustment first';
      const label = `${race} forced (${way}) iteration ${i}`;
      const { q, v } = await stale07(pa, 2);
      const actors = [q.ca, v.userId];
      const before = await snap07(q.c.id, actors);
      const ci = await ciArgs(v.userId, q.c);
      const ca = await adj07(q.ca, q.c.id, v.membershipId, 1, v.visitId);
      // deno-lint-ignore no-explicit-any
      let checkin: any;
      if (way === 'check-in first') {
        const f = await forced07(label, (t) => checkInOn(t, ci), ca, 'admin_adjust_credits', MEMBERSHIP(v.membershipId));
        noErr([f.r], label);
        checkin = f.t1;
        assertEquals([checkin.ok, checkin.balance], [true, 0], `${label}: T1 check-in accepted (2 credits − 2 debits)`);
        assertEquals(f.r.data, adjOk(f.r.data.entryId, 1, v.visitId), `${label}: adjustment ok on the closed V [${f.ev}]`);
        await delta07(before, q.c.id, actors, { dayClosed: 1, visits: 1, adjustments: 1, linked: 1, adjusted: 1, notes: 1, idem: 2 }, label);
        assertEquals(await balanceOf(a07, v.membershipId), 1, `${label}: 2 − 2 + 1`);
        q.adjustments++;
        q.linked++;
      } else {
        const f = await forced07(label, (t) => viaConn(t, ca), ci, 'member_check_in', MEMBERSHIP(v.membershipId));
        noErr([f.r], label);
        assertEquals(f.t1, NOT_REFUNDABLE_ACTIVE, `${label}: T1 adjustment saw V active (stored)`);
        checkin = f.r.data;
        assertEquals([checkin.ok, checkin.balance], [true, 0], `${label}: check-in closes V and accepts [${f.ev}]`);
        await delta07(before, q.c.id, actors, { dayClosed: 1, visits: 1, idem: 2 }, label);
        assertEquals(await balanceOf(a07, v.membershipId), 0, `${label}: 2 − 2, no credit-back`);
      }
      assert(checkin.visitId !== v.visitId, `${label}: a new visit`);
      q.visits.push(checkin.visitId);
      assertEquals(await dayClosedSources(v.visitId), ['check_in'], `${label}: exactly 1 day_closed row (check_in)`);
      assertEquals(await visitState(a07, v.visitId), { status: 'cancelled', endReason: 'day_closed', tea: 'cancelled', shake: 'cancelled' }, `${label}: V day_closed once`);
      it07(race, 'forced', way);
      await reconciled07(label, q);
    }
    await report07(t, race, { forced: 2 * FORCED });
  }),
});

// --- (d) −adjustment ∥ check-in debit at balance 1 ------------------------------------------------------------------

Deno.test({
  ...T04,
  name: 'A7 AC-6 (d) −1 adjustment ∥ member_check_in at balance 1 — exactly one succeeds: check-in first → adjustment stored {would_go_negative, balance 0}; adjustment first → check-in stored {no_credits, centerName, balance 0}; balance 0, never < 0; forced both ways (each waiter on the membership row) + sampled; reconciled parts 1–6 (forced 5 + 5, sampled 20)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(d) -adjustment vs check-in debit';
    const q = await q7Center();
    for (let i = 0; i < L + 2 * FORCED; i++) {
      const mode = i < L ? 'sampled' : 'forced';
      const way = i < L ? null : i < L + FORCED ? 'check-in first' : 'adjustment first';
      const label = `${race} ${mode}${way ? ` (${way})` : ''} iteration ${i}`;
      const m = await m07(pa, q, 1);
      const actors = [q.ca, m.userId];
      const before = await snap07(q.c.id, actors);
      const ci = await ciArgs(m.userId, q.c);
      const ca = await adj07(q.ca, q.c.id, m.membershipId, -1, null);
      // deno-lint-ignore no-explicit-any
      let c: any, a: any;
      if (way === 'check-in first') {
        const f = await forced07(label, (t) => checkInOn(t, ci), ca, 'admin_adjust_credits', MEMBERSHIP(m.membershipId));
        noErr([f.r], label);
        [c, a] = [f.t1, f.r.data];
      } else if (way === 'adjustment first') {
        const f = await forced07(label, (t) => viaConn(t, ca), ci, 'member_check_in', MEMBERSHIP(m.membershipId));
        noErr([f.r], label);
        [c, a] = [f.r.data, f.t1];
      } else {
        const rs = await Promise.all([checkIn07(ci), via07(ca)]);
        noErr(rs, label);
        [c, a] = [rs[0].data, rs[1].data];
      }
      if (c.ok === true) {
        assert(way !== 'adjustment first', `${label}: the check-in cannot win after the adjustment`);
        assertEquals([c.balance, typeof c.visitId], [0, 'string'], `${label}: check-in accepted, balance 0`);
        assertEquals(a, NEG(0), `${label}: adjustment would_go_negative {balance 0}`);
        await delta07(before, q.c.id, actors, { visits: 1, idem: 2 }, label);
        q.visits.push(c.visitId);
        it07(race, mode, 'check-in won');
      } else {
        assert(way !== 'check-in first', `${label}: the adjustment cannot win after the check-in`);
        assertEquals(a, adjOk(a.entryId, 0, null), `${label}: adjustment ok, balance 0`);
        assertEquals(c, { ok: false, code: 'no_credits', centerName: q.c.name, balance: 0 }, `${label}: check-in no_credits`);
        await delta07(before, q.c.id, actors, { adjustments: 1, adjusted: 1, notes: 1, idem: 2 }, label);
        q.adjustments++;
        it07(race, mode, 'adjustment won');
      }
      assertEquals(await balanceOf(a07, m.membershipId), 0, `${label}: balance 0, never < 0`);
      await reconciled07(label, q);
    }
    await report07(t, race, { sampled: L, forced: 2 * FORCED });
  }),
});

// --- (e) adjustment ∥ admin_set_center_active(false) between the claim and the lock ---------------------------------

Deno.test({
  ...T04,
  name: 'A7 AC-6 (e) adjustment ∥ center deactivation between the claim and the lock (forced, 5 + 5) — (i) T1 = admin_set_center_active(false) uncommitted: the adjustment passes step 3, claims, locks the membership and waits on the CENTER row (FOR SHARE); (ii) T1 holds the membership row, the adjustment claims and waits on it, T1 deactivates and commits → stored {center_inactive}, same key replays, 0 ledger/notes/audit rows, balance unchanged; reconciled parts 1–6',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(e) adjustment vs center deactivate';
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'T1 = uncommitted deactivation' : 'T1 holds the membership, deactivates after the claim';
      const label = `${race} forced (${way}) iteration ${i}`;
      const q = await q7Center();
      const m = await m07(pa, q, 2);
      const bal = await balanceOf(a07, m.membershipId);
      const before = await snap07(q.c.id, [q.ca]);
      const call = await adj07(q.ca, q.c.id, m.membershipId, 2, null);
      const [k, h] = await keyHash('deactivate');
      const deactivate = async (t: Client) =>
        assertEquals(await rpcOn(t, SET_ACTIVE_SQL, pa, k, h, q.c.id), { ok: true, centerId: q.c.id, isActive: false }, `${label}: T1 deactivates`);
      const f = i < FORCED
        ? await forced07(label, deactivate, call, 'admin_adjust_credits', { rel: 'public.centers', rowId: q.c.id })
        : await forced07(label, (t) => q04(t, 'select 1 from public.center_memberships where id = $1::uuid for update', m.membershipId), call,
          'admin_adjust_credits', MEMBERSHIP(m.membershipId), deactivate);
      assertEquals([f.r.error, f.r.data], [null, CENTER_INACTIVE], `${label}: stored center_inactive [${f.ev}]`);
      assertEquals(await idemRows(q.ca, call.key), 1, `${label}: the refusal is stored`);
      await delta07(before, q.c.id, [q.ca], { idem: 1 }, `${label}: 0 ledger/notes/audit rows`);
      const replay = await via07(call);
      assertEquals([replay.error, replay.data], [null, CENTER_INACTIVE], `${label}: same key replays`);
      await delta07(before, q.c.id, [q.ca], { idem: 1 }, `${label}: replay wrote nothing`);
      assertEquals(await balanceOf(a07, m.membershipId), bal, `${label}: balance unchanged`);
      assertEquals(await isActive(a07, q.c.id), false, `${label}: center inactive`);
      it07(race, 'forced', `(${i < FORCED ? 'i' : 'ii'}) center_inactive stored`);
      await reconciled07(label, q);
    }
    await report07(t, race, { forced: 2 * FORCED });
  }),
});

// --- (f) same key + body ×5 concurrent -------------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: 'A7 AC-5/AC-6 (f) same key + body ×5 concurrent — even iterations +2 unlinked, odd iterations +1 linked to a staff-cancelled visit → five identical {ok, entryId, balance, visitId} bodies, 1 adjustment, 1 notes row, 1 credit.adjusted audit row, 1 idempotency row, balance + quantity exactly; reconciled parts 1–6 (sampled 20)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(f) same key x5';
    const q = await q7Center();
    for (let i = 0; i < L; i++) {
      const linked = i % 2 === 1;
      const label = `${race} sampled${linked ? ' linked' : ''} iteration ${i}`;
      let membershipId: string;
      let visitId: string | null = null;
      if (linked) {
        const v = await v07(pa, q);
        await cancel07(q.s1, v);
        membershipId = v.membershipId;
        visitId = v.visitId;
      } else {
        membershipId = (await m07(pa, q, 1)).membershipId;
      }
      const qty = linked ? 1 : 2;
      const bal = await balanceOf(a07, membershipId);
      const before = await snap07(q.c.id, [q.ca]);
      const c = await adj07(q.ca, q.c.id, membershipId, qty, visitId);
      const rs = await Promise.all(Array.from({ length: 5 }, () => via07(c)));
      noErr(rs, label);
      const b = rs[0].data;
      assertEquals(b, adjOk(b.entryId, bal + qty, visitId), `${label}: ok`);
      for (const r of rs) assertEquals(r.data, b, `${label}: identical bodies`);
      await delta07(before, q.c.id, [q.ca], { adjustments: 1, linked: linked ? 1 : 0, adjusted: 1, notes: 1, idem: 1 }, label);
      assertEquals(await balanceOf(a07, membershipId), bal + qty, `${label}: + quantity exactly`);
      q.adjustments++;
      if (linked) q.linked++;
      it07(race, 'sampled', linked ? 'linked: identical x5' : 'unlinked: identical x5');
      await reconciled07(label, q);
    }
    await report07(t, race, { sampled: L });
  }),
});

// --- (g) adjustment ∥ grant ∥ void ∥ queue actions ∥ check-in on one membership -------------------------------------

Deno.test({
  ...T04,
  name: 'A7 AC-6 (g) lock order on one membership — grants 3 (G1) + 2, a staff-cancelled visit V0 (balance 4); at once: −1 adjustment (center admin), +1 adjustment linked to V0 (platform admin), grant +2, void of G1, staff refund of V0, the member\'s check-in → no RPC error in any iteration (no 40P01); grant ok; void ok|would_go_negative; −1 ok|would_go_negative; exactly one of the V0 refund / linked adjustment ok and the other {already_refunded, entryId = the winner}; check-in ok|no_credits; SUM = 4 + the committed deltas, never < 0; row deltas = the accepted calls; reconciled parts 1–6 (sampled 20)',
  fn: (t) => withPlatformAdmin(a07, async (pa) => {
    reset07();
    const race = '(g) adjustment vs grant, void, refund, check-in';
    const q = await q7Center();
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const m = await m07(pa, q, 3);
      const g2 = await grant03(a07, pa, m.membershipId, 2, `E2E-A7-${p07.runId}-${++seq07}`);
      assertEquals([g2.error, g2.data?.ok], [null, true], 'setup: second grant');
      const b0 = okBody(await checkIn07(await ciArgs(m.userId, q.c)), 'setup check-in V0');
      q.visits.push(b0.visitId);
      const r0 = await via07(await cancel16(q.s2, b0.visitId, false));
      assertEquals([r0.error, r0.data?.ok], [null, true], 'setup: V0 staff-cancelled (no refund)');
      assertEquals(await balanceOf(a07, m.membershipId), 4, 'setup: balance 4');
      const actors = [pa, q.ca, q.s1, m.userId];
      const before = await snap07(q.c.id, actors);
      const [cu, cl, cr] = [
        await adj07(q.ca, q.c.id, m.membershipId, -1, null), await adj07(pa, q.c.id, m.membershipId, 1, b0.visitId), await refund16(q.s1, b0.visitId),
      ];
      const rs = await Promise.all([
        via07(cu), via07(cl), grant03(a07, pa, m.membershipId, 2, `E2E-A7-${p07.runId}-${++seq07}`), void03(a07, pa, m.grantId!),
        via07(cr), checkIn07(await ciArgs(m.userId, q.c)),
      ]);
      noErr(rs, label);
      const [au, al, gr, vo, rf, ci] = rs.map((x) => x.data);
      const outcome = (x: { ok: boolean; code?: string }) => (x.ok ? 'ok' : x.code!);
      assertEquals(gr, { ok: true, entryId: gr.entryId, subscriptionId: gr.subscriptionId, balance: gr.balance }, `${label}: grant ok`);
      if (vo.ok) assertEquals(vo, { ok: true, entryId: vo.entryId, voidedEntryId: m.grantId, balance: vo.balance }, `${label}: void ok`);
      else assertEquals(vo, NEG(vo.balance), `${label}: void refusal`);
      if (au.ok) assertEquals(au, adjOk(au.entryId, au.balance, null), `${label}: −1 ok`);
      else assertEquals(au, NEG(au.balance), `${label}: −1 refusal`);
      if (ci.ok) assertEquals([typeof ci.visitId, ci.balance >= 0], ['string', true], `${label}: check-in ok`);
      else assertEquals(ci, { ok: false, code: 'no_credits', centerName: q.c.name, balance: 0 }, `${label}: check-in refusal`);
      assert(al.ok !== rf.ok, `${label}: exactly one credit-back for V0 (${JSON.stringify([al, rf])})`);
      if (rf.ok) {
        assertEquals(rf, { ok: true, entryId: rf.entryId, visitId: b0.visitId, tokenNo: b0.tokenNo }, `${label}: refund ok`);
        assertEquals(al, ALREADY(rf.entryId), `${label}: linked adjustment already_refunded`);
        q.refunds++;
      } else {
        assertEquals(al, adjOk(al.entryId, al.balance, b0.visitId), `${label}: linked adjustment ok`);
        assertEquals(rf, ALREADY(al.entryId), `${label}: refund already_refunded`);
        q.linked++;
      }
      for (const [x, n] of [[au, '−1'], [al, 'linked +1'], [gr, 'grant'], [vo, 'void'], [ci, 'check-in']] as const) {
        if (typeof x.balance === 'number') assert(x.balance >= 0, `${label}: ${n} balance ${x.balance} ≥ 0`);
      }
      if (ci.ok) q.visits.push(ci.visitId);
      const nAdj = Number(au.ok) + Number(al.ok);
      q.adjustments += nAdj;
      const expectSum = 4 + 2 - 3 * Number(vo.ok) - Number(au.ok) + 1 - Number(ci.ok);
      assertEquals(await balanceOf(a07, m.membershipId), expectSum, `${label}: SUM = 4 + the committed deltas`);
      assert(expectSum >= 0, `${label}: never < 0`);
      await delta07(before, q.c.id, actors, {
        adjustments: nAdj, linked: Number(al.ok), adjusted: nAdj, refunds: Number(rf.ok), refunded: Number(rf.ok),
        notes: 1 + Number(vo.ok) + nAdj + Number(rf.ok), visits: Number(ci.ok), grants: 1, voids: Number(vo.ok), idem: 6,
      }, label);
      it07(race, 'sampled', `−1 ${outcome(au)} / void ${outcome(vo)} / credit-back ${rf.ok ? 'refund' : 'adjustment'} / check-in ${outcome(ci)}`);
      await reconciled07(label, q);
    }
    await report07(t, race, { sampled: L });
  }),
});

Deno.test({
  ...T04,
  name: 'A7 end: fixture wallets unchanged since the A10 start; every A7 center reconciled (parts 1–6); this run\'s A7 centers deactivated; iteration counts printed (pool members never deleted, D-38)',
  fn: async (t) => {
    try {
      assert(fixtureAtStart04, 'start snapshot missing');
      assertEquals(await fixtureWallets(a07), fixtureAtStart04, 'fixture wallets unchanged');
      assert(all07.length > 0, 'A7 created centers');
      for (const q of all07) await reconciled07(`A7 end ${q.c.slug}`, q);
      for (const [race, r] of runs07) {
        const line = `A7 iterations (summary): ${race}: sampled=${r.sampled} forced=${r.forced}`;
        console.log(line);
        await t.step(line, () => {});
      }
    } finally {
      for (const c of [...opened07]) await disconnect07(c);
      const live = await a07.from('centers').select('id').like('slug', `e2e-tmp-${p07.runId}-%`).eq('is_active', true);
      assertEquals(live.error, null);
      for (const c of live.data ?? []) await deactivateCenter(a07, c.id as string);
      assertEquals(await p07.cleanup(), []);
    }
  },
});

// ===============================================================================================================
// 07-B step B6 (appended): races on the guest visit writers (AC-B2 concurrency, AC-B4 concurrent, AC-B7 SKIP LOCKED;
// spec-07b NFR lock table, Test strategy §4 (a)–(h); L only). Written after the B3/B4 code: GREEN ON ARRIVAL under
// owner ruling R-2 (P-B7). Conditions (plan-07b B6):
//   - every forced case asserts, before T1 is released, that the waiter is in T1's pg_blocking_pids AND which lock it
//     waits on (pg_locks): the advisory class-4 token lock (classid 4, objid = hashtext(center || service day),
//     objsubid 2) for the token races; the centers / visits row (tuple lock whose ctid resolves to the expected row)
//     for the row races; T1's transaction id on the idempotency_keys claim for the same-key race;
//   - forced 5 iterations per order, sampled ≥ 20; exact outcome sets and row deltas (never "no error");
//   - after every iteration the member-only part 1 SQL (PART1_MEMBER_SQL) and the part 7 SQL (PART7_SQL), scoped to
//     the case's center, return 0 mismatches, and no RPC error occurred (no 40P01);
//   - the 07-A AC-2 helper `reconciled` (all visits = debits) and the 05 `reconcile05` are never used at a guest center;
//   - one throwaway center per case (never shared with the 05 / 07-A races, whose per-iteration checks count every
//     visit of their center); a non-vacuity control proves part 1 / part 7 report planted mismatches.
// PART1_MEMBER_SQL and PART7_SQL are the CANONICAL texts (N-5): B12 session B copies them verbatim into
// scripts/tests/volume-timing.test.sh; the only allowed difference is the per-center predicate (the lines marked
// `-- per-center`), which the all-of-dev copy drops. Data (spec-07b Test strategy §10, D-38): throwaway centers
// e2e-tmp-<runId>-<n> with the test menu; staff, center admins and members are member-pool users (+91 90000
// 6xxxx–9xxxx, never deleted); guests have no account; fixture wallets are never touched (checked at the end).

import { guestBody, type GuestSelection } from './test-utils/guest.ts';
import { setCenterActive } from './test-utils/checkin.ts';

/** Part 1 (AC-2, O-10), member visits only, one center ($1). Columns: m = mismatches (member visit without exactly one
 * −1 debit at its own membership and center; debit without its member visit; per center count(debit) ≠ count(member
 * visits); debit naming a guest visit), visits = member visits, debits = debit rows. Read-only. */
const PART1_MEMBER_SQL = `with d as (
  select e.id, e.visit_id, e.membership_id, e.center_id, e.quantity
    from public.credit_ledger e
   where e.entry_type = 'debit'
     and e.center_id = $1::uuid -- per-center
), mv as (
  select v.id, v.membership_id, v.center_id
    from public.visits v
   where v.kind = 'member'
     and v.center_id = $1::uuid -- per-center
), per_visit as (
  select mv.id,
         (select count(*) from d where d.visit_id = mv.id) as debits,
         (select count(*) from d where d.visit_id = mv.id and d.membership_id = mv.membership_id
                                   and d.center_id = mv.center_id and d.quantity = -1) as good
    from mv
), per_center as (
  select coalesce(a.center_id, b.center_id) as center_id, coalesce(a.n, 0) as visits, coalesce(b.n, 0) as debits
    from (select mv.center_id, count(*) as n from mv group by mv.center_id) a
    full join (select d.center_id, count(*) as n from d group by d.center_id) b on b.center_id = a.center_id
)
select ((select count(*) from per_visit where debits <> 1 or good <> 1)
      + (select count(*) from d where d.visit_id is null or not exists (select 1 from mv where mv.id = d.visit_id))
      + (select count(*) from per_center where visits <> debits)
      + (select count(*) from d join public.visits g on g.id = d.visit_id where g.kind = 'guest'))::int as m,
       (select count(*) from mv)::int as visits,
       (select count(*) from d)::int as debits`;

/** Part 7 (guest visits), one center ($1), counts only. r7a = guest visits with ≥ 1 credit_ledger row naming them;
 * r7b = guest visits without exactly one tea and one shake order, or with an order whose user_id is not null or whose
 * center differs; r7c = guest visits without exactly one visit.guest_created audit row (object_type visit, object_id
 * = the visit) or whose row's after->>'token_no' is not the visit's token, plus visit.guest_created rows naming no
 * guest visit; guests = guest visits. Read-only. */
const PART7_SQL = `with g as (
  select v.id, v.center_id, v.token_no
    from public.visits v
   where v.kind = 'guest'
     and v.center_id = $1::uuid -- per-center
), gc as (
  select a.object_type, a.object_id, a.after ->> 'token_no' as token_no
    from public.audit_events a
   where a.action = 'visit.guest_created'
     and a.center_id = $1::uuid -- per-center
)
select (select count(*) from g
         where exists (select 1 from public.credit_ledger e where e.visit_id = g.id))::int as r7a,
       (select count(*) from g
         where (select count(*) from public.orders o where o.visit_id = g.id and o.kind = 'tea') <> 1
            or (select count(*) from public.orders o where o.visit_id = g.id and o.kind = 'shake') <> 1
            or exists (select 1 from public.orders o
                        where o.visit_id = g.id and (o.user_id is not null or o.center_id <> g.center_id)))::int as r7b,
       ((select count(*) from g
          where (select count(*) from gc where gc.object_type = 'visit' and gc.object_id = g.id) <> 1
             or (select count(*) from gc where gc.object_type = 'visit' and gc.object_id = g.id
                                           and gc.token_no = g.token_no::text) <> 1)
      + (select count(*) from gc
          where gc.object_type <> 'visit'
             or not exists (select 1 from public.visits v where v.id = gc.object_id and v.kind = 'guest')))::int as r7c,
       (select count(*) from g)::int as guests`;

const pB = new Personas(countingClient());
const aB = pB.admin;
let seqB = 0;
const allB: QB[] = [];

// --- direct Postgres (own set; local only) ----------------------------------------------------------------------
const openedB = new Set<Client>();
async function connB(): Promise<Client> {
  const c = await connect04();
  opened04.delete(c); // owned by 07-B
  openedB.add(c);
  return c;
}
async function disconnectB(c: Client): Promise<void> {
  openedB.delete(c);
  await c.end().catch(() => {});
}
let pollB: Promise<Client> | null = null;
const pollerB = () => (pollB ??= connB());

/** Advisory waiter (token races): a backend in an `advisory` heavyweight-lock wait that T1 blocks, whose statement
 * calls `fn`, past its idempotency claim (granted RowExclusiveLock on public.idempotency_keys, xid assigned). */
const WAITER_ADVISORY_SQL = `select a.pid, a.wait_event, a.backend_xid::text as xid
     from pg_stat_activity a
    where $1::int = any (pg_blocking_pids(a.pid))
      and a.wait_event_type = 'Lock'
      and a.wait_event = 'advisory'
      and a.pid not in ($1::int, pg_backend_pid())
      and strpos(a.query, $2::text) > 0
      and a.backend_xid is not null
      and exists (select 1 from pg_locks l
                   where l.pid = a.pid and l.locktype = 'relation'
                     and l.relation = 'public.idempotency_keys'::regclass
                     and l.mode = 'RowExclusiveLock' and l.granted)
    order by a.pid`;
/** Same-key waiter (race (d)): the claim's INSERT … ON CONFLICT waits on T1's transaction (the in-progress row with the
 * same (actor, key)); no xid is assigned yet, so backend_xid is not required. */
const WAITER_IDEM_SQL = `select a.pid, a.wait_event, coalesce(a.backend_xid::text, 'none') as xid
     from pg_stat_activity a
    where $1::int = any (pg_blocking_pids(a.pid))
      and a.wait_event_type = 'Lock'
      and a.wait_event = 'transactionid'
      and a.pid not in ($1::int, pg_backend_pid())
      and strpos(a.query, $2::text) > 0
      and exists (select 1 from pg_locks l
                   where l.pid = a.pid and l.locktype = 'relation'
                     and l.relation = 'public.idempotency_keys'::regclass
                     and l.mode = 'RowExclusiveLock' and l.granted)
    order by a.pid`;
type WaitKind = 'row' | 'advisory' | 'idem';

async function matchWaiterB(pid: number, fn: string, kind: WaitKind): Promise<Waiter | null> {
  const conn = await pollerB();
  if (kind === 'row') return await matchWaiter(conn, pid, fn);
  const rows = await q04<{ pid: number; wait_event: string; xid: string }>(conn, kind === 'advisory' ? WAITER_ADVISORY_SQL : WAITER_IDEM_SQL, pid, fn);
  if (rows.length === 0) return null;
  return { pid: rows[0].pid, xid: rows[0].xid, waitEvent: rows[0].wait_event, more: rows.length - 1 };
}

/** Waits until the pending call's own session is blocked by T1 (`pid`) in the given wait kind; fails if `pending`
 * settles first or nothing is seen within 5 s. Logs pid, xid and wait_event only. */
async function waitBlockedB(pid: number, pending: Promise<unknown>, label: string, fn: string, kind: WaitKind): Promise<Waiter> {
  if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error(`harness: bad function name for waitBlockedB (${label})`);
  const settled: { done: boolean; v?: unknown } = { done: false };
  pending.then((v) => { settled.done = true; settled.v = v; }, (e) => { settled.done = true; settled.v = e; });
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (settled.done) throw new Error(`harness: call never blocked on T1 (${label} finished first: ${JSON.stringify(settled.v)?.slice(0, 200)})`);
    const w = await matchWaiterB(pid, fn, kind);
    if (w) {
      console.log(`waitBlockedB ${label} (${fn}, ${kind}): pid ${w.pid} xid ${w.xid} in pg_blocking_pids of T1 ${pid}, wait_event ${w.waitEvent}${w.more > 0 ? ` (+${w.more} more)` : ''}`);
      return w;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`harness: call never blocked on T1 (${label}: no ${fn} session in a ${kind} wait on T1 within 5 s)`);
}

/** Relations a forced row waiter may be found waiting on; the name is interpolated only from this allow-list. */
const RELB: Record<string, string> = {
  'public.centers': 'public.centers',
  'public.visits': 'public.visits',
  'public.orders': 'public.orders',
  'public.center_memberships': 'public.center_memberships',
};
type ExpectB =
  | { kind: 'row'; rel: string; rowId: string }
  | { kind: 'advisory'; centerId: string; serviceDay: string };

/** T1's granted transaction ids (top-level and subtransactions). */
async function t1Xids(t1pid: number): Promise<string[]> {
  return (await q04<{ xid: string }>(await pollerB(),
    "select transactionid::text as xid from pg_locks where pid = $1::int and locktype = 'transactionid' and granted", t1pid)).map((r) => r.xid);
}

/** Row waits (as waitedOn07, on the 07-B poller): exactly one ungranted lock (T1's transactionid or the tuple lock) and
 * exactly one tuple lock, whose relation and ctid resolve to the expected row. */
async function waitedOnRowB(w: Waiter, t1pid: number, expect: { rel: string; rowId: string }, label: string): Promise<string> {
  const conn = await pollerB();
  const t1x = await t1Xids(t1pid);
  const locks = await q04<{ locktype: string; rel: string | null; page: number | null; tuple: number | null; txid: string | null; granted: boolean }>(conn,
    `select l.locktype, case when l.relation is null then null else n.nspname || '.' || c.relname end as rel,
            l.page, l.tuple::int as tuple, l.transactionid::text as txid, l.granted
       from pg_locks l
       left join pg_class c on c.oid = l.relation
       left join pg_namespace n on n.oid = c.relnamespace
      where l.pid = $1::int and (l.locktype = 'tuple' or not l.granted)`, w.pid);
  const desc = JSON.stringify(locks);
  const waiting = locks.filter((l) => !l.granted);
  const tuples = locks.filter((l) => l.locktype === 'tuple');
  assertEquals(waiting.length, 1, `${label}: the waiter waits on exactly one lock (${desc})`);
  assertEquals(tuples.length, 1, `${label}: the waiter holds or awaits exactly one tuple lock (${desc})`);
  const wl = waiting[0];
  if (wl.locktype === 'transactionid') {
    assert(wl.txid !== null && t1x.includes(wl.txid), `${label}: the awaited transaction ${wl.txid} is T1's (T1 holds ${JSON.stringify(t1x)}; ${desc})`);
  } else {
    assertEquals(wl.locktype, 'tuple', `${label}: the ungranted lock is a transactionid or a tuple lock (${desc})`);
  }
  const tl = tuples[0];
  const relName = RELB[tl.rel ?? ''];
  assert(relName, `${label}: the waited row is in a known relation (got ${tl.rel}; ${desc})`);
  const rows = await q04<{ id: string }>(conn, `select id::text as id from ${relName} where ctid = $1::tid`, `(${tl.page},${tl.tuple})`);
  const rowId = rows[0]?.id ?? 'none';
  const line = `pg_locks: waits on ${tl.rel} row ${rowId} (ctid (${tl.page},${tl.tuple}); ungranted ${wl.locktype}` +
    `${wl.locktype === 'transactionid' ? ` = T1 xid ${wl.txid}` : ''}; T1 xids ${t1x.join(',')})`;
  console.log(`waitedOnRowB ${label}: ${line}`);
  assertEquals([tl.rel, rowId], [expect.rel, expect.rowId], `${label}: the blocked call waits on the expected row [${line}]`);
  return line;
}

/** Advisory waits: the waiter's only ungranted lock is the class-4 token lock of (center, service day) — classid 4,
 * objid = hashtext(center_id || service_day) as oid, objsubid 2 (two-int form) — and T1 holds that very lock. */
async function waitedOnAdvisoryB(w: Waiter, t1pid: number, expect: { centerId: string; serviceDay: string }, label: string): Promise<string> {
  const conn = await pollerB();
  const [{ objid }] = await q04<{ objid: string }>(conn,
    'select (pg_catalog.hashtext($1::text || $2::text))::oid::text as objid', expect.centerId, expect.serviceDay);
  const locks = await q04<{ locktype: string; classid: string | null; objid: string | null; objsubid: number | null }>(conn,
    `select l.locktype, l.classid::text as classid, l.objid::text as objid, l.objsubid::int as objsubid
       from pg_locks l where l.pid = $1::int and not l.granted`, w.pid);
  const desc = JSON.stringify(locks);
  assertEquals(locks, [{ locktype: 'advisory', classid: '4', objid, objsubid: 2 }],
    `${label}: the waiter waits on exactly the class-4 token lock of (center, ${expect.serviceDay}) (${desc})`);
  const [{ held }] = await q04<{ held: boolean }>(conn,
    `select exists (select 1 from pg_locks l where l.pid = $1::int and l.locktype = 'advisory' and l.classid = 4
                      and l.objid::text = $2::text and l.objsubid = 2 and l.granted) as held`, t1pid, objid);
  assertEquals(held, true, `${label}: T1 holds the class-4 token lock the waiter waits on (objid ${objid})`);
  const line = `pg_locks: waits on advisory (4, ${objid}, objsubid 2) held by T1 ${t1pid}`;
  console.log(`waitedOnAdvisoryB ${label}: ${line}`);
  return line;
}

/** Forced order: T1 runs `first` (uncommitted, its result decides `expect`); `second` (PostgREST) must be seen in T1's
 * pg_blocking_pids past its claim and waiting on the expected lock before T1 commits; afterwards the stored
 * idempotency row's xmin is the waiter's xid (waiterProof: the answer comes from the blocked execution). */
async function forcedB<T>(
  label: string,
  first: (t1: Client) => Promise<T>,
  second: QCall | CheckInArgs,
  fn: string,
  expect: (t1Result: T) => ExpectB,
  between?: (t1: Client) => Promise<void>,
): Promise<{ t1: T; r: Rpc; ev: string }> {
  const s0 = await dbStats(await pollerB());
  const t1 = await openT1();
  let b1!: T;
  let r!: Rpc;
  let w!: Waiter;
  let on!: string;
  try {
    b1 = await first(t1.conn);
    const e = expect(b1);
    const pending = isQCall(second) ? viaB(second) : checkInB(second);
    w = await waitBlockedB(t1.pid, pending, label, fn, e.kind);
    on = e.kind === 'row' ? await waitedOnRowB(w, t1.pid, e, label) : await waitedOnAdvisoryB(w, t1.pid, e, label);
    waitersB++;
    if (between) await between(t1.conn);
    await t1.commit();
    r = await pending;
  } finally {
    await t1.close();
  }
  assertSentOnce(claimOf(second).key, label);
  const ev = `${await waiterProof(await pollerB(), w, claimOf(second), s0, label, r.error ?? r.data)}; ${on}`;
  proofsB.push(`${label}: ${ev}`);
  return { t1: b1, r, ev };
}

// --- calls --------------------------------------------------------------------------------------------------------
/** queue_create_guest_visit as queue-action calls it (request hash = queueRequestHash of the 7-key guest body). */
async function guestB(actor: string, q: QB, sel: GuestSelection = {}, key: string = crypto.randomUUID()): Promise<QCall> {
  const body = guestBody(q.c, sel, { idempotencyKey: key });
  const h = await queueRequestHash(body);
  return {
    fn: 'queue_create_guest_visit', key,
    rpc: {
      p_actor: actor, p_request_id: key, p_request_hash: h, p_center_id: q.c.id, p_tea_flavor_id: body.teaFlavorId,
      p_surprise: body.surprise, p_temperature_id: body.temperatureId, p_shake_id: body.shakeId,
    },
    sql: 'select public.queue_create_guest_visit($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, $6::boolean, $7::uuid, $8::uuid) as r',
    params: [actor, key, h, q.c.id, body.teaFlavorId, body.surprise, body.temperatureId, body.shakeId],
  };
}
/** admin_set_center_active(false) by the platform admin, as a QCall (so it can be the forced waiter). */
async function deactivateB(pa: string, centerId: string, key: string = crypto.randomUUID()): Promise<QCall> {
  const h = await sha256Hex(`${key}-deactivate`);
  return {
    fn: 'admin_set_center_active', key,
    rpc: { p_actor: pa, p_request_id: key, p_request_hash: h, p_center_id: centerId, p_active: false, p_reason: 'E2E 07-B race' },
    sql: SET_ACTIVE_SQL, params: [pa, key, h, centerId],
  };
}
// #76: real Promises, each sent once.
const viaB = (c: QCall): Promise<Rpc> => Promise.resolve(aB.rpc(c.fn, c.rpc)) as Promise<Rpc>;
const checkInB = (a: CheckInArgs): Promise<Rpc> => Promise.resolve(aB.rpc('member_check_in', a)) as Promise<Rpc>;

const GUEST_OK_KEYS = ['acceptedAt', 'centerId', 'ok', 'serviceDay', 'shake', 'tea', 'tokenNo', 'visitId'];
/** A guest 200 body (spec AC-B1): exactly its keys, this center, tea queued, shake locked. Returns it as a visit. */
// deno-lint-ignore no-explicit-any
function guestOk(b: any, q: QB, label: string): QV & { serviceDay: string } {
  assertEquals(b?.ok, true, `${label}: guest accepted (${JSON.stringify(b)?.slice(0, 200)})`);
  assertEquals(Object.keys(b).sort(), GUEST_OK_KEYS, `${label}: guest body keys`);
  assertEquals([b.centerId, b.tea.state, b.shake.state, Number.isInteger(b.tokenNo)], [q.c.id, 'queued', 'locked', true], `${label}: guest body`);
  return { visitId: b.visitId, teaId: b.tea.orderId, shakeId: b.shake.orderId, tokenNo: b.tokenNo, userId: '', membershipId: '', serviceDay: b.serviceDay };
}

// --- data -----------------------------------------------------------------------------------------------------------
type QB = {
  c: CheckinCenter; s1: string; s2: string; ca: string | null;
  members: string[]; guests: string[]; tokens: Map<string, number[]>;
};

async function qbCenter(opts: { ca?: boolean } = {}): Promise<QB> {
  const c = await checkinCenter(pB);
  const s1 = (await pB.poolMember({ role: 'staff', centerId: c.id })).id;
  const s2 = (await pB.poolMember({ role: 'staff', centerId: c.id })).id;
  const ca = opts.ca ? (await pB.poolMember({ role: 'center_admin', centerId: c.id })).id : null;
  const q: QB = { c, s1, s2, ca, members: [], guests: [], tokens: new Map() };
  allB.push(q);
  return q;
}
async function setTzB(centerId: string, tz: string): Promise<void> {
  const u = await aB.from('centers').update({ timezone: tz }).eq('id', centerId);
  assertEquals(u.error, null, `setup: timezone ${tz}`);
}

/** Fresh pool member with a membership + own grant at q, no visit. */
async function mB(pa: string, q: QB, credits: number): Promise<{ userId: string; membershipId: string }> {
  const u = await pB.poolMember();
  const r = await rpc03(aB, 'admin_create_or_attach_member', pa, {
    p_center_id: q.c.id, p_phone_e164: u.phone, p_display_name: u.displayName, p_consent: true,
    p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
  });
  assertEquals([r.error, r.data?.ok], [null, true], 'setup: pool member attached');
  const ms = r.data.membershipId as string;
  const g = await grant03(aB, pa, ms, credits, `E2E-B6-${pB.runId}-${++seqB}`);
  assertEquals([g.error, g.data?.ok], [null, true], 'setup: own grant');
  await assertNoActiveVisit(aB, u.id, q.c.id); // H-2 / O-5
  return { userId: u.id, membershipId: ms };
}

/** Records accepted bodies (guest or member) and their tokens. */
// deno-lint-ignore no-explicit-any
function accept(q: QB, b: any, kind: 'guest' | 'member'): void {
  (kind === 'guest' ? q.guests : q.members).push(b.visitId as string);
  q.tokens.set(b.serviceDay as string, [...(q.tokens.get(b.serviceDay as string) ?? []), b.tokenNo as number]);
}
/** Every service day's tokens at q (guests and members together, D-46 amended) are exactly 1..n. */
function assertGaplessB(q: QB, label: string): void {
  for (const [day, ts] of q.tokens) {
    assertEquals([...ts].sort((x, y) => x - y), Array.from({ length: ts.length }, (_, i) => i + 1), `${label}: tokens on ${day} = 1..${ts.length} (shared sequence, no duplicate, no gap)`);
  }
}

/** Guest created in setup through the real writer (not under test). */
async function gB(staff: string, q: QB): Promise<QV & { serviceDay: string }> {
  const r = await viaB(await guestB(staff, q));
  assertEquals(r.error, null, 'setup guest: no RPC error');
  const v = guestOk(r.data, q, 'setup guest');
  accept(q, r.data, 'guest');
  return v;
}
/** Staff cancel (no refund) through the real writer: frees a member for the next check-in. */
async function endB(staff: string, visitId: string): Promise<void> {
  const r = await viaB(await cancel16(staff, visitId, false));
  assertEquals([r.error, r.data?.ok], [null, true], 'setup: staff cancel (no refund)');
}

type SnapB = {
  visits: number; guests: number; orders: number; ledger: number; debits: number; adjustments: number;
  guestCreated: number; adv: number; cancelled: number; dayClosed: number; adjusted: number; notes: number; idem: number;
};
const ZEROB: SnapB = { visits: 0, guests: 0, orders: 0, ledger: 0, debits: 0, adjustments: 0, guestCreated: 0, adv: 0, cancelled: 0, dayClosed: 0, adjusted: 0, notes: 0, idem: 0 };
async function snapB(centerId: string, actors: string[]): Promise<SnapB> {
  const [s] = await q04<SnapB>(await pollerB(), `select
      (select count(*) from public.visits where center_id = $1::uuid)::int as visits,
      (select count(*) from public.visits where center_id = $1::uuid and kind = 'guest')::int as guests,
      (select count(*) from public.orders where center_id = $1::uuid)::int as orders,
      (select count(*) from public.credit_ledger where center_id = $1::uuid)::int as ledger,
      (select count(*) from public.credit_ledger where center_id = $1::uuid and entry_type = 'debit')::int as debits,
      (select count(*) from public.credit_ledger where center_id = $1::uuid and entry_type = 'adjustment')::int as adjustments,
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'visit.guest_created')::int as "guestCreated",
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'order.advanced')::int as adv,
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'visit.cancelled')::int as cancelled,
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'visit.day_closed')::int as "dayClosed",
      (select count(*) from public.audit_events where center_id = $1::uuid and action = 'credit.adjusted')::int as adjusted,
      (select count(*) from public.credit_ledger_notes where center_id = $1::uuid)::int as notes,
      (select count(*) from public.idempotency_keys where actor_id::text = any (pg_catalog.string_to_array($2::text, ',')))::int as idem`,
    centerId, actors.join(','));
  return s;
}
async function deltaB(before: SnapB, centerId: string, actors: string[], exp: Partial<SnapB>, label: string): Promise<void> {
  const after = await snapB(centerId, actors);
  const d = Object.fromEntries(Object.keys(ZEROB).map((k) => [k, after[k as keyof SnapB] - before[k as keyof SnapB]]));
  assertEquals(d, { ...ZEROB, ...exp }, `${label}: row deltas`);
}

/** Part 1 (member-only) + part 7 over q's center: 0 mismatches each; member visits = q.members, guest visits = q.guests
 * (the accepted calls); every member visit has its debit; tokens gapless per day. */
async function reconciledB(label: string, q: QB): Promise<void> {
  const conn = await pollerB();
  const [p1] = await q04<{ m: number; visits: number; debits: number }>(conn, PART1_MEMBER_SQL, q.c.id);
  assertEquals(p1, { m: 0, visits: q.members.length, debits: q.members.length }, `${label}: part 1 (member visits) 0 mismatches`);
  const [p7] = await q04<{ r7a: number; r7b: number; r7c: number; guests: number }>(conn, PART7_SQL, q.c.id);
  assertEquals(p7, { r7a: 0, r7b: 0, r7c: 0, guests: q.guests.length }, `${label}: part 7 (7a, 7b, 7c) 0 mismatches`);
  const ids = await q04<{ id: string; kind: string }>(conn, 'select id::text as id, kind::text as kind from public.visits where center_id = $1::uuid', q.c.id);
  assertEquals(ids.filter((x) => x.kind === 'member').map((x) => x.id).sort(), [...q.members].sort(), `${label}: member visits = the accepted check-ins`);
  assertEquals(ids.filter((x) => x.kind === 'guest').map((x) => x.id).sort(), [...q.guests].sort(), `${label}: guest visits = the accepted guest creates`);
  assertGaplessB(q, label);
}

// --- iteration counts for the verifier ---------------------------------------------------------------------------
const runsB = new Map<string, { sampled: number; forced: number; outcomes: Record<string, number> }>();
function itB(race: string, mode: 'sampled' | 'forced', outcome: string): void {
  const r = runsB.get(race) ?? { sampled: 0, forced: 0, outcomes: {} };
  r[mode]++;
  r.outcomes[`${mode}: ${outcome}`] = (r.outcomes[`${mode}: ${outcome}`] ?? 0) + 1;
  runsB.set(race, r);
}
let waitersB = 0;
let skipLockedB = 0;
let dl0B: DbStats | null = null;
const proofsB: string[] = [];
async function resetB(): Promise<void> {
  waitersB = 0;
  skipLockedB = 0;
  proofsB.length = 0;
  dl0B = await dbStats(await pollerB());
}
/** Prints and asserts the iteration counts (also as a t.step name: the junit reporter drops console.log), with the
 * pg_stat_database deadlock delta of the case (reported; the per-call no-error checks are the 40P01 proof). */
async function reportB(
  t: Deno.TestContext, race: string,
  want: { sampled?: number; forced?: number; waiters?: number; skipLocked?: number },
): Promise<void> {
  const r = runsB.get(race) ?? { sampled: 0, forced: 0, outcomes: {} };
  const seen = { waiters: waitersB, skipLocked: skipLockedB };
  waitersB = 0;
  skipLockedB = 0;
  const s1 = await dbStats(await pollerB());
  const wantWaiters = want.waiters ?? want.forced ?? 0;
  const wantSkip = want.skipLocked ?? 0;
  const line = `B6 iterations: ${race}: sampled=${r.sampled} forced=${r.forced}; waiter seen in pg_blocking_pids (pg_locks row checked) before T1 commit ${seen.waiters}/${wantWaiters}` +
    (wantSkip ? `; SKIP LOCKED never in pg_blocking_pids ${seen.skipLocked}/${wantSkip}` : '') +
    `; deadlocks +${dl0B ? s1.deadlocks - dl0B.deadlocks : '?'}; outcomes=${JSON.stringify(r.outcomes)}`;
  console.log(line);
  await t.step(line, () => {});
  for (const p of proofsB.splice(0)) await t.step(`B6 waiter proof: ${p}`, () => {});
  assertEquals({ sampled: r.sampled, forced: r.forced, waiters: seen.waiters, skipLocked: seen.skipLocked },
    { sampled: want.sampled ?? 0, forced: want.forced ?? 0, waiters: wantWaiters, skipLocked: wantSkip }, `${race}: iteration counts`);
}

/** SKIP LOCKED proof (as closeStaleNotBlocked, on 07-B connections): close_stale_visits() on a second session
 * (lock_timeout 3 s) while T1 holds the guest visit row; T1 never appears in its pg_blocking_pids. */
async function closeStaleNotBlockedB(t1pid: number, label: string): Promise<number> {
  const s2 = await connB();
  try {
    await s2.queryArray("set lock_timeout = '3s'");
    const [{ pid }] = await q04<{ pid: number }>(s2, 'select pg_backend_pid() as pid');
    const t0 = Date.now();
    let settled = false;
    let blocked = false;
    let samples = 0;
    const p = closeStale(s2).finally(() => { settled = true; });
    while (!settled) {
      const [row] = await q04<{ b: boolean }>(await pollerB(), 'select $1::int = any (pg_blocking_pids($2::int)) as b', t1pid, pid);
      samples++;
      if (row?.b) blocked = true;
      await new Promise((r) => setTimeout(r, 5));
    }
    const n = await p;
    console.log(`closeStaleNotBlockedB ${label}: pid ${pid} returned ${n} in ${Date.now() - t0} ms; ${samples} pg_blocking_pids samples, T1 ${t1pid} seen: ${blocked}`);
    assertEquals(blocked, false, `${label}: close_stale_visits never in a lock wait on T1 (SKIP LOCKED on the guest visit)`);
    skipLockedB++;
    return n;
  } finally {
    await disconnectB(s2);
  }
}

/** Stale guest visit at q (timezone trick, 05 §8): q moves to Pacific/Pago_Pago, a guest is created, every other stale
 * visit is flushed, then q moves to Pacific/Kiritimati (always a later date), so the guest's service_day is past. */
async function staleGuestB(q: QB, startTea = false): Promise<QV & { serviceDay: string }> {
  await setTzB(q.c.id, 'Pacific/Pago_Pago');
  const v = await gB(q.s1, q);
  if (startTea) await rpcAdvance(aB, q.s1, v.teaId, 'queued'); // 11 A5: started while current (FIFO), owner s1
  const flushed = await closeStale(await pollerB());
  if (flushed > 0) console.log(`B6 flush: close_stale_visits closed ${flushed} stale visit(s) of earlier cases/files before the stale setup`);
  await setTzB(q.c.id, 'Pacific/Kiritimati');
  const [{ stale }] = await q04<{ stale: boolean }>(await pollerB(),
    `select v.service_day < private.service_day(c.timezone, pg_catalog.now()) as stale
       from public.visits v join public.centers c on c.id = v.center_id where v.id = $1::uuid`, v.visitId);
  assertEquals(stale, true, 'setup: the guest visit is stale');
  return v;
}

const VISIT = (visitId: string): ExpectB => ({ kind: 'row', rel: 'public.visits', rowId: visitId });
const CENTER = (centerId: string): ExpectB => ({ kind: 'row', rel: 'public.centers', rowId: centerId });
// deno-lint-ignore no-explicit-any
const TOKEN_LOCK = (q: QB) => (b: any): ExpectB => ({ kind: 'advisory', centerId: q.c.id, serviceDay: b.serviceDay as string });

// --- non-vacuity control --------------------------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: part 1 / part 7 SQL report a planted mismatch',
  fn: async (t) => {
    const q = await qbCenter();
    const c = await connB();
    // deno-lint-ignore no-explicit-any
    const run = async (sql: string): Promise<any> => (await q04(c, sql, q.c.id))[0];
    const visitSql = (kind: 'member' | 'guest', token: number) =>
      `insert into public.visits (id, kind, membership_id, user_id, center_id, service_day, token_no, status, request_id)
       values ($1::uuid, '${kind}', ${kind === 'member' ? 'gen_random_uuid(), gen_random_uuid()' : 'null, null'}, $2::uuid,
               current_date, ${token}, 'active', gen_random_uuid())`;
    const teaSql = `insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                      temperature_id, temperature_code, temperature_label, surprise, queued_at)
                    values ($1::uuid, null, $2::uuid, 'tea', 'queued', $3::uuid, 'ginger', 'Ginger', $4::uuid, 'hot', 'Hot', false, now())`;
    const shakeSql = `insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise)
                      values ($1::uuid, null, $2::uuid, 'shake', 'locked', $3::uuid, 'vanilla', 'Vanilla', false)`;
    const auditSql = (token: number) =>
      `insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, after)
       values ($3::uuid, 'staff', 'visit.guest_created', 'visit', $1::uuid, $2::uuid, jsonb_build_object('kind', 'guest', 'token_no', ${token}))`;
    const guest = async (token: number, parts: { tea: boolean; shake: boolean; audit: boolean }): Promise<string> => {
      const id = crypto.randomUUID();
      await c.queryObject(visitSql('guest', token), [id, q.c.id]);
      if (parts.tea) await c.queryObject(teaSql, [id, q.c.id, q.c.items.ginger, q.c.items.hot]);
      if (parts.shake) await c.queryObject(shakeSql, [id, q.c.id, q.c.items.vanilla]);
      if (parts.audit) await c.queryObject(auditSql(token), [id, q.c.id, q.s1]);
      return id;
    };
    const lines: string[] = [];
    // deno-lint-ignore no-explicit-any
    const planted = async (name: string, plant: () => Promise<void>, check: (p1: any, p7: any) => void) => {
      await c.queryArray('savepoint plant');
      await plant();
      const p1 = await run(PART1_MEMBER_SQL);
      const p7 = await run(PART7_SQL);
      check(p1, p7);
      lines.push(`${name}: part 1 ${JSON.stringify(p1)}, part 7 ${JSON.stringify(p7)}`);
      await c.queryArray('rollback to savepoint plant');
    };
    try {
      await c.queryArray('begin');
      await c.queryArray('set local session_replication_role = replica');
      const [{ role }] = await q04<{ role: string }>(c, 'select current_setting($1) as role', 'session_replication_role');
      assertEquals(role, 'replica', 'control: triggers (and the deferred visit checks) are off for the planted rows');
      assertEquals([await run(PART1_MEMBER_SQL), await run(PART7_SQL)],
        [{ m: 0, visits: 0, debits: 0 }, { r7a: 0, r7b: 0, r7c: 0, guests: 0 }], 'control: the fresh center starts clean');
      await planted('member visit without its debit', async () => {
        await c.queryObject(visitSql('member', 9901), [crypto.randomUUID(), q.c.id]);
      }, (p1, p7) => {
        assert(p1.m >= 1, `control: part 1 reports a member visit without its debit (${JSON.stringify(p1)})`);
        assertEquals([p1.visits, p1.debits], [1, 0], 'control: part 1 counts the planted member visit');
        assertEquals(p7, { r7a: 0, r7b: 0, r7c: 0, guests: 0 }, 'control: part 7 ignores member visits');
      });
      await planted('guest visit without its shake', async () => {
        await guest(9902, { tea: true, shake: false, audit: true });
      }, (p1, p7) => {
        assertEquals(p7, { r7a: 0, r7b: 1, r7c: 0, guests: 1 }, 'control: 7b reports a guest visit without its shake');
        assertEquals(p1, { m: 0, visits: 0, debits: 0 }, 'control: part 1 ignores guest visits');
      });
      await planted('guest visit with a ledger row', async () => {
        const id = await guest(9903, { tea: true, shake: true, audit: true });
        await c.queryObject(
          `insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id)
           values (gen_random_uuid(), gen_random_uuid(), $2::uuid, 'debit', -1, $1::uuid)`, [id, q.c.id]);
      }, (p1, p7) => {
        assertEquals(p7, { r7a: 1, r7b: 0, r7c: 0, guests: 1 }, 'control: 7a reports a ledger row naming a guest visit');
        assert(p1.m >= 1, `control: part 1 reports a debit naming a guest visit (${JSON.stringify(p1)})`);
      });
      await planted('guest visit without its audit row', async () => {
        await guest(9904, { tea: true, shake: true, audit: false });
      }, (_p1, p7) => {
        assertEquals(p7, { r7a: 0, r7b: 0, r7c: 1, guests: 1 }, 'control: 7c reports a guest visit without its visit.guest_created row');
      });
      await planted('visit.guest_created row naming no guest visit', async () => {
        await c.queryObject(auditSql(9905), [crypto.randomUUID(), q.c.id, q.s1]);
      }, (_p1, p7) => {
        assertEquals(p7, { r7a: 0, r7b: 0, r7c: 1, guests: 0 }, 'control: 7c reports an orphaned visit.guest_created row');
      });
      await planted('guest audit row with another token', async () => {
        const id = await guest(9906, { tea: true, shake: true, audit: false });
        await c.queryObject(auditSql(9907), [id, q.c.id, q.s1]);
      }, (_p1, p7) => {
        assertEquals(p7, { r7a: 0, r7b: 0, r7c: 1, guests: 1 }, 'control: 7c reports a visit.guest_created row naming another token');
      });
    } finally {
      await c.queryArray('rollback').catch(() => {});
      await disconnectB(c);
    }
    assertEquals([await run2(PART1_MEMBER_SQL, q.c.id), await run2(PART7_SQL, q.c.id)],
      [{ m: 0, visits: 0, debits: 0 }, { r7a: 0, r7b: 0, r7c: 0, guests: 0 }], 'control: everything planted was rolled back');
    for (const l of lines) await t.step(`B6 non-vacuity: ${l}`, () => {});
  },
});
// deno-lint-ignore no-explicit-any
async function run2(sql: string, centerId: string): Promise<any> {
  return (await q04(await pollerB(), sql, centerId))[0];
}

// --- (a) guest ∥ guest (different keys) -----------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: (a) guest ∥ guest forced (waiter on advisory class 4)',
  fn: (t) => withPlatformAdmin(aB, async () => {
    await resetB();
    const race = '(a) guest vs guest forced';
    const q = await qbCenter();
    const actors = [q.s1, q.s2];
    for (let i = 0; i < FORCED; i++) {
      const label = `${race} iteration ${i}`;
      const before = await snapB(q.c.id, actors);
      const [c1, c2] = [await guestB(q.s1, q), await guestB(q.s2, q, { tea: 'lemon', temperature: 'warm', shake: 'mango' })];
      const f = await forcedB(label, (t) => viaConn(t, c1), c2, 'queue_create_guest_visit', TOKEN_LOCK(q));
      noErr([f.r], label);
      const g1 = guestOk(f.t1, q, `${label} T1`);
      const g2 = guestOk(f.r.data, q, `${label} waiter [${f.ev}]`);
      assertEquals([g2.serviceDay, g2.tokenNo], [g1.serviceDay, g1.tokenNo + 1], `${label}: the waiter takes the next token after T1's commit`);
      accept(q, f.t1, 'guest');
      accept(q, f.r.data, 'guest');
      await deltaB(before, q.c.id, actors, { visits: 2, guests: 2, orders: 4, guestCreated: 2, idem: 2 }, label);
      itB(race, 'forced', 'T1 n, waiter n+1');
      await reconciledB(label, q);
    }
    await reportB(t, race, { forced: FORCED });
  }),
});

Deno.test({
  ...T04,
  name: '07-B races: (a) sampled 20',
  fn: (t) => withPlatformAdmin(aB, async () => {
    await resetB();
    const race = '(a) guest vs guest sampled';
    const q = await qbCenter();
    const actors = [q.s1, q.s2];
    for (let i = 0; i < L; i++) {
      const label = `${race} iteration ${i}`;
      const before = await snapB(q.c.id, actors);
      const rs = await Promise.all([viaB(await guestB(q.s1, q)), viaB(await guestB(q.s2, q, { surprise: true }))]);
      noErr(rs, label);
      const [g1, g2] = [guestOk(rs[0].data, q, `${label} s1`), guestOk(rs[1].data, q, `${label} s2`)];
      assert(g1.visitId !== g2.visitId, `${label}: 2 visits`);
      if (g1.serviceDay === g2.serviceDay) {
        assertEquals(Math.abs(g1.tokenNo - g2.tokenNo), 1, `${label}: distinct consecutive tokens (${g1.tokenNo}, ${g2.tokenNo})`);
      }
      accept(q, rs[0].data, 'guest');
      accept(q, rs[1].data, 'guest');
      await deltaB(before, q.c.id, actors, { visits: 2, guests: 2, orders: 4, guestCreated: 2, idem: 2 }, label);
      itB(race, 'sampled', g1.tokenNo < g2.tokenNo ? 's1 first' : 's2 first');
      await reconciledB(label, q);
    }
    await reportB(t, race, { sampled: L });
  }),
});

// --- (b) guest ∥ member_check_in (same center, same day: one token sequence) ------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: (b) guest ∥ member_check_in forced, both ways',
  fn: (t) => withPlatformAdmin(aB, async (pa) => {
    await resetB();
    const race = '(b) guest vs member check-in forced';
    const q = await qbCenter();
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'guest first' : 'check-in first';
      const label = `${race} (${way}) iteration ${i}`;
      const m = await mB(pa, q, 1);
      const actors = [q.s1, m.userId];
      const before = await snapB(q.c.id, actors);
      const cg = await guestB(q.s1, q);
      const ci = await ciArgs(m.userId, q.c);
      // deno-lint-ignore no-explicit-any
      let gBody: any, mBody: any;
      if (way === 'guest first') {
        const f = await forcedB(label, (t) => viaConn(t, cg), ci, 'member_check_in', TOKEN_LOCK(q));
        noErr([f.r], label);
        [gBody, mBody] = [f.t1, f.r.data];
        assertEquals([mBody.ok, mBody.serviceDay, mBody.tokenNo], [true, gBody.serviceDay, gBody.tokenNo + 1], `${label}: check-in after the guest takes the next token [${f.ev}]`);
      } else {
        const f = await forcedB(label, (t) => checkInOn(t, ci), cg, 'queue_create_guest_visit', TOKEN_LOCK(q));
        noErr([f.r], label);
        [gBody, mBody] = [f.r.data, f.t1];
        assertEquals([gBody.ok, gBody.serviceDay, gBody.tokenNo], [true, mBody.serviceDay, mBody.tokenNo + 1], `${label}: guest after the check-in takes the next token [${f.ev}]`);
      }
      guestOk(gBody, q, label);
      assertEquals([mBody.ok, mBody.balance], [true, 0], `${label}: check-in accepted, 1 credit debited`);
      accept(q, gBody, 'guest');
      accept(q, mBody, 'member');
      await deltaB(before, q.c.id, actors, { visits: 2, guests: 1, orders: 4, ledger: 1, debits: 1, guestCreated: 1, idem: 2 }, label);
      itB(race, 'forced', way);
      await reconciledB(label, q);
    }
    await reportB(t, race, { forced: 2 * FORCED });
  }),
});

Deno.test({
  ...T04,
  name: '07-B races: (b) sampled 10 + 10 → tokens 1..20, 10 debits',
  fn: (t) => withPlatformAdmin(aB, async (pa) => {
    await resetB();
    const race = '(b) guest vs member check-in sampled (10 + 10 at once)';
    const q = await qbCenter();
    // Ten members, one credit per burst; after each burst their visits are staff-cancelled (no refund) so they can
    // check in again. Burst 0 runs on the fresh center: tokens 1..20; burst k continues the day's sequence.
    const members: { userId: string; membershipId: string }[] = [];
    for (let j = 0; j < 10; j++) members.push(await mB(pa, q, L));
    const actors = [q.s1, q.s2, ...members.map((m) => m.userId)];
    for (let i = 0; i < L; i++) {
      const label = `${race} burst ${i}`;
      const before = await snapB(q.c.id, actors);
      const calls: Promise<Rpc>[] = [];
      for (let j = 0; j < 10; j++) {
        calls.push(viaB(await guestB(j % 2 === 0 ? q.s1 : q.s2, q)));
        calls.push(checkInB(await ciArgs(members[j].userId, q.c)));
      }
      const rs = await Promise.all(calls);
      noErr(rs, label);
      const bodies = rs.map((r) => r.data);
      const guests = bodies.filter((_, k) => k % 2 === 0);
      const checkins = bodies.filter((_, k) => k % 2 === 1);
      guests.forEach((b, k) => guestOk(b, q, `${label} guest ${k}`));
      checkins.forEach((b, k) => assertEquals([b.ok, b.balance], [true, L - i - 1], `${label} check-in ${k}: accepted, 1 credit debited`));
      const tokens = bodies.map((b) => `${b.serviceDay}#${b.tokenNo}`);
      assertEquals(new Set(tokens).size, 20, `${label}: 20 distinct tokens`);
      const days = new Set(bodies.map((b) => b.serviceDay as string));
      const prior = days.size === 1 ? (q.tokens.get([...days][0])?.length ?? 0) : -1;
      guests.forEach((b) => accept(q, b, 'guest'));
      checkins.forEach((b) => accept(q, b, 'member'));
      if (prior >= 0) {
        assertEquals(bodies.map((b) => b.tokenNo as number).sort((x, y) => x - y), Array.from({ length: 20 }, (_, k) => prior + k + 1),
          `${label}: tokens ${prior + 1}..${prior + 20}${i === 0 ? ' (= 1..20 on the fresh center)' : ''}, gapless`);
      }
      await deltaB(before, q.c.id, actors, { visits: 20, guests: 10, orders: 40, ledger: 10, debits: 10, guestCreated: 10, idem: 20 }, `${label}: 10 debits, 0 ledger rows on guests`);
      await reconciledB(label, q);
      const firstFive = bodies.map((b, k) => ({ k, t: b.tokenNo as number })).sort((x, y) => x.t - y.t).slice(0, 5)
        .filter((x) => x.k % 2 === 0).length;
      itB(race, 'sampled', `20 accepted; guests among the first 5 tokens: ${firstFive}`);
      for (const b of checkins) await endB(q.s2, b.visitId as string);
    }
    await reportB(t, race, { sampled: L });
  }),
});

// --- (c) same key + same body ×5 ---------------------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: (c) same key ×5',
  fn: (t) => withPlatformAdmin(aB, async () => {
    await resetB();
    const race = '(c) same key x5';
    const q = await qbCenter();
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const before = await snapB(q.c.id, [q.s1]);
      const c = await guestB(q.s1, q, i % 2 === 1 ? { surprise: true } : {});
      const rs = await Promise.all(Array.from({ length: 5 }, () => viaB(c)));
      noErr(rs, label);
      const b = rs[0].data;
      guestOk(b, q, label);
      for (const r of rs) assertEquals(r.data, b, `${label}: identical bodies`);
      accept(q, b, 'guest');
      await deltaB(before, q.c.id, [q.s1], { visits: 1, guests: 1, orders: 2, guestCreated: 1, idem: 1 }, `${label}: 1 visit`);
      itB(race, 'sampled', i % 2 === 1 ? 'surprise: identical x5' : 'identical x5');
      await reconciledB(label, q);
    }
    await reportB(t, race, { sampled: L });
  }),
});

// --- (d) same key, different body, concurrent (waiter on idempotency_keys) ---------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: (d) same key, different body forced (waiter on idempotency_keys)',
  fn: (t) => withPlatformAdmin(aB, async () => {
    await resetB();
    const race = '(d) same key, different body';
    const q = await qbCenter();
    for (let i = 0; i < FORCED; i++) {
      const label = `${race} forced iteration ${i}`;
      const before = await snapB(q.c.id, [q.s1]);
      const key = crypto.randomUUID();
      const [cA, cB] = [await guestB(q.s1, q, {}, key), await guestB(q.s1, q, { tea: 'lemon', temperature: 'warm', shake: 'mango' }, key)];
      assert(cA.rpc.p_request_hash !== cB.rpc.p_request_hash, `${label}: the two bodies hash differently`);
      const t1 = await openT1();
      // deno-lint-ignore no-explicit-any
      let a: any;
      let r!: Rpc;
      let line = '';
      try {
        a = await viaConn(t1.conn, cA);
        const pending = viaB(cB);
        const w = await waitBlockedB(t1.pid, pending, label, 'queue_create_guest_visit', 'idem');
        // T1's own claim row (visible to T1 only) names the transaction the waiter must be waiting on.
        const [{ xmin }] = await q04<{ xmin: string }>(t1.conn,
          'select xmin::text as xmin from public.idempotency_keys where actor_id = $1::uuid and key = $2::uuid', q.s1, key);
        const t1x = await t1Xids(t1.pid);
        const locks = await q04<{ locktype: string; txid: string | null; granted: boolean }>(await pollerB(),
          `select l.locktype, l.transactionid::text as txid, l.granted from pg_locks l
            where l.pid = $1::int and (not l.granted or l.locktype in ('tuple', 'advisory'))`, w.pid);
        assertEquals(locks, [{ locktype: 'transactionid', txid: xmin, granted: false }],
          `${label}: the waiter waits only on T1's transaction ${xmin} (the in-progress idempotency_keys row of (actor, key)), no tuple or advisory lock (${JSON.stringify(locks)})`);
        assert(t1x.includes(xmin), `${label}: that transaction is T1's (${JSON.stringify(t1x)})`);
        line = `waiter pid ${w.pid} (${w.waitEvent}) waits on T1 xid ${xmin} = xmin of the idempotency_keys row (actor, key)`;
        waitersB++;
        await t1.commit();
        r = await pending;
      } finally {
        await t1.close();
      }
      assertSentOnce(key, label);
      proofsB.push(`${label}: ${line}`);
      noErr([r], label);
      guestOk(a, q, `${label} T1`);
      assertEquals(r.data, { ok: false, code: 'idempotency_conflict' }, `${label}: the other body → idempotency_conflict [${line}]`);
      accept(q, a, 'guest');
      const [{ xmin: stored }] = await q04<{ xmin: string }>(await pollerB(),
        'select xmin::text as xmin from public.idempotency_keys where actor_id = $1::uuid and key = $2::uuid', q.s1, key);
      assert(line.includes(`T1 xid ${stored} `), `${label}: the stored row is T1's (xmin ${stored})`);
      assertEquals((await viaB(cA)).data, a, `${label}: body A replays T1's answer`);
      assertEquals((await viaB(cB)).data, { ok: false, code: 'idempotency_conflict' }, `${label}: body B stays a conflict`);
      await deltaB(before, q.c.id, [q.s1], { visits: 1, guests: 1, orders: 2, guestCreated: 1, idem: 1 }, `${label}: 1 visit`);
      itB(race, 'forced', 'T1 ok, waiter idempotency_conflict');
      await reconciledB(label, q);
    }
    await reportB(t, race, { forced: FORCED });
  }),
});

// --- (e) guest ∥ admin_set_center_active(false) -------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: (e) deactivation first → center_inactive stored',
  fn: (t) => withPlatformAdmin(aB, async (pa) => {
    await resetB();
    const race = '(e) deactivation first';
    const q = await qbCenter();
    for (let i = 0; i < FORCED; i++) {
      const label = `${race} forced iteration ${i}`;
      await setCenterActive(aB, q.c.id, true);
      const before = await snapB(q.c.id, [q.s1]);
      const call = await guestB(q.s1, q);
      const [k, h] = await keyHash('deactivate-b6');
      const f = await forcedB(label,
        async (t) => assertEquals(await rpcOn(t, SET_ACTIVE_SQL, pa, k, h, q.c.id), { ok: true, centerId: q.c.id, isActive: false }, `${label}: T1 deactivates`),
        call, 'queue_create_guest_visit', () => CENTER(q.c.id));
      assertEquals([f.r.error, f.r.data], [null, CENTER_INACTIVE], `${label}: stored center_inactive [${f.ev}]`);
      assertEquals(await idemRows(q.s1, call.key), 1, `${label}: the refusal is stored`);
      await deltaB(before, q.c.id, [q.s1], { idem: 1 }, `${label}: 0 visits, orders, audit rows`);
      const replay = await viaB(call);
      assertEquals([replay.error, replay.data], [null, CENTER_INACTIVE], `${label}: same key replays identically`);
      await deltaB(before, q.c.id, [q.s1], { idem: 1 }, `${label}: replay wrote nothing`);
      assertEquals(await isActive(aB, q.c.id), false, `${label}: center inactive`);
      itB(race, 'forced', 'center_inactive stored');
      await reconciledB(label, q);
    }
    await setCenterActive(aB, q.c.id, true);
    await reportB(t, race, { forced: FORCED });
  }),
});

Deno.test({
  ...T04,
  name: '07-B races: (e) guest first → deactivation waits on centers',
  fn: (t) => withPlatformAdmin(aB, async (pa) => {
    await resetB();
    const race = '(e) guest first';
    const q = await qbCenter();
    for (let i = 0; i < FORCED; i++) {
      const label = `${race} forced iteration ${i}`;
      await setCenterActive(aB, q.c.id, true);
      const before = await snapB(q.c.id, [q.s1]);
      const call = await guestB(q.s1, q);
      const d = await deactivateB(pa, q.c.id);
      const f = await forcedB(label, (t) => viaConn(t, call), d, 'admin_set_center_active', () => CENTER(q.c.id));
      noErr([f.r], label);
      guestOk(f.t1, q, `${label} T1 guest`);
      assertEquals(f.r.data, { ok: true, centerId: q.c.id, isActive: false }, `${label}: the deactivation waited for the guest's center share lock, then committed [${f.ev}]`);
      accept(q, f.t1, 'guest');
      await deltaB(before, q.c.id, [q.s1], { visits: 1, guests: 1, orders: 2, guestCreated: 1, idem: 1 }, `${label}: guest visit created before the deactivation`);
      assertEquals(await isActive(aB, q.c.id), false, `${label}: center inactive`);
      itB(race, 'forced', 'guest created, then deactivated');
      await reconciledB(label, q);
    }
    await setCenterActive(aB, q.c.id, true);
    await reportB(t, race, { forced: FORCED });
  }),
});

// --- (f) guest advance/cancel ∥ close_stale_visits() on a stale guest visit ------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: (f) advance holds the visit → job skips it, not in pg_blocking_pids',
  fn: (t) => withPlatformAdmin(aB, async () => {
    await resetB();
    const race = '(f) staff action holds the stale guest visit';
    const q = await qbCenter();
    for (let i = 0; i < FORCED; i++) {
      const action = i % 2 === 0 ? 'advance' : 'cancel';
      const label = `${race} forced (${action}) iteration ${i}`;
      const v = await staleGuestB(q, true);
      const before = await snapB(q.c.id, [q.s1]);
      const call = action === 'advance' ? await adv16(q.s1, v.teaId, 'preparing') : await cancel16(q.s1, v.visitId, false);
      const t1 = await openT1();
      try {
        assertEquals(await viaConn(t1.conn, call),
          action === 'advance' ? advOk(v, 'tea', 'ready', false, 'active', 'ready', 'locked', q.s1) : cancelOk(v, 'cancelled', 'cancelled', null),
          `${label}: T1 ${action} (uncommitted) holds the guest visit row`);
        assertEquals(await closeStaleNotBlockedB(t1.pid, label), 0, `${label}: SKIP LOCKED → the job returns without the held visit`);
        assertEquals(await visitState(aB, v.visitId), { status: 'active', endReason: null, tea: 'preparing', shake: 'locked' }, `${label}: visit untouched by the job`);
        await t1.commit();
      } finally {
        await t1.close();
      }
      if (action === 'advance') {
        assertEquals(await closeStale(await pollerB()), 1, `${label}: after commit the job closes the stale guest visit`);
        assertEquals(await visitState(aB, v.visitId), { status: 'cancelled', endReason: 'day_closed', tea: 'cancelled', shake: 'cancelled' }, `${label}: day_closed`);
        assertEquals(await dayClosedSourcesB(v.visitId), ['schedule'], `${label}: exactly 1 day_closed row (schedule)`);
        await deltaB(before, q.c.id, [q.s1], { adv: 1, dayClosed: 1, idem: 1 }, label);
      } else {
        assertEquals(await closeStale(await pollerB()), 0, `${label}: after the committed cancel nothing is left to close`);
        assertEquals(await visitState(aB, v.visitId), { status: 'cancelled', endReason: 'staff_cancelled', tea: 'cancelled', shake: 'cancelled' }, `${label}: staff_cancelled`);
        assertEquals(await dayClosedSourcesB(v.visitId), [], `${label}: no day_closed row`);
        await deltaB(before, q.c.id, [q.s1], { cancelled: 1, idem: 1 }, label);
      }
      itB(race, 'forced', `${action} holds: job 0, then ${action === 'advance' ? '1 (day_closed)' : '0 (staff_cancelled)'}`);
      await reconciledB(label, q);
    }
    await reportB(t, race, { forced: FORCED, waiters: 0, skipLocked: FORCED });
  }),
});

Deno.test({
  ...T04,
  name: '07-B races: (f) job holds → advance waits, then visit_not_active',
  fn: (t) => withPlatformAdmin(aB, async () => {
    await resetB();
    const race = '(f) close_stale_visits holds the stale guest visit';
    const q = await qbCenter();
    for (let i = 0; i < FORCED; i++) {
      const label = `${race} forced iteration ${i}`;
      const v = await staleGuestB(q, true);
      const before = await snapB(q.c.id, [q.s1]);
      const call = await adv16(q.s1, v.teaId, 'preparing');
      const f = await forcedB(label, async (t) => assertEquals(await closeStale(t), 1, `${label}: T1 job closes the guest visit`), call,
        'queue_advance_order', () => VISIT(v.visitId));
      assertEquals([f.r.error, f.r.data], [null, notActive('cancelled', 'day_closed')], `${label}: advance waited on the visit row, then visit_not_active [${f.ev}]`);
      assertEquals(await idemRows(q.s1, call.key), 1, `${label}: stored`);
      assertEquals((await viaB(call)).data, notActive('cancelled', 'day_closed'), `${label}: replays`);
      assertEquals(await visitState(aB, v.visitId), { status: 'cancelled', endReason: 'day_closed', tea: 'cancelled', shake: 'cancelled' }, `${label}: day_closed`);
      assertEquals(await dayClosedSourcesB(v.visitId), ['schedule'], `${label}: exactly 1 day_closed row (≤ 1 close)`);
      await deltaB(before, q.c.id, [q.s1], { dayClosed: 1, idem: 1 }, label);
      itB(race, 'forced', 'job first: advance visit_not_active');
      await reconciledB(label, q);
    }
    await reportB(t, race, { forced: FORCED });
  }),
});

async function dayClosedSourcesB(visitId: string): Promise<string[]> {
  const r = await aB.from('audit_events').select('after').eq('action', 'visit.day_closed').eq('object_id', visitId);
  assertEquals(r.error, null);
  return (r.data as { after: { source: string } }[]).map((x) => x.after.source);
}

// --- (g) guest cancel ∥ guest advance ------------------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: (g) cancel ∥ advance, both ways',
  fn: (t) => withPlatformAdmin(aB, async () => {
    await resetB();
    const race = '(g) guest cancel vs guest advance';
    const q = await qbCenter();
    const actors = [q.s1, q.s2];
    for (let i = 0; i < 2 * FORCED; i++) {
      const way = i < FORCED ? 'advance first' : 'cancel first';
      const label = `${race} forced (${way}) iteration ${i}`;
      const v = await gB(q.s1, q);
      const before = await snapB(q.c.id, actors);
      const ca = await adv16(q.s1, v.teaId, 'queued');
      const cc = await cancel16(q.s2, v.visitId, false);
      if (way === 'advance first') {
        const f = await forcedB(label, (t) => viaConn(t, ca), cc, 'queue_cancel_visit', () => VISIT(v.visitId));
        noErr([f.r], label);
        assertEquals(f.t1, advOk(v, 'tea', 'preparing', false, 'active', 'preparing', 'locked', q.s1), `${label}: T1 start ok`);
        assertEquals(f.r.data, cancelOk(v, 'cancelled', 'cancelled', null), `${label}: the cancel waited on the visit row, then cancelled the rest [${f.ev}]`);
        const au = await aB.from('audit_events').select('before').eq('action', 'visit.cancelled').eq('object_id', v.visitId);
        assertEquals(au.data?.map((x) => x.before.tea_state), ['preparing'], `${label}: the cancel saw the advanced tea`);
        await deltaB(before, q.c.id, actors, { adv: 1, cancelled: 1, idem: 2 }, label);
      } else {
        const f = await forcedB(label, (t) => viaConn(t, cc), ca, ca.fn, () => VISIT(v.visitId));
        noErr([f.r], label);
        assertEquals(f.t1, cancelOk(v, 'cancelled', 'cancelled', null), `${label}: T1 cancel ok`);
        assertEquals(f.r.data, notActive('cancelled', 'staff_cancelled'), `${label}: the advance waited on the visit row, then visit_not_active (05 compare-and-set loser) [${f.ev}]`);
        await deltaB(before, q.c.id, actors, { cancelled: 1, idem: 2 }, label);
      }
      assertEquals(await visitState(aB, v.visitId), { status: 'cancelled', endReason: 'staff_cancelled', tea: 'cancelled', shake: 'cancelled' }, `${label}: one cancelled guest visit, no open order`);
      itB(race, 'forced', way);
      await reconciledB(label, q);
    }
    await reportB(t, race, { forced: 2 * FORCED });
  }),
});

// --- (h) mixed --------------------------------------------------------------------------------------------------------------

Deno.test({
  ...T04,
  name: '07-B races: (h) mixed sampled 20',
  fn: (t) => withPlatformAdmin(aB, async (pa) => {
    await resetB();
    const race = '(h) mixed';
    const q = await qbCenter({ ca: true });
    const ca = q.ca!;
    // A and B check in during the race; C checks in during setup (its order is started in the race) and gets a +1
    // adjustment in the race (same membership: serialised on the membership row); G0 is a guest created in setup.
    // 11 A5 fix (strict FIFO, AC-7): two starts at once on the same counter would make the later token not_next, so the
    // race starts the FIFO-first tea (G0's, guest path) and the FIFO-first shake (C's, member path: membership lock) at
    // once: still two starts on two different visits by two staff, one guest and one member, beside every other writer.
    // C checks in first and s2 walks its tea to completed in setup (shake unlocked: queued), then G0 is created.
    const [mA, mBb, mC] = [await mB(pa, q, L), await mB(pa, q, L), await mB(pa, q, 1)];
    const actors = [q.s1, q.s2, ca, mA.userId, mBb.userId];
    for (let i = 0; i < L; i++) {
      const label = `${race} sampled iteration ${i}`;
      const v0b = okBody(await checkInB(await ciArgs(mC.userId, q.c)), 'setup check-in C');
      accept(q, v0b, 'member');
      for (const e of ['queued', 'preparing', 'ready', 'served']) await rpcAdvance(aB, q.s2, v0b.tea.orderId, e);
      const g0 = await gB(q.s1, q);
      const before = await snapB(q.c.id, actors);
      const job = await connB();
      // deno-lint-ignore no-explicit-any
      let jobResult: any;
      const rs = await Promise.all([
        viaB(await guestB(q.s1, q)),
        viaB(await guestB(q.s2, q, { surprise: true })),
        checkInB(await ciArgs(mA.userId, q.c)),
        checkInB(await ciArgs(mBb.userId, q.c)),
        viaB(await adv16(q.s1, g0.teaId, 'queued')),
        viaB(await adv16(q.s2, v0b.shake.orderId, 'queued')),
        viaB(await adj07(ca, q.c.id, mC.membershipId, 1, null)),
        closeStale(job).then((n) => { jobResult = n; return { data: n, error: null } as Rpc; },
          // deno-lint-ignore no-explicit-any
          (e: any) => ({ data: null, error: { code: e?.fields?.code ?? 'error', message: String(e?.message ?? e) } }) as Rpc),
      ]).finally(() => disconnectB(job));
      noErr(rs, label);
      const [g1, g2, ciA, ciB, advG, advM, adj] = rs.map((r) => r.data);
      guestOk(g1, q, `${label} guest s1`);
      guestOk(g2, q, `${label} guest s2`);
      assertEquals([ciA.ok, ciB.ok], [true, true], `${label}: both check-ins accepted`);
      assertEquals(advG, advOk(g0, 'tea', 'preparing', false, 'active', 'preparing', 'locked', q.s1), `${label}: guest start ok`);
      assertEquals(advM, { ok: true, noop: false, orderId: v0b.shake.orderId, kind: 'shake', state: 'preparing', visitId: v0b.visitId, visitStatus: 'active', tokenNo: v0b.tokenNo, teaState: 'completed', shakeState: 'preparing', ownerId: q.s2 }, `${label}: member start ok`);
      assertEquals(adj, adjOk(adj.entryId, adj.balance, null), `${label}: adjustment ok`);
      assert(Number.isInteger(jobResult) && jobResult >= 0, `${label}: close_stale_visits ran without error (${jobResult}); nothing at this center is stale (dayClosed delta 0)`);
      for (const b of [g1, g2]) accept(q, b, 'guest');
      for (const b of [ciA, ciB]) accept(q, b, 'member');
      await deltaB(before, q.c.id, actors, {
        visits: 4, guests: 2, orders: 8, ledger: 3, debits: 2, adjustments: 1, guestCreated: 2, adv: 2, adjusted: 1, notes: 1, idem: 7,
      }, label);
      itB(race, 'sampled', 'all 8 ok, no 40P01');
      await reconciledB(label, q);
      // 11 A5: the guests are ended too (their queued teas would block FIFO and s1 would keep g0's open tea)
      for (const id of [ciA.visitId, ciB.visitId, v0b.visitId, g0.visitId, g1.visitId, g2.visitId]) await endB(q.s2, id as string);
    }
    await reportB(t, race, { sampled: L });
  }),
});

Deno.test({
  ...T04,
  name: '07-B races: end — fixture wallets unchanged since the A10 start; every 07-B center reconciled (part 1 member-only + part 7); this run\'s 07-B centers deactivated; iteration counts printed (pool members never deleted, D-38)',
  fn: async (t) => {
    try {
      assert(fixtureAtStart04, 'start snapshot missing');
      assertEquals(await fixtureWallets(aB), fixtureAtStart04, 'fixture wallets unchanged');
      assert(allB.length > 0, '07-B created centers');
      for (const q of allB) await reconciledB(`07-B end ${q.c.slug}`, q);
      for (const [race, r] of runsB) {
        const line = `B6 iterations (summary): ${race}: sampled=${r.sampled} forced=${r.forced}`;
        console.log(line);
        await t.step(line, () => {});
      }
    } finally {
      for (const c of [...openedB]) await disconnectB(c);
      const live = await aB.from('centers').select('id').like('slug', `e2e-tmp-${pB.runId}-%`).eq('is_active', true);
      assertEquals(live.error, null);
      for (const c of live.data ?? []) await deactivateCenter(aB, c.id as string);
      assertEquals(await pB.cleanup(), []);
    }
  },
});
