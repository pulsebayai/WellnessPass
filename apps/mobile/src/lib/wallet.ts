import { supabase, type LedgerRow, type MyMembership } from './supabase';

// Member wallet reads (spec API → Reads → Mobile). Members read only `my_memberships` and `ledger_history`;
// neither has a reason or actor column (D-36). A failed read rejects: the screen shows its error card, never an
// empty wallet. Errors carry fixed text only (no server message).
const MEMBERSHIP_COLUMNS = 'membership_id,center_id,center_name,center_location,status,balance,center_slug';
const LEDGER_COLUMNS =
  'id,membership_id,center_id,entry_type,quantity,order_ref,voids_entry_id,voided_by_entry_id,voided_at,created_at,visit_token_no';

export const HISTORY_PAGE_SIZE = 20;

/** The caller's readable memberships, ordered by center name. */
export async function loadMemberships(): Promise<MyMembership[]> {
  const { data, error } = await supabase.from('my_memberships').select(MEMBERSHIP_COLUMNS).order('center_name');
  if (error) throw new Error('memberships_unavailable');
  return (data ?? []) as MyMembership[];
}

/** One page (20 rows, newest first) of the caller's history at `centerId`; `before` = last row of the previous page. */
export async function loadHistory(centerId: string, before?: { createdAt: string; id: string }): Promise<LedgerRow[]> {
  let query = supabase.from('ledger_history').select(LEDGER_COLUMNS).eq('center_id', centerId);
  if (before) {
    query = query.or(
      `created_at.lt.${before.createdAt},and(created_at.eq.${before.createdAt},id.lt.${before.id})`,
    );
  }
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(HISTORY_PAGE_SIZE);
  if (error) throw new Error('history_unavailable');
  return (data ?? []) as LedgerRow[];
}
