// 05 step A15: helpers for the queue-action function tests (plan A15, H-2, H-3, H-6, H-7; spec Test strategy §1, §3, §8).
// - queueCenter(): L = a throwaway center e2e-tmp-<runId>-<n> with the test menu (checkin.ts checkinCenter); N (hosted
//   dev) = the ONE reusable center `e2e-queue-n` (H-3, owner-approved 9 Dec): looked up by slug, created once if
//   missing, reactivated at the start, test menu upserted (ops_upsert_menu_item is idempotent), and deactivated at the
//   end of the file (deactivateReusableCenter). Never a new center per run on hosted.
// - poolUser(): the fixed small pool "E2E Queue Pool 1–4", "E2E Queue Staff 1–2", "E2E Queue CA" (H-3): found by
//   display name in the member pool (+91 90000 6xxxx–9xxxx), created once, never deleted (D-38).
// - ensureRole() / ensureMembership() / grant(): role rows (service role), memberships and OWN grants through the real
//   03 SQL functions (actor = the active platform admin). Each run grants only what it debits.
// - checkInPoolMember(): one credit, then a real check-in through member-checkin (04; already served).
// - endVisit() / leftoverGuard(): every visit this file starts is ended through the real SQL writer
//   queue_cancel_visit (refund false), called with the service role and a staff actor, so a red run (queue-action
//   not served) still leaves no active visit behind; an active visit found at the start is a leftover (crashed run):
//   cancelled without refund, logged by id only, never read as a result (H-2).
// - callQueue(), queueRequestHash() (spec API step 6: SHA-256 of the canonical body without idempotencyKey).
// - reconcile05(): the AC-2 reconciliation extended to refunds and order states (spec NFR (1)–(4)), read-only.
// Imports only test-utils and supabase/functions/_shared (plan A15 tester A-6: never functions/queue-action/index.ts).
// No helper logs a phone, name, PIN, token or reason. Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';
import { PRIVACY_NOTICE_VERSION } from '../../../functions/_shared/members.ts';
import {
  ActorPacer, callCheckin, canonical, checkinBody, checkinCenter, type CheckinCenter, type MenuKey, type Res,
  setCenterActive, sha256Hex, TEST_MENU,
} from './checkin.ts';
import { freshPoolPhone, type Persona, type Personas, POOL_FIRST, POOL_LAST } from './personas.ts';
import { syntheticEmail, type TestSession } from './session.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
export const QUEUE_FN = `${URL_}/functions/v1/queue-action`;
/** H-3: the one reusable hosted center of queue-action.test.ts. */
export const REUSABLE_SLUG = 'e2e-queue-n';
export const REUSABLE_NAME = 'E2E Queue N';
/** Reason used by setup/teardown writes (never sent through queue-action, so never in the function log either way). */
export const QUEUE_SETUP_REASON = 'E2E queue-action setup';

export type Actor = Persona & { s: TestSession };

// ---------------------------------------------------------------------------------------------------------------
// Transport and request hash

/** Spec API step 6: request_hash = SHA-256 (lowercase hex) of the canonical body without idempotencyKey. */
export function queueRequestHash(body: Record<string, unknown>): Promise<string> {
  const { idempotencyKey: _k, ...rest } = body;
  return sha256Hex(canonical(rest));
}

/** Calls queue-action. `token` null → no Authorization header; `authorization` replaces the header value; `raw` sends
 * that string as the body; `method` defaults to POST. */
export async function callQueue(
  token: string | null,
  body: unknown,
  opts: { method?: string; raw?: string; authorization?: string } = {},
): Promise<Res> {
  const headers: Record<string, string> = { apikey: ANON, 'content-type': 'application/json' };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (opts.authorization !== undefined) headers.authorization = opts.authorization;
  const method = opts.method ?? 'POST';
  const res = await fetch(QUEUE_FN, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : opts.raw ?? JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

// 11 A5 (E-4, AC-22): `advance` is retired (a pre-11 body → 400 invalid_request before SQL); `start` leaves queued,
// `step` moves preparing → ready → served and tea served → completed.
export const startBody = (orderId: string, key: string = crypto.randomUUID()) =>
  ({ action: 'start', idempotencyKey: key, orderId }) as Record<string, unknown>;
export const stepBody = (orderId: string, expectedState: string, key: string = crypto.randomUUID()) =>
  ({ action: 'step', idempotencyKey: key, orderId, expectedState }) as Record<string, unknown>;
/** 11 A6: takeover of an open (preparing/ready) order, compare-and-set on its current owner. */
export const takeoverBody = (orderId: string, expectedOwnerId: string, key: string = crypto.randomUUID()) =>
  ({ action: 'takeover', idempotencyKey: key, orderId, expectedOwnerId }) as Record<string, unknown>;
/** A pre-11 client's body (only for the AC-22 "advance → 400" cases). */
export const legacyAdvanceBody = (orderId: string, expectedState: string, key: string = crypto.randomUUID()) =>
  ({ action: 'advance', idempotencyKey: key, orderId, expectedState }) as Record<string, unknown>;
export const teaDoneBody = (visitId: string, key: string = crypto.randomUUID()) =>
  ({ action: 'tea_done', idempotencyKey: key, visitId }) as Record<string, unknown>;
export const cancelBody = (visitId: string, reason: unknown, refund: unknown, key: string = crypto.randomUUID()) =>
  ({ action: 'cancel', idempotencyKey: key, visitId, reason, refund }) as Record<string, unknown>;
export const refundBody = (visitId: string, reason: unknown, key: string = crypto.randomUUID()) =>
  ({ action: 'refund', idempotencyKey: key, visitId, reason }) as Record<string, unknown>;

// ---------------------------------------------------------------------------------------------------------------
// Centers

/** L: throwaway center with the test menu. N: the reusable `e2e-queue-n` (created once, reactivated, menu upserted). */
export async function queueCenter(personas: Personas, opts: { reusable: boolean }): Promise<CheckinCenter> {
  if (!opts.reusable) return await checkinCenter(personas, true);
  const admin = personas.admin;
  const found = await admin.from('centers').select('id, slug, name, is_active').eq('slug', REUSABLE_SLUG).maybeSingle();
  if (found.error) throw new Error(`queue.ts: reusable center lookup failed: ${found.error.message}`);
  let id: string;
  let name: string;
  if (found.data) {
    id = found.data.id as string;
    name = found.data.name as string;
    if (found.data.is_active !== true) await setCenterActive(admin, id, true);
  } else {
    const ins = await admin.from('centers').insert({ slug: REUSABLE_SLUG, name: REUSABLE_NAME, is_active: true }).select('id').single();
    if (ins.error) throw new Error(`queue.ts: reusable center insert failed: ${ins.error.message}`);
    id = ins.data.id as string;
    name = REUSABLE_NAME;
  }
  const items = {} as Record<MenuKey, string>;
  for (const r of TEST_MENU) {
    const res = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: id, p_kind: r.kind, p_code: r.code, p_label: r.label, p_sort_order: r.sortOrder, p_is_active: r.active,
    });
    if (res.error || typeof res.data !== 'string') throw new Error(`queue.ts: ops_upsert_menu_item failed: ${res.error?.code ?? 'no id'}`);
    items[r.key] = res.data;
  }
  return { id, slug: REUSABLE_SLUG, name, items };
}

/** H-3: the reusable center is deactivated at the end of every run (reactivated at the next start). */
export async function deactivateReusableCenter(admin: SupabaseClient): Promise<void> {
  const r = await admin.from('centers').update({ is_active: false }).eq('slug', REUSABLE_SLUG);
  if (r.error) throw new Error(`queue.ts: reusable center deactivation failed: ${r.error.message}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Fixed pool users (H-3) and their roles / memberships / grants

/** The member-pool user with exactly this display name (created once if missing; never deleted, D-38). */
export async function poolUser(admin: SupabaseClient, displayName: string): Promise<Persona> {
  const found = await admin.from('profiles').select('id, phone_e164, display_name').eq('display_name', displayName)
    .gte('phone_e164', POOL_FIRST).lte('phone_e164', POOL_LAST);
  if (found.error) throw new Error(`queue.ts: pool lookup failed: ${found.error.message}`);
  if (found.data.length > 1) throw new Error(`queue.ts: ${found.data.length} pool users share one fixed pool name`);
  if (found.data.length === 1) {
    const id = found.data[0].id as string;
    const pin = await admin.from('auth_pins').select('must_change_pin').eq('user_id', id).maybeSingle();
    if (pin.error) throw new Error(`queue.ts: pool auth_pins read failed: ${pin.error.message}`);
    if (pin.data?.must_change_pin === true) {
      // a crashed earlier run must never leave a fixed pool user unusable; the flag is test state, not a fixture
      const u = await admin.from('auth_pins').update({ must_change_pin: false }).eq('user_id', id);
      if (u.error) throw new Error(`queue.ts: pool auth_pins reset failed: ${u.error.message}`);
    }
    return { id, phone: found.data[0].phone_e164 as string, displayName };
  }
  let created: { id: string; phone: string } | null = null;
  let lastError = '';
  for (let i = 0; i < 5 && !created; i++) {
    const phone = await freshPoolPhone(admin);
    const res = await admin.auth.admin.createUser({ phone, phone_confirm: true });
    if (res.error) lastError = res.error.message;
    else created = { id: res.data.user.id, phone };
  }
  if (!created) throw new Error(`queue.ts: could not create a fixed pool user: ${lastError}`);
  const e = await admin.auth.admin.updateUserById(created.id, { email: syntheticEmail(created.id), email_confirm: true });
  if (e.error) throw new Error(`queue.ts: synthetic email failed: ${e.error.message}`);
  const p = await admin.from('profiles').insert({ id: created.id, display_name: displayName, phone_e164: created.phone });
  if (p.error) throw new Error(`queue.ts: profile insert failed: ${p.error.message}`);
  const pin = await admin.from('auth_pins').insert({ user_id: created.id, pin_hash: 'x', must_change_pin: false });
  if (pin.error) throw new Error(`queue.ts: auth_pins insert failed: ${pin.error.message}`);
  return { id: created.id, phone: created.phone, displayName };
}

/** An active `role` at `centerId` for `userId` (inserted by the service role when missing). */
export async function ensureRole(admin: SupabaseClient, userId: string, role: 'staff' | 'center_admin', centerId: string): Promise<void> {
  const cur = await admin.from('role_assignments').select('id, role').eq('user_id', userId).eq('center_id', centerId).is('revoked_at', null);
  if (cur.error) throw new Error(`queue.ts: role read failed: ${cur.error.message}`);
  if (cur.data.some((r) => r.role === role)) return;
  if (cur.data.length > 0) throw new Error(`queue.ts: pool user holds another active role at the queue center`);
  const ins = await admin.from('role_assignments').insert({ user_id: userId, role, center_id: centerId });
  if (ins.error) throw new Error(`queue.ts: role insert failed: ${ins.error.message}`);
}

let grantSeq = 0;

async function rpcOk(personas: Personas, fn: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await personas.admin.rpc(fn, { p_request_id: crypto.randomUUID(), p_request_hash: await sha256Hex(crypto.randomUUID()), ...args });
  if (r.error || r.data?.ok !== true) throw new Error(`queue.ts: setup ${fn}: ${r.error?.code ?? JSON.stringify(r.data?.code ?? null)}`);
  return r.data;
}

/** The membership of `p` at `centerId` (attached once by the platform admin, consent confirmed). */
export async function ensureMembership(personas: Personas, p: Persona, centerId: string): Promise<string> {
  const cur = await personas.admin.from('center_memberships').select('id').eq('user_id', p.id).eq('center_id', centerId).maybeSingle();
  if (cur.error) throw new Error(`queue.ts: membership read failed: ${cur.error.message}`);
  if (cur.data) return cur.data.id as string;
  const pa = await personas.platformAdmin();
  const d = await rpcOk(personas, 'admin_create_or_attach_member', {
    p_actor: pa.id, p_center_id: centerId, p_phone_e164: p.phone, p_display_name: p.displayName, p_consent: true,
    p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
  });
  return d.membershipId as string;
}

/** An own grant of `credits` on the membership (actor = platform admin; order ref unique per run). */
export async function grant(personas: Personas, membershipId: string, credits: number): Promise<void> {
  const pa = await personas.platformAdmin();
  await rpcOk(personas, 'admin_record_grant', {
    p_actor: pa.id, p_membership_id: membershipId, p_credits: credits, p_order_ref: `E2E-QA-${personas.runId}-${++grantSeq}`,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Visits

export type QueueMember = Actor & { membershipId: string };
export type QVisit = { visitId: string; teaId: string; shakeId: string; tokenNo: number; member: QueueMember };

const checkinPacer = new ActorPacer(25);

/** One credit, then a real check-in through member-checkin at `center` (default selection). Fails unless 200. */
export async function checkInPoolMember(personas: Personas, m: QueueMember, center: CheckinCenter): Promise<QVisit> {
  await grant(personas, m.membershipId, 1);
  await checkinPacer.take(m.id);
  const r = await callCheckin(m.s.accessToken, checkinBody(center));
  if (r.status !== 200 || r.body?.ok !== true) throw new Error(`queue.ts: setup check-in failed: ${r.status} ${JSON.stringify(r.body?.code ?? null)}`);
  return { visitId: r.body.visitId, teaId: r.body.tea.orderId, shakeId: r.body.shake.orderId, tokenNo: r.body.tokenNo, member: m };
}

/** Ends `visitId` if it is still active: queue_cancel_visit (service role, staff actor, refund false). */
export async function endVisit(admin: SupabaseClient, staffId: string, visitId: string): Promise<'ended' | 'already_ended'> {
  const v = await admin.from('visits').select('status').eq('id', visitId).single();
  if (v.error) throw new Error(`queue.ts: visit read failed: ${v.error.message}`);
  if (v.data.status !== 'active') return 'already_ended';
  const r = await admin.rpc('queue_cancel_visit', {
    p_actor: staffId, p_request_id: crypto.randomUUID(), p_request_hash: await sha256Hex(crypto.randomUUID()),
    p_visit_id: visitId, p_reason: QUEUE_SETUP_REASON, p_refund: false,
  });
  if (r.error || r.data?.ok !== true) {
    // visit_not_active = ended concurrently (fine); anything else is a setup failure
    if (r.data?.code === 'visit_not_active') return 'already_ended';
    throw new Error(`queue.ts: endVisit failed: ${r.error?.code ?? JSON.stringify(r.data?.code ?? null)}`);
  }
  return 'ended';
}

/**
 * C-9 drain (owner 22 Dec 12:18), extended by O-1 (a) (owner 22 Dec 23:09) to queue-action.test.ts and
 * queue-action-guest.test.ts: local stack or hosted dev only (`allowed` = the caller's anchored target check; never
 * staging or prod). Cancels without refund (queue_cancel_visit, refund false: no ledger row) every active visit at
 * `centerId` (as `actorAtCenter`) and every visit holding an open (preparing/ready) order of `staffIds` (as that
 * order's owner): a crashed earlier run would otherwise leave `not_next` (FIFO) or `open_token_exists` (one open
 * order per person) for this run. Logs counts and visit ids only. Returns the ended visit ids.
 */
export async function drainLeftovers(
  admin: SupabaseClient,
  opts: { allowed: boolean; centerId: string; actorAtCenter: string; staffIds: string[]; label: string },
): Promise<string[]> {
  if (!opts.allowed) throw new Error(`queue.ts: drain refused for ${opts.label} (local stack and hosted dev only, C-9)`);
  const ended: string[] = [];
  const act = await admin.from('visits').select('id').eq('center_id', opts.centerId).eq('status', 'active');
  if (act.error) throw new Error(`queue.ts: drain active-visit read failed: ${act.error.message}`);
  for (const { id } of act.data as { id: string }[]) {
    if (await endVisit(admin, opts.actorAtCenter, id) === 'ended') ended.push(id);
  }
  const atCenter = ended.length;
  const open = await admin.from('orders').select('visit_id, owner_id').in('owner_id', opts.staffIds).in('state', ['preparing', 'ready']);
  if (open.error) throw new Error(`queue.ts: drain open-order read failed: ${open.error.message}`);
  for (const o of open.data as { visit_id: string; owner_id: string }[]) {
    if (await endVisit(admin, o.owner_id, o.visit_id) === 'ended') ended.push(o.visit_id);
  }
  console.log(`[drain] ${opts.label}: ${ended.length} leftover visit(s) cancelled without refund (${atCenter} active at the centre, ${ended.length - atCenter} holding an open order of this file's staff)`);
  for (const id of ended) console.log(`[drain] ${opts.label}: cancelled leftover visit ${id} (no refund)`);
  return ended;
}

/** H-2: cancels (no refund) every active visit of `userIds` at `centerId`; returns the leftover visit ids (logged). */
export async function leftoverGuard(admin: SupabaseClient, staffId: string, centerId: string, userIds: string[]): Promise<string[]> {
  const a = await admin.from('visits').select('id').eq('center_id', centerId).eq('status', 'active').in('user_id', userIds);
  if (a.error) throw new Error(`queue.ts: leftover read failed: ${a.error.message}`);
  const ids = (a.data as { id: string }[]).map((x) => x.id);
  for (const id of ids) {
    await endVisit(admin, staffId, id);
    console.log(`[leftover] cancelled active visit ${id} left by an earlier run (no refund)`);
  }
  return ids;
}

/**
 * Setup walk through the real SQL writers (service role; not under test). 11 A5 (E-4): from `queued` the order is
 * started (`queue_start_order`, `staffId` becomes its owner, so it must hold no other open order and the order must be
 * FIFO-first of its centre and kind); from preparing / ready / served it is stepped (`queue_advance_order`; preparing
 * and ready by the owner only).
 */
export async function rpcAdvance(admin: SupabaseClient, staffId: string, orderId: string, expected: string): Promise<void> {
  const base = { p_actor: staffId, p_request_id: crypto.randomUUID(), p_request_hash: await sha256Hex(crypto.randomUUID()), p_order_id: orderId };
  const r = expected === 'queued'
    ? await admin.rpc('queue_start_order', base)
    : await admin.rpc('queue_advance_order', { ...base, p_expected_state: expected });
  if (r.error || r.data?.ok !== true || r.data?.noop !== false) {
    throw new Error(`queue.ts: setup ${expected === 'queued' ? 'start' : 'step'} failed: ${r.error?.code ?? JSON.stringify(r.data?.code ?? null)}`);
  }
}

/** Setup: walk a fresh visit's orders so that tea = `tea` (and the shake follows: queued once tea is completed).
 * 11 A5: the walk passes `ready`; a tea left in preparing/ready keeps `staffId` as its owner. */
export async function walkTea(admin: SupabaseClient, staffId: string, v: QVisit, tea: 'queued' | 'preparing' | 'ready' | 'served' | 'completed'): Promise<void> {
  const path = ['queued', 'preparing', 'ready', 'served', 'completed'];
  for (let i = 0; i < path.indexOf(tea); i++) await rpcAdvance(admin, staffId, v.teaId, path[i]);
}

/** Setup: walk a visit to completed (tea completed, shake served → visit completed / served); `staffId` is free after. */
export async function serveVisit(admin: SupabaseClient, staffId: string, v: QVisit): Promise<void> {
  await walkTea(admin, staffId, v, 'completed');
  await rpcAdvance(admin, staffId, v.shakeId, 'queued');
  await rpcAdvance(admin, staffId, v.shakeId, 'preparing');
  await rpcAdvance(admin, staffId, v.shakeId, 'ready');
}

// ---------------------------------------------------------------------------------------------------------------
// Reads

/** All rows of a filtered select, paged by 1000 (hosted max_rows; the reusable center's history grows per night). */
// deno-lint-ignore no-explicit-any
export async function selectAll(build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>): Promise<any[]> {
  // deno-lint-ignore no-explicit-any
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(`queue.ts: paged read failed: ${error.message ?? error.code}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}

export type VisitState = { status: string; endReason: string | null; tea: string; shake: string };

export async function visitState(admin: SupabaseClient, visitId: string): Promise<VisitState> {
  const v = await admin.from('visits').select('status, end_reason').eq('id', visitId).single();
  const o = await admin.from('orders').select('kind, state').eq('visit_id', visitId);
  if (v.error || o.error) throw new Error('queue.ts: visit state read failed');
  const by = Object.fromEntries((o.data as { kind: string; state: string }[]).map((x) => [x.kind, x.state]));
  return { status: v.data.status as string, endReason: (v.data.end_reason ?? null) as string | null, tea: by.tea, shake: by.shake };
}

export type Writes = { audit: number; ledger: number; notes: number; idem: number };

/** Row counts that a queue-action call may write: audit rows at the center, ledger and notes rows at the center, and
 * idempotency rows of `actorId`. Deltas are meaningful because this file's cases run one at a time. */
export async function writes(admin: SupabaseClient, centerId: string, actorId: string): Promise<Writes> {
  const n = async (table: string, col: string, val: string) => {
    const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true }).eq(col, val);
    if (error) throw new Error(`queue.ts: count ${table} failed: ${error.message}`);
    return count ?? -1;
  };
  return {
    audit: await n('audit_events', 'center_id', centerId),
    ledger: await n('credit_ledger', 'center_id', centerId),
    notes: await n('credit_ledger_notes', 'center_id', centerId),
    idem: await n('idempotency_keys', 'actor_id', actorId),
  };
}

export const diffWrites = (a: Writes, b: Writes): Writes => ({
  audit: b.audit - a.audit, ledger: b.ledger - a.ledger, notes: b.notes - a.notes, idem: b.idem - a.idem,
});
export const NONE: Writes = { audit: 0, ledger: 0, notes: 0, idem: 0 };
export const IDEM: Writes = { audit: 0, ledger: 0, notes: 0, idem: 1 };

export async function balanceOfMembership(admin: SupabaseClient, membershipId: string): Promise<number> {
  const rows = await selectAll((f, t) => admin.from('credit_ledger').select('quantity').eq('membership_id', membershipId).range(f, t));
  return rows.reduce((a: number, r: { quantity: number }) => a + r.quantity, 0);
}

export type Reconciliation05 = {
  visits: number;
  refunds: number;
  perCenterDebitMismatch: string[]; // centers where count(debit) ≠ count(visits)
  visitsWithoutOneDebit: string[]; // visits without exactly one −1 debit at their own membership
  badRefunds: string[]; // refunds not +1 on a cancelled visit of the same membership with a cancelled shake and its debit
  visitsWithTwoRefunds: string[];
  refundsWithoutNotes: string[];
  refundsWithoutAudit: string[];
  centersMoreRefundsThanCancelled: string[];
  inconsistentVisits: string[]; // order states inconsistent with the visit status (AC-13 shapes)
  rosterMismatch: string[];
  negative: string[];
  visitIds: string[];
};

/** Spec NFR (1)–(4) over the given centers (service role; read-only). */
export async function reconcile05(admin: SupabaseClient, centerIds: string[]): Promise<Reconciliation05> {
  type V = { id: string; membership_id: string; center_id: string; status: string; end_reason: string | null };
  type O = { visit_id: string; kind: string; state: string };
  type L = { id: string; membership_id: string; center_id: string; entry_type: string; quantity: number; visit_id: string | null };
  const visits: V[] = await selectAll((f, t) => admin.from('visits').select('id, membership_id, center_id, status, end_reason').in('center_id', centerIds).order('id').range(f, t));
  const orders: O[] = await selectAll((f, t) => admin.from('orders').select('id, visit_id, kind, state').in('center_id', centerIds).order('id').range(f, t));
  const ledger: L[] = await selectAll((f, t) => admin.from('credit_ledger').select('id, membership_id, center_id, entry_type, quantity, visit_id').in('center_id', centerIds).order('id').range(f, t));
  const notes: { entry_id: string }[] = await selectAll((f, t) => admin.from('credit_ledger_notes').select('entry_id').in('center_id', centerIds).order('entry_id').range(f, t));
  const audit: { action: string; object_id: string | null; after: Record<string, unknown> | null }[] = await selectAll((f, t) =>
    admin.from('audit_events').select('id, action, object_id, after').in('center_id', centerIds).in('action', ['credit.refunded', 'visit.cancelled']).order('id').range(f, t)
  );
  const roster: { id: string; balance: number }[] = await selectAll((f, t) => admin.from('member_roster').select('id, balance').in('center_id', centerIds).order('id').range(f, t));

  const visitById = new Map(visits.map((v) => [v.id, v]));
  const ordersOf = new Map<string, Record<string, string>>();
  for (const o of orders) ordersOf.set(o.visit_id, { ...(ordersOf.get(o.visit_id) ?? {}), [o.kind]: o.state });
  const debits = ledger.filter((e) => e.entry_type === 'debit');
  const refunds = ledger.filter((e) => e.entry_type === 'refund');
  const noteIds = new Set(notes.map((n) => n.entry_id));
  const refundAudit = new Set<string>();
  for (const a of audit) {
    if (a.action === 'credit.refunded' && a.object_id) refundAudit.add(a.object_id);
    const rid = a.after?.refund_entry_id;
    if (a.action === 'visit.cancelled' && typeof rid === 'string') refundAudit.add(rid);
  }

  const visitsWithoutOneDebit = visits.filter((v) => {
    const d = debits.filter((e) => e.visit_id === v.id);
    return d.length !== 1 || d[0].quantity !== -1 || d[0].membership_id !== v.membership_id;
  }).map((v) => v.id);
  const badRefunds = refunds.filter((r) => {
    const v = r.visit_id ? visitById.get(r.visit_id) : undefined;
    const os = v ? ordersOf.get(v.id) : undefined;
    const hasDebit = !!v && debits.some((e) => e.visit_id === v.id && e.quantity === -1 && e.membership_id === v.membership_id);
    return r.quantity !== 1 || !v || v.status !== 'cancelled' || v.membership_id !== r.membership_id || os?.shake !== 'cancelled' || !hasDebit;
  }).map((r) => r.id);
  const refundCount = new Map<string, number>();
  for (const r of refunds) if (r.visit_id) refundCount.set(r.visit_id, (refundCount.get(r.visit_id) ?? 0) + 1);
  const open = new Set(['locked', 'queued', 'preparing', 'ready']); // 11 A5 (AC-5): a cancelled visit never keeps a ready tea
  const inconsistentVisits = visits.filter((v) => {
    const os = ordersOf.get(v.id);
    if (!os || !os.tea || !os.shake) return true;
    if (v.status === 'active') {
      return v.end_reason !== null || os.tea === 'cancelled' || os.shake === 'cancelled' || os.tea === 'locked' ||
        (os.shake !== 'locked' && os.tea !== 'completed');
    }
    if (v.status === 'completed') return v.end_reason !== 'served' || os.tea !== 'completed' || os.shake !== 'served';
    if (v.status === 'cancelled') {
      return !['staff_cancelled', 'day_closed'].includes(v.end_reason ?? '') || open.has(os.tea) || os.shake !== 'cancelled';
    }
    return true;
  }).map((v) => v.id);
  const sums = new Map<string, number>();
  for (const e of ledger) sums.set(e.membership_id, (sums.get(e.membership_id) ?? 0) + e.quantity);
  return {
    visits: visits.length,
    refunds: refunds.length,
    perCenterDebitMismatch: centerIds.filter((c) =>
      visits.filter((v) => v.center_id === c).length !== debits.filter((e) => e.center_id === c).length
    ),
    visitsWithoutOneDebit,
    badRefunds,
    visitsWithTwoRefunds: [...refundCount.entries()].filter(([, n]) => n > 1).map(([id]) => id),
    refundsWithoutNotes: refunds.filter((r) => !noteIds.has(r.id)).map((r) => r.id),
    refundsWithoutAudit: refunds.filter((r) => !refundAudit.has(r.id)).map((r) => r.id),
    centersMoreRefundsThanCancelled: centerIds.filter((c) =>
      refunds.filter((r) => r.center_id === c).length > visits.filter((v) => v.center_id === c && v.status === 'cancelled').length
    ),
    inconsistentVisits,
    rosterMismatch: roster.filter((m) => (sums.get(m.id) ?? 0) !== m.balance).map((m) => m.id),
    negative: [...sums.entries()].filter(([, s]) => s < 0).map(([id]) => id),
    visitIds: visits.map((v) => v.id).sort(),
  };
}

