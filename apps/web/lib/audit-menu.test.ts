// 08-B step B6 (batch W1; plan-08b B6; spec-08b.md API §6 (Q-7 (a), DB8), "Audit rows" table; ux-08b.md §6 and §7
// "audit"; AC-B18 vt; Test strategy §3 row B18). The audit log learns the five `menu.*` actions:
// - `auditActionLabel`: "Menu item added" / "Menu item renamed" / "Menu order changed" / "Menu item deactivated" /
//   "Menu item reactivated";
// - `auditAbout`: "Drinks menu" for all five (four are `menu_item` rows; `menu.reordered` is a `center` row, so the
//   About cell depends on the action there);
// - `auditSummary` (Details) from allow-listed keys only: kind word, label, old → new label, `is_active`, and for a
//   reorder the 1-based ranks among the active items of `before`/`after`: one adjacent swap → the item that moved up,
//   "Tea flavor · Lemon · position 2 → 1"; any other shape → "Tea flavor · New order: …" (active labels of `after`);
//   labels through `maskReasonPhones`; never a `code` value or an id; nothing usable → "—";
// - `auditCategoryLabel('menu')` = "Menu"; `parseAuditParams` keeps `category=menu`; the Category filter's last option
//   is "Menu" (value `menu`), after the existing options, which are unchanged.
// Row shapes are exactly the spec's "Audit rows" table (what M 1701 writes). The 07 tests (`audit-copy.test.ts`,
// `audit-query.test.ts`, `audit-filters-props.test.ts`) stay unedited; this file only adds cases.
// Special characters sit in named constants: MIDDLE DOT U+00B7, RIGHT ARROW U+2192, BULLET U+2022, EM DASH U+2014.
// Loading (06 W1 rule): non-literal specifier + local type (the row type here carries `action` for `auditAbout`,
// which the shipped Pick does not yet name). Red before B6's builder pass: "Other change" / the center name / the
// action code where the menu words are expected; `category` null for `menu`; no "Menu" option.
// Test data: fixture-style UUIDs and drink names; the one phone-shaped label uses the fixture range (90000 00999).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/console/audit',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

type Row = {
  action: string;
  object_type: string;
  before: unknown;
  after: unknown;
  token_no: number | null;
  visit_kind?: 'member' | 'guest' | null;
  subject_name: string | null;
  center_name: string | null;
};
type CopyModule = {
  auditActionLabel(action: string, after: unknown): string;
  auditCategoryLabel(category: string): string;
  auditSummary(row: Row): string;
  auditAbout(row: Row): string;
};
type Viewer = { role: 'platform_admin' | 'center_admin'; activeCenter: { id: string; name: string; timezone: string } | null };
type QueryModule = {
  parseAuditParams(params: Record<string, string | string[] | undefined>, viewer: Viewer): { category: string | null };
};
type FiltersModule = { AuditFilters: (props: Record<string, unknown>) => unknown };
const COPY_MODULE: string = '@/lib/audit-copy';
const QUERY_MODULE: string = '@/lib/audit-query';
const FILTERS_MODULE: string = '@/components/console/AuditFilters';
const loadCopy = async () => (await import(/* @vite-ignore */ COPY_MODULE)) as CopyModule;
const loadQuery = async () => (await import(/* @vite-ignore */ QUERY_MODULE)) as QueryModule;
const loadFilters = async () => (await import(/* @vite-ignore */ FILTERS_MODULE)) as FiltersModule;

const DOT = '·';
const ARROW = '→';
const DASH = '—';
const D = ` ${DOT} `;
const A = ` ${ARROW} `;

const CENTER_ID = '10000000-0000-4000-8000-0000000000a1';
const CENTER_NAME = 'E2E Center';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const G = '70000000-0000-4000-8000-0000000000a1';
const L = '70000000-0000-4000-8000-0000000000a2';
const P = '70000000-0000-4000-8000-0000000000a3';
const X = '70000000-0000-4000-8000-0000000000a4';
const NAMES: Record<string, string> = { [G]: 'Ginger', [L]: 'Lemon', [P]: 'Peach', [X]: 'Mint' };
// Codes chosen so a leak is unmistakable in the output.
const CODE = 'e2ecode-ginger';

const itemRow = (action: string, before: unknown, after: unknown): Row => ({
  action,
  object_type: 'menu_item',
  before,
  after,
  token_no: null,
  visit_kind: null,
  subject_name: null,
  center_name: CENTER_NAME,
});
/** A reorder row: `center` / center id, `before`/`after` = {kind, item_ids, labels, active} (spec "Audit rows"). */
function reorderRow(
  kind: string,
  before: [string, boolean][],
  after: [string, boolean][],
  names: Record<string, string> = NAMES,
): Row {
  const side = (list: [string, boolean][]) => ({
    kind,
    item_ids: list.map(([i]) => i),
    labels: list.map(([i]) => names[i]!),
    active: list.map(([, a]) => a),
  });
  return { ...itemRow('menu.reordered', side(before), side(after)), object_type: 'center' };
}

const ADDED = itemRow('menu.item_added', null, { kind: 'tea_flavor', code: CODE, label: 'Mint', sort_order: 3, is_active: true });
const RENAMED = itemRow('menu.item_renamed', { label: 'Ginger' }, { label: 'Ginger lemon', kind: 'tea_flavor', code: CODE });
const DEACTIVATED = itemRow('menu.item_deactivated', { is_active: true }, { is_active: false, kind: 'tea_flavor', code: CODE, label: 'Lemon' });
const REACTIVATED = itemRow(
  'menu.item_reactivated',
  { is_active: false, sort_order: 1 },
  { is_active: true, kind: 'tea_flavor', code: CODE, label: 'Lemon', sort_order: 3 },
);
const SWAP = reorderRow('tea_flavor', [[G, true], [L, true], [P, true]], [[L, true], [G, true], [P, true]]);
const ALL_ROWS = [ADDED, RENAMED, DEACTIVATED, REACTIVATED, SWAP];

describe('menu actions: "Action" column (UX §6)', () => {
  for (const [action, label] of [
    ['menu.item_added', 'Menu item added'],
    ['menu.item_renamed', 'Menu item renamed'],
    ['menu.reordered', 'Menu order changed'],
    ['menu.item_deactivated', 'Menu item deactivated'],
    ['menu.item_reactivated', 'Menu item reactivated'],
  ] as const) {
    it(`${action} → "${label}"`, async () => {
      const { auditActionLabel } = await loadCopy();
      const row = ALL_ROWS.find((r) => r.action === action)!;
      expect(auditActionLabel(action, row.after)).toBe(label);
    });
  }
  it('an unknown menu.* action still reads "Other change"', async () => {
    const { auditActionLabel } = await loadCopy();
    expect(auditActionLabel('menu.e2e_unknown', {})).toBe('Other change');
  });
});

describe('menu actions: "About" column = "Drinks menu" (UX §6)', () => {
  for (const row of ALL_ROWS) {
    it(`${row.action} (${row.object_type} row) → "Drinks menu"`, async () => {
      const { auditAbout } = await loadCopy();
      expect(auditAbout(row)).toBe('Drinks menu');
    });
  }
  it('a center.* row on the same center still shows the center name (unchanged)', async () => {
    const { auditAbout } = await loadCopy();
    const row: Row = { ...itemRow('center.deactivated', { is_active: true }, { is_active: false }), object_type: 'center' };
    expect(auditAbout(row)).toBe(CENTER_NAME);
  });
});

describe('menu actions: "Details" column (UX §6, API §6)', () => {
  it('added → "Tea flavor · Mint"', async () => {
    const { auditSummary } = await loadCopy();
    expect(auditSummary(ADDED)).toBe(`Tea flavor${D}Mint`);
  });
  it('renamed → "Tea flavor · Ginger → Ginger lemon"', async () => {
    const { auditSummary } = await loadCopy();
    expect(auditSummary(RENAMED)).toBe(`Tea flavor${D}Ginger${A}Ginger lemon`);
  });
  it('deactivated → "Tea flavor · Lemon · Active → Inactive"', async () => {
    const { auditSummary } = await loadCopy();
    expect(auditSummary(DEACTIVATED)).toBe(`Tea flavor${D}Lemon${D}Active${A}Inactive`);
  });
  it('reactivated → "Tea flavor · Lemon · Inactive → Active"', async () => {
    const { auditSummary } = await loadCopy();
    expect(auditSummary(REACTIVATED)).toBe(`Tea flavor${D}Lemon${D}Inactive${A}Active`);
  });
  for (const [kind, word, label] of [
    ['tea_flavor', 'Tea flavor', 'Ginger'],
    ['tea_temperature', 'Tea temperature', 'Hot'],
    ['shake', 'Shake', 'Vanilla'],
  ] as const) {
    it(`kind word: ${kind} → "${word}"`, async () => {
      const { auditSummary } = await loadCopy();
      const row = itemRow('menu.item_added', null, { kind, code: 'e2ecode-x', label, sort_order: 0, is_active: true });
      expect(auditSummary(row)).toBe(`${word}${D}${label}`);
    });
  }

  // Reorder: one adjacent swap names the item that moved up.
  it('reorder, swap of positions 1 and 2 → "Tea flavor · Lemon · position 2 → 1"', async () => {
    const { auditSummary } = await loadCopy();
    expect(auditSummary(SWAP)).toBe(`Tea flavor${D}Lemon${D}position 2${A}1`);
  });
  it('reorder, swap of positions 2 and 3 → the lower item that moved up ("Peach · position 3 → 2")', async () => {
    const { auditSummary } = await loadCopy();
    const row = reorderRow('tea_flavor', [[G, true], [L, true], [P, true]], [[G, true], [P, true], [L, true]]);
    expect(auditSummary(row)).toBe(`Tea flavor${D}Peach${D}position 3${A}2`);
  });
  it('reorder, ranks count active items only: an inactive item between them (before) and moved to the tail (after)', async () => {
    const { auditSummary } = await loadCopy();
    const row = reorderRow('tea_flavor', [[G, true], [X, false], [L, true], [P, true]], [[L, true], [G, true], [P, true], [X, false]]);
    expect(auditSummary(row)).toBe(`Tea flavor${D}Lemon${D}position 2${A}1`);
  });
  it('reorder of shakes uses the kind word "Shake"', async () => {
    const { auditSummary } = await loadCopy();
    const names = { [G]: 'Vanilla', [L]: 'Chocolate', [P]: 'Strawberry', [X]: 'Mango' };
    const row = reorderRow('shake', [[G, true], [L, true]], [[L, true], [G, true]], names);
    expect(auditSummary(row)).toBe(`Shake${D}Chocolate${D}position 2${A}1`);
  });

  // Any other shape (direct API call only) → the active labels of `after`.
  it('reorder, rotation (three ranks changed) → "Tea flavor · New order: Lemon, Peach, Ginger"', async () => {
    const { auditSummary } = await loadCopy();
    const row = reorderRow('tea_flavor', [[G, true], [L, true], [P, true]], [[L, true], [P, true], [G, true]]);
    expect(auditSummary(row)).toBe(`Tea flavor${D}New order: Lemon, Peach, Ginger`);
  });
  it('reorder, non-adjacent swap (1 ↔ 3) → the fallback "New order: Peach, Lemon, Ginger"', async () => {
    const { auditSummary } = await loadCopy();
    const row = reorderRow('tea_flavor', [[G, true], [L, true], [P, true]], [[P, true], [L, true], [G, true]]);
    expect(auditSummary(row)).toBe(`Tea flavor${D}New order: Peach, Lemon, Ginger`);
  });
  it('reorder fallback lists active items of `after` only (inactive not listed)', async () => {
    const { auditSummary } = await loadCopy();
    const row = reorderRow(
      'tea_flavor',
      [[G, true], [L, true], [P, true], [X, false]],
      [[L, true], [X, false], [P, true], [G, true]],
    );
    expect(auditSummary(row)).toBe(`Tea flavor${D}New order: Lemon, Peach, Ginger`);
  });

  // Masking (A-R4 rule reused): labels go through maskReasonPhones.
  it('a label holding a phone-like digit run is masked (added)', async () => {
    const { auditSummary } = await loadCopy();
    const row = itemRow('menu.item_added', null, { kind: 'shake', code: 'e2ecode-p', label: 'E2E 9000000999', sort_order: 0, is_active: true });
    const out = auditSummary(row);
    expect(out).toBe(`Shake${D}E2E +91 •••••• 0999`);
    expect(out).not.toContain('9000000999');
  });
  it('both labels of a rename are masked', async () => {
    const { auditSummary } = await loadCopy();
    const row = itemRow('menu.item_renamed', { label: 'E2E 9000000998' }, { label: 'E2E 9000000999', kind: 'shake', code: 'e2ecode-p' });
    const out = auditSummary(row);
    expect(out).toBe(`Shake${D}E2E +91 •••••• 0998${A}E2E +91 •••••• 0999`);
    expect(out).not.toMatch(/900000099[89]/);
  });
  it('reorder labels are masked (swap and fallback)', async () => {
    const { auditSummary } = await loadCopy();
    const names = { [G]: 'Ginger', [L]: 'E2E 9000000999', [P]: 'Peach', [X]: 'Mint' };
    const swap = reorderRow('tea_flavor', [[G, true], [L, true]], [[L, true], [G, true]], names);
    expect(auditSummary(swap)).toBe(`Tea flavor${D}E2E +91 •••••• 0999${D}position 2${A}1`);
    const rotation = reorderRow('tea_flavor', [[G, true], [L, true], [P, true]], [[L, true], [P, true], [G, true]], names);
    expect(auditSummary(rotation)).toBe(`Tea flavor${D}New order: E2E +91 •••••• 0999, Peach, Ginger`);
  });

  it('never shows a code value or a UUID from the row', async () => {
    const { auditSummary } = await loadCopy();
    const rotation = reorderRow('tea_flavor', [[G, true], [L, true], [P, true]], [[L, true], [P, true], [G, true]]);
    for (const row of [...ALL_ROWS, rotation]) {
      const out = auditSummary(row);
      expect(out, row.action).not.toContain(CODE);
      expect(out, row.action).not.toContain('e2ecode');
      expect(out, row.action).not.toMatch(UUID);
      expect(out, row.action).not.toMatch(/tea_flavor|item_ids|is_active|sort_order|\{|\}/);
    }
  });
  it('an unknown kind is never shown raw', async () => {
    const { auditSummary } = await loadCopy();
    const out = auditSummary(itemRow('menu.item_added', null, { kind: 'e2e_coffee', code: 'e2ecode-c', label: 'Mint', sort_order: 0, is_active: true }));
    expect(out).not.toContain('e2e_coffee');
  });
  for (const action of ['menu.item_added', 'menu.item_renamed', 'menu.item_deactivated', 'menu.item_reactivated', 'menu.reordered']) {
    it(`${action} with no usable keys (null / {} before and after) → "${DASH}"`, async () => {
      const { auditSummary } = await loadCopy();
      expect(auditSummary(itemRow(action, null, null))).toBe(DASH);
      expect(auditSummary(itemRow(action, {}, {}))).toBe(DASH);
    });
  }
});

describe('category "Menu" (DB8)', () => {
  it('auditCategoryLabel("menu") = "Menu"', async () => {
    const { auditCategoryLabel } = await loadCopy();
    expect(auditCategoryLabel('menu')).toBe('Menu');
  });
  it('the existing category words are unchanged', async () => {
    const { auditCategoryLabel } = await loadCopy();
    expect(['credit', 'member', 'role', 'visit', 'center'].map((c) => auditCategoryLabel(c))).toEqual([
      'Credits',
      'Members',
      'Staff and accounts',
      'Queue and visits',
      'Centers and settings',
    ]);
  });
  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`parseAuditParams keeps category=menu (${role})`, async () => {
      const { parseAuditParams } = await loadQuery();
      const viewer: Viewer = { role, activeCenter: { id: CENTER_ID, name: CENTER_NAME, timezone: 'Asia/Kolkata' } };
      expect(parseAuditParams({ category: 'menu' }, viewer).category).toBe('menu');
    });
  }
  it('parseAuditParams still drops look-alikes ("Menu", "menu ", "menus")', async () => {
    const { parseAuditParams } = await loadQuery();
    const viewer: Viewer = { role: 'center_admin', activeCenter: { id: CENTER_ID, name: CENTER_NAME, timezone: 'Asia/Kolkata' } };
    for (const v of ['Menu', 'menu ', 'menus']) expect(parseAuditParams({ category: v }, viewer).category, v).toBeNull();
  });
});

describe('AuditFilters: Category option "Menu" is last (UX §6, DB8)', () => {
  const baseProps = (category: string | null) => ({
    query: { scope: { kind: 'center' }, category, from: null, to: null, error: null },
    isPlatformAdmin: false,
    activeCenterName: CENTER_NAME,
    filtersSet: category !== null,
    focus: null,
  });
  async function categoryOptions(category: string | null): Promise<{ value: string; label: string; selected: boolean }[]> {
    const { AuditFilters } = await loadFilters();
    const html = renderToStaticMarkup(createElement(AuditFilters as never, baseProps(category) as never));
    const select = /<select[^>]*id="audit-category"[^>]*>([\s\S]*?)<\/select>/.exec(html);
    expect(select, 'category select rendered').not.toBeNull();
    return [...select![1]!.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map((m) => ({
      value: /value="([^"]*)"/.exec(m[1]!)?.[1] ?? '',
      label: m[2]!,
      selected: /\sselected(?:=""|\b)/.test(m[1]!),
    }));
  }
  it('options = the existing six unchanged, then "Menu" (value menu)', async () => {
    const opts = await categoryOptions(null);
    expect(opts.map(({ value, label }) => ({ value, label }))).toEqual([
      { value: '', label: 'All categories' },
      { value: 'credit', label: 'Credits' },
      { value: 'member', label: 'Members' },
      { value: 'role', label: 'Staff and accounts' },
      { value: 'visit', label: 'Queue and visits' },
      { value: 'center', label: 'Centers and settings' },
      { value: 'menu', label: 'Menu' },
    ]);
  });
  it('category menu → the "Menu" option is the selected one', async () => {
    const opts = await categoryOptions('menu');
    expect(opts.filter((o) => o.selected).map((o) => o.value)).toEqual(['menu']);
  });
});

// 10 S8 (W-CONSOLE; spec AC-24, UX-AC-21; ux.md §5.5 / §6 I13): menu rows of the new kind `shake_ice` show the kind word
// "Shake ice" in Details, exactly like the other kinds; Action and About are unchanged. Row shapes as M 1701 writes
// them (M2 changes no menu function body except the last-active exemption). Red before S8: the kind word is missing
// (`own(MENU_KIND_WORDS, 'shake_ice')` → undefined), so Details lose their first part.
describe('10 S8: kind word "Shake ice" (I13)', () => {
  const ICE_A = '70000000-0000-4000-8000-0000000000b1';
  const ICE_B = '70000000-0000-4000-8000-0000000000b2';
  const ICE_NAMES: Record<string, string> = { [ICE_A]: 'With ice', [ICE_B]: 'Without ice' };
  const ICE_CODE = 'e2ecode-with-ice';

  it('added → "Shake ice · With ice"; Action "Menu item added", About "Drinks menu"', async () => {
    const { auditSummary, auditActionLabel, auditAbout } = await loadCopy();
    const row = itemRow('menu.item_added', null, { kind: 'shake_ice', code: ICE_CODE, label: 'With ice', sort_order: 0, is_active: true });
    expect(auditSummary(row)).toBe(`Shake ice${D}With ice`);
    expect(auditActionLabel(row.action, row.after)).toBe('Menu item added');
    expect(auditAbout(row)).toBe('Drinks menu');
  });
  it('renamed → "Shake ice · With ice → Lots of ice"', async () => {
    const { auditSummary } = await loadCopy();
    const row = itemRow('menu.item_renamed', { label: 'With ice' }, { label: 'Lots of ice', kind: 'shake_ice', code: ICE_CODE });
    expect(auditSummary(row)).toBe(`Shake ice${D}With ice${A}Lots of ice`);
  });
  it('deactivated (the last active ice item, no last_active_item for ice) → "Shake ice · Without ice · Active → Inactive"', async () => {
    const { auditSummary } = await loadCopy();
    const row = itemRow('menu.item_deactivated', { is_active: true }, { is_active: false, kind: 'shake_ice', code: ICE_CODE, label: 'Without ice' });
    expect(auditSummary(row)).toBe(`Shake ice${D}Without ice${D}Active${A}Inactive`);
  });
  it('reactivated → "Shake ice · Without ice · Inactive → Active"', async () => {
    const { auditSummary } = await loadCopy();
    const row = itemRow(
      'menu.item_reactivated',
      { is_active: false, sort_order: 1 },
      { is_active: true, kind: 'shake_ice', code: ICE_CODE, label: 'Without ice', sort_order: 2 },
    );
    expect(auditSummary(row)).toBe(`Shake ice${D}Without ice${D}Inactive${A}Active`);
  });
  it('reorder of ice options → "Shake ice · Without ice · position 2 → 1"', async () => {
    const { auditSummary, auditAbout } = await loadCopy();
    const row = reorderRow('shake_ice', [[ICE_A, true], [ICE_B, true]], [[ICE_B, true], [ICE_A, true]], ICE_NAMES);
    expect(auditSummary(row)).toBe(`Shake ice${D}Without ice${D}position 2${A}1`);
    expect(auditAbout(row)).toBe('Drinks menu');
  });
  it('the ice code and ids never show', async () => {
    const { auditSummary } = await loadCopy();
    const row = itemRow('menu.item_added', null, { kind: 'shake_ice', code: ICE_CODE, label: 'With ice', sort_order: 0, is_active: true });
    expect(auditSummary(row)).not.toContain(ICE_CODE);
    expect(auditSummary(reorderRow('shake_ice', [[ICE_A, true], [ICE_B, true]], [[ICE_B, true], [ICE_A, true]], ICE_NAMES))).not.toMatch(UUID);
  });
});
