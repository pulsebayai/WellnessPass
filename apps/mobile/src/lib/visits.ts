import { supabase, type MyVisit } from './supabase';

// Member visit reads (04; spec API → Reads). `my_visits` returns only the caller's own visits (view + RLS, D-49),
// so no user filter is added. A failed read rejects with fixed text: the screen shows its error state, never
// "no active visit".

/**
 * The caller's active visit at `centerId` (Confirm center, status screen). Resolves to the row or null. The center
 * filter is unconditional (B10b N-1): no input, not even '', produces an any-center read.
 */
export async function fetchActiveVisit(centerId: string): Promise<MyVisit | null> {
  const { data, error } = await supabase
    .from('my_visits')
    .select('*')
    .eq('status', 'active')
    .eq('center_id', centerId)
    .maybeSingle();
  if (error) throw new Error('visit_unavailable');
  return (data ?? null) as MyVisit | null;
}

/**
 * One visit of the caller by id, in any status (05 C-1: every status-screen read after the first, so the screen can
 * show completed and cancelled). Resolves to the row or null (not readable); a failed read rejects.
 */
export async function fetchVisitById(visitId: string): Promise<MyVisit | null> {
  const { data, error } = await supabase.from('my_visits').select('*').eq('visit_id', visitId).maybeSingle();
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
