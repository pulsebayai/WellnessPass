// Seeds the reusable fixtures (02 AC-31): 2 centers and 5 users with their exact active role assignments, and resets
// their PIN state. Idempotent: centers are upserted by slug and users found by phone, so ids stay stable.
// Centers, users, roles and PINs are written as service role with no audit rows (non-prod tooling).
// 03 AC-29 (P-4): then the fixture memberships and wallets, through the real SQL functions (with their audit rows, consent).
// 04 AC-20: then the fixture menus (scripts/menu-default.ts) at every center through ops_upsert_menu_item.
// 10 S11 (O-6 (a)): a third center e2e-center-ice (no member, role, ledger or audit row) whose menu adds two shake_ice items.
// Order (required): centers re-activated → menus → users, roles, PIN reset (actors live, not pending) → wallets.
// planFixtureWallet (live entries only): nothing live → write; live = target → nothing; else exit 4 (membership id only).
// Targets: local stack or approved non-production refs only (scripts/assert-dev-ref.sh).
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FIXTURE_PIN (6 digits; a secret for hosted envs).
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
// Direct file import: root does not depend on @wp/domain, and its index uses extensionless imports Node cannot strip-load.
import { BCRYPT_COST } from '../packages/domain/src/pin.ts';
import { PRIVACY_NOTICE_VERSION } from '../packages/domain/src/members.ts';
import { planFixtureWallet, type FixtureLedgerRow, type FixtureWalletTarget } from './fixture-wallets.ts';
import { MENU_DEFAULT } from './menu-default.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.env.SUPABASE_URL ?? '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const pin = process.env.FIXTURE_PIN ?? '';

const guard = spawnSync('bash', [path.join(here, 'assert-dev-ref.sh'), '--fixtures', url], { encoding: 'utf8' });
if (guard.status !== 0) {
  process.stderr.write(guard.stderr || `refusing to seed ${url}\n`);
  process.exit(3);
}
if (!/^\d{6}$/.test(pin) || !key) {
  process.stderr.write('FIXTURE_PIN (6 digits) and SUPABASE_SERVICE_ROLE_KEY are required\n');
  process.exit(2);
}

type StaffRole = 'staff' | 'center_admin' | 'platform_admin';
type Assignment = { role: StaffRole; center: string | null }; // center = slug; null for platform_admin

const CENTERS = [
  { slug: 'e2e-center', name: 'E2E Center' },
  { slug: 'e2e-center-b', name: 'E2E Center B' },
  { slug: 'e2e-center-ice', name: 'E2E Center Ice' }, // 10 S11: ice fixture center (Maestro ice flow); menu + ice only
] as const;

// 10 S11: extra shake_ice items per center (codes fixed, so ids stay stable across re-seeds). Other centers offer no ice.
const EXTRA_MENU: Readonly<Record<string, ReadonlyArray<{ kind: 'shake_ice'; code: string; label: string; sortOrder: number }>>> = {
  'e2e-center-ice': [
    { kind: 'shake_ice', code: 'with-ice', label: 'With ice', sortOrder: 1 },
    { kind: 'shake_ice', code: 'without-ice', label: 'Without ice', sortOrder: 2 },
  ],
};

const FIXTURES: ReadonlyArray<{ phone: string; name: string; assignments: Assignment[] }> = [
  { phone: '+919000000001', name: 'E2E Member', assignments: [] },
  { phone: '+919000000002', name: 'E2E Staff', assignments: [{ role: 'staff', center: 'e2e-center' }] },
  { phone: '+919000000003', name: 'E2E Admin', assignments: [{ role: 'center_admin', center: 'e2e-center' }] },
  { phone: '+919000000004', name: 'E2E Platform Admin', assignments: [{ role: 'platform_admin', center: null }] },
  { phone: '+919000000005', name: 'E2E Staff B', assignments: [{ role: 'staff', center: 'e2e-center-b' }] },
];

const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const pinHash = bcrypt.hashSync(pin, BCRYPT_COST); // D-26

const centerIds = new Map<string, string>();
const userIds = new Map<string, string>(); // phone → user id
for (const c of CENTERS) {
  const r = await admin.from('centers')
    .upsert({ slug: c.slug, name: c.name, timezone: 'Asia/Kolkata', is_active: true }, { onConflict: 'slug' })
    .select('id').single();
  if (r.error) throw r.error;
  centerIds.set(c.slug, r.data.id as string);
  process.stdout.write(`seeded center ${c.slug}\n`);
}

// ---- 04 AC-20: fixture menus (placeholder MENU_DEFAULT) through ops_upsert_menu_item, the only write path. ----
// Upsert by (center, kind, code): ids stay stable, a drifted label/sort order is restored, items are only ever set
// active (never deactivated). Writes no ledger, visit, order or audit row.
for (const c of CENTERS) {
  const items = [...MENU_DEFAULT, ...(EXTRA_MENU[c.slug] ?? [])];
  for (const item of items) {
    const r = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: centerIds.get(c.slug)!, p_kind: item.kind, p_code: item.code, p_label: item.label,
      p_sort_order: item.sortOrder, p_is_active: true,
    });
    if (r.error) throw r.error;
  }
  process.stdout.write(`seeded menu ${c.slug} (${items.length} items)\n`);
}

for (const f of FIXTURES) {
  const existing = await admin.from('profiles').select('id').eq('phone_e164', f.phone).maybeSingle();
  if (existing.error) throw existing.error;
  let id = existing.data?.id as string | undefined;
  if (!id) {
    const created = await admin.auth.admin.createUser({ phone: f.phone, phone_confirm: true });
    if (created.error) throw created.error;
    id = created.data.user.id;
    const upd = await admin.auth.admin.updateUserById(id, { email: `u-${id}@users.wellnesspass.invalid`, email_confirm: true });
    if (upd.error) throw upd.error;
  }
  userIds.set(f.phone, id);
  const p = await admin.from('profiles').upsert({ id, display_name: f.name, phone_e164: f.phone });
  if (p.error) throw p.error;

  const want = f.assignments.map((a) => ({ role: a.role, center_id: a.center === null ? null : centerIds.get(a.center)! }));
  const active = await admin.from('role_assignments').select('id, role, center_id, created_at').eq('user_id', id).is('revoked_at', null);
  if (active.error) throw active.error;
  const rows = active.data as Array<{ id: string; role: StaffRole; center_id: string | null; created_at: string }>;
  const matches = (r: { role: string; center_id: string | null }, w: { role: string; center_id: string | null }) =>
    r.role === w.role && r.center_id === w.center_id;
  // Revoke every other active assignment first, so a wanted role at the same center can then be inserted.
  // revoked_at never before created_at (table check), even if this machine's clock lags the database's.
  for (const r of rows.filter((x) => !want.some((w) => matches(x, w)))) {
    // +1 ms: created_at has microseconds that Date.parse truncates.
    const at = new Date(Math.max(Date.now(), Date.parse(r.created_at) + 1)).toISOString();
    const rv = await admin.from('role_assignments').update({ revoked_at: at }).eq('id', r.id).is('revoked_at', null);
    if (rv.error) throw rv.error;
  }
  const missing = want.filter((w) => !rows.some((r) => matches(r, w)));
  if (missing.length) {
    const ins = await admin.from('role_assignments').insert(missing.map((w) => ({ user_id: id, ...w })));
    if (ins.error) throw ins.error;
  }

  const a = await admin.from('auth_pins').upsert({
    user_id: id, pin_hash: pinHash, failed_attempts: 0, locked_until: null, must_change_pin: false, updated_at: new Date().toISOString(),
  });
  if (a.error) throw a.error;
  process.stdout.write(`seeded ${f.name} ${f.phone.slice(0, 6)}…\n`);
}

// ---- 03 AC-29: fixture wallets (P-4). Tests never write to them. ----
type Wallet = {
  phone: string; name: string; center: string; actor: string;
  type: FixtureWalletTarget['type']; credits: number; orderId?: string;
};
const WALLETS: Wallet[] = [
  { phone: '+919000000001', name: 'E2E Member', center: 'e2e-center', actor: '+919000000003', type: 'opening_balance', credits: 10 },
  {
    phone: '+919000000001', name: 'E2E Member', center: 'e2e-center-b', actor: '+919000000004',
    type: 'grant', credits: 5, orderId: 'E2E-FIX-B-0001',
  },
  { phone: '+919000000002', name: 'E2E Staff', center: 'e2e-center', actor: '+919000000003', type: 'opening_balance', credits: 3 },
];
const OB_REASON = 'E2E fixture opening balance';

/** A-5 canonical JSON: object keys sorted recursively, no whitespace. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Calls one admin SQL function as `actor` with a fresh request id and the A-5 hash of {action, ...params}. */
async function adminCall(fn: string, actor: string, body: Record<string, unknown>, args: Record<string, unknown>) {
  const hash = createHash('sha256').update(canonical(body)).digest('hex');
  const r = await admin.rpc(fn, { p_actor: actor, p_request_id: randomUUID(), p_request_hash: hash, ...args });
  if (r.error) throw r.error;
  return r.data as { ok: boolean; code?: string; membershipId?: string };
}

for (const w of WALLETS) {
  const actor = userIds.get(w.actor)!;
  const centerId = centerIds.get(w.center)!;
  const m = await adminCall('admin_create_or_attach_member', actor,
    { action: 'member.create_or_attach', centerId, phone: w.phone, displayName: w.name, consent: true },
    {
      p_center_id: centerId, p_phone_e164: w.phone, p_display_name: w.name, p_consent: true,
      p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
    });
  let membershipId = m.membershipId;
  if (!m.ok && m.code === 'already_member') {
    const found = await admin.from('center_memberships').select('id')
      .eq('user_id', userIds.get(w.phone)!).eq('center_id', centerId).single();
    if (found.error) throw found.error;
    membershipId = found.data.id as string;
  } else if (!m.ok || !membershipId) {
    throw new Error(`fixture membership at ${w.center}: ${m.code ?? 'no membership id'}`);
  }

  const entries = await admin.from('credit_ledger').select('id, entry_type, quantity, voids_entry_id, order_ref')
    .eq('membership_id', membershipId);
  if (entries.error) throw entries.error;
  const target: FixtureWalletTarget = { membershipId, type: w.type, credits: w.credits, ...(w.orderId ? { orderId: w.orderId } : {}) };
  const plan = planFixtureWallet(entries.data as FixtureLedgerRow[], target);
  if (plan.action === 'drift') {
    process.stderr.write(`fixture wallet drift: ${plan.membershipId}\n`);
    process.exit(4);
  }
  if (plan.action === 'write') {
    const r = w.type === 'grant'
      ? await adminCall('admin_record_grant', actor,
        { action: 'ledger.grant', membershipId, credits: w.credits, orderId: w.orderId },
        { p_membership_id: membershipId, p_credits: w.credits, p_order_ref: w.orderId })
      : await adminCall('admin_record_opening_balance', actor,
        { action: 'ledger.opening_balance', membershipId, credits: w.credits, reason: OB_REASON },
        { p_membership_id: membershipId, p_credits: w.credits, p_reason: OB_REASON });
    if (!r.ok) throw new Error(`fixture wallet ${membershipId}: ${r.code ?? 'failed'}`);
  }
  process.stdout.write(`seeded wallet ${membershipId} (${plan.action})\n`);
}
