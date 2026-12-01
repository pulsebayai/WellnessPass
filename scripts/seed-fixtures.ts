// Seeds the reusable fixtures (02 AC-31): 2 centers and 5 users with their exact active role assignments, and resets
// their PIN state. Idempotent: centers are upserted by slug and users found by phone, so ids stay stable.
// Writes as service role and writes no audit rows (non-prod tooling).
// Targets: local stack or approved non-production refs only (scripts/assert-dev-ref.sh).
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FIXTURE_PIN (6 digits; a secret for hosted envs).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
// Direct file import: root does not depend on @wp/domain, and its index uses extensionless imports Node cannot strip-load.
import { BCRYPT_COST } from '../packages/domain/src/pin.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.env.SUPABASE_URL ?? '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const pin = process.env.FIXTURE_PIN ?? '';

const guard = spawnSync('bash', [path.join(here, 'assert-dev-ref.sh'), url], { encoding: 'utf8' });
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
] as const;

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
for (const c of CENTERS) {
  const r = await admin.from('centers')
    .upsert({ slug: c.slug, name: c.name, timezone: 'Asia/Kolkata', is_active: true }, { onConflict: 'slug' })
    .select('id').single();
  if (r.error) throw r.error;
  centerIds.set(c.slug, r.data.id as string);
  process.stdout.write(`seeded center ${c.slug}\n`);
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
