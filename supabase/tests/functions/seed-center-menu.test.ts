// 04 step A12 (AC-20, R-5; spec Scripts l.291, Test strategy §1 row 20; plan Deviation D-3, I-4): the stack half of
// `node scripts/seed-center-menu.ts --slug <slug> [--confirm-env=<ref>]`. The argument / target guards (no stack,
// no-network.mjs preload) are in scripts/tests/seed-center-menu-guard.test.ts (`unit` job).
// Local stack only (CI functions job runs this whole folder; every case is ignored on hosted, and the file is not in the
// regression.yml Deno list): the script writes with the service key.
// The script writes the placeholder menu `MENU_DEFAULT` (scripts/menu-default.ts, A11) to ONE existing center through
// public.ops_upsert_menu_item (service_role has SELECT only on menu_items, so no other write path exists), and writes
// no ledger, visit, order or audit row. Unknown or invalid slug → exit 2, nothing written.
// e2e-center already carries MENU_DEFAULT after seed-fixtures.ts (A11), so the idempotency case first drifts one label
// and deactivates another item through ops_upsert_menu_item: only a script that really writes restores them. The
// drift is undone in `finally` (re-upsert of MENU_DEFAULT), so the fixture menu ends as seed-fixtures leaves it.
// MENU_DEFAULT is imported through a variable specifier (as seed-fixtures.test.ts does), so a missing menu-default.ts
// fails only these cases. H-6: every exit-code assertion also rules out a missing script.
// Red at the test commit: `Cannot find module …/scripts/seed-center-menu.ts` (exit 1, so no exit-code assertion holds).
// Test data: fixture center e2e-center (public slug); an unknown slug `e2e-tmp-<runId>-none` that no center holds. No
// phone, member name or PIN anywhere; the service key must never appear in the script's output.
import { assert, assertEquals, assertNotMatch } from 'jsr:@std/assert@1';
import { serviceClient } from './test-utils/session.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const admin = LOCAL ? serviceClient() : (null as never);
const dec = new TextDecoder();
const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 3).toString(36)}`;
const SLUG = 'e2e-center';
const MISSING = /ERR_MODULE_NOT_FOUND|Cannot find module|Module not found/;

type Out = { code: number; stdout: string; stderr: string };
type MenuKind = 'tea_flavor' | 'tea_temperature' | 'shake';
type MenuDefaultRow = { kind: MenuKind; code: string; label: string; sortOrder: number };
type MenuView = [kind: string, code: string, label: string, sortOrder: number, isActive: boolean];
type MenuRowDb = { id: string; kind: string; code: string; label: string; sort_order: number; is_active: boolean };
const MENU_KINDS: readonly string[] = ['tea_flavor', 'tea_temperature', 'shake'];

async function seedFixtures(): Promise<void> {
  const p = await new Deno.Command('node', { args: ['scripts/seed-fixtures.ts'], env: { FIXTURE_PIN: '482915' } }).output();
  assertEquals(p.code, 0, `seed-fixtures failed: ${dec.decode(p.stderr)}`);
}

/** Runs the script with this process's SUPABASE_URL (local) and service key. */
async function seedCenterMenu(args: string[]): Promise<Out> {
  const p = await new Deno.Command('node', { args: ['scripts/seed-center-menu.ts', ...args] }).output();
  const out = { code: p.code, stdout: dec.decode(p.stdout), stderr: dec.decode(p.stderr) };
  assertNotMatch(out.stderr, MISSING, `scripts/seed-center-menu.ts (or an import) is missing:\n${out.stderr}`);
  assert(!out.stdout.includes(SERVICE) && !out.stderr.includes(SERVICE), 'the script printed the service key');
  return out;
}

async function menuDefault(): Promise<MenuDefaultRow[]> {
  const spec = new URL('../../../scripts/menu-default.ts', import.meta.url).href;
  const mod = (await import(spec)) as { MENU_DEFAULT?: unknown };
  assert(Array.isArray(mod.MENU_DEFAULT), 'scripts/menu-default.ts does not export a MENU_DEFAULT array');
  const rows = mod.MENU_DEFAULT as MenuDefaultRow[];
  for (const k of MENU_KINDS) assert(rows.filter((r) => r.kind === k).length >= 2, `MENU_DEFAULT has fewer than 2 ${k} items`);
  assertEquals(rows.filter((r) => !MENU_KINDS.includes(r.kind)).map((r) => r.kind), [], 'MENU_DEFAULT kinds');
  assertEquals(new Set(rows.map((r) => `${r.kind}|${r.code}`)).size, rows.length, 'MENU_DEFAULT (kind, code) unique');
  return rows;
}

const byKindCode = (a: { 0: string; 1: string }, b: { 0: string; 1: string }) => `${a[0]}|${a[1]}`.localeCompare(`${b[0]}|${b[1]}`);
const wantMenu = (menu: MenuDefaultRow[]): MenuView[] =>
  menu.map((r): MenuView => [r.kind, r.code, r.label, r.sortOrder, true]).sort(byKindCode);
const viewOf = (rows: MenuRowDb[]): MenuView[] => rows.map((r): MenuView => [r.kind, r.code, r.label, r.sort_order, r.is_active]);
const idsOf = (rows: MenuRowDb[]) => rows.map((r) => [r.kind, r.code, r.id]);

async function centerId(slug: string): Promise<string> {
  const { data, error } = await admin.from('centers').select('id').eq('slug', slug).maybeSingle();
  if (error) throw error;
  assert(data, `center ${slug} not seeded`);
  return data.id as string;
}

async function menuAt(slug: string): Promise<MenuRowDb[]> {
  const { data, error } = await admin.from('menu_items').select('id, kind, code, label, sort_order, is_active')
    .eq('center_id', await centerId(slug));
  if (error) throw error;
  return (data as MenuRowDb[]).slice().sort((a, b) => `${a.kind}|${a.code}`.localeCompare(`${b.kind}|${b.code}`));
}

async function upsertMenuItem(slug: string, r: MenuDefaultRow, label: string, active: boolean): Promise<void> {
  const { error } = await admin.rpc('ops_upsert_menu_item', {
    p_center_id: await centerId(slug), p_kind: r.kind, p_code: r.code, p_label: label, p_sort_order: r.sortOrder, p_is_active: active,
  });
  if (error) throw error;
}

async function tableCount(table: string): Promise<number> {
  const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true });
  if (error) throw error;
  return count ?? -1;
}

/** [credit_ledger, visits, orders, audit_events, menu_items] row counts (service role; read-only). */
async function counts(): Promise<number[]> {
  return [
    await tableCount('credit_ledger'), await tableCount('visits'), await tableCount('orders'),
    await tableCount('audit_events'), await tableCount('menu_items'),
  ];
}

/** Drifts MENU_DEFAULT[0]'s label and deactivates MENU_DEFAULT[1] at `slug`, so a run of the script must write. */
async function drift(menu: MenuDefaultRow[], slug: string): Promise<void> {
  await upsertMenuItem(slug, menu[0], 'E2E Drift', true);
  await upsertMenuItem(slug, menu[1], menu[1].label, false);
  const rows = await menuAt(slug);
  assert(viewOf(rows).some((v) => v[2] === 'E2E Drift'), 'setup: label drift not applied');
  assert(viewOf(rows).some((v) => v[4] === false), 'setup: deactivation not applied');
}

async function restore(menu: MenuDefaultRow[], slug: string): Promise<void> {
  for (const r of menu) await upsertMenuItem(slug, r, r.label, true);
}

Deno.test({
  name: 'AC-20 run twice on e2e-center → same ids/codes/labels = MENU_DEFAULT',
  ignore: !LOCAL,
  fn: async () => {
    const menu = await menuDefault();
    const want = wantMenu(menu);
    await seedFixtures();
    const ids0 = idsOf(await menuAt(SLUG));
    await drift(menu, SLUG);
    try {
      const first = await seedCenterMenu(['--slug', SLUG]);
      assertEquals(first.code, 0, `first run failed:\n${first.stderr}`);
      const rows1 = await menuAt(SLUG);
      assertEquals(viewOf(rows1), want, 'menu after the first run ≠ MENU_DEFAULT (kind, code, label, sortOrder, active)');
      assertEquals(idsOf(rows1), ids0, 'menu ids changed (rows recreated, not upserted through ops_upsert_menu_item)');

      const second = await seedCenterMenu(['--slug', SLUG]);
      assertEquals(second.code, 0, `second run failed:\n${second.stderr}`);
      const rows2 = await menuAt(SLUG);
      assertEquals(viewOf(rows2), want, 'menu after the second run ≠ MENU_DEFAULT');
      assertEquals(idsOf(rows2), ids0, 'menu ids changed on the second run');
    } finally {
      await restore(menu, SLUG);
    }
  },
});

Deno.test({
  name: 'AC-20 valid-format unknown slug → exit 2, 0 rows',
  ignore: !LOCAL,
  fn: async () => {
    await seedFixtures();
    const slug = `e2e-tmp-${runId}-none`;
    const c = await admin.from('centers').select('id', { count: 'exact', head: true }).eq('slug', slug);
    if (c.error) throw c.error;
    assertEquals(c.count, 0, `setup: a center ${slug} exists`);
    const before = await counts();

    const out = await seedCenterMenu(['--slug', slug]);

    assertEquals(out.code, 2, `unknown slug: exit code (stdout: ${out.stdout}; stderr: ${out.stderr})`);
    assertEquals(await counts(), before, '[credit_ledger, visits, orders, audit_events, menu_items] changed for an unknown slug');
  },
});

Deno.test({
  name: 'AC-20 0 new credit_ledger/visits/orders/audit_events rows',
  ignore: !LOCAL,
  fn: async () => {
    const menu = await menuDefault();
    await seedFixtures();
    await drift(menu, SLUG);
    try {
      const before = await counts();
      for (const n of [1, 2]) {
        const out = await seedCenterMenu(['--slug', SLUG]);
        assertEquals(out.code, 0, `run ${n} failed:\n${out.stderr}`);
      }
      assertEquals(await counts(), before, '[credit_ledger, visits, orders, audit_events, menu_items] changed by two runs on e2e-center');
      // non-vacuity: the runs above did write (the drift is gone), so "no other rows" is about a run that wrote
      assertEquals(viewOf(await menuAt(SLUG)), wantMenu(menu), 'the runs did not restore MENU_DEFAULT (nothing was written)');
    } finally {
      await restore(menu, SLUG);
    }
  },
});
