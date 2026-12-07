import { supabaseServer } from '@/lib/supabase-server';
import { POSTGREST_MAX_ROWS } from '@/lib/member-roster-query';

// Platform admin centers list (spec UX §3a). Centers are never deleted (D-25), so the list can exceed the hosted
// PostgREST max_rows (1000). Pages use a keyset on the immutable `id` (not offsets over a mutable sort), so a center
// created, deactivated or reactivated between page requests cannot make a row repeat or vanish at a page boundary.
// The display order (active first, then name, then id) is applied in JS with plain code-unit comparison.

export type CenterRow = { id: string; slug: string; name: string; location: string | null; timezone: string; is_active: boolean; created_at: string };

/** One page = the PostgREST max_rows (1000). */
export const CENTERS_PAGE_SIZE = POSTGREST_MAX_ROWS;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Every center the viewer can read (RLS: all for a platform admin), active first, then by name, then id. Null if any page fails. */
export async function loadCenters(): Promise<CenterRow[] | null> {
  const supabase = await supabaseServer();
  const byId = new Map<string, CenterRow>();
  let lastId: string | null = null;
  for (;;) {
    let query = supabase.from('centers').select('id, slug, name, location, timezone, is_active, created_at');
    if (lastId !== null) query = query.gt('id', lastId);
    const { data, error } = await query.order('id').limit(CENTERS_PAGE_SIZE);
    if (error || !data) return null;
    const page = data as CenterRow[];
    for (const row of page) if (!byId.has(row.id)) byId.set(row.id, row);
    if (page.length < CENTERS_PAGE_SIZE) break;
    lastId = page[page.length - 1]!.id;
  }
  return [...byId.values()].sort((a, b) => Number(b.is_active) - Number(a.is_active) || cmp(a.name, b.name) || cmp(a.id, b.id));
}
