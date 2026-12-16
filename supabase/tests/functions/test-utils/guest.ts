// 07-B step B3: helpers for queue-action-guest.test.ts (plan-07b B3 "Tests first", N-4, T-B10; spec-07b Test strategy
// §1, §10). A new helper file, so queue.ts (used by queue-action.test.ts) is not touched.
// - guestCenter(): L = a throwaway center e2e-tmp-<runId>-<n> with the test menu (checkin.ts checkinCenter); N (hosted
//   dev) = the ONE reusable center `e2e-guest-n` (T-B10, owner 15 Dec 14:56): looked up by slug, created once if
//   missing, reactivated at the start, test menu upserted through ops_upsert_menu_item (as queue.ts queueCenter; without
//   it every hosted create would answer menu_item_unavailable, N-4), deactivated at the end of the file
//   (deactivateGuestCenter, in the cleanup case, after every guest is ended). Never `e2e-queue-n` or `e2e-adjust-n`
//   (their files reconcile every visit of their center), never E2E Center.
// - GUEST_POOL: the fixed pool "E2E Guest Staff 1–2", "E2E Guest CA" (+91 90000 6xxxx–9xxxx, created once by
//   queue.ts poolUser, never deleted, D-38). Guests have no account: no pool member, membership or wallet is used for a
//   guest.
// - guestBody(): the spec API body (exactly 7 keys; teaFlavorId sent as null, never omitted, when surprise is true).
// - guestWrites(): row counts a guest call may write at a center (visits, orders, ledger, notes, audit) and the
//   actor's idempotency rows.
// - guestLeftoverGuard(): active guest visits (membership_id null) at the center are a crashed run's leftovers: ended
//   through queue_cancel_visit (refund false, staff actor; queue.ts endVisit), logged by id only.
// No helper logs a phone, name, PIN, token or reason. Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';
import { checkinCenter, type CheckinCenter, type MenuKey, setCenterActive, TEST_MENU } from './checkin.ts';
import type { Personas } from './personas.ts';
import { endVisit } from './queue.ts';

/** T-B10: the one reusable hosted center of queue-action-guest.test.ts. */
export const GUEST_SLUG = 'e2e-guest-n';
export const GUEST_NAME = 'E2E Guest N';
/** Fixed pool display names (queue.ts poolUser finds or creates them in the member pool). */
export const GUEST_POOL = { staff1: 'E2E Guest Staff 1', staff2: 'E2E Guest Staff 2', ca: 'E2E Guest CA' } as const;
/** The 7 keys of a guest body (spec API). */
export const GUEST_KEYS = ['action', 'idempotencyKey', 'centerId', 'teaFlavorId', 'surprise', 'temperatureId', 'shakeId'] as const;

/** L: throwaway center with the test menu. N: the reusable `e2e-guest-n` (created once, reactivated, menu upserted). */
export async function guestCenter(personas: Personas, opts: { reusable: boolean }): Promise<CheckinCenter> {
  if (!opts.reusable) return await checkinCenter(personas, true);
  const admin = personas.admin;
  const found = await admin.from('centers').select('id, slug, name, is_active').eq('slug', GUEST_SLUG).maybeSingle();
  if (found.error) throw new Error(`guest.ts: reusable center lookup failed: ${found.error.code ?? 'error'}`);
  let id: string;
  let name: string;
  if (found.data) {
    id = found.data.id as string;
    name = found.data.name as string;
    if (found.data.is_active !== true) await setCenterActive(admin, id, true);
  } else {
    const ins = await admin.from('centers').insert({ slug: GUEST_SLUG, name: GUEST_NAME, is_active: true }).select('id').single();
    if (ins.error) throw new Error(`guest.ts: reusable center insert failed: ${ins.error.code ?? 'error'}`);
    id = ins.data.id as string;
    name = GUEST_NAME;
  }
  const items = {} as Record<MenuKey, string>;
  for (const r of TEST_MENU) {
    const res = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: id, p_kind: r.kind, p_code: r.code, p_label: r.label, p_sort_order: r.sortOrder, p_is_active: r.active,
    });
    if (res.error || typeof res.data !== 'string') throw new Error(`guest.ts: ops_upsert_menu_item failed: ${res.error?.code ?? 'no id'}`);
    items[r.key] = res.data;
  }
  return { id, slug: GUEST_SLUG, name, items };
}

/** T-B10: the reusable center is deactivated at the end of every run (reactivated at the next start). */
export async function deactivateGuestCenter(admin: SupabaseClient): Promise<void> {
  const r = await admin.from('centers').update({ is_active: false }).eq('slug', GUEST_SLUG);
  if (r.error) throw new Error(`guest.ts: reusable center deactivation failed: ${r.error.code ?? 'error'}`);
}

export type GuestSelection = { tea?: MenuKey | null; surprise?: boolean; temperature?: MenuKey | null; shake?: MenuKey | null };

/** Spec API guest body for `centerId` (ids from `center`'s menu); defaults: ginger, hot, vanilla, surprise false. */
export function guestBody(
  center: CheckinCenter,
  sel: GuestSelection = {},
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const id = (k: MenuKey | null | undefined, d: MenuKey) => (k === null ? null : center.items[k ?? d]);
  const surprise = sel.surprise ?? false;
  return {
    action: 'guest',
    idempotencyKey: crypto.randomUUID(),
    centerId: center.id,
    teaFlavorId: surprise && sel.tea === undefined ? null : id(sel.tea, 'ginger'),
    surprise,
    temperatureId: id(sel.temperature, 'hot'),
    shakeId: id(sel.shake, 'vanilla'),
    ...extra,
  };
}

export type GuestWrites = { visits: number; orders: number; ledger: number; notes: number; audit: number; idem: number };

/** Rows at `centerId` (visits, orders, ledger, notes, audit) and idempotency rows of `actorId`. */
export async function guestWrites(admin: SupabaseClient, centerId: string, actorId: string): Promise<GuestWrites> {
  const n = async (table: string, col: string, val: string) => {
    const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true }).eq(col, val);
    if (error) throw new Error(`guest.ts: count ${table} failed: ${error.code ?? 'error'}`);
    return count ?? -1;
  };
  return {
    visits: await n('visits', 'center_id', centerId),
    orders: await n('orders', 'center_id', centerId),
    ledger: await n('credit_ledger', 'center_id', centerId),
    notes: await n('credit_ledger_notes', 'center_id', centerId),
    audit: await n('audit_events', 'center_id', centerId),
    idem: await n('idempotency_keys', 'actor_id', actorId),
  };
}

export const diffGuestWrites = (a: GuestWrites, b: GuestWrites): GuestWrites => ({
  visits: b.visits - a.visits, orders: b.orders - a.orders, ledger: b.ledger - a.ledger, notes: b.notes - a.notes,
  audit: b.audit - a.audit, idem: b.idem - a.idem,
});
export const G_NONE: GuestWrites = { visits: 0, orders: 0, ledger: 0, notes: 0, audit: 0, idem: 0 };
export const G_IDEM: GuestWrites = { visits: 0, orders: 0, ledger: 0, notes: 0, audit: 0, idem: 1 };
export const G_ACCEPTED: GuestWrites = { visits: 1, orders: 2, ledger: 0, notes: 0, audit: 1, idem: 1 };

/** Active guest visits (no membership) at `centerId` are leftovers of a crashed run: ended (refund false), ids logged. */
export async function guestLeftoverGuard(admin: SupabaseClient, staffId: string, centerId: string): Promise<string[]> {
  const a = await admin.from('visits').select('id').eq('center_id', centerId).eq('status', 'active').is('membership_id', null);
  if (a.error) throw new Error(`guest.ts: leftover read failed: ${a.error.code ?? 'error'}`);
  const ids = (a.data as { id: string }[]).map((x) => x.id);
  for (const id of ids) {
    await endVisit(admin, staffId, id);
    console.log(`[leftover] cancelled active guest visit ${id} left by an earlier run`);
  }
  return ids;
}
