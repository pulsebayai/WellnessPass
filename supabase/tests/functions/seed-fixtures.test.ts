// Seeding is idempotent and resets fixture state (01 step 7; rewritten in 02 step 10 = owner-approved test change #5:
// 5 phones, role assignments instead of app_role, both centers active, stable ids, counters reset,
// must_change_pin=false — spec AC-31, Backward compatibility → Fixtures). Runs in the CI functions job against the
// ephemeral local stack only; never in the hosted regression list. Service key; no pin-login calls.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

const FIXTURES: Array<[phone: string, name: string]> = [
  ['+919000000001', 'E2E Member'],
  ['+919000000002', 'E2E Staff'],
  ['+919000000003', 'E2E Admin'],
  ['+919000000004', 'E2E Platform Admin'],
  ['+919000000005', 'E2E Staff B'],
];
const PHONES = FIXTURES.map(([p]) => p);
const CENTERS: Array<[slug: string, name: string]> = [['e2e-center', 'E2E Center'], ['e2e-center-b', 'E2E Center B']];
const SLUGS = CENTERS.map(([s]) => s);
// AC-31: [phone, role, center slug | null]; …0001 (member) has none.
const EXPECTED_ASSIGNMENTS = [
  ['+919000000002', 'staff', 'e2e-center'],
  ['+919000000003', 'center_admin', 'e2e-center'],
  ['+919000000004', 'platform_admin', null],
  ['+919000000005', 'staff', 'e2e-center-b'],
];

async function seed() {
  const p = new Deno.Command('node', { args: ['scripts/seed-fixtures.ts'], env: { FIXTURE_PIN: '482915' } }).outputSync();
  assertEquals(p.code, 0, new TextDecoder().decode(p.stderr));
}

async function fixtureProfiles() {
  const { data, error } = await admin.from('profiles').select('id, phone_e164, display_name').in('phone_e164', PHONES).order('phone_e164');
  if (error) throw error;
  return data as Array<{ id: string; phone_e164: string; display_name: string }>;
}

async function fixtureCenters() {
  const { data, error } = await admin.from('centers').select('id, slug, name, timezone, is_active, deactivated_at').in('slug', SLUGS).order('slug');
  if (error) throw error;
  return data as Array<{ id: string; slug: string; name: string; timezone: string; is_active: boolean; deactivated_at: string | null }>;
}

async function centerId(slug: string): Promise<string> {
  const c = (await fixtureCenters()).find((r) => r.slug === slug);
  assert(c, `center ${slug} not seeded`);
  return c.id;
}

async function userId(phone: string): Promise<string> {
  const u = (await fixtureProfiles()).find((r) => r.phone_e164 === phone);
  assert(u, `fixture ${phone} not seeded`);
  return u.id;
}

async function activeAssignments() {
  const profiles = await fixtureProfiles();
  const centers = await fixtureCenters();
  const { data, error } = await admin.from('role_assignments').select('user_id, role, center_id')
    .in('user_id', profiles.map((r) => r.id)).is('revoked_at', null);
  if (error) throw error;
  const phoneOf = new Map(profiles.map((r) => [r.id, r.phone_e164]));
  const slugOf = new Map(centers.map((r) => [r.id, r.slug]));
  return (data as Array<{ user_id: string; role: string; center_id: string | null }>)
    .map((r) => [phoneOf.get(r.user_id), r.role, r.center_id === null ? null : (slugOf.get(r.center_id) ?? r.center_id)])
    .sort((a, b) => `${a[0]}|${a[1]}|${a[2]}`.localeCompare(`${b[0]}|${b[1]}|${b[2]}`));
}

async function insertExtra(phone: string, slug: string): Promise<string> {
  const { data, error } = await admin.from('role_assignments')
    .insert({ user_id: await userId(phone), role: 'staff', center_id: await centerId(slug) }).select('id').single();
  if (error) throw error;
  return data.id as string;
}

async function revokeIfActive(id: string | null) {
  if (!id) return;
  await admin.from('role_assignments').update({ revoked_at: new Date().toISOString() }).eq('id', id).is('revoked_at', null);
}

async function auditCount(): Promise<number> {
  const { count, error } = await admin.from('audit_events').select('id', { count: 'exact', head: true });
  if (error) throw error;
  return count ?? -1;
}

Deno.test('seed twice → the same 5 fixture users and both centers e2e-center / e2e-center-b (ids stable, active, Asia/Kolkata)', async () => {
  await seed();
  const first = await fixtureProfiles();
  assertEquals(first.length, 5, `expected 5 fixture profiles, got ${first.length}`);
  const firstCenters = await fixtureCenters();
  assertEquals(firstCenters.length, 2, `expected 2 fixture centers, got ${firstCenters.length}`);
  // a deactivated fixture center is reactivated by the next seed ("both active")
  const off = await admin.from('centers').update({ is_active: false }).eq('slug', 'e2e-center-b');
  if (off.error) throw off.error;
  await seed();
  const second = await fixtureProfiles();
  assertEquals(second.map((r) => [r.phone_e164, r.display_name]), FIXTURES);
  assertEquals(second.map((r) => r.id), first.map((r) => r.id), 'same users, not recreated');
  const centers = await fixtureCenters();
  assertEquals(centers.map((c) => [c.slug, c.name, c.timezone, c.is_active, c.deactivated_at]), [
    ['e2e-center', 'E2E Center', 'Asia/Kolkata', true, null],
    ['e2e-center-b', 'E2E Center B', 'Asia/Kolkata', true, null],
  ]);
  assertEquals(centers.map((c) => c.id), firstCenters.map((c) => c.id), 'same centers, not recreated');
});

Deno.test('active assignments exactly: …0001 none, …0002 staff@e2e-center, …0003 center_admin@e2e-center, …0004 platform_admin, …0005 staff@e2e-center-b', async () => {
  await seed();
  assertEquals(await activeAssignments(), EXPECTED_ASSIGNMENTS);
});

Deno.test('an extra active assignment of a fixture user is revoked by the next seed', async () => {
  await seed();
  let extra: string | null = null;
  try {
    extra = await insertExtra('+919000000001', 'e2e-center-b');
    await seed();
    const { data, error } = await admin.from('role_assignments').select('revoked_at').eq('id', extra).single();
    if (error) throw error;
    assert(data.revoked_at !== null, 'extra staff@e2e-center-b for …0001 is still active after re-seed');
    assertEquals(await activeAssignments(), EXPECTED_ASSIGNMENTS);
  } finally {
    await revokeIfActive(extra);
  }
});

Deno.test('counters reset and must_change_pin=false', async () => {
  await seed();
  const ids = (await fixtureProfiles()).map((r) => r.id);
  const dirty = await admin.from('auth_pins')
    .update({ failed_attempts: 4, locked_until: new Date(Date.now() + 600000).toISOString(), must_change_pin: true })
    .in('user_id', ids);
  if (dirty.error) throw dirty.error;
  await seed();
  const { data, error } = await admin.from('auth_pins').select('user_id, failed_attempts, locked_until, must_change_pin').in('user_id', ids);
  if (error) throw error;
  assertEquals(data.length, 5, `expected 5 fixture auth_pins rows, got ${data.length}`);
  for (const p of data) {
    assertEquals([p.failed_attempts, p.locked_until, p.must_change_pin], [0, null, false], `auth_pins for ${p.user_id} not reset`);
  }
});

Deno.test('seed writes no audit rows', async () => {
  await seed();
  let extra: string | null = null;
  try {
    extra = await insertExtra('+919000000001', 'e2e-center-b'); // so the re-seed also takes the revoke path
    const before = await auditCount();
    await seed();
    assertEquals(await auditCount(), before, 'seed wrote audit_events rows');
  } finally {
    await revokeIfActive(extra);
  }
});
