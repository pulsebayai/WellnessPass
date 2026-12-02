// 02 step 33 (owner decision 2): scripts/bootstrap-platform-admin.ts against the local stack. The DB-dependent half
// of the guard lives here because the `unit` job (scripts/tests/bootstrap-guard.test.ts) has no database.
// Local stack only (ci.yml functions job; every case is ignored on hosted, and the file is not in regression.yml):
// the script writes a platform admin, and only one active platform admin may exist (partial unique index).
// Service key; no pin-login calls (0 per-IP budget, T-2).
//
// Isolation (Deno runs test files one after another, no --parallel): each case first runs scripts/seed-fixtures.ts,
// so …0004 is the active platform admin, and its `finally` revokes the bootstrapped role, deletes every GoTrue user
// with the throwaway phone and re-runs the seed, which re-inserts …0004's platform_admin row. The last case checks
// that end state, so a broken cleanup fails here and not later in console-admin / seed-fixtures. Other platform
// admins that may be active at file start (only leftovers of earlier local runs; CI starts from migrations) are
// revoked, never restored: revoked rows cannot be re-activated, and personas.ts / admin-sql-concurrency reuse
// whichever platform admin is active. Seeding sets the fixtures' PIN to 482915 (as seed-fixtures.test.ts does).
// Test data: +91 90000 5xxxx phone, "E2E Tmp Bootstrap <runId>" name (docs/test-data.md).
import { assert, assertEquals, assertMatch, assertNotEquals } from 'jsr:@std/assert@1';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { BCRYPT_COST, isValidPin } from '../../functions/_shared/pin.ts';
import { serviceClient, syntheticEmail } from './test-utils/session.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const FIXTURE_PA_PHONE = '+919000000004';
const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 3).toString(36)}`;
const NAME = `E2E Tmp Bootstrap ${runId}`;
const admin = LOCAL ? serviceClient() : (null as never);
const dec = new TextDecoder();

type Out = { code: number; stdout: string; stderr: string };

async function seed(): Promise<void> {
  const p = await new Deno.Command('node', { args: ['scripts/seed-fixtures.ts'], env: { FIXTURE_PIN: '482915' } }).output();
  assertEquals(p.code, 0, `seed failed: ${dec.decode(p.stderr)}`);
}

async function bootstrap(phone: string, name: string): Promise<Out> {
  const p = await new Deno.Command('node', { args: ['scripts/bootstrap-platform-admin.ts', '--phone', phone, '--name', name] }).output();
  return { code: p.code, stdout: dec.decode(p.stdout), stderr: dec.decode(p.stderr) };
}

async function goTrueIdsByPhone(phone: string): Promise<string[]> {
  const want = phone.replace(/^\+/, '');
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`listUsers: ${error.message}`);
    for (const u of data.users) if ((u.phone ?? '').replace(/^\+/, '') === want) ids.push(u.id);
    if (data.users.length < 1000) return ids;
  }
}

/** A +91 90000 5xxxx phone with no profile and no GoTrue user yet. */
async function freshPhone(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const phone = `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    const p = await admin.from('profiles').select('id').eq('phone_e164', phone);
    if (p.error) throw p.error;
    if (p.data.length === 0 && (await goTrueIdsByPhone(phone)).length === 0) return phone;
  }
  throw new Error('no free +91 90000 5xxxx phone found');
}

async function activePlatformAdmins(): Promise<Array<{ id: string; user_id: string; created_at: string }>> {
  const { data, error } = await admin.from('role_assignments').select('id, user_id, created_at')
    .eq('role', 'platform_admin').is('revoked_at', null);
  if (error) throw error;
  return data as Array<{ id: string; user_id: string; created_at: string }>;
}

/** Revokes active platform_admin rows (an allowed update), optionally keeping one user's. */
async function revokePlatformAdmins(keepUserId?: string): Promise<void> {
  for (const r of await activePlatformAdmins()) {
    if (r.user_id === keepUserId) continue;
    // revoked_at never before created_at (table check); +1 ms because Date.parse truncates microseconds.
    const at = new Date(Math.max(Date.now(), Date.parse(r.created_at) + 1)).toISOString();
    const u = await admin.from('role_assignments').update({ revoked_at: at }).eq('id', r.id).is('revoked_at', null);
    if (u.error) throw u.error;
  }
}

async function profileIdByPhone(phone: string): Promise<string | null> {
  const { data, error } = await admin.from('profiles').select('id').eq('phone_e164', phone).maybeSingle();
  if (error) throw error;
  return (data?.id as string | undefined) ?? null;
}

async function maxAuditId(): Promise<number> {
  const { data, error } = await admin.from('audit_events').select('id').order('id', { ascending: false }).limit(1);
  if (error) throw error;
  return data.length ? Number(data[0].id) : 0;
}

/** Seeds, then leaves …0004 as the only active platform admin. Returns …0004's user id. */
async function seededWithFixturePa(): Promise<string> {
  // a leftover active platform admin of another user would make the seed's …0004 insert hit the unique index
  const fixturePa = await profileIdByPhone(FIXTURE_PA_PHONE);
  await revokePlatformAdmins(fixturePa ?? undefined);
  await seed();
  const id = await profileIdByPhone(FIXTURE_PA_PHONE);
  assert(id, '…0004 not seeded');
  const active = await activePlatformAdmins();
  assertEquals(active.map((r) => r.user_id), [id], 'after seeding, …0004 must be the only active platform admin');
  return id;
}

/** Removes everything a bootstrap run may have created for `phone`, then re-seeds (restores …0004). */
async function cleanup(phone: string): Promise<string[]> {
  const problems: string[] = [];
  try {
    for (const id of await goTrueIdsByPhone(phone)) {
      const r = await admin.from('role_assignments').update({ revoked_at: new Date().toISOString() })
        .eq('user_id', id).is('revoked_at', null);
      if (r.error) problems.push(`revoke roles of ${id}: ${r.error.message}`);
      const d = await admin.auth.admin.deleteUser(id);
      if (d.error) problems.push(`delete user ${id}: ${d.error.message}`);
    }
    const orphan = await profileIdByPhone(phone);
    if (orphan) problems.push(`profile ${orphan} for the throwaway phone survived the user delete`);
    await seededWithFixturePa();
  } catch (e) {
    problems.push(`cleanup: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (problems.length) console.error(`bootstrap-platform-admin cleanup problems:\n${problems.join('\n')}`);
  return problems;
}

/** Six-digit runs not embedded in a longer number (the shape of a temporary PIN). */
function pinShaped(text: string): string[] {
  return [...text.matchAll(/(?<!\d)\d{6}(?!\d)/g)].map((m) => m[0]);
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const cleanupProblems: string[] = [];

Deno.test({
  name: 'refuses when an active platform admin exists (seed …0004) and writes nothing',
  ignore: !LOCAL,
  fn: async () => {
    const phone = await freshPhone();
    try {
      const fixturePa = await seededWithFixturePa();
      const [paRow] = await activePlatformAdmins();
      const auditBefore = await maxAuditId();

      const out = await bootstrap(phone, NAME);

      assertNotEquals(out.code, 0, `exited 0 although …0004 is an active platform admin; stdout: ${out.stdout}`);
      assertMatch(out.stderr, /platform admin/i, `stderr does not explain the refusal: ${out.stderr}`);
      assertMatch(out.stderr, /already|exists/i, `stderr does not say a platform admin already exists: ${out.stderr}`);
      assertEquals(pinShaped(out.stdout + out.stderr), [], 'a PIN-shaped value was printed on refusal');
      assertEquals(await goTrueIdsByPhone(phone), [], 'a GoTrue user was created');
      assertEquals(await profileIdByPhone(phone), null, 'a profile was created');
      assertEquals(await maxAuditId(), auditBefore, 'an audit row was written');
      const after = await activePlatformAdmins();
      assertEquals(after.map((r) => [r.id, r.user_id]), [[paRow.id, fixturePa]], 'the active platform admin changed');
    } finally {
      cleanupProblems.push(...await cleanup(phone));
    }
  },
});

Deno.test({
  name: 'with no active platform admin: GoTrue user, profile, auth_pins must_change_pin=true, platform_admin row, 1 system audit row; stdout prints the temporary PIN exactly once',
  ignore: !LOCAL,
  fn: async () => {
    const phone = await freshPhone();
    try {
      await seededWithFixturePa();
      await revokePlatformAdmins();
      assertEquals(await activePlatformAdmins(), [], 'setup: an active platform admin is left');
      const auditBefore = await maxAuditId();

      const out = await bootstrap(phone, NAME);
      assertEquals(out.code, 0, `bootstrap failed: ${out.stderr}`);

      // GoTrue user as in 01: phone confirmed, synthetic email, no password sign-in path
      const ids = await goTrueIdsByPhone(phone);
      assertEquals(ids.length, 1, `expected 1 GoTrue user for the phone, got ${ids.length}`);
      const uid = ids[0];
      const u = await admin.auth.admin.getUserById(uid);
      if (u.error) throw u.error;
      assertEquals(u.data.user.email, syntheticEmail(uid), 'synthetic email');
      assert(u.data.user.phone_confirmed_at, 'phone not confirmed');

      // profile
      const prof = await admin.from('profiles').select('id, display_name, phone_e164').eq('id', uid).single();
      if (prof.error) throw prof.error;
      assertEquals([prof.data.display_name, prof.data.phone_e164], [NAME, phone], 'profile');

      // auth_pins: temporary PIN, forced change
      const pins = await admin.from('auth_pins').select('pin_hash, must_change_pin, failed_attempts, locked_until')
        .eq('user_id', uid).single();
      if (pins.error) throw pins.error;
      assertEquals([pins.data.must_change_pin, pins.data.failed_attempts, pins.data.locked_until], [true, 0, null], 'auth_pins state');
      assertEquals(bcrypt.getRounds(pins.data.pin_hash as string), BCRYPT_COST, 'bcrypt cost = BCRYPT_COST (D-26)');

      // stdout prints the temporary PIN exactly once (and stderr never)
      const verified = [...new Set(pinShaped(out.stdout))].filter((c) => bcrypt.compareSync(c, pins.data.pin_hash as string));
      assertEquals(verified.length, 1, `stdout must hold exactly one value that verifies against the stored hash; stdout:\n${out.stdout}`);
      const pin = verified[0];
      assert(isValidPin(pin), 'temporary PIN fails isValidPin');
      assertEquals(count(out.stdout, pin), 1, 'the temporary PIN appears more than once on stdout');
      assertEquals(count(out.stderr, pin), 0, 'the temporary PIN appears on stderr');

      // exactly one role: platform_admin, no center, active
      const roles = await admin.from('role_assignments').select('id, role, center_id, revoked_at').eq('user_id', uid);
      if (roles.error) throw roles.error;
      assertEquals(roles.data.map((r) => [r.role, r.center_id, r.revoked_at]), [['platform_admin', null, null]], 'role rows');
      const raId = roles.data[0].id as string;
      assertEquals((await activePlatformAdmins()).map((r) => r.user_id), [uid], 'the bootstrapped user is the only active platform admin');

      // exactly one audit row, actor_role system, no PIN / phone / name / hash
      const audit = await admin.from('audit_events').select('*').gt('id', auditBefore).order('id');
      if (audit.error) throw audit.error;
      assertEquals(audit.data.length, 1, `expected 1 audit row, got ${audit.data.length}`);
      const row = audit.data[0];
      assertEquals([row.actor_role, row.actor_id], ['system', null], 'audit actor');
      assert([uid, raId].includes(row.object_id as string), `audit object_id ${row.object_id} is neither the user nor the assignment`);
      const text = JSON.stringify(row);
      assert(!text.includes(pin), 'audit row holds the temporary PIN');
      assert(!text.includes(phone.slice(3)), 'audit row holds the phone');
      assert(!text.includes(NAME), 'audit row holds the display name');
      assert(!/\$2[aby]\$/.test(text), 'audit row holds a bcrypt hash');
    } finally {
      cleanupProblems.push(...await cleanup(phone));
    }
  },
});

Deno.test({
  name: 'cleanup restored the fixtures: …0004 is the only active platform admin, no throwaway bootstrap profile left',
  ignore: !LOCAL,
  fn: async () => {
    assertEquals(cleanupProblems, [], 'cleanup reported problems');
    const fixturePa = await profileIdByPhone(FIXTURE_PA_PHONE);
    assert(fixturePa, '…0004 missing');
    assertEquals((await activePlatformAdmins()).map((r) => r.user_id), [fixturePa]);
    const pin = await admin.from('auth_pins').select('must_change_pin').eq('user_id', fixturePa).single();
    if (pin.error) throw pin.error;
    assertEquals(pin.data.must_change_pin, false, '…0004 has a pending PIN change');
    const left = await admin.from('profiles').select('id').eq('display_name', NAME);
    if (left.error) throw left.error;
    assertEquals(left.data.length, 0, 'a bootstrap profile of this run is left');
  },
});
