import { supabaseServer } from '@/lib/supabase-server';
import { POSTGREST_MAX_ROWS } from '@/lib/member-roster-query';

// Platform admin centers list (spec UX §3a). Centers are never deleted (D-25), so the list can exceed the hosted
// PostgREST max_rows (1000): page with `.range` until a short page, ordered in SQL so pages are stable.

export type CenterRow = { id: string; slug: string; name: string; location: string | null; timezone: string; is_active: boolean; created_at: string };

/** One page = the PostgREST max_rows (1000). */
export const CENTERS_PAGE_SIZE = POSTGREST_MAX_ROWS;

/** Every center the viewer can read (RLS: all for a platform admin), active first, then by name, then id. Null if any page fails. */
export async function loadCenters(): Promise<CenterRow[] | null> {
  const supabase = await supabaseServer();
  const all: CenterRow[] = [];
  for (let from = 0; ; from += CENTERS_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('centers')
      .select('id, slug, name, location, timezone, is_active, created_at')
      .order('is_active', { ascending: false })
      .order('name')
      .order('id')
      .range(from, from + CENTERS_PAGE_SIZE - 1);
    if (error || !data) return null;
    const page = data as CenterRow[];
    all.push(...page);
    if (page.length < CENTERS_PAGE_SIZE) return all;
  }
}
