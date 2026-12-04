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

// ---- 03 A9, AC-29 (approved change #3): fixture wallets, READ-ONLY. ----
// The seed alone writes them (real SQL functions, with audit rows); these cases only seed and read. No case writes to,
// voids or deletes a fixture wallet entry. Drift → exit 4 is proven on the pure planFixtureWallet
// (scripts/tests/fixture-wallets.test.ts), not end-to-end (proof limit 1).
type LedgerRow = { id: string; membership_id: string; entry_type: string; quantity: number; voids_entry_id: string | null; order_ref: string | null };

async function fixtureMembership(phone: string, slug: string): Promise<{ id: string; user_id: string; center_id: string }> {
  const uid = await userId(phone);
  const cid = await centerId(slug);
  const { data, error } = await admin.from('center_memberships').select('id, user_id, center_id').eq('user_id', uid).eq('center_id', cid);
  if (error) throw error;
  assertEquals(data.length, 1, `expected membership for …${phone.slice(-4)} at ${slug}, got ${data.length}`);
  return data[0] as { id: string; user_id: string; center_id: string };
}

async function ledgerOf(membershipId: string): Promise<LedgerRow[]> {
  const { data, error } = await admin.from('credit_ledger')
    .select('id, membership_id, entry_type, quantity, voids_entry_id, order_ref').eq('membership_id', membershipId).order('id');
  if (error) throw error;
  return data as LedgerRow[];
}

// live = neither a void row nor an entry that has been voided (AC-29 erratum)
function liveOf(rows: LedgerRow[]): LedgerRow[] {
  const voided = new Set(rows.map((r) => r.voids_entry_id).filter((v): v is string => v !== null));
  return rows.filter((r) => r.voids_entry_id === null && !voided.has(r.id));
}

const sum = (rows: LedgerRow[]) => rows.reduce((s, r) => s + r.quantity, 0);

async function fixtureWallets() {
  return [
    await fixtureMembership('+919000000001', 'e2e-center'),
    await fixtureMembership('+919000000001', 'e2e-center-b'),
    await fixtureMembership('+919000000002', 'e2e-center'),
  ];
}

async function tableCount(table: string): Promise<number> {
  const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true });
  if (error) throw error;
  return count ?? -1;
}

Deno.test('AC-29 …0001 = 10 @ E2E Center (1 OB) + 5 @ E2E Center B (1 grant E2E-FIX-B-0001)', async () => {
  await seed();
  await seed();
  const a = await fixtureMembership('+919000000001', 'e2e-center');
  const liveA = liveOf(await ledgerOf(a.id));
  assertEquals(liveA.map((r) => [r.entry_type, r.quantity, r.order_ref]), [['opening_balance', 10, null]], '…0001 @ e2e-center live entries');
  const b = await fixtureMembership('+919000000001', 'e2e-center-b');
  const liveB = liveOf(await ledgerOf(b.id));
  assertEquals(liveB.map((r) => [r.entry_type, r.quantity, r.order_ref]), [['grant', 5, 'E2E-FIX-B-0001']], '…0001 @ e2e-center-b live entries');
  const subs = await admin.from('subscriptions').select('order_ref, credits, voided_at').eq('membership_id', b.id).is('voided_at', null);
  if (subs.error) throw subs.error;
  assertEquals(subs.data.map((s) => [s.order_ref, s.credits]), [['E2E-FIX-B-0001', 5]], '…0001 @ e2e-center-b live subscription');
});

Deno.test('AC-29 …0002 = 3 @ E2E Center', async () => {
  await seed();
  const m = await fixtureMembership('+919000000002', 'e2e-center');
  const live = liveOf(await ledgerOf(m.id));
  assertEquals(live.map((r) => [r.entry_type, r.quantity, r.order_ref]), [['opening_balance', 3, null]], '…0002 @ e2e-center live entries');
  const other = await admin.from('center_memberships').select('id').eq('user_id', m.user_id).neq('center_id', m.center_id);
  if (other.error) throw other.error;
  assertEquals(other.data.length, 0, '…0002 has a membership only at e2e-center');
});

Deno.test('AC-29 / AC-25 balances = SUM: 10 / 5 / 3', async () => {
  await seed();
  const [a, b, s] = await fixtureWallets();
  assertEquals([sum(await ledgerOf(a.id)), sum(await ledgerOf(b.id)), sum(await ledgerOf(s.id))], [10, 5, 3]);
});

Deno.test('AC-29 1 audit row per fixture ledger row', async () => {
  await seed();
  for (const m of await fixtureWallets()) {
    const rows = await ledgerOf(m.id);
    assert(rows.length > 0, `no ledger rows for fixture membership ${m.id}`);
    for (const r of rows) {
      const { count, error } = await admin.from('audit_events').select('id', { count: 'exact', head: true }).eq('object_id', r.id);
      if (error) throw error;
      assertEquals(count, 1, `audit rows for ledger entry ${r.id}`);
    }
  }
});

Deno.test('AC-29 re-seed adds 0 ledger, 0 audit rows; ids stable', async () => {
  await seed();
  const before = await fixtureWallets();
  const entriesBefore = await Promise.all(before.map((m) => ledgerOf(m.id)));
  const counts = async () => [
    await tableCount('credit_ledger'), await tableCount('subscriptions'), await tableCount('center_memberships'), await auditCount(),
  ];
  const c0 = await counts();
  await seed();
  assertEquals(await counts(), c0, '[credit_ledger, subscriptions, center_memberships, audit_events] changed on re-seed');
  const after = await fixtureWallets();
  assertEquals(after.map((m) => m.id), before.map((m) => m.id), 'fixture membership ids stable');
  const entriesAfter = await Promise.all(after.map((m) => ledgerOf(m.id)));
  assertEquals(entriesAfter.map((rows) => rows.map((r) => r.id)), entriesBefore.map((rows) => rows.map((r) => r.id)), 'fixture ledger ids stable');
});
