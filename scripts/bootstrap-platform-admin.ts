// Creates the first platform admin of an environment (02 FR-8 B, owner decision 2). Run once per environment by the
// owner (staging/prod at release; the production-gate hook blocks Claude from running it against those).
// Refuses if an active platform admin exists. Otherwise: GoTrue user as in 01 (phone confirmed, synthetic .invalid
// email, no password), profile, auth_pins with a suggestPin() temporary PIN (BCRYPT_COST, must_change_pin=true),
// platform_admin role assignment, exactly one `system` audit row (no PIN, phone or name). The temporary PIN is
// printed once on stdout and nowhere else. On a failure after the GoTrue user exists, that user is deleted
// (profile, auth_pins and role rows cascade) and the PIN is never printed.
// Usage: node scripts/bootstrap-platform-admin.ts --phone <+91…> --name <display name> [--confirm-env=<project ref>]
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Local or approved non-production refs (scripts/assert-dev-ref.sh)
// need no --confirm-env; any other project needs --confirm-env equal to its ref.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
// Direct file imports: root does not depend on @wp/domain (see seed-fixtures.ts).
import { BCRYPT_COST, isValidPin, suggestPin } from '../packages/domain/src/pin.ts';
import { normalizePhoneIN } from '../packages/domain/src/phone.ts';

const USAGE =
  'Usage: node scripts/bootstrap-platform-admin.ts --phone <+91XXXXXXXXXX> --name <display name> [--confirm-env=<project ref>]\n' +
  'Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. --confirm-env is required for any project that is not local or dev.\n';

function fail(message: string, code = 1): never {
  process.stderr.write(message.endsWith('\n') ? message : `${message}\n`);
  process.exit(code);
}

// (1) Arguments first: nothing from the environment, no network.
function parseArgs(argv: string[]): { phone: string; name: string; confirmEnv: string | null } {
  const values: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(phone|name|confirm-env)(?:=(.*))?$/s.exec(argv[i]!);
    if (!m) fail(`Unknown argument.\n${USAGE}`);
    const value = m[2] ?? argv[++i];
    if (value === undefined || m[1]! in values) fail(USAGE);
    values[m[1]!] = value;
  }
  if (values.phone === undefined || values.name === undefined) fail(USAGE);
  const phone = normalizePhoneIN(values.phone);
  if (!phone.ok) fail(`--phone must be an Indian mobile number.\n${USAGE}`);
  const name = values.name.trim();
  if (name.length < 1 || name.length > 80) fail(`--name must be 1 to 80 characters.\n${USAGE}`);
  return { phone: phone.e164, name, confirmEnv: values['confirm-env'] ?? null };
}

const args = parseArgs(process.argv.slice(2));

// (2) Environment guard, still before any client exists.
const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.env.SUPABASE_URL ?? '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
if (!url) fail(`SUPABASE_URL is required.\n${USAGE}`);
const devOrLocal = spawnSync('bash', [path.join(here, 'assert-dev-ref.sh'), url], { encoding: 'utf8' }).status === 0;
if (!devOrLocal) {
  const ref = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/.exec(url)?.[1];
  if (!ref) fail(`refusing: ${url} is not local, not an approved non-production project and not a https://<ref>.supabase.co URL`, 3);
  if (args.confirmEnv !== ref) {
    fail(`refusing: ${ref} is not local or an approved non-production project; re-run with --confirm-env=${ref} to confirm this target`, 3);
  }
}
if (!key) fail(`SUPABASE_SERVICE_ROLE_KEY is required.\n${USAGE}`);

// (3) Only now load the client.
const { createClient } = await import('@supabase/supabase-js');
const bcrypt = (await import('bcryptjs')).default;
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

async function activePlatformAdminUsers(): Promise<string[]> {
  const r = await admin.from('role_assignments').select('user_id').eq('role', 'platform_admin').is('revoked_at', null);
  if (r.error) throw new Error(`reading role_assignments: ${r.error.message}`);
  return (r.data as Array<{ user_id: string }>).map((x) => x.user_id);
}

const ALREADY = 'refusing: an active platform admin already exists in this environment; nothing was written';

try {
  if ((await activePlatformAdminUsers()).length > 0) fail(ALREADY, 4);
  const existing = await admin.from('profiles').select('id').eq('phone_e164', args.phone).maybeSingle();
  if (existing.error) throw new Error(`reading profiles: ${existing.error.message}`);
  if (existing.data) fail('refusing: an account with this phone already exists; nothing was written', 4);
} catch (e) {
  fail(`bootstrap failed before writing anything: ${e instanceof Error ? e.message : String(e)}`, 5);
}

const pin = suggestPin();
if (!isValidPin(pin)) fail('internal error: suggested PIN is invalid', 5); // suggestPin guarantees this

const created = await admin.auth.admin.createUser({ phone: args.phone, phone_confirm: true });
if (created.error || !created.data.user) {
  fail(`bootstrap failed creating the auth user (nothing was written): ${created.error?.message ?? 'no user returned'}`, 5);
}
const userId = created.data.user.id;

class Refusal extends Error {}

try {
  const upd = await admin.auth.admin.updateUserById(userId, { email: `u-${userId}@users.wellnesspass.invalid`, email_confirm: true });
  if (upd.error) throw new Error(`setting the synthetic email: ${upd.error.message}`);

  const prof = await admin.from('profiles').insert({ id: userId, display_name: args.name, phone_e164: args.phone });
  if (prof.error) throw new Error(`inserting the profile: ${prof.error.message}`);

  const pins = await admin.from('auth_pins').insert({
    user_id: userId, pin_hash: bcrypt.hashSync(pin, BCRYPT_COST), failed_attempts: 0, locked_until: null, must_change_pin: true,
  });
  if (pins.error) throw new Error(`inserting auth_pins: ${pins.error.message}`);

  const role = await admin.from('role_assignments').insert({ user_id: userId, role: 'platform_admin', center_id: null })
    .select('id').single();
  if (role.error) throw new Error(`inserting the platform_admin assignment: ${role.error.message}`);

  // A concurrent run may have passed the first check too: keep at most one bootstrapped platform admin.
  if ((await activePlatformAdminUsers()).some((id) => id !== userId)) throw new Refusal(ALREADY);

  const audit = await admin.from('audit_events').insert({
    actor_id: null, actor_role: 'system', action: 'account.created', object_type: 'account', object_id: userId,
    center_id: null, reason: 'bootstrap: first platform admin',
    after: { user_id: userId, role: 'platform_admin', must_change_pin: true },
  });
  if (audit.error) throw new Error(`inserting the audit row: ${audit.error.message}`);
} catch (e) {
  // Compensate: deleting the auth user cascades to profile, auth_pins and role_assignments.
  const del = await admin.auth.admin.deleteUser(userId).catch((x: unknown) => ({ error: x as Error }));
  const why = e instanceof Error ? e.message : String(e);
  if (del.error) {
    fail(`bootstrap failed: ${why}\ncompensation failed: auth user ${userId} was NOT deleted (${del.error.message}); delete it by hand (docs/test-data.md, orphan runbook)`, 5);
  }
  fail(e instanceof Refusal ? why.replace('nothing was written', 'the account created by this run was deleted') : `bootstrap failed: ${why}\nthe auth user created by this run was deleted`, e instanceof Refusal ? 4 : 5);
}

process.stdout.write('Platform admin created. Hand the temporary PIN over in person; it must be changed at first sign-in.\n');
process.stdout.write(`Temporary PIN (shown once): ${pin}\n`);
