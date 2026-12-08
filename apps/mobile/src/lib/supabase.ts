import { createClient } from '@supabase/supabase-js';
import type { ErrorCode, LedgerEntryType, MenuItemKind, OrderState, VisitStatus } from '@wp/domain';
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
