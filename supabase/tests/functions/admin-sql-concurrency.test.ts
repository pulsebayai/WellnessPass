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
