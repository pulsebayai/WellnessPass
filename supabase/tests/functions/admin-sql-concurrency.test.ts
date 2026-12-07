// 02 step 7b (architect A-11): real concurrency on public.admin_set_center_active. pgTAP runs in one session, so
// two transactions racing on the same center go through PostgREST (each RPC runs on its own pooled connection).
// Local stack only (ci.yml functions job); not in the hosted regression list. Service key; no pin-login calls.
// Data: throwaway centers e2e-tmp-<runId>-<n> inserted by the service role, left deactivated, never deleted.
// Actor: the existing active platform admin if any (must not have a pending PIN change), else a throwaway one
// (+91 90000 5xxxx, "E2E Tmp PA <runId>") whose assignment is revoked in finally and whose user is then deleted.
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
  const existing = await admin.from('role_assignments').select('user_id')
    .eq('role', 'platform_admin').is('revoked_at', null).limit(1);
  if (existing.error) throw existing.error;
  if (existing.data.length === 1) {
    const actor = existing.data[0].user_id as string;
    const pin = await admin.from('auth_pins').select('must_change_pin').eq('user_id', actor).maybeSingle();
    if (pin.error) throw pin.error;
    assert(pin.data?.must_change_pin !== true, 'the active platform admin has a pending PIN change; cannot act');
    return fn(actor);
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
const void03 = (admin: SupabaseClient, actor: string, entryId: string) =>
  rpc03(admin, 'admin_void_entry', actor, { p_entry_id: entryId, p_reason: 'E2E concurrency test' });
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

const p04 = new Personas(client());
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

/** Waits until the pending call's own session is blocked by `pid`: a backend in a heavyweight-lock wait
 * (`wait_event_type = 'Lock'`) that `pid` blocks and whose running statement calls `fn` (the SQL function the pending
 * RPC runs, e.g. `member_check_in`). Any other session blocked by T1 is ignored, so T1 never proceeds before the
 * pending call has reached its lock wait. The PostgREST backend's pid cannot be learned from the client, so the
 * statement text is the narrowest available match; the poller's and T1's own connections are excluded. Logs the
 * matched pid, wait_event and the first 60 characters of its statement (no bodies; parameters are not in the text).
 * Fails if `pending` settles first or no such session is seen within 5 s. */
async function waitBlockedOn04(pid: number, pending: Promise<unknown>, label: string, fn: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error(`harness: bad function name for waitBlockedOn04 (${label})`);
  const settled: { done: boolean; v?: unknown } = { done: false };
  pending.then((v) => { settled.done = true; settled.v = v; }, (e) => { settled.done = true; settled.v = e; });
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (settled.done) throw new Error(`harness: call never blocked on T1 (${label} finished first: ${JSON.stringify(settled.v)?.slice(0, 200)})`);
    const rows = await q04<{ pid: number; wait_event: string | null; q: string }>(
      await poller(),
      `select a.pid, a.wait_event, left(a.query, 60) as q
         from pg_stat_activity a
        where $1::int = any (pg_blocking_pids(a.pid))
          and a.wait_event_type = 'Lock'
          and a.pid not in ($1::int, pg_backend_pid())
          and strpos(a.query, $2::text) > 0
        order by a.pid`,
      pid, fn,
    );
    if (rows.length > 0) {
      const w = rows[0];
      console.log(`waitBlockedOn04 ${label} (${fn}): pid ${w.pid} wait_event ${w.wait_event} query ${JSON.stringify(w.q)}${rows.length > 1 ? ` (+${rows.length - 1} more)` : ''}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`harness: call never blocked on T1 (${label}: no ${fn} session in a Lock wait on T1 within 5 s)`);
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
const checkIn = (a: CheckInArgs): Promise<Rpc> => a10.rpc('member_check_in', a) as unknown as Promise<Rpc>;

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
const pause03 = (actor: string, membershipId: string) =>
  rpc03(a10, 'admin_set_membership_status', actor, { p_membership_id: membershipId, p_status: 'paused', p_reason: 'E2E A10 race' });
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
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 2 }]);
      const before = await rowCounts(a10, m.id);
      const args = await ciArgs(m.id, c);
      const t1 = await openT1();
      try {
        await q04(t1.conn, 'select 1 from public.center_memberships where id = $1::uuid for update', m.ms[c.id]);
        const pending = checkIn(args);
        await waitBlockedOn04(t1.pid, pending, 'check-in', 'member_check_in');
        const [k, h] = await keyHash('deactivate');
        assertEquals(await rpcOn(t1.conn, SET_ACTIVE_SQL, actor, k, h, c.id), { ok: true, centerId: c.id, isActive: false }, `iteration ${i}: T1 deactivates`);
        await t1.commit();
        const r = await pending;
        assertEquals([r.error, r.data], [null, { ok: false, code: 'center_inactive' }], `iteration ${i}: refused at step 5`);
      } finally {
        await t1.close();
      }
      assertEquals(await idemRows(m.id, args.p_request_id), 1, `iteration ${i}: the step-5 refusal is stored`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), IDEM_ONLY, `iteration ${i}: nothing but the idempotency row`);
      assertEquals((await checkIn(args)).data, { ok: false, code: 'center_inactive' }, `iteration ${i}: same key replays`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 2, `iteration ${i}: SUM 2`);
      await reconciled(`iteration ${i}`, [c.id], []);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 D2 AC-33 / visits_one_active backstop — balance 1; T1 = an uncommitted check-in with key 1 (holds the membership lock and its visit\'s visits_one_active entry); check-in with key 2 blocks; T1 commits → key 2 stored {ok:false, code:"active_visit_exists"} with T1\'s visitId/tokenNo, 1 visit, 1 debit, SUM 0, never < 0 (5 forced iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 1 }]);
      const before = await rowCounts(a10, m.id);
      const a2 = await ciArgs(m.id, c, { tea: 'lemon' });
      const t1 = await openT1();
      // deno-lint-ignore no-explicit-any
      let w: any = null;
      try {
        w = await checkInOn(t1.conn, await ciArgs(m.id, c));
        assertEquals([w.ok, w.balance], [true, 0], `iteration ${i}: T1 check-in accepted (uncommitted)`);
        const pending = checkIn(a2);
        await waitBlockedOn04(t1.pid, pending, 'second check-in', 'member_check_in');
        await t1.commit();
        const r = await pending;
        assertEquals([r.error, r.data], [null, { ok: false, code: 'active_visit_exists', visitId: w.visitId, tokenNo: w.tokenNo, centerName: c.name }], `iteration ${i}: key 2 refused`);
      } finally {
        await t1.close();
      }
      assertEquals(await idemRows(m.id, a2.p_request_id), 1, `iteration ${i}: refusal stored`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), { ...ACCEPTED, idem: 2 }, `iteration ${i}: 1 visit, 1 debit, 2 keys`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 0, `iteration ${i}: SUM 0, not < 0`);
      await reconciled(`iteration ${i}`, [c.id], [w.visitId]);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 D3 check-in ∥ pause, both orders forced — (a) T1 = uncommitted check-in, pause blocks, commit → pause {ok:true}, visit kept, SUM 1; (b) T1 = uncommitted pause, check-in blocks at step 5, commit → stored {ok:false, code:"membership_paused", centerName}, 0 visit/order/debit/audit rows (5 forced iterations each)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      // (a) check-in first
      const ca = await checkinCenter(p04);
      const ma = await poolAt(actor, [{ c: ca, credits: 2 }]);
      const ba = await rowCounts(a10, ma.id);
      const t1 = await openT1();
      // deno-lint-ignore no-explicit-any
      let w: any = null;
      try {
        w = await checkInOn(t1.conn, await ciArgs(ma.id, ca));
        assertEquals(w.ok, true, `iteration ${i} (a): T1 check-in accepted`);
        const pending = pause03(actor, ma.ms[ca.id]);
        await waitBlockedOn04(t1.pid, pending, 'pause', 'admin_set_membership_status');
        await t1.commit();
        const p = await pending;
        assertEquals([p.error, p.data], [null, { ok: true, membershipId: ma.ms[ca.id], status: 'paused' }], `iteration ${i} (a): pause after`);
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
      const t2 = await openT1();
      try {
        const [k, h] = await keyHash('pause');
        assertEquals(await rpcOn(t2.conn, PAUSE_SQL, actor, k, h, mb.ms[cb.id]), { ok: true, membershipId: mb.ms[cb.id], status: 'paused' }, `iteration ${i} (b): T1 pauses`);
        const pending = checkIn(args);
        await waitBlockedOn04(t2.pid, pending, 'check-in', 'member_check_in');
        await t2.commit();
        const r = await pending;
        assertEquals([r.error, r.data], [null, { ok: false, code: 'membership_paused', centerName: cb.name }], `iteration ${i} (b): refused`);
      } finally {
        await t2.close();
      }
      assertEquals(diffCounts(bb, await rowCounts(a10, mb.id)), IDEM_ONLY, `iteration ${i} (b): stored refusal only`);
      assertEquals(await balanceOf(a10, mb.ms[cb.id]), 2, `iteration ${i} (b): SUM 2`);
      await reconciled(`iteration ${i} (b)`, [cb.id], []);
    }
  }),
});

Deno.test({
  ...T04,
  name: 'A10 D4 check-in ∥ void of the only grant (balance 1), both orders forced — (a) T1 = uncommitted check-in, void blocks, commit → void {ok:false, code:"would_go_negative", balance:0} (reachable end to end); (b) T1 = uncommitted void, check-in blocks at step 5, commit → stored {ok:false, code:"no_credits", centerName, balance:0}; SUM 0, never < 0 (5 forced iterations each)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      // (a) check-in first
      const ca = await checkinCenter(p04);
      const ma = await poolAt(actor, [{ c: ca, credits: 1 }]);
      const ba = await rowCounts(a10, ma.id);
      const t1 = await openT1();
      // deno-lint-ignore no-explicit-any
      let w: any = null;
      try {
        w = await checkInOn(t1.conn, await ciArgs(ma.id, ca));
        assertEquals([w.ok, w.balance], [true, 0], `iteration ${i} (a): T1 check-in accepted`);
        const pending = void03(a10, actor, ma.grants[ca.id]);
        await waitBlockedOn04(t1.pid, pending, 'void', 'admin_void_entry');
        await t1.commit();
        const v = await pending;
        assertEquals([v.error, v.data], [null, { ok: false, code: 'would_go_negative', balance: 0 }], `iteration ${i} (a): void refused`);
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
      const t2 = await openT1();
      try {
        const [k, h] = await keyHash('void');
        const v = await rpcOn(t2.conn, VOID_SQL, actor, k, h, mb.grants[cb.id]);
        assertEquals([v.ok, v.voidedEntryId, v.balance], [true, mb.grants[cb.id], 0], `iteration ${i} (b): T1 voids`);
        const pending = checkIn(args);
        await waitBlockedOn04(t2.pid, pending, 'check-in', 'member_check_in');
        await t2.commit();
        const r = await pending;
        assertEquals([r.error, r.data], [null, { ok: false, code: 'no_credits', centerName: cb.name, balance: 0 }], `iteration ${i} (b): refused`);
      } finally {
        await t2.close();
      }
      assertEquals(diffCounts(bb, await rowCounts(a10, mb.id)), { ...IDEM_ONLY, ledger: 1 }, `iteration ${i} (b): the void row + the stored refusal`);
      assertEquals(await balanceOf(a10, mb.ms[cb.id]), 0, `iteration ${i} (b): SUM 0`);
      await reconciled(`iteration ${i} (b)`, [cb.id], []);
    }
  }),
});

// 04 A17 (appended before the end case, which closes the connections and deactivates the run's centers): reviewer #2,
// spec M2 step (5) center FOR SHARE, Test strategy "Forced D5", risk 15. Red on the A7 code: the step-5 center re-read
// is unlocked and sees is_active = true; the visits insert's FK check (FOR KEY SHARE on the center) waits for T1's
// FOR UPDATE; after T1 commits the debit insert's D-45 trigger raises 22023, so the RPC errors (no stored refusal).
Deno.test({
  ...T04,
  name: 'A10 D5 check-in ∥ uncommitted center deactivation — T1 runs admin_set_center_active(false) uncommitted; check-in passes step 3 (center still active), claims its key and blocks on T1; T1 commits → check-in exactly {ok:false, code:"center_inactive"}, no RPC error, stored (1 idempotency row, same key replays the identical body), 0 visit/order/debit/audit rows, SUM unchanged; reconciled (5 forced iterations)',
  fn: () => withPlatformAdmin(a10, async (actor) => {
    for (let i = 0; i < FORCED; i++) {
      const c = await checkinCenter(p04);
      const m = await poolAt(actor, [{ c, credits: 2 }]);
      const before = await rowCounts(a10, m.id);
      const args = await ciArgs(m.id, c);
      const t1 = await openT1();
      let r: Rpc | null = null;
      try {
        const [k, h] = await keyHash('deactivate');
        assertEquals(await rpcOn(t1.conn, SET_ACTIVE_SQL, actor, k, h, c.id), { ok: true, centerId: c.id, isActive: false }, `iteration ${i}: T1 deactivates (uncommitted)`);
        const pending = checkIn(args);
        await waitBlockedOn04(t1.pid, pending, 'check-in', 'member_check_in');
        await t1.commit();
        r = await pending;
      } finally {
        await t1.close();
      }
      assertEquals([r!.error, r!.data], [null, { ok: false, code: 'center_inactive' }], `iteration ${i}: refused with center_inactive, not an error`);
      assertEquals(await idemRows(m.id, args.p_request_id), 1, `iteration ${i}: the refusal is stored`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), IDEM_ONLY, `iteration ${i}: nothing but the idempotency row`);
      const replay = await checkIn(args);
      assertEquals([replay.error, replay.data], [null, r!.data], `iteration ${i}: same key replays the identical body`);
      assertEquals(diffCounts(before, await rowCounts(a10, m.id)), IDEM_ONLY, `iteration ${i}: the replay wrote nothing`);
      assertEquals(await isActive(a10, c.id), false, `iteration ${i}: center inactive`);
      assertEquals(await balanceOf(a10, m.ms[c.id]), 2, `iteration ${i}: SUM 2 (unchanged)`);
      await reconciled(`iteration ${i}`, [c.id], []);
    }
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
