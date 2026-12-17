// 08-B Drinks menu read (spec-08b API §3, ruling R-B10 1): every menu item of one center under the signed-in user's
// RLS, in the order `admin_reorder_menu_items` sees it (kind enum order, sort_order, id). One request, no abort signal.
import { supabaseServer } from '@/lib/supabase-server';
import type { MenuRow } from '@/lib/menu';

type MenuDbRow = { id: string; kind: MenuRow['kind']; label: string; sort_order: number; is_active: boolean };

/** The center's menu rows, or null on any failure (error, null data, rejection, throw); never a partial list. */
export async function loadMenu(centerId: string): Promise<MenuRow[] | null> {
  try {
    const supabase = await supabaseServer();
    const { data, error } = await supabase
      .from('menu_items')
      .select('id,kind,label,sort_order,is_active')
      .eq('center_id', centerId)
      .order('kind')
      .order('sort_order')
      .order('id');
    if (error || !Array.isArray(data)) return null;
    return (data as MenuDbRow[]).map((r) => ({
      id: r.id,
      kind: r.kind,
      label: r.label,
      sortOrder: r.sort_order,
      isActive: r.is_active,
    }));
  } catch {
    return null;
  }
}
