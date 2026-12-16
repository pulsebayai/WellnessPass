// 08-B Drinks menu pure helpers (spec-08b API §4; R-T5, R-T9, R-B7; architect ruling P-B5). Web-local, no
// `packages/**` change (DB9). SQL (`private.menu_label`, the `admin_*_menu_item*` functions) stays the authority; these
// mirror its rules for inline hints and the editor's request bodies. No locale-dependent comparison here (R-T9).
import type { MenuItemKind } from '@wp/domain';

export const MENU_ITEMS_MAX = 50;
export const MENU_LABEL_MAX = 40;

/** Answer codes of the menu actions that are not in `@wp/domain` `ERROR_CODES` (Q-1 (a), DB9). */
export const MENU_LOCAL_CODES = ['last_active_item', 'menu_full'] as const;
export type MenuLocalCode = (typeof MENU_LOCAL_CODES)[number];

/** One menu item as the console reads it (`loadMenu`); `sortOrder` is never shown. */
export type MenuRow = { id: string; kind: MenuItemKind; label: string; sortOrder: number; isActive: boolean };

const CONTROL = /\p{Cc}/u;
const PHONE_OR_HASH = /\+91[6-9]\d{9}|\$2[aby]\$/;

/** JS `trim()`, then null if empty, > 40 code points, a control character or the phone/bcrypt pattern (AC-B7). */
export function normalizeMenuLabel(raw: string): string | null {
  const s = raw.trim();
  if (s.length === 0) return null;
  if ([...s].length > MENU_LABEL_MAX) return null;
  if (CONTROL.test(s)) return null;
  if (PHONE_OR_HASH.test(s)) return null;
  return s;
}

/** ASCII-only lower case (mirrors `lower(x collate "C")`, R-T5). Does not trim (R-B7). */
export function foldLabel(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Client hint for `name_taken`; callers pass `normalizeMenuLabel` output (R-B7). SQL decides. */
export function sameLabel(a: string, b: string): boolean {
  return foldLabel(a) === foldLabel(b);
}

function codeUnitCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Inactive list order (UX §2b, R-T9): folded label by plain code-unit comparison, ties by id. */
export function compareInactive(a: MenuRow, b: MenuRow): number {
  return codeUnitCompare(foldLabel(a.label), foldLabel(b.label)) || codeUnitCompare(a.id, b.id);
}

/**
 * New full id order of one kind after moving `itemId` one place among the active rows: the active rows in read order
 * with one swap, then the inactive rows in read order. `null` (never an unchanged order) when `itemId` is not an
 * active row, or is the first active row with 'up', or the last with 'down' (P-B5, F-3).
 */
export function moveItem(rows: MenuRow[], itemId: string, dir: 'up' | 'down'): string[] | null {
  const active = rows.filter((r) => r.isActive).map((r) => r.id);
  const inactive = rows.filter((r) => !r.isActive).map((r) => r.id);
  const i = active.indexOf(itemId);
  if (i < 0) return null;
  const j = dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= active.length) return null;
  const order = [...active];
  order[i] = active[j]!;
  order[j] = active[i]!;
  return [...order, ...inactive];
}
