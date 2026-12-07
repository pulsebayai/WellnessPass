import { supabase, type MyVisit } from './supabase';

// Member visit reads (04; spec API → Reads). `my_visits` returns only the caller's own visits (view + RLS, D-49),
// so no user filter is added. A failed read rejects with fixed text: the screen shows its error state, never
// "no active visit".

/**
 * The caller's active visit, at `centerId` when given (Confirm center, status screen), else at any center
 * (app start / resume, UX §6 lost response). Resolves to the row or null.
 */
export async function fetchActiveVisit(centerId?: string): Promise<MyVisit | null> {
  let query = supabase.from('my_visits').select('*').eq('status', 'active');
  if (centerId) query = query.eq('center_id', centerId);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error('visit_unavailable');
  return (data ?? null) as MyVisit | null;
}

/**
 * Every active visit of the caller (at most one per center), for the wallet row and app start / foreground routing
 * (UX §1, §9). A list: a member may hold an active visit at each of their centers.
 */
export async function fetchActiveVisits(): Promise<MyVisit[]> {
  const { data, error } = await supabase.from('my_visits').select('*').eq('status', 'active');
  if (error) throw new Error('visit_unavailable');
  return (data ?? []) as MyVisit[];
}
