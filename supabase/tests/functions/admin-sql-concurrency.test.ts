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
