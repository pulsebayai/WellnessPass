import { createClient } from '@supabase/supabase-js';
import type { LedgerEntryType } from '@wp/domain';
import { secureStorage } from './secureStorage';

export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'http://10.0.2.2:54321';
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { storage: secureStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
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
};
