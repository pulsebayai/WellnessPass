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

// ---- 04 A11, AC-20 (owner-approved change #34, stricter; the 10 cases above are unchanged). ----
// seed-fixtures.ts writes the placeholder menu `MENU_DEFAULT` (scripts/menu-default.ts) at e2e-center and e2e-center-b
// through public.ops_upsert_menu_item (service_role has SELECT only on menu_items, so no other write path exists).
// "seed writes no audit rows" above still holds: ops_upsert_menu_item writes none. Fixture menus are read here and
// never deactivated; the one label drift below goes through ops_upsert_menu_item and is restored in `finally`.
// MENU_DEFAULT is imported through a variable specifier, so before A11 only these cases fail (module not found) and
// the 10 cases above still run.
type MenuKind = 'tea_flavor' | 'tea_temperature' | 'shake';
type MenuDefaultRow = { kind: MenuKind; code: string; label: string; sortOrder: number };
type MenuView = [kind: string, code: string, label: string, sortOrder: number, isActive: boolean];
const MENU_KINDS: readonly string[] = ['tea_flavor', 'tea_temperature', 'shake'];

async function menuDefault(): Promise<MenuDefaultRow[]> {
  const spec = new URL('../../../scripts/menu-default.ts', import.meta.url).href;
  const mod = (await import(spec)) as { MENU_DEFAULT?: unknown };
  assert(Array.isArray(mod.MENU_DEFAULT), 'scripts/menu-default.ts does not export a MENU_DEFAULT array');
  const rows = mod.MENU_DEFAULT as MenuDefaultRow[];
  for (const k of MENU_KINDS) {
    assert(rows.filter((r) => r.kind === k).length >= 2, `MENU_DEFAULT has fewer than 2 ${k} items`);
  }
  assertEquals(rows.filter((r) => !MENU_KINDS.includes(r.kind)).map((r) => r.kind), [], 'MENU_DEFAULT kinds');
  assertEquals(new Set(rows.map((r) => `${r.kind}|${r.code}`)).size, rows.length, 'MENU_DEFAULT (kind, code) unique');
  return rows;
}

const byKindCode = (a: { 0: string; 1: string }, b: { 0: string; 1: string }) => `${a[0]}|${a[1]}`.localeCompare(`${b[0]}|${b[1]}`);

function wantMenu(menu: MenuDefaultRow[]): MenuView[] {
  return menu.map((r): MenuView => [r.kind, r.code, r.label, r.sortOrder, true]).sort(byKindCode);
}

type MenuRowDb = { id: string; kind: string; code: string; label: string; sort_order: number; is_active: boolean };

async function menuAt(slug: string): Promise<MenuRowDb[]> {
  const { data, error } = await admin.from('menu_items').select('id, kind, code, label, sort_order, is_active')
    .eq('center_id', await centerId(slug));
  if (error) throw error;
  return (data as MenuRowDb[]).slice().sort((a, b) => `${a.kind}|${a.code}`.localeCompare(`${b.kind}|${b.code}`));
}

const viewOf = (rows: MenuRowDb[]): MenuView[] => rows.map((r): MenuView => [r.kind, r.code, r.label, r.sort_order, r.is_active]);
const idsOf = (rows: MenuRowDb[]) => rows.map((r) => [r.kind, r.code, r.id]);

async function upsertMenuItem(slug: string, r: MenuDefaultRow, label: string) {
  const { data, error } = await admin.rpc('ops_upsert_menu_item', {
    p_center_id: await centerId(slug), p_kind: r.kind, p_code: r.code, p_label: label, p_sort_order: r.sortOrder, p_is_active: true,
  });
  if (error) throw error;
  return data as string;
}

Deno.test('AC-20 seed twice → same menu ids/codes = MENU_DEFAULT at e2e-center, e2e-center-b', async () => {
  const want = wantMenu(await menuDefault());
  await seed();
  const first = new Map<string, MenuRowDb[]>();
  for (const slug of SLUGS) {
    const rows = await menuAt(slug);
    assertEquals(viewOf(rows), want, `${slug} menu after the first seed ≠ MENU_DEFAULT (kind, code, label, sortOrder, active)`);
    first.set(slug, rows);
  }
  await seed();
  for (const slug of SLUGS) {
    const rows = await menuAt(slug);
    assertEquals(viewOf(rows), want, `${slug} menu after the second seed ≠ MENU_DEFAULT`);
    assertEquals(idsOf(rows), idsOf(first.get(slug)!), `${slug} menu ids changed on re-seed (rows recreated, not upserted)`);
  }
  const all = SLUGS.flatMap((s) => first.get(s)!.map((r) => r.id));
  assertEquals(new Set(all).size, all.length, 'menu rows are per center (no shared ids)');
});

Deno.test('AC-20 0 credit_ledger/visits/orders/audit_events rows from the menu step', async () => {
  const menu = await menuDefault();
  await seed();
  const target = menu[0];
  // Drift one label, so the next seed's menu step must write (through ops_upsert_menu_item) rather than find it equal.
  await upsertMenuItem('e2e-center', target, 'E2E Drift');
  try {
    const counts = async () => [
      await tableCount('credit_ledger'), await tableCount('visits'), await tableCount('orders'), await auditCount(),
    ];
    const c0 = await counts();
    await seed();
    assertEquals(await counts(), c0, '[credit_ledger, visits, orders, audit_events] changed by a seed that rewrote the menu');
    const row = (await menuAt('e2e-center')).find((r) => r.kind === target.kind && r.code === target.code);
    assert(row, `menu item ${target.kind}/${target.code} missing at e2e-center`);
    assertEquals(row.label, target.label, 'the seed did not restore the drifted label (menu step did not run)');
  } finally {
    await upsertMenuItem('e2e-center', target, target.label);
  }
});

Deno.test('AC-20 fixture wallets still 10/5/3 (after the menu step; fixtures never checked in)', async () => {
  const menu = await menuDefault();
  await seed();
  await seed();
  for (const slug of SLUGS) {
    assertEquals((await menuAt(slug)).length, menu.length, `${slug}: menu not seeded, so the menu step did not run`);
  }
  const wallets = await fixtureWallets();
  const [a, b, s] = wallets;
  assertEquals([sum(await ledgerOf(a.id)), sum(await ledgerOf(b.id)), sum(await ledgerOf(s.id))], [10, 5, 3], 'fixture balances');
  for (const m of wallets) {
    const types = (await ledgerOf(m.id)).map((r) => r.entry_type).filter((t) => t === 'debit' || t === 'refund');
    assertEquals(types, [], `fixture membership ${m.id} has debit/refund entries`);
    const v = await admin.from('visits').select('id', { count: 'exact', head: true }).eq('membership_id', m.id);
    if (v.error) throw v.error;
    assertEquals(v.count, 0, `fixture membership ${m.id} has visits`);
  }
});
