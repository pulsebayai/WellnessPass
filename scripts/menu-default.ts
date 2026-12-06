// Placeholder center menu (04 AC-20, R-5; content is a placeholder until the owner supplies real menus, Q11).
// Written through public.ops_upsert_menu_item by scripts/seed-fixtures.ts (e2e-center, e2e-center-b),
// scripts/seed-volume.ts (vol-a, vol-b) and scripts/seed-center-menu.ts (one center); tests read it too.
// Plain data only: no imports, no enums or other non-erasable TypeScript, so it loads under Node (type stripping)
// and Deno alike. Codes match the menu_items check (^[a-z0-9]+(-[a-z0-9]+)*$, 1–40 chars); labels 1–40 chars,
// trimmed; sort_order 0–999. (kind, code) is unique.
export type MenuDefaultItem = {
  kind: 'tea_flavor' | 'tea_temperature' | 'shake';
  code: string;
  label: string;
  sortOrder: number;
};

export const MENU_DEFAULT: MenuDefaultItem[] = [
  { kind: 'tea_flavor', code: 'ginger', label: 'Ginger', sortOrder: 1 },
  { kind: 'tea_flavor', code: 'lemon', label: 'Lemon', sortOrder: 2 },
  { kind: 'tea_flavor', code: 'peach', label: 'Peach', sortOrder: 3 },
  { kind: 'tea_temperature', code: 'hot', label: 'Hot', sortOrder: 1 },
  { kind: 'tea_temperature', code: 'cold', label: 'Cold', sortOrder: 2 },
  { kind: 'shake', code: 'vanilla', label: 'Vanilla', sortOrder: 1 },
  { kind: 'shake', code: 'chocolate', label: 'Chocolate', sortOrder: 2 },
  { kind: 'shake', code: 'strawberry', label: 'Strawberry', sortOrder: 3 },
];
