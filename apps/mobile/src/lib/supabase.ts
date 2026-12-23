import { createClient } from '@supabase/supabase-js';
import type { ErrorCode, LedgerEntryType, MenuItemKind, OrderState, VisitEndReason, VisitStatus } from '@wp/domain';
import { secureStorage } from './secureStorage';
import { timedFetch } from './timedFetch';

export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'http://10.0.2.2:54321';
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { storage: secureStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  global: { fetch: timedFetch },
});

/** Own profile (always read with `.eq('id', session.user.id)`, P-11). Role comes from `my_role_assignments`. */
export type Profile = { display_name: string };

/** Membership status as members see it (no reason, D-36). */
export type MembershipStatus = 'active' | 'paused';

/** One `my_memberships` row as the app reads it (spec Mobile read columns; D-40: inactive centers are not returned). */
export type MyMembership = {
  membership_id: string;
  center_id: string;
  center_name: string;
  center_location: string | null;
  status: MembershipStatus;
  balance: number;
  /** Public center slug (04): the scanned QR slug is matched against it (AC-23, R-1). Always selected by
   *  `loadMemberships`; optional in the type only so 03 fixtures typed as `MyMembership` (test paths) still compile. */
  center_slug?: string;
};

/** One `ledger_history` row minus `user_id`. The view has no reason or actor column (D-36). */
export type LedgerRow = {
  id: string;
  membership_id: string;
  center_id: string;
  entry_type: LedgerEntryType;
  quantity: number;
  order_ref: string | null;
  voids_entry_id: string | null;
  voided_by_entry_id: string | null;
  voided_at: string | null;
  created_at: string;
  /** Token of the visit a `debit` belongs to (04; own rows only, else null). */
  visit_token_no: number | null;
};

/** One `my_visits` row (04 view; the caller's own visits only, D-49). */
export type MyVisit = {
  visit_id: string;
  center_id: string;
  center_name: string;
  token_no: number;
  service_day: string;
  status: VisitStatus;
  accepted_at: string;
  tea_state: OrderState;
  tea_label: string;
  temperature_label: string;
  surprise: boolean;
  shake_state: OrderState;
  shake_label: string;
  // 05 (AC-18, appended view columns). Always returned by `my_visits` (`select=*`); optional in the type only so 04
  // fixtures typed as `MyVisit` (test paths) still compile, as `MyMembership.center_slug`.
  /** Why the visit ended (null while active). Never rendered to the member. */
  end_reason?: VisitEndReason | null;
  ended_at?: string | null;
  /** false = an earlier service day (center-local): an `active` row is treated as ended (AC-14, AC-32). */
  is_current_day?: boolean;
  /** A +1 refund exists for this visit. */
  refunded?: boolean;
  /** 10 (D-68): the shake's ice label as snapshotted at the order (null = no ice). Optional (05 P-18 rule). */
  ice_label?: string | null;
};

/** One active `menu_items` row of a member center, as the app reads it (04). */
export type MenuItem = {
  id: string;
  kind: MenuItemKind;
  code: string;
  label: string;
};

/** `member-checkin` 200 body (spec UX §6 Accepted). */
export type CheckInOk = {
  ok: true;
  visitId: string;
  centerId: string;
  centerName: string;
  tokenNo: number;
  serviceDay: string;
  acceptedAt: string;
  balance: number;
  tea: {
    orderId: string;
    state: OrderState;
    flavorId: string;
    label: string;
    temperatureLabel: string;
    surprise: boolean;
  };
  shake: { orderId: string; state: OrderState; shakeId: string; label: string };
};

/** `member-checkin` refusal body (spec API → Error codes). */
export type CheckInRefusal = {
  ok: false;
  code: ErrorCode;
  centerName?: string;
  balance?: number;
  visitId?: string;
  tokenNo?: number;
};

/** One `staff_queue` row as the app reads it (05; columns = `STAFF_QUEUE_COLUMNS`, D-56). `staff_unserved_visits`
 *  has the same columns and is read with `*`, so its rows also carry the three optional end columns. */
export type StaffQueueRow = {
  visit_id: string;
  center_id: string;
  service_day: string;
  token_no: number;
  visit_status: VisitStatus;
  /** Per-center display name through `queue_member_name` (null when the helper does not answer). */
  member_name: string | null;
  is_own: boolean;
  tea_order_id: string;
  tea_state: OrderState;
  tea_label: string;
  temperature_label: string;
  surprise: boolean;
  tea_queued_at: string | null;
  tea_state_changed_at: string;
  shake_order_id: string;
  shake_state: OrderState;
  shake_label: string;
  shake_queued_at: string | null;
  shake_state_changed_at: string;
  refunded: boolean;
  end_reason?: VisitEndReason | null;
  accepted_at?: string;
  ended_at?: string | null;
  /** 07-B (D-65): `guest` for a walk-in guest visit (no member, no credit). Optional (05 P-18 rule). */
  visit_kind?: 'member' | 'guest';
  /** 10 (D-68): the shake's ice label as snapshotted at the order (null = no ice). Optional (05 P-18 rule). */
  ice_label?: string | null;
  /** 11 (D-70, spec Part 6): per-order times and owner columns. Optional (05 P-18 rule: `staff_unserved_visits`,
   *  read with `*`, lacks them). Owner columns are null unless the order is preparing/ready; `*_owner_name` is null
   *  unless the owner is active staff of one of the caller's centres; `*_is_mine` is never null in `staff_queue`. */
  tea_preparing_at?: string | null;
  tea_ready_at?: string | null;
  tea_served_at?: string | null;
  tea_owner_id?: string | null;
  tea_owner_name?: string | null;
  tea_is_mine?: boolean;
  tea_owner_since?: string | null;
  shake_preparing_at?: string | null;
  shake_ready_at?: string | null;
  shake_served_at?: string | null;
  shake_owner_id?: string | null;
  shake_owner_name?: string | null;
  shake_is_mine?: boolean;
  shake_owner_since?: string | null;
};

/** The `platform_settings` values a staff client may read (05, D-59; column grant on these three only). */
export type PlatformSettingsRow = {
  staff_poll_interval_ms: number;
  tv_poll_interval_ms: number;
  tv_served_linger_s: number;
};
