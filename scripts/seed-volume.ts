// Volume seed for the nightly timing check (03 AC-30, D-43; spec Test strategy → Volume). Dev or local only.
// (1) Guards first, before any network call or psql call: scripts/assert-dev-db-url.sh "$DEV_DB_URL",
//     scripts/assert-dev-ref.sh "$SUPABASE_URL", then the SUPABASE_URL ref must equal the DEV_DB_URL ref
//     (local: both local). Any failure → exit 3.
// (2) Centers vol-a / vol-b upserted active (service role, as seed-fixtures.ts).
// (3) 2,000 members (+91 90000 20000…21999, "E2E Vol 0001…2000") + the probe admin (+91 90000 29990) through the
//     GoTrue admin API, exactly the seed-fixtures.ts sequence; only users missing from profiles are created
//     (about 5 creates in flight).
// (4) Probe admin: center_admin at vol-a and vol-b; probe admin and member 0001 get FIXTURE_PIN.
// (5) 04 AC-20: psql "$DEV_DB_URL" -c <menu SQL>: the placeholder menu (scripts/menu-default.ts) at vol-a and vol-b
//     through public.ops_upsert_menu_item (never a direct menu_items insert, never REST); runs on every seed, so a
//     drifted label is restored; no ledger, visit, order or audit row.
// (6) psql "$DEV_DB_URL" -v ON_ERROR_STOP=1 -v probe_id=<uuid> -f scripts/seed-volume.sql (memberships + ledger).
// Prints counts only: never a phone, a name or a URL (DEV_DB_URL holds the DB password). Errors print codes only.
// Env: DEV_DB_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FIXTURE_PIN (6 digits).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
// Direct file import, as seed-fixtures.ts.
import { BCRYPT_COST } from '../packages/domain/src/pin.ts';
import { MENU_DEFAULT } from './menu-default.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const dbUrl = process.env.DEV_DB_URL ?? '';
const apiUrlIn = process.env.SUPABASE_URL ?? '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const pin = process.env.FIXTURE_PIN ?? '';

const refuse = (what: string): never => {
  process.stderr.write(`refusing to seed volume: ${what}\n`);
  process.exit(3);
};

// ---- (1) guards: nothing below this block runs unless all three pass ----
const dbGuard = spawnSync('bash', [path.join(here, 'assert-dev-db-url.sh'), dbUrl], { encoding: 'utf8' });
const dbMatch = /^ok ([a-z0-9]+)\n?$/.exec(dbGuard.stdout ?? '');
if (dbGuard.status !== 0 || !dbMatch) refuse('DEV_DB_URL is not the dev or local database');
const dbRef = dbMatch![1];

const apiGuard = spawnSync('bash', [path.join(here, 'assert-dev-ref.sh'), apiUrlIn], { encoding: 'utf8' });
if (apiGuard.status !== 0) refuse('SUPABASE_URL is not an approved non-production project');
let apiRef: string;
let apiUrl: string;
if (/^http:\/\/(127\.0\.0\.1|localhost):[0-9]+\/?$/.test(apiUrlIn)) {
  apiRef = 'local';
  apiUrl = apiUrlIn;
} else {
  const m = /^(?:https:\/\/([a-z0-9]{20})\.supabase\.co\/?|([a-z0-9]{20}))$/.exec(apiUrlIn);
  if (!m) refuse('SUPABASE_URL is not an approved non-production project');
  apiRef = (m![1] ?? m![2])!;
  apiUrl = `https://${apiRef}.supabase.co`;
}
if (apiRef !== dbRef) refuse('SUPABASE_URL and DEV_DB_URL name different projects');

if (!/^\d{6}$/.test(pin) || !key) {
  process.stderr.write('FIXTURE_PIN (6 digits) and SUPABASE_SERVICE_ROLE_KEY are required\n');
  process.exit(2);
}

/** Error text without any message (a GoTrue or PostgREST message may echo a phone): stage + code/status only. */
function fail(stage: string, err: unknown): never {
  const e = (err ?? {}) as { code?: unknown; status?: unknown; name?: unknown };
  const parts = [e.name, e.code, e.status].filter((x) => typeof x === 'string' || typeof x === 'number');
  process.stderr.write(`seed-volume: ${stage} failed${parts.length ? ` (${parts.join(' ')})` : ''}\n`);
  process.exit(1);
}

const admin = createClient(apiUrl, key, { auth: { persistSession: false, autoRefreshToken: false } });
const pinHash = bcrypt.hashSync(pin, BCRYPT_COST); // D-26

// ---- (2) centers ----
const CENTERS = [
  { slug: 'vol-a', name: 'E2E Vol Center A' },
  { slug: 'vol-b', name: 'E2E Vol Center B' },
] as const;
const centerIds: string[] = [];
for (const c of CENTERS) {
  const r = await admin.from('centers')
    .upsert({ slug: c.slug, name: c.name, timezone: 'Asia/Kolkata', is_active: true }, { onConflict: 'slug' })
    .select('id').single();
  if (r.error) fail('center upsert', r.error);
  centerIds.push(r.data.id as string);
}
process.stdout.write(`centers: ${centerIds.length}\n`);

// ---- (3) users ----
const MEMBERS = 2000;
const memberPhone = (n: number) => `+9190000${20000 + n - 1}`; // n = 1…2000 → +919000020000…+919000021999
const PROBE = { phone: '+919000029990', name: 'E2E Vol Probe Admin' };
const USERS: Array<{ phone: string; name: string }> = [
  ...Array.from({ length: MEMBERS }, (_, i) => ({ phone: memberPhone(i + 1), name: `E2E Vol ${String(i + 1).padStart(4, '0')}` })),
  PROBE,
];

const ids = new Map<string, string>(); // phone → user id
for (let i = 0; i < USERS.length; i += 200) {
  const chunk = USERS.slice(i, i + 200).map((u) => u.phone);
  const r = await admin.from('profiles').select('id, phone_e164').in('phone_e164', chunk);
  if (r.error) fail('profile lookup', r.error);
  for (const row of r.data as Array<{ id: string; phone_e164: string }>) ids.set(row.phone_e164, row.id);
}
const missing = USERS.filter((u) => !ids.has(u.phone));
process.stdout.write(`users: ${ids.size} found, ${missing.length} to create\n`);

async function createOne(u: { phone: string; name: string }) {
  const created = await admin.auth.admin.createUser({ phone: u.phone, phone_confirm: true });
  if (created.error) fail('user create', created.error);
  const id = created.data.user!.id;
  const upd = await admin.auth.admin.updateUserById(id, { email: `u-${id}@users.wellnesspass.invalid`, email_confirm: true });
  if (upd.error) fail('user update', upd.error);
  const p = await admin.from('profiles').upsert({ id, display_name: u.name, phone_e164: u.phone });
  if (p.error) fail('profile upsert', p.error);
  ids.set(u.phone, id);
}

// Fixed-size worker pool (about 5 GoTrue calls in flight), no extra dependency.
let next = 0;
let done = 0;
await Promise.all(Array.from({ length: 5 }, async () => {
  while (next < missing.length) {
    const u = missing[next++];
    await createOne(u);
    done += 1;
    if (done % 250 === 0) process.stdout.write(`users created: ${done}\n`);
  }
}));
process.stdout.write(`users: ${ids.size} total\n`);

// ---- (4) probe admin role + PINs ----
const probeId = ids.get(PROBE.phone)!;
const member1Id = ids.get(memberPhone(1))!;
const active = await admin.from('role_assignments').select('center_id')
  .eq('user_id', probeId).eq('role', 'center_admin').is('revoked_at', null);
if (active.error) fail('role lookup', active.error);
const have = new Set((active.data as Array<{ center_id: string }>).map((r) => r.center_id));
const roleRows = centerIds.filter((c) => !have.has(c)).map((c) => ({ user_id: probeId, role: 'center_admin', center_id: c }));
if (roleRows.length) {
  const ins = await admin.from('role_assignments').insert(roleRows);
  if (ins.error) fail('role insert', ins.error);
}
for (const id of [probeId, member1Id]) {
  const a = await admin.from('auth_pins').upsert({
    user_id: id, pin_hash: pinHash, failed_attempts: 0, locked_until: null, must_change_pin: false, updated_at: new Date().toISOString(),
  });
  if (a.error) fail('pin upsert', a.error);
}
process.stdout.write(`probe roles added: ${roleRows.length}; pins set: 2\n`);

// ---- (5) + (6) owner via psql, only after the guards above ----
// psql by name (PATH). Output captured: stdout holds only the script's counts; stderr (notices, errors) is printed
// with phone-like digit runs and quoted host names masked, and terse verbosity drops DETAIL lines (key values).
const mask = (s: string) => s
  .replace(/\+?\d{10,}/g, '<digits>')
  .replace(/"[^"\n]*\.[^"\n]*"/g, '"<host>"')
  .replace(/postgres(ql)?:\/\/\S*/g, '<url>');
function runPsql(stage: string, args: string[]) {
  const r = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', ...args, dbUrl],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
  if (r.stdout) process.stdout.write(mask(r.stdout));
  if (r.stderr) process.stderr.write(mask(r.stderr));
  if (r.status !== 0) {
    process.stderr.write(`seed-volume: ${stage} psql exited ${r.status ?? 'by signal'}\n`);
    process.exit(1);
  }
}

// (5) menus: one DO block (one transaction) upserting every MENU_DEFAULT item at both volume centers.
const CODE_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
for (const m of MENU_DEFAULT) {
  if (!CODE_RE.test(m.code) || !Number.isInteger(m.sortOrder)) fail('menu definition', { code: 'invalid_menu_default' });
}
const menuValues = MENU_DEFAULT
  .map((m) => `(${lit(m.kind)}, ${lit(m.code)}, ${lit(m.label)}, ${m.sortOrder})`)
  .join(',\n      ');
const menuSql = `do $menu$
declare
  v_center record;
  v_item record;
begin
  if (select count(*) from public.centers c where c.slug in (${CENTERS.map((c) => lit(c.slug)).join(', ')})) <> ${CENTERS.length} then
    raise exception 'volume seed: centers vol-a / vol-b missing';
  end if;
  for v_center in select c.id, c.slug from public.centers c where c.slug in (${CENTERS.map((c) => lit(c.slug)).join(', ')}) loop
    for v_item in select * from (values
      ${menuValues}
    ) as m(kind, code, label, sort_order) loop
      perform public.ops_upsert_menu_item(v_center.id, v_item.kind::public.menu_item_kind, v_item.code, v_item.label,
                                          v_item.sort_order::integer, true);
    end loop;
  end loop;
end
$menu$;`;
runPsql('menu', ['-c', menuSql]);
process.stdout.write(`menus: ${CENTERS.length} centers x ${MENU_DEFAULT.length} items\n`);

// (6) memberships + ledger.
runPsql('volume', ['-v', `probe_id=${probeId}`, '-f', path.join(here, 'seed-volume.sql')]);
process.stdout.write('seed-volume: done\n');
