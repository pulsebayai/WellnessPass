// 04 Playwright check-in helper (plan "Tests-first conventions" H-1, H-2, H-3; step A14). Service key only: local
// stack or hosted dev (admin-db assertSafeTarget); staging/prod have no key, so callers skip there. Never in @smoke.
// H-1: check-ins only by member-pool accounts (+91 90000 6xxxx–9xxxx, never deleted, D-38) with their own grant;
// fixture accounts …0001/…0002 are never checked in and fixture wallets (10/5/3) are never written.
// H-2 (O-5): one fresh pool member per check-in scenario; before its first check-in the helper asserts that the
// account has no active visit and fails "O-5 leftover" (a leftover is never read as active_visit_exists).
// H-3: check-ins happen at a throwaway center e2e-tmp-<runId>-<n> with a test-owned placeholder menu written by
// ops_upsert_menu_item; the caller deactivates it in afterAll (deactivateThrowawayCenters). Tester choice
// (orchestrator, 6 Dec): fixture E2E Center is not used, so hosted dev's E2E Center roster does not grow per run.
// Writes go through the real SQL functions (admin-db attachPoolMember / recordPoolGrant: notes + audit as a console
// write) and the real Edge Function `member-checkin` with the member's own session (minted with the D-10 magic-link
// token hash, so 0 pin-login calls and no per-IP pin-login budget).
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { PHONES } from '../helpers';
import {
  adminDb,
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  fixtureCenterId,
  fixtureUserId,
  recordPoolGrant,
  type ThrowawayCenter,
  type ThrowawayUser,
} from './admin-db';

/** Test-owned placeholder menu (H-3): one active item of each kind, labels as the UX examples. */
const TEST_MENU = [
  { kind: 'tea_flavor', code: 'ginger', label: 'Ginger', sort: 1 },
  { kind: 'tea_temperature', code: 'hot', label: 'Hot', sort: 1 },
  { kind: 'shake', code: 'vanilla', label: 'Vanilla', sort: 1 },
] as const;

export type CheckInCenter = ThrowawayCenter & { menu: { teaFlavorId: string; temperatureId: string; shakeId: string } };
export type CheckInMember = { user: ThrowawayUser; membershipId: string; center: CheckInCenter };

/** A throwaway center e2e-tmp-<runId>-<n> with the test-owned menu (ops_upsert_menu_item, service role). */
export async function checkinCenter(): Promise<CheckInCenter> {
  const center = await createThrowawayCenter();
  const ids: Record<string, string> = {};
  for (const item of TEST_MENU) {
    const { data, error } = await adminDb().rpc('ops_upsert_menu_item', {
      p_center_id: center.id,
      p_kind: item.kind,
      p_code: item.code,
      p_label: item.label,
      p_sort_order: item.sort,
      p_is_active: true,
    });
    if (error || !data) throw new Error(`checkin: ops_upsert_menu_item failed: ${error?.message ?? 'no id'}`);
    ids[item.kind] = String(data);
  }
  return { ...center, menu: { teaFlavorId: ids.tea_flavor!, temperatureId: ids.tea_temperature!, shakeId: ids.shake! } };
}

/**
 * A fresh member-pool account ("E2E Tmp Member …", fixture PIN) attached at `center` by `actorId` (an admin there,
 * e.g. the fixture PA …0004) with consent, and granted `credits` (own grant, order ID `E2E-CHK-<uuid8>`).
 * admin-db refuses non-pool phones and non-throwaway centers. Asserts no active visit (H-2).
 */
export async function freshCheckInMember(o: { center: CheckInCenter; actorId: string; credits?: number }): Promise<CheckInMember> {
  const user = await createPoolMember();
  const membershipId = await attachPoolMember({ user, center: o.center, actorId: o.actorId });
  await recordPoolGrant({
    membershipId,
    credits: o.credits ?? 2,
    orderId: `E2E-CHK-${randomUUID().slice(0, 8).toUpperCase()}`,
    actorId: o.actorId,
  });
  await assertNoActiveVisit(user.id);
  return { user, membershipId, center: o.center };
}

/** H-2: fails "O-5 leftover" if the account already has an active visit anywhere. */
export async function assertNoActiveVisit(userId: string): Promise<void> {
  const { count, error } = await adminDb()
    .from('visits')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('status', 'active');
  if (error) throw new Error(`checkin: read visits failed: ${error.message}`);
  if ((count ?? 0) > 0) throw new Error('O-5 leftover: this pool account already has an active visit');
}

/** Mints a real session for a pool account (admin magic-link token hash, never emailed; then verifyOtp). */
export async function sessionTokenFor(userId: string): Promise<string> {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('checkin: SUPABASE_URL / SUPABASE_ANON_KEY not set');
  const u = await adminDb().auth.admin.getUserById(userId);
  const email = u.data.user?.email;
  if (u.error || !email) throw new Error(`checkin: user has no email: ${u.error?.message ?? 'none'}`);
  const link = await adminDb().auth.admin.generateLink({ type: 'magiclink', email });
  if (link.error) throw new Error(`checkin: generateLink failed: ${link.error.message}`);
  const anon = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const v = await anon.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: 'email' });
  if (v.error || !v.data.session) throw new Error(`checkin: verifyOtp failed: ${v.error?.message ?? 'no session'}`);
  if (v.data.session.user.id !== userId) throw new Error('checkin: minted session belongs to another user');
  return v.data.session.access_token;
}

export type CheckInAccepted = { ok: true; visitId: string; centerId: string; centerName: string; tokenNo: number; serviceDay: string; balance: number };

/**
 * The member checks in at their center through `member-checkin` (own session, fresh idempotency key, the test menu,
 * pinned to ap-south-1 on hosted). Throws with status and code unless the answer is 200 ok.
 */
export async function checkIn(m: CheckInMember): Promise<CheckInAccepted> {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('checkin: SUPABASE_URL / SUPABASE_ANON_KEY not set');
  await assertNoActiveVisit(m.user.id);
  const token = await sessionTokenFor(m.user.id);
  const res = await fetch(`${url}/functions/v1/member-checkin`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, apikey: anonKey, 'content-type': 'application/json', 'x-region': 'ap-south-1' },
    body: JSON.stringify({ idempotencyKey: randomUUID(), centerSlug: m.center.slug, surprise: false, ...m.center.menu }),
  });
  const text = await res.text();
  let body: { ok?: boolean; code?: string } | null = null;
  try {
    body = JSON.parse(text);
  } catch {
    // reported below
  }
  if (res.status !== 200 || !body?.ok) throw new Error(`checkin: member-checkin → ${res.status} ${body?.code ?? 'non-JSON body'}`);
  return body as CheckInAccepted;
}

/** Balance (SUM of the ledger) of one user's membership at one center (service role; read-only). */
async function balanceAt(userId: string, centerId: string): Promise<number | null> {
  const m = await adminDb().from('center_memberships').select('id').eq('user_id', userId).eq('center_id', centerId).maybeSingle();
  if (m.error) throw new Error(`checkin: read membership failed: ${m.error.message}`);
  if (!m.data) return null;
  const l = await adminDb().from('credit_ledger').select('quantity').eq('membership_id', String(m.data.id));
  if (l.error) throw new Error(`checkin: read credit_ledger failed: ${l.error.message}`);
  return (l.data ?? []).reduce((s, r) => s + Number(r.quantity), 0);
}

/** H-1 closing check: fixture wallets …0001 @E2E Center 10, …0001 @E2E Center B 5, …0002 @E2E Center 3. */
export async function fixtureWallets(): Promise<{ memberA: number | null; memberB: number | null; staffA: number | null }> {
  const a = await fixtureCenterId('e2e-center');
  const b = await fixtureCenterId('e2e-center-b');
  const member = await fixtureUserId(PHONES.member);
  const staff = await fixtureUserId(PHONES.staff);
  return { memberA: await balanceAt(member, a), memberB: await balanceAt(member, b), staffA: await balanceAt(staff, a) };
}
