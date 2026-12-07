import { supabase, type MenuItem } from './supabase';

// Center menu read (04; spec API → Reads). RLS already limits members to active items of their member centers
// (D-49); the app asks for the selected center's active items in menu order. A failed read rejects with fixed text
// (Confirm shows "We couldn't load this center.").
const MENU_COLUMNS = 'id,kind,code,label';

/** Active menu items of `centerId`, ordered by kind, then sort_order. */
export async function fetchMenu(centerId: string): Promise<MenuItem[]> {
  const { data, error } = await supabase
    .from('menu_items')
    .select(MENU_COLUMNS)
    .eq('center_id', centerId)
    .eq('is_active', true)
    .order('kind', { ascending: true })
    .order('sort_order', { ascending: true });
  if (error) throw new Error('menu_unavailable');
  return (data ?? []) as MenuItem[];
}
