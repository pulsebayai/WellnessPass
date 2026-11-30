// Service-role helper for Playwright tests that need throwaway data (02 plan step 1; grows in step 12).
// Safety: refuses to run unless SUPABASE_URL is the local stack or hosted dev (ywubiirafqprhipoihak).
// Staging/prod never get a service key, so tests that need this helper skip there (`hasServiceKey()`).
// Test data hygiene (docs/test-data.md): random +91 90000 5xxxx numbers, "E2E Tmp <n>" names, deleted afterwards.
import { BCRYPT_COST } from '@wp/domain';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
// bcryptjs is a root devDependency (also used by scripts/seed-fixtures.ts); resolved from the workspace root.
import bcrypt from 'bcryptjs';
import { FIXTURE_PIN } from '../helpers';
import { IpBudget, type OpenWindow } from './ip-budget';

const DEV_REF = 'ywubiirafqprhipoihak';

export function hasServiceKey(): boolean {
  return Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.SUPABASE_URL);
}

/** Throws unless the URL is the local stack or hosted dev. Never derived from the target itself. */
export function assertSafeTarget(url: string | undefined): string {
  if (!url) throw new Error('admin-db: SUPABASE_URL is not set');
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('admin-db: SUPABASE_URL is not a URL');
  }
  const local = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  const dev = u.protocol === 'https:' && u.hostname === `${DEV_REF}.supabase.co`;
  if (!local && !dev) throw new Error(`admin-db: refusing to use a service key against ${u.hostname} (local or dev only)`);
  return url;
}

let client: SupabaseClient | null = null;
export function adminDb(): SupabaseClient {
  if (client) return client;
  const url = assertSafeTarget(process.env.SUPABASE_URL);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('admin-db: SUPABASE_SERVICE_ROLE_KEY is not set');
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

export type ThrowawayUser = { id: string; phoneE164: string; local: string; name: string };

const created: string[] = [];
let seq = 0;
// +91 90000 5xxxx: same throwaway range as the Deno tests; hosted re-runs never collide with fixtures (…0000x).
const nextPhone = () => `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;

/** Creates a member-only user (no role, no app_role written) whose PIN is the fixture PIN. Recorded for teardown. */
export async function createThrowawayUser(): Promise<ThrowawayUser> {
  const admin = adminDb();
  let phoneE164 = nextPhone();
  let res = await admin.auth.admin.createUser({ phone: phoneE164, phone_confirm: true });
  for (let i = 0; res.error && i < 3; i++) {
    phoneE164 = nextPhone();
    res = await admin.auth.admin.createUser({ phone: phoneE164, phone_confirm: true });
  }
  if (res.error || !res.data.user) throw new Error(`admin-db: createUser failed: ${res.error?.message ?? 'no user'}`);
  const id = res.data.user.id;
  created.push(id);
  const email = `u-${id}@users.wellnesspass.invalid`;
  const upd = await admin.auth.admin.updateUserById(id, { email, email_confirm: true });
  if (upd.error) throw new Error(`admin-db: set synthetic email failed: ${upd.error.message}`);
  seq += 1;
  const name = `E2E Tmp ${Math.floor(Math.random() * 9000) + 1000}${seq}`;
  const p1 = await admin.from('profiles').insert({ id, display_name: name, phone_e164: phoneE164 });
  if (p1.error) throw new Error(`admin-db: insert profile failed: ${p1.error.message}`);
  const p2 = await admin.from('auth_pins').insert({ user_id: id, pin_hash: bcrypt.hashSync(FIXTURE_PIN, BCRYPT_COST) });
  if (p2.error) throw new Error(`admin-db: insert auth_pins failed: ${p2.error.message}`);
  return { id, phoneE164, local: phoneE164.slice(3), name };
}

/** Deletes every user this process created (profiles and pins cascade). Safe to call more than once. */
export async function deleteThrowawayUsers(): Promise<void> {
  if (!created.length) return;
  const admin = adminDb();
  const failures: string[] = [];
  for (const id of created.splice(0)) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) failures.push(`${id}: ${error.message}`);
  }
  if (failures.length) throw new Error(`admin-db: could not delete throwaway users: ${failures.join('; ')}`);
}

/** Busiest open pin-login window (any `pin-login:*` key) from auth_rate_limits; local + dev only. */
export async function readPinLoginWindow(): Promise<OpenWindow | null> {
  const { data, error } = await adminDb()
    .from('auth_rate_limits')
    .select('key, count, window_start')
    .like('key', 'pin-login:%')
    .order('window_start', { ascending: false })
    .limit(20);
  if (error) throw new Error(`admin-db: read auth_rate_limits failed: ${error.message}`);
  const openSince = Date.now() - 60_000;
  const open = (data ?? [])
    .map((r) => ({ count: Number(r.count), windowStart: new Date(String(r.window_start)) }))
    .filter((r) => r.windowStart.getTime() > openSince)
    .sort((a, b) => b.count - a.count);
  return open[0] ?? null;
}

/**
 * One pacer per Playwright worker (workers: 1, so one per run): every sign-in through the web console calls
 * pin-login from the web server, so all files share this instance. Without a service key it counts own calls.
 */
export const pinLoginBudget = new IpBudget({
  bucket: 'pin-login:* (runner IP, via web server)',
  readWindow: hasServiceKey() ? readPinLoginWindow : undefined,
});
