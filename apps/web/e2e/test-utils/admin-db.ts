// Service-role helper for Playwright tests that need throwaway data (02 plan step 1; grown in step 12: throwaway
// centers, role assignments, center (de)activation, must_change_pin flag, PIN reset via admin_reset_pin, run ledger).
// Safety: refuses to run unless SUPABASE_URL is the local stack or hosted dev (ywubiirafqprhipoihak).
// Staging/prod never get a service key, so tests that need this helper skip there (`hasServiceKey()`).
// Test data hygiene (docs/test-data.md): random +91 90000 5xxxx numbers, "E2E Tmp <n>" names, deleted afterwards.
import { BCRYPT_COST, PRIVACY_NOTICE_VERSION } from '@wp/domain';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// bcryptjs is a root devDependency (also used by scripts/seed-fixtures.ts); resolved from the workspace root.
import bcrypt from 'bcryptjs';
import { FIXTURE_PIN, PHONES } from '../helpers';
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
// 11 B4 (L-10 / flake follow-up from the B3 verifier: `center-pinning.spec.ts:225`, 02 T2): a number is never handed
// out twice in one run. Before, each draw was independent (≈ 50 draws over 10,000 numbers: a repeat in roughly one run
// in ten), so a test could get the phone of a user an earlier test of the same run had created and not yet deleted,
// and then read that user as "created" by the action under test. Every number drawn here is appended to a per-run
// file (Playwright restarts the worker after a failure, so memory alone would forget earlier draws) and a draw retries
// until it finds one that is not in it.
export function phoneLedgerPath(id = runId()): string {
  return path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), `wp-e2e-${id}-phones.txt`);
}
function drawnPhones(): Set<string> {
  const file = phoneLedgerPath();
  if (!fs.existsSync(file)) return new Set();
  return new Set(fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean));
}
const nextPhone = (): string => {
  const used = drawnPhones();
  if (used.size >= 9000) throw new Error('admin-db: this run has used up the +91 90000 5xxxx range');
  for (;;) {
    const phone = `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    if (used.has(phone)) continue;
    fs.appendFileSync(phoneLedgerPath(), `${phone}\n`);
    return phone;
  }
};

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
  recordInLedger('users', id);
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

// ---------- run ledger (read by global-teardown.ts) ----------
// Playwright restarts the worker after a failure, so in-memory lists are lost; every created user and center is
// also appended to a per-run file so the global teardown can clean up what the workers did not.

/** This run's id (set once in playwright.config.ts; a fallback keeps a stand-alone process consistent). */
export function runId(): string {
  process.env.WP_E2E_RUN_ID ||= Date.now().toString(36);
  return process.env.WP_E2E_RUN_ID;
}

export function ledgerPath(kind: 'users' | 'centers', id = runId()): string {
  return path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), `wp-e2e-${id}-${kind}.txt`);
}

function recordInLedger(kind: 'users' | 'centers', id: string): void {
  fs.appendFileSync(ledgerPath(kind), `${id}\n`);
}

export function readLedger(kind: 'users' | 'centers', id = runId()): string[] {
  const file = ledgerPath(kind, id);
  if (!fs.existsSync(file)) return [];
  return [...new Set(fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean))];
}

/**
 * Deletes every user this process created (profiles and pins cascade). Safe to call more than once.
 * 03 change #8 (D-38): before each delete, center_memberships is checked; a user holding a membership is never
 * deleted and is reported as "D-38 rule break" (one check, no retry). A failed check also leaves the user in place.
 */
export async function deleteThrowawayUsers(): Promise<void> {
  if (!created.length) return;
  const admin = adminDb();
  const failures: string[] = [];
  for (const id of created.splice(0)) {
    const problem = await membershipProblem(id);
    if (problem) {
      failures.push(problem);
      continue;
    }
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) failures.push(`${id}: ${error.message}`);
  }
  if (failures.length) throw new Error(`admin-db: could not delete throwaway users: ${failures.join('; ')}`);
}

/** 03 change #8 (D-38): null when the user holds no membership; otherwise the reason the user must not be deleted. */
export async function membershipProblem(userId: string): Promise<string | null> {
  const m = await adminDb().from('center_memberships').select('id', { count: 'exact', head: true }).eq('user_id', userId);
  if (m.error) return `membership check for user ${userId}: ${m.error.message}; not deleted`;
  if ((m.count ?? 0) > 0) return `D-38 rule break: user ${userId} holds a membership; not deleted`;
  return null;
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

// ---------- step 12: centers, roles, PIN state ----------

export type ThrowawayCenter = { id: string; slug: string; name: string };

const createdCenters: string[] = [];
let centerSeq = 0;

/**
 * Inserts an active center `e2e-tmp-<runId>-<n>` / `E2E Tmp <runId> <n>` (spec Fixtures). Never deleted: it is
 * deactivated by deactivateThrowawayCenters() / global-teardown (role assignments reference it).
 */
export async function createThrowawayCenter(): Promise<ThrowawayCenter> {
  centerSeq += 1;
  // Random part: the worker restarts after a failed test and its counter starts again at 1, so the random part alone
  // must keep slugs apart within a run: 10 hex digits (≈ 1e12; was 4 decimal digits, which collided after a restart,
  // 14 S11 verifier). Slug stays ≤ 40 chars: e2e-tmp- (8) + runId (≤ 10) + - (1) + 10 + seq.
  const n = `${randomUUID().replace(/-/g, '').slice(0, 10)}${centerSeq}`;
  const slug = `e2e-tmp-${runId()}-${n}`;
  const name = `E2E Tmp ${runId()} ${n}`;
  const { data, error } = await adminDb().from('centers').insert({ slug, name, is_active: true }).select('id').single();
  if (error || !data) throw new Error(`admin-db: insert center failed: ${error?.message ?? 'no row'}`);
  const id = String(data.id);
  createdCenters.push(id);
  recordInLedger('centers', id);
  return { id, slug, name };
}

/** Center (de)activation as the service role (the console action arrives in B). */
export async function setCenterActive(centerId: string, active: boolean): Promise<void> {
  const { error } = await adminDb().from('centers').update({ is_active: active }).eq('id', centerId);
  if (error) throw new Error(`admin-db: set center is_active=${active} failed: ${error.message}`);
}

/** Deactivates every still-active center this process created. Safe to call more than once. */
export async function deactivateThrowawayCenters(): Promise<void> {
  const ids = createdCenters.splice(0);
  if (!ids.length) return;
  const { error } = await adminDb().from('centers').update({ is_active: false }).in('id', ids).eq('is_active', true);
  if (error) throw new Error(`admin-db: deactivate throwaway centers failed: ${error.message}`);
}

export type StaffRole = 'staff' | 'center_admin' | 'platform_admin';

/** Inserts an active role assignment; returns its id. `centerId` is null only for platform_admin. */
export async function assignRole(userId: string, role: StaffRole, centerId: string | null): Promise<string> {
  const { data, error } = await adminDb()
    .from('role_assignments')
    .insert({ user_id: userId, role, center_id: centerId })
    .select('id')
    .single();
  if (error || !data) throw new Error(`admin-db: assign ${role} failed: ${error?.message ?? 'no row'}`);
  return String(data.id);
}

/** Revokes an assignment (sets revoked_at; rows are never deleted). Throws if it was not active. */
export async function revokeRole(assignmentId: string): Promise<void> {
  const { data, error } = await adminDb()
    .from('role_assignments')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', assignmentId)
    .is('revoked_at', null)
    .select('id');
  if (error) throw new Error(`admin-db: revoke assignment failed: ${error.message}`);
  if (!data?.length) throw new Error('admin-db: revoke assignment: no active assignment with that id');
}

/** Sets must_change_pin=true without touching sessions or the hash (AC-24 "flagged after sign-in"). */
export async function flagPinChange(userId: string): Promise<void> {
  const { data, error } = await adminDb().from('auth_pins').update({ must_change_pin: true }).eq('user_id', userId).select('user_id');
  if (error) throw new Error(`admin-db: flag must_change_pin failed: ${error.message}`);
  if (!data?.length) throw new Error('admin-db: flag must_change_pin: no auth_pins row');
}

/** Profile id of a seeded fixture user, by local 10-digit phone (e.g. PHONES.platformAdmin). */
export async function fixtureUserId(local: string): Promise<string> {
  const { data, error } = await adminDb().from('profiles').select('id').eq('phone_e164', `+91${local}`).single();
  if (error || !data) throw new Error(`admin-db: fixture …${local.slice(-4)} not found: ${error?.message ?? 'no row'}`);
  return String(data.id);
}

/**
 * Resets a user's PIN through the real SQL function `admin_reset_pin` (as console-admin will in B): temporary PIN
 * hash stored, must_change_pin=true, the user's auth.sessions deleted, one audit row. Actor defaults to the fixture
 * platform admin (…0004; a center admin may not reset another center admin). Returns the temporary PIN.
 */
export async function resetPin(o: { centerId: string; userId: string; actorId?: string; reason?: string }): Promise<string> {
  const actorId = o.actorId ?? (await fixtureUserId(PHONES.platformAdmin));
  let tempPin = FIXTURE_PIN;
  while (tempPin === FIXTURE_PIN) tempPin = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
  const requestId = randomUUID();
  const hash = createHash('sha256')
    .update(JSON.stringify({ action: 'account.reset_pin', centerId: o.centerId, requestId, userId: o.userId }))
    .digest('hex');
  const { data, error } = await adminDb().rpc('admin_reset_pin', {
    p_actor: actorId,
    p_request_id: requestId,
    p_request_hash: hash,
    p_center_id: o.centerId,
    p_user_id: o.userId,
    p_temp_pin_hash: bcrypt.hashSync(tempPin, BCRYPT_COST),
    p_reason: o.reason ?? 'E2E reset test',
  });
  if (error) throw new Error(`admin-db: admin_reset_pin failed: ${error.message}`);
  const res = data as { ok?: boolean; code?: string } | null;
  if (!res?.ok) throw new Error(`admin-db: admin_reset_pin returned ${res?.code ?? 'no body'}`);
  return tempPin;
}

// ---------- step 13: fixture center ids, bulk (de)activation for UX-AC-5 ----------

/** Id of a seeded fixture center by slug ('e2e-center' | 'e2e-center-b'). */
export async function fixtureCenterId(slug: 'e2e-center' | 'e2e-center-b'): Promise<string> {
  const { data, error } = await adminDb().from('centers').select('id').eq('slug', slug).single();
  if (error || !data) throw new Error(`admin-db: fixture center ${slug} not found: ${error?.message ?? 'no row'}`);
  return String(data.id);
}

/** Ids of every currently active center (UX-AC-5 records them before deactivating, then restores exactly these). */
export async function activeCenterIds(): Promise<string[]> {
  const { data, error } = await adminDb().from('centers').select('id').eq('is_active', true);
  if (error) throw new Error(`admin-db: read active centers failed: ${error.message}`);
  return (data ?? []).map((r) => String(r.id));
}

/** Sets is_active on the given centers (service role). No-op for an empty list. */
export async function setCentersActive(ids: string[], active: boolean): Promise<void> {
  if (!ids.length) return;
  const { error } = await adminDb().from('centers').update({ is_active: active }).in('id', ids);
  if (error) throw new Error(`admin-db: set ${ids.length} centers is_active=${active} failed: ${error.message}`);
}

// ---------- step 22: centers and people created through the console (B) ----------

/**
 * Records a center created through the console (by slug) for cleanup: deactivateThrowawayCenters() in the spec's
 * afterAll and global-teardown (only slugs `e2e-tmp-<runId>-*` there; a local "e2e-center-two" is deactivated by
 * the spec itself). Returns the row as a ThrowawayCenter.
 */
export async function trackCenterBySlug(slug: string): Promise<ThrowawayCenter & { isActive: boolean }> {
  const { data, error } = await adminDb().from('centers').select('id, slug, name, is_active').eq('slug', slug).maybeSingle();
  if (error) throw new Error(`admin-db: read center ${slug} failed: ${error.message}`);
  if (!data) throw new Error(`admin-db: center ${slug} not found`);
  const id = String(data.id);
  if (!createdCenters.includes(id)) createdCenters.push(id);
  recordInLedger('centers', id);
  return { id, slug: String(data.slug), name: String(data.name), isActive: Boolean(data.is_active) };
}

/** True when a center with this exact name (case/trim-insensitive, like the DB index) already exists. */
export async function centerNameExists(name: string): Promise<boolean> {
  const { data, error } = await adminDb().from('centers').select('name');
  if (error) throw new Error(`admin-db: read centers failed: ${error.message}`);
  const key = name.trim().toLowerCase();
  return (data ?? []).some((r) => String(r.name).trim().toLowerCase() === key);
}

/**
 * Records a user created through the console (by E.164 phone, +91 90000 5xxxx only) for deletion by
 * deleteThrowawayUsers() / global-teardown. Returns the user id, or null when no profile holds the phone.
 */
export async function trackUserByPhone(phoneE164: string): Promise<string | null> {
  if (!/^\+91900005\d{4}$/.test(phoneE164)) throw new Error('admin-db: trackUserByPhone accepts +91 90000 5xxxx only');
  const { data, error } = await adminDb().from('profiles').select('id').eq('phone_e164', phoneE164).maybeSingle();
  if (error) throw new Error(`admin-db: read profile by phone failed: ${error.message}`);
  if (!data) return null;
  const id = String(data.id);
  if (!created.includes(id)) created.push(id);
  recordInLedger('users', id);
  return id;
}

/** A random +91 90000 5xxxx number not handed out before in this run (not created in GoTrue). */
export function throwawayPhone(): string {
  return nextPhone();
}

export type AuditRow = { action: string; actor_id: string | null; actor_role: string; center_id: string | null; reason: string | null };

/** Audit rows for one object, oldest first (service role; clients cannot read audit_events). */
export async function auditRowsFor(objectId: string): Promise<AuditRow[]> {
  const { data, error } = await adminDb()
    .from('audit_events')
    .select('action, actor_id, actor_role, center_id, reason')
    .eq('object_id', objectId)
    .order('id');
  if (error) throw new Error(`admin-db: read audit_events failed: ${error.message}`);
  return (data ?? []) as AuditRow[];
}

/** Active role assignments of one user (id, role, center_id). */
export async function activeAssignments(userId: string): Promise<{ id: string; role: string; center_id: string | null }[]> {
  const { data, error } = await adminDb()
    .from('role_assignments')
    .select('id, role, center_id')
    .eq('user_id', userId)
    .is('revoked_at', null);
  if (error) throw new Error(`admin-db: read role_assignments failed: ${error.message}`);
  return (data ?? []).map((r) => ({ id: String(r.id), role: String(r.role), center_id: r.center_id ? String(r.center_id) : null }));
}

/** must_change_pin of one user (service role). */
export async function mustChangePin(userId: string): Promise<boolean> {
  const { data, error } = await adminDb().from('auth_pins').select('must_change_pin').eq('user_id', userId).single();
  if (error || !data) throw new Error(`admin-db: read auth_pins failed: ${error?.message ?? 'no row'}`);
  return Boolean(data.must_change_pin);
}

// ---------- step 29: pin-change bucket (web forced PIN change) ----------

/** Busiest open pin-change window (any `pin-change:*` key) from auth_rate_limits; local + dev only. */
export async function readPinChangeWindow(): Promise<OpenWindow | null> {
  const { data, error } = await adminDb()
    .from('auth_rate_limits')
    .select('key, count, window_start')
    .like('key', 'pin-change:%')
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
 * Pacer for pin-change calls made by the web server's `changePin` action (bucket `pin-change:<ip>`, separate from
 * pin-login's). One per worker, like pinLoginBudget.
 */
export const pinChangeBudget = new IpBudget({
  bucket: 'pin-change:* (runner IP, via web server)',
  readWindow: hasServiceKey() ? readPinChangeWindow : undefined,
});

// ---------- 03 change #8 (web half): member pool, never deleted (D-38) ----------
// Every test user that gets a membership comes from +91 90000 6xxxx–9xxxx (docs/test-data.md). Pool users are never
// added to the delete list or the users ledger, so neither deleteThrowawayUsers() nor global-teardown touches them.
// Memberships go to throwaway centers e2e-tmp-<runId>-<n>, never to fixture centers.

/** First and last number of the member pool (40,000 numbers). */
export const POOL_FIRST = '+919000060000';
export const POOL_LAST = '+919000099999';
export const POOL_PHONE = /^\+9190000[6-9]\d{4}$/;

/** A random member-pool phone that no profile holds yet (service-role pre-check, ≤ 5 draws). Not reserved. */
export async function freshPoolPhone(avoid: readonly string[] = []): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const phone = `+9190000${60000 + Math.floor(Math.random() * 40000)}`;
    if (avoid.includes(phone)) continue;
    const p = await adminDb().from('profiles').select('id', { count: 'exact', head: true }).eq('phone_e164', phone);
    if (p.error) throw new Error(`admin-db: pool pre-check failed: ${p.error.message}`);
    if ((p.count ?? 0) === 0) return phone;
  }
  throw new Error('admin-db: no free +91 90000 6xxxx–9xxxx pool number after 5 draws');
}

let poolSeq = 0;

/**
 * Pool account ("E2E Tmp Member <runId> <n>", fixture PIN, optional center role). Never deleted (D-38): not in the
 * delete list, not in the users ledger. Same account shape as createThrowawayUser().
 */
export async function createPoolMember(o: { role?: 'staff' | 'center_admin'; centerId?: string } = {}): Promise<ThrowawayUser> {
  const admin = adminDb();
  poolSeq += 1;
  const name = `E2E Tmp Member ${runId()} ${Math.floor(Math.random() * 9000) + 1000}${poolSeq}`;
  let made: { id: string; phoneE164: string } | null = null;
  let lastError = '';
  for (let i = 0; i < 5 && !made; i++) {
    const phoneE164 = await freshPoolPhone();
    const res = await admin.auth.admin.createUser({ phone: phoneE164, phone_confirm: true });
    if (res.error || !res.data.user) lastError = res.error?.message ?? 'no user';
    else made = { id: res.data.user.id, phoneE164 };
  }
  if (!made) throw new Error(`admin-db: could not create a pool member: ${lastError}`);
  const { id, phoneE164 } = made;
  const upd = await admin.auth.admin.updateUserById(id, { email: `u-${id}@users.wellnesspass.invalid`, email_confirm: true });
  if (upd.error) throw new Error(`admin-db: set synthetic email failed: ${upd.error.message}`);
  const p1 = await admin.from('profiles').insert({ id, display_name: name, phone_e164: phoneE164 });
  if (p1.error) throw new Error(`admin-db: insert profile failed: ${p1.error.message}`);
  const p2 = await admin.from('auth_pins').insert({ user_id: id, pin_hash: bcrypt.hashSync(FIXTURE_PIN, BCRYPT_COST) });
  if (p2.error) throw new Error(`admin-db: insert auth_pins failed: ${p2.error.message}`);
  if (o.role) {
    if (!o.centerId) throw new Error('admin-db: a pool member role needs centerId');
    await assignRole(id, o.role, o.centerId);
  }
  return { id, phoneE164, local: phoneE164.slice(3), name };
}

/**
 * Attaches a pool account as a member at a throwaway center through the real SQL function
 * (admin_create_or_attach_member, consent true, PRIVACY_NOTICE_VERSION), acting as `actorId` (an admin there).
 * Refuses non-pool phones and fixture centers. Returns the membership id.
 */
export async function attachPoolMember(o: { user: ThrowawayUser; center: ThrowawayCenter; actorId: string; displayName?: string }): Promise<string> {
  if (!POOL_PHONE.test(o.user.phoneE164)) throw new Error('admin-db: attachPoolMember accepts +91 90000 6xxxx–9xxxx only');
  if (!o.center.slug.startsWith('e2e-tmp-')) throw new Error('admin-db: attachPoolMember writes only at throwaway centers');
  const displayName = o.displayName ?? o.user.name;
  const requestId = randomUUID();
  const hash = createHash('sha256')
    .update(JSON.stringify({ action: 'member.create_or_attach', centerId: o.center.id, consent: true, displayName, phone: o.user.phoneE164, requestId }))
    .digest('hex');
  const { data, error } = await adminDb().rpc('admin_create_or_attach_member', {
    p_actor: o.actorId,
    p_request_id: requestId,
    p_request_hash: hash,
    p_center_id: o.center.id,
    p_phone_e164: o.user.phoneE164,
    p_display_name: displayName,
    p_consent: true,
    p_notice_version: PRIVACY_NOTICE_VERSION,
    p_new_user_id: null,
    p_temp_pin_hash: null,
  });
  if (error) throw new Error(`admin-db: admin_create_or_attach_member failed: ${error.message}`);
  const res = data as { ok?: boolean; code?: string; membershipId?: string } | null;
  if (!res?.ok || !res.membershipId) throw new Error(`admin-db: admin_create_or_attach_member returned ${res?.code ?? 'no body'}`);
  return res.membershipId;
}

/** Memberships of one user (service role): id, center, display name and the consent record (D-42). */
export async function membershipsOf(userId: string): Promise<
  { id: string; center_id: string; display_name: string; consent_confirmed_at: string; consent_confirmed_by: string; consent_notice_version: string }[]
> {
  const { data, error } = await adminDb()
    .from('center_memberships')
    .select('id, center_id, display_name, consent_confirmed_at, consent_confirmed_by, consent_notice_version')
    .eq('user_id', userId);
  if (error) throw new Error(`admin-db: read center_memberships failed: ${error.message}`);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    center_id: String(r.center_id),
    display_name: String(r.display_name),
    consent_confirmed_at: String(r.consent_confirmed_at),
    consent_confirmed_by: String(r.consent_confirmed_by),
    consent_notice_version: String(r.consent_notice_version),
  }));
}

/** Profile id holding this E.164 phone, or null (service role). */
export async function profileIdByPhone(phoneE164: string): Promise<string | null> {
  const { data, error } = await adminDb().from('profiles').select('id').eq('phone_e164', phoneE164).maybeSingle();
  if (error) throw new Error(`admin-db: read profile by phone failed: ${error.message}`);
  return data ? String(data.id) : null;
}

/** Row counts that a refused add must leave unchanged (service role). */
export async function memberWriteCounts(): Promise<{ memberships: number; ledger: number; audit: number }> {
  const count = async (table: string) => {
    const r = await adminDb().from(table).select('*', { count: 'exact', head: true });
    if (r.error) throw new Error(`admin-db: count ${table} failed: ${r.error.message}`);
    return r.count ?? 0;
  };
  return { memberships: await count('center_memberships'), ledger: await count('credit_ledger'), audit: await count('audit_events') };
}

// ---------- 03 W2 (A12 + A13): pool wallets through the real SQL functions (M2) ----------
// Every write below is refused unless the membership belongs to a pool account (+91 90000 6xxxx–9xxxx) at a
// throwaway center (e2e-tmp-…): fixture wallets are never written (docs/test-data.md, AC-29). Writes go through the
// A6 functions (admin_record_grant / admin_record_opening_balance / admin_void_entry), so every entry has its notes
// and audit row like a console write. Nothing here deletes anything (D-38).

export type LedgerEntry = {
  id: string;
  entry_type: string;
  quantity: number;
  order_ref: string | null;
  voids_entry_id: string | null;
  created_at: string;
};

/** Throws unless `membershipId` is a pool account's membership at a throwaway center. Returns its center id. */
export async function assertPoolMembership(membershipId: string): Promise<string> {
  const m = await adminDb().from('center_memberships').select('phone_e164, center_id').eq('id', membershipId).maybeSingle();
  if (m.error || !m.data) throw new Error(`admin-db: membership ${membershipId} not found: ${m.error?.message ?? 'no row'}`);
  if (!POOL_PHONE.test(String(m.data.phone_e164))) throw new Error('admin-db: wallet writes accept member-pool memberships only');
  const c = await adminDb().from('centers').select('slug').eq('id', String(m.data.center_id)).single();
  if (c.error || !c.data) throw new Error(`admin-db: center of membership not found: ${c.error?.message ?? 'no row'}`);
  if (!String(c.data.slug).startsWith('e2e-tmp-')) throw new Error('admin-db: wallet writes only at throwaway centers');
  return String(m.data.center_id);
}

/** Calls one admin SQL function as `actorId` with a fresh request id; throws unless it answers ok. */
async function walletCall(fn: string, actorId: string, params: Record<string, unknown>, args: Record<string, unknown>) {
  const requestId = randomUUID();
  const hash = createHash('sha256').update(JSON.stringify({ fn, requestId, ...params })).digest('hex');
  const { data, error } = await adminDb().rpc(fn, { p_actor: actorId, p_request_id: requestId, p_request_hash: hash, ...args });
  if (error) throw new Error(`admin-db: ${fn} failed: ${error.message}`);
  const res = data as { ok?: boolean; code?: string; entryId?: string } | null;
  if (!res?.ok) throw new Error(`admin-db: ${fn} returned ${res?.code ?? 'no body'}`);
  return res;
}

/** Grant (subscription) on a pool membership via admin_record_grant. Returns the ledger entry id. */
export async function recordPoolGrant(o: { membershipId: string; credits: number; orderId: string; actorId: string }): Promise<string> {
  await assertPoolMembership(o.membershipId);
  const res = await walletCall('admin_record_grant', o.actorId, { membershipId: o.membershipId, credits: o.credits, orderId: o.orderId }, {
    p_membership_id: o.membershipId,
    p_credits: o.credits,
    p_order_ref: o.orderId,
  });
  return String(res.entryId);
}

/** Opening balance on a pool membership via admin_record_opening_balance. Returns the ledger entry id. */
export async function recordPoolOpeningBalance(o: { membershipId: string; credits: number; reason: string; actorId: string }): Promise<string> {
  await assertPoolMembership(o.membershipId);
  const res = await walletCall('admin_record_opening_balance', o.actorId, { membershipId: o.membershipId, credits: o.credits, reason: o.reason }, {
    p_membership_id: o.membershipId,
    p_credits: o.credits,
    p_reason: o.reason,
  });
  return String(res.entryId);
}

/** Voids one entry of a pool membership via admin_void_entry (compensating entry; nothing is deleted). */
export async function voidPoolEntry(o: { entryId: string; reason: string; actorId: string }): Promise<void> {
  const e = await adminDb().from('credit_ledger').select('membership_id').eq('id', o.entryId).single();
  if (e.error || !e.data) throw new Error(`admin-db: ledger entry not found: ${e.error?.message ?? 'no row'}`);
  await assertPoolMembership(String(e.data.membership_id));
  await walletCall('admin_void_entry', o.actorId, { entryId: o.entryId, reason: o.reason }, { p_entry_id: o.entryId, p_reason: o.reason });
}

/** Ledger entries of one membership, oldest first (service role; read-only). */
export async function ledgerOf(membershipId: string): Promise<LedgerEntry[]> {
  const { data, error } = await adminDb()
    .from('credit_ledger')
    .select('id, entry_type, quantity, order_ref, voids_entry_id, created_at')
    .eq('membership_id', membershipId)
    .order('created_at')
    .order('id');
  if (error) throw new Error(`admin-db: read credit_ledger failed: ${error.message}`);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    entry_type: String(r.entry_type),
    quantity: Number(r.quantity),
    order_ref: r.order_ref == null ? null : String(r.order_ref),
    voids_entry_id: r.voids_entry_id == null ? null : String(r.voids_entry_id),
    created_at: String(r.created_at),
  }));
}

/** Display name and status of one membership (service role; read-only). */
export async function membershipState(membershipId: string): Promise<{ display_name: string; status: string }> {
  const { data, error } = await adminDb().from('center_memberships').select('display_name, status').eq('id', membershipId).single();
  if (error || !data) throw new Error(`admin-db: read membership failed: ${error?.message ?? 'no row'}`);
  return { display_name: String(data.display_name), status: String(data.status) };
}

// ---------- 03 A14: membership status on a pool membership (set-up for "Reset PIN while paused") ----------

/**
 * Pause or resume a pool membership through the real SQL function admin_set_membership_status (actor = an admin
 * there; reason required, O-5). Same guard as the wallet writes: member-pool memberships at throwaway centers only.
 */
export async function setPoolMembershipStatus(o: { membershipId: string; status: 'active' | 'paused'; reason: string; actorId: string }): Promise<void> {
  await assertPoolMembership(o.membershipId);
  await walletCall('admin_set_membership_status', o.actorId, { membershipId: o.membershipId, status: o.status, reason: o.reason }, {
    p_membership_id: o.membershipId,
    p_status: o.status,
    p_reason: o.reason,
  });
}

// ---------- 03 A15: bulk set-up for paging and focus cases (pool accounts at throwaway centers only) ----------

/**
 * `n` member-pool accounts (+91 90000 6xxxx–9xxxx) for a roster of more than one page at a fresh throwaway center.
 * Existing pool accounts are reused first (oldest profiles first), so the never-deleted pool (D-38) does not grow by
 * 51 accounts per hosted run; only the shortfall is created with createPoolMember(). `avoid` = account ids to skip
 * (e.g. the viewer). Read-only on existing accounts: attaching them is the caller's job.
 */
export async function poolAccounts(n: number, avoid: readonly string[] = []): Promise<ThrowawayUser[]> {
  const { data, error } = await adminDb()
    .from('profiles')
    .select('id, phone_e164, display_name')
    .gte('phone_e164', POOL_FIRST)
    .lte('phone_e164', POOL_LAST)
    .order('phone_e164')
    .limit(n + avoid.length);
  if (error) throw new Error(`admin-db: read pool profiles failed: ${error.message}`);
  const out: ThrowawayUser[] = [];
  for (const r of data ?? []) {
    const phoneE164 = String(r.phone_e164);
    if (out.length >= n || avoid.includes(String(r.id)) || !POOL_PHONE.test(phoneE164)) continue;
    out.push({ id: String(r.id), phoneE164, local: phoneE164.slice(3), name: String(r.display_name) });
  }
  while (out.length < n) out.push(await createPoolMember());
  return out;
}

/**
 * `count` grants of `credits` each on one pool membership through admin_record_grant (same guard as
 * recordPoolGrant, checked once), order IDs `<orderPrefix>-<k>` (k = 1…count), `concurrency` calls at a time.
 * Returns the number written. Every grant has its notes and audit row like a console write; nothing is deleted.
 */
export async function recordPoolGrants(o: {
  membershipId: string;
  count: number;
  credits: number;
  orderPrefix: string;
  actorId: string;
  concurrency?: number;
}): Promise<number> {
  await assertPoolMembership(o.membershipId);
  const width = Math.max(1, o.concurrency ?? 8);
  let next = 1;
  let written = 0;
  const worker = async () => {
    while (next <= o.count) {
      const k = next++;
      const orderId = `${o.orderPrefix}-${k}`;
      await walletCall('admin_record_grant', o.actorId, { membershipId: o.membershipId, credits: o.credits, orderId }, {
        p_membership_id: o.membershipId,
        p_credits: o.credits,
        p_order_ref: orderId,
      });
      written += 1;
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  return written;
}

// ---------- 07 A9: credit adjustment on a pool membership (set-up for the audit page) ----------

/**
 * Credit adjustment (±1…100, optional visit link = +1) on a pool membership through the real SQL function
 * admin_adjust_credits (console-admin `ledger.adjust`, D-63), acting as `actorId` (a center admin there or a platform
 * admin), explicit `centerId` (D-30). Same guard as the wallet writes: member-pool memberships at throwaway centers
 * only. The reason should carry the run marker `E2E adjust <runId>` (spec Test strategy §10). Returns the entry id.
 */
export async function adjustPoolCredits(o: {
  membershipId: string;
  quantity: number;
  reason: string;
  actorId: string;
  visitId?: string | null;
}): Promise<string> {
  const centerId = await assertPoolMembership(o.membershipId);
  const visitId = o.visitId ?? null;
  const res = await walletCall(
    'admin_adjust_credits',
    o.actorId,
    { centerId, membershipId: o.membershipId, quantity: o.quantity, reason: o.reason, visitId },
    {
      p_center_id: centerId,
      p_membership_id: o.membershipId,
      p_quantity: o.quantity,
      p_reason: o.reason,
      p_visit_id: visitId,
    },
  );
  return String(res.entryId);
}

// ---------- 07-B B8b: guest visits at throwaway centers (UX-AC-B17, UX-AC-B18; spec Test strategy §10, T-B7) ----------
// Service role only (local stack or hosted dev; callers skip without a key). A guest visit is written through the real
// definer `queue_create_guest_visit` (the SQL behind `queue-action` `guest`, D-65) acting as a pool staff account at a
// throwaway `e2e-tmp-*` center, and ended through the real `queue_cancel_visit` (`refund:false`). Never at E2E Center,
// `e2e-queue-n`, `e2e-adjust-n` or `e2e-guest-n`; no member, no wallet. Every guest a test creates must be ended in that
// test (`finally` → endGuestVisit). Errors name the step and a code only: never a request body, key or token.

/** Throws unless `centerId` is an active throwaway center and `actorId` a pool account with a staff/center_admin role there. */
async function assertGuestActor(centerId: string, actorId: string): Promise<void> {
  const c = await adminDb().from('centers').select('slug, is_active').eq('id', centerId).maybeSingle();
  if (c.error || !c.data) throw new Error(`admin-db: guest center not found: ${c.error?.code ?? 'no row'}`);
  if (!String(c.data.slug).startsWith('e2e-tmp-')) throw new Error('admin-db: guest visits only at throwaway e2e-tmp-* centers');
  if (c.data.is_active !== true) throw new Error('admin-db: guest center is not active');
  const p = await adminDb().from('profiles').select('phone_e164').eq('id', actorId).maybeSingle();
  if (p.error || !p.data) throw new Error(`admin-db: guest actor not found: ${p.error?.code ?? 'no row'}`);
  if (!POOL_PHONE.test(String(p.data.phone_e164))) throw new Error('admin-db: guest visits only by pool staff (+91 90000 6xxxx–9xxxx)');
  const r = await adminDb()
    .from('role_assignments')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', actorId)
    .eq('center_id', centerId)
    .in('role', ['staff', 'center_admin'])
    .is('revoked_at', null);
  if (r.error) throw new Error(`admin-db: read guest actor role failed: ${r.error.code ?? 'error'}`);
  if ((r.count ?? 0) !== 1) throw new Error('admin-db: guest actor holds no active staff/center_admin role at this center');
}

/** First active menu item of each kind at the center (the throwaway center's test menu), by sort order. */
async function guestMenu(centerId: string): Promise<{ teaFlavorId: string; temperatureId: string; shakeId: string }> {
  const { data, error } = await adminDb()
    .from('menu_items')
    .select('id, kind')
    .eq('center_id', centerId)
    .eq('is_active', true)
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw new Error(`admin-db: read guest menu failed: ${error.code ?? 'error'}`);
  const first = (kind: string) => (data ?? []).find((r) => r.kind === kind)?.id;
  const tea = first('tea_flavor');
  const temp = first('tea_temperature');
  const shake = first('shake');
  if (!tea || !temp || !shake) throw new Error('admin-db: the guest center has no active tea flavor, temperature and shake');
  return { teaFlavorId: String(tea), temperatureId: String(temp), shakeId: String(shake) };
}

/**
 * One guest visit (tea `queued`, shake `locked`) at throwaway center `centerId`, created by pool staff `actorId` through
 * `queue_create_guest_visit` with a fresh idempotency key and the center's test menu (no surprise). Throws unless ok.
 */
export async function createGuestVisit(centerId: string, actorId: string): Promise<{ visitId: string; tokenNo: number }> {
  await assertGuestActor(centerId, actorId);
  const menu = await guestMenu(centerId);
  const requestId = randomUUID();
  const hash = createHash('sha256')
    .update(JSON.stringify({ action: 'guest', idempotencyKey: requestId, centerId, surprise: false, ...menu }))
    .digest('hex');
  const { data, error } = await adminDb().rpc('queue_create_guest_visit', {
    p_actor: actorId,
    p_request_id: requestId,
    p_request_hash: hash,
    p_center_id: centerId,
    p_tea_flavor_id: menu.teaFlavorId,
    p_surprise: false,
    p_temperature_id: menu.temperatureId,
    p_shake_id: menu.shakeId,
  });
  if (error) throw new Error(`admin-db: queue_create_guest_visit failed: ${error.code ?? 'error'}`);
  const res = data as { ok?: boolean; code?: string; visitId?: string; tokenNo?: number } | null;
  if (!res?.ok || typeof res.visitId !== 'string' || typeof res.tokenNo !== 'number') {
    throw new Error(`admin-db: queue_create_guest_visit returned ${res?.code ?? 'no body'}`);
  }
  return { visitId: res.visitId, tokenNo: res.tokenNo };
}

/**
 * Ends a guest visit if it is still active: `queue_cancel_visit` as `actorId` with `refund:false` and `reason`
 * (default "Guest left", UX-AC-B17). Returns true when this call cancelled it, false when it had already ended.
 * Refuses member visits and visits outside throwaway centers. Safe to call again in `finally`.
 */
export async function endGuestVisit(o: { visitId: string; actorId: string; reason?: string }): Promise<boolean> {
  const v = await adminDb().from('visits').select('kind, status, center_id').eq('id', o.visitId).maybeSingle();
  if (v.error || !v.data) throw new Error(`admin-db: guest visit not found: ${v.error?.code ?? 'no row'}`);
  if (v.data.kind !== 'guest') throw new Error('admin-db: endGuestVisit ends guest visits only');
  const c = await adminDb().from('centers').select('slug').eq('id', String(v.data.center_id)).single();
  if (c.error || !c.data || !String(c.data.slug).startsWith('e2e-tmp-')) throw new Error('admin-db: endGuestVisit only at throwaway centers');
  if (v.data.status !== 'active') return false;
  const reason = o.reason ?? 'Guest left';
  const requestId = randomUUID();
  const hash = createHash('sha256')
    .update(JSON.stringify({ action: 'cancel', idempotencyKey: requestId, visitId: o.visitId, reason, refund: false }))
    .digest('hex');
  const { data, error } = await adminDb().rpc('queue_cancel_visit', {
    p_actor: o.actorId,
    p_request_id: requestId,
    p_request_hash: hash,
    p_visit_id: o.visitId,
    p_reason: reason,
    p_refund: false,
  });
  if (error) throw new Error(`admin-db: queue_cancel_visit (guest) failed: ${error.code ?? 'error'}`);
  const res = data as { ok?: boolean; code?: string; noop?: boolean } | null;
  if (!res?.ok) throw new Error(`admin-db: queue_cancel_visit (guest) returned ${res?.code ?? 'no body'}`);
  return res.noop !== true;
}
