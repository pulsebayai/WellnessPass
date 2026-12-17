// 08-B step B6 (batch W1; plan-08b B6, F-3; spec-08b.md API §4, AC-B6 (R-T5), AC-B7, UX-AC-B3 (R-T9), UX-AC-B8
// (P-B5 ruling); Test strategy §3 rows B6, B7 and §3a rows B3, B8). `apps/web/lib/menu.ts` (web-local, pure):
// - `MENU_ITEMS_MAX = 50`, `MENU_LABEL_MAX = 40`, `MENU_LOCAL_CODES = ['last_active_item', 'menu_full']`;
// - `normalizeMenuLabel(raw)`: JS `trim()`, then null if empty, > 40 code points, any control character (`\p{Cc}`) or
//   the phone/bcrypt pattern `/\+91[6-9]\d{9}|\$2[aby]\$/`; mirrors `private.menu_label` (SQL stays the authority);
// - `foldLabel(s)`: ASCII-only lower case (`A`–`Z` only), mirroring `lower(x collate "C")` (R-T5); `sameLabel(a, b)`:
//   `foldLabel(a) === foldLabel(b)`;
// - `compareInactive(a, b)`: folded label by plain code-unit comparison, ties by `id` the same way; no `localeCompare`,
//   no `Intl` (R-T9);
// - `moveItem(rows, itemId, dir)`: the kind's new full id order after one swap among active rows, the inactive rows
//   after them in read order; `null` (never an unchanged order) when `itemId` is not an active row, or is the first
//   active row with 'up', or the last active row with 'down' (architect ruling P-B5 / F-3).
// Expected values are typed here from the spec, never imported from source.
// Loading (06 W1 rule): non-literal specifier + local type, so `typecheck` and `next build` stay green before the
// module exists; each test fails alone with "Cannot find module '@/lib/menu'" from `load()` until B6's builder pass.
// Test data: fixture-style UUIDs and drink names only; the phone-shaped label uses the fixture range
// (+91 90000 00999), never a real number.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type MenuItemKind = 'tea_flavor' | 'tea_temperature' | 'shake';
type MenuRow = { id: string; kind: MenuItemKind; label: string; sortOrder: number; isActive: boolean };
type MenuModule = {
  MENU_ITEMS_MAX: number;
  MENU_LABEL_MAX: number;
  MENU_LOCAL_CODES: readonly string[];
  normalizeMenuLabel(raw: string): string | null;
  foldLabel(s: string): string;
  sameLabel(a: string, b: string): boolean;
  compareInactive(a: MenuRow, b: MenuRow): number;
  moveItem(rows: MenuRow[], itemId: string, dir: 'up' | 'down'): string[] | null;
};
const MENU_MODULE: string = '@/lib/menu';
async function load(): Promise<MenuModule> {
  return (await import(/* @vite-ignore */ MENU_MODULE)) as MenuModule;
}

const id = (n: number) => `70000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const row = (n: number, label: string, isActive = true, sortOrder = n, kind: MenuItemKind = 'tea_flavor'): MenuRow => ({
  id: id(n),
  kind,
  label,
  sortOrder,
  isActive,
});

const IDEOGRAPHIC_SPACE = '　';
const BOM = '﻿';
const EMOJI = '\u{1F600}'; // one code point, two UTF-16 units

describe('menu constants (API §4; Q-1 (a), DB7)', () => {
  it('MENU_ITEMS_MAX = 50, MENU_LABEL_MAX = 40', async () => {
    const m = await load();
    expect(m.MENU_ITEMS_MAX).toBe(50);
    expect(m.MENU_LABEL_MAX).toBe(40);
  });
  it('MENU_LOCAL_CODES = exactly [last_active_item, menu_full], in this order', async () => {
    const { MENU_LOCAL_CODES } = await load();
    expect([...MENU_LOCAL_CODES]).toEqual(['last_active_item', 'menu_full']);
  });
});

describe('normalizeMenuLabel: the AC-B7 table on the JS side (mirrors private.menu_label)', () => {
  const REFUSED: [string, string][] = [
    ['empty', ''],
    ['three spaces', '   '],
    ['only JS-trim-set blanks (space, U+3000, U+FEFF, tab, newline)', `  ${IDEOGRAPHIC_SPACE}${BOM}\t\n`],
    ['41 ASCII characters', 'x'.repeat(41)],
    ['41 emoji (41 code points, 82 UTF-16 units)', EMOJI.repeat(41)],
    ['a tab inside', 'Min\tt'],
    ['a newline inside', 'Mi\nnt'],
    ['a DEL (U+007F) inside', 'Mi\u007Fnt'],
    ['a NUL inside', 'Mi\u0000nt'],
    ['an unspaced +91 mobile (fixture range)', 'Call +919000000999'],
    ['a bare +91 mobile', '+919000000999'],
    ['a bcrypt prefix $2a$', '$2a$ x'],
    ['a bcrypt prefix $2b$', 'E2E $2b$ shake'],
    ['a bcrypt prefix $2y$', '$2y$'],
  ];
  for (const [label, raw] of REFUSED) {
    it(`${label} → null`, async () => {
      const { normalizeMenuLabel } = await load();
      expect(normalizeMenuLabel(raw)).toBeNull();
    });
  }

  const ACCEPTED: [string, string, string][] = [
    ['surrounding spaces trimmed', '  Mint ', 'Mint'],
    ['U+3000 after the name trimmed (JS trim set)', ` Mint${IDEOGRAPHIC_SPACE}`, 'Mint'],
    ['U+FEFF and tab/newline around the name trimmed', `${BOM}\tMint\n`, 'Mint'],
    ['case kept as typed', 'GINGER lemon', 'GINGER lemon'],
    ['inner double space kept (no collapsing)', 'Ginger  lemon', 'Ginger  lemon'],
    ['1 character', 'G', 'G'],
    ['40 ASCII characters', 'x'.repeat(40), 'x'.repeat(40)],
    ['40 emoji (40 code points, 80 UTF-16 units)', EMOJI.repeat(40), EMOJI.repeat(40)],
    ['40 characters after trimming 4 spaces', `  ${'y'.repeat(40)}  `, 'y'.repeat(40)],
    ['non-ASCII letters', 'Café', 'Café'],
    ['Tamil', 'இஞ்சி', 'இஞ்சி'],
    ['a +91 number not starting 6-9 is not the phone pattern', 'E2E +915000000000', 'E2E +915000000000'],
    ['$2 without the closing $ is not the bcrypt pattern', 'E2E $2a shake', 'E2E $2a shake'],
  ];
  for (const [label, raw, want] of ACCEPTED) {
    it(`${label} → ${JSON.stringify(want)}`, async () => {
      const { normalizeMenuLabel } = await load();
      expect(normalizeMenuLabel(raw)).toBe(want);
    });
  }
});

describe('foldLabel / sameLabel: ASCII fold only (R-T5, AC-B6 JS side)', () => {
  for (const [raw, want] of [
    ['GINGER', 'ginger'],
    ['Ginger Lemon', 'ginger lemon'],
    ['ÀB', 'Àb'],
    ['CAFÉ', 'cafÉ'],
    ['Café', 'café'],
    ['İSTANBUL', 'İstanbul'],
    ['STRASSE ẞ', 'strasse ẞ'],
    ['இஞ்சி', 'இஞ்சி'],
    ['  MINT  ', '  mint  '],
    ['', ''],
  ] as const) {
    it(`foldLabel(${JSON.stringify(raw)}) = ${JSON.stringify(want)} (only A–Z change)`, async () => {
      const { foldLabel } = await load();
      expect(foldLabel(raw)).toBe(want);
    });
  }

  it('"Ginger" ≡ "ginger" ≡ "GINGER"', async () => {
    const { sameLabel } = await load();
    expect(sameLabel('Ginger', 'ginger')).toBe(true);
    expect(sameLabel('GINGER', 'Ginger')).toBe(true);
    expect(sameLabel('ginger', 'GINGER')).toBe(true);
  });
  it('" GINGER " (typed) ≡ "Ginger" once normalised (the dialog compares the trimmed value)', async () => {
    const { sameLabel, normalizeMenuLabel } = await load();
    expect(sameLabel(normalizeMenuLabel(' GINGER ')!, 'Ginger')).toBe(true);
  });
  it('" Café " (typed) ≡ "Café" once normalised (exact after trim)', async () => {
    const { sameLabel, normalizeMenuLabel } = await load();
    expect(sameLabel(normalizeMenuLabel(' Café ')!, 'Café')).toBe(true);
  });
  it('"Café" ≢ "CAFÉ" (É is not folded: two labels, the documented limitation)', async () => {
    const { sameLabel } = await load();
    expect(sameLabel('Café', 'CAFÉ')).toBe(false);
  });
  it('"cafÉ" ≡ "CAFÉ" (its ASCII letters fold to the same "cafÉ") and "CAFé" ≡ "Café"', async () => {
    const { sameLabel } = await load();
    expect(sameLabel('cafÉ', 'CAFÉ')).toBe(true);
    expect(sameLabel('CAFé', 'Café')).toBe(true);
    expect(sameLabel('cafÉ', 'Café')).toBe(false);
  });
  it('different words are not the same; a prefix is not the same', async () => {
    const { sameLabel } = await load();
    expect(sameLabel('Ginger', 'Ginger lemon')).toBe(false);
    expect(sameLabel('Mint', 'Lemon')).toBe(false);
  });
});

describe('compareInactive: inactive list order (R-T9, UX §2b "by name A→Z")', () => {
  it('"apple" before "Banana" (mixed case; a raw code-unit sort would put "Banana" first)', async () => {
    const { compareInactive } = await load();
    expect(compareInactive(row(1, 'apple', false), row(2, 'Banana', false))).toBeLessThan(0);
    expect(compareInactive(row(2, 'Banana', false), row(1, 'apple', false))).toBeGreaterThan(0);
  });
  it('"Zest" before "zinger"', async () => {
    const { compareInactive } = await load();
    expect(compareInactive(row(9, 'Zest', false), row(1, 'zinger', false))).toBeLessThan(0);
    expect(compareInactive(row(1, 'zinger', false), row(9, 'Zest', false))).toBeGreaterThan(0);
  });
  it('equal folded labels ("Mint" / "mint") are ordered by id, whichever has which case', async () => {
    const { compareInactive } = await load();
    expect(compareInactive(row(1, 'Mint', false), row(2, 'mint', false))).toBeLessThan(0);
    expect(compareInactive(row(2, 'mint', false), row(1, 'Mint', false))).toBeGreaterThan(0);
    expect(compareInactive(row(1, 'mint', false), row(2, 'Mint', false))).toBeLessThan(0);
    expect(compareInactive(row(2, 'Mint', false), row(1, 'mint', false))).toBeGreaterThan(0);
  });
  it('the id tie-break is a plain code-unit comparison of the id strings', async () => {
    const { compareInactive } = await load();
    const a: MenuRow = { ...row(1, 'Mint', false), id: '7a000000-0000-4000-8000-000000000001' };
    const b: MenuRow = { ...row(2, 'Mint', false), id: '70000000-0000-4000-8000-0000000000ff' };
    expect(compareInactive(b, a)).toBeLessThan(0); // '70…' < '7a…'
    expect(compareInactive(a, b)).toBeGreaterThan(0);
  });
  it('non-ASCII after ASCII by code point: "Zest" before "Éclair", "Éclair" before "இஞ்சி" (no localeCompare)', async () => {
    const { compareInactive } = await load();
    expect(compareInactive(row(1, 'Zest', false), row(2, 'Éclair', false))).toBeLessThan(0);
    expect(compareInactive(row(2, 'Éclair', false), row(3, 'இஞ்சி', false))).toBeLessThan(0);
    expect(compareInactive(row(3, 'இஞ்சி', false), row(1, 'Zest', false))).toBeGreaterThan(0);
  });
  it('returns 0 only for the same id', async () => {
    const { compareInactive } = await load();
    const r = row(4, 'Peach', false);
    expect(compareInactive(r, r)).toBe(0);
    expect(compareInactive(r, { ...r })).toBe(0);
    expect(compareInactive(r, row(5, 'Peach', false))).not.toBe(0);
  });
  it('[...].sort(compareInactive) gives one order for every input permutation', async () => {
    const { compareInactive } = await load();
    const want = [
      row(10, 'apple', false),
      row(11, 'Banana', false),
      row(12, 'Mint', false),
      row(13, 'mint', false),
      row(14, 'Zest', false),
      row(15, 'zinger', false),
      row(16, 'Éclair', false),
      row(17, 'இஞ்சி', false),
    ];
    const wantIds = want.map((r) => r.id);
    // Rotations and reversals of the list, plus a fixed shuffle.
    const inputs: MenuRow[][] = [];
    for (let k = 0; k < want.length; k++) {
      const rotated = [...want.slice(k), ...want.slice(0, k)];
      inputs.push(rotated, [...rotated].reverse());
    }
    inputs.push([5, 2, 7, 0, 3, 6, 1, 4].map((i) => want[i]!));
    for (const input of inputs) {
      expect([...input].sort(compareInactive).map((r) => r.id)).toEqual(wantIds);
    }
  });
});

describe('moveItem: one swap among active rows; inactive tail in read order; null when no move (P-B5, F-3)', () => {
  // Read order of one kind (sort_order, id): A active, B inactive, C active, D active, E inactive. The inactive labels
  // are chosen so that a name sort (compareInactive) would put E before B: the tail must stay in read order.
  const A = row(1, 'Ginger', true, 0);
  const B = row(2, 'Zest', false, 1);
  const C = row(3, 'Lemon', true, 2);
  const D = row(4, 'Peach', true, 3);
  const E = row(5, 'apple', false, 4);
  const ROWS = [A, B, C, D, E];
  const ids = (...rs: MenuRow[]) => rs.map((r) => r.id);

  it('middle active row up → swapped with the active row above it, inactive rows after the active ones', async () => {
    const { moveItem } = await load();
    expect(moveItem(ROWS, C.id, 'up')).toEqual(ids(C, A, D, B, E));
  });
  it('middle active row down → swapped with the active row below it', async () => {
    const { moveItem } = await load();
    expect(moveItem(ROWS, C.id, 'down')).toEqual(ids(A, D, C, B, E));
  });
  it('first active row down = second active row up (the same change)', async () => {
    const { moveItem } = await load();
    expect(moveItem(ROWS, A.id, 'down')).toEqual(ids(C, A, D, B, E));
    expect(moveItem(ROWS, A.id, 'down')).toEqual(moveItem(ROWS, C.id, 'up'));
  });
  it('last active row up', async () => {
    const { moveItem } = await load();
    expect(moveItem(ROWS, D.id, 'up')).toEqual(ids(A, D, C, B, E));
  });
  it('the result holds every id of rows exactly once', async () => {
    const { moveItem } = await load();
    const out = moveItem(ROWS, C.id, 'up')!;
    expect([...out].sort()).toEqual(ids(...ROWS).sort());
  });
  it('with no inactive rows the result is the active order only', async () => {
    const { moveItem } = await load();
    expect(moveItem([A, C, D], D.id, 'up')).toEqual(ids(A, D, C));
  });
  it('inactive rows that sit first in read order still follow the active rows', async () => {
    const { moveItem } = await load();
    const X = row(6, 'Mint', false, 0);
    const P = row(7, 'Hot', true, 1, 'tea_temperature');
    const Q = row(8, 'Cold', true, 2, 'tea_temperature');
    const rows = [{ ...X, kind: 'tea_temperature' as const }, P, Q];
    expect(moveItem(rows, Q.id, 'up')).toEqual([Q.id, P.id, X.id]);
  });
  it('does not change its input', async () => {
    const { moveItem } = await load();
    const input = ROWS.map((r) => ({ ...r }));
    const snapshot = JSON.parse(JSON.stringify(input)) as MenuRow[];
    moveItem(input, C.id, 'up');
    expect(input).toEqual(snapshot);
  });

  // The three null cases of the ruling.
  it('null: the first active row with "up" (never the unchanged order)', async () => {
    const { moveItem } = await load();
    expect(moveItem(ROWS, A.id, 'up')).toBeNull();
  });
  it('null: the last active row with "down"', async () => {
    const { moveItem } = await load();
    expect(moveItem(ROWS, D.id, 'down')).toBeNull();
  });
  it('null: the only active row, either direction', async () => {
    const { moveItem } = await load();
    expect(moveItem([B, C, E], C.id, 'up')).toBeNull();
    expect(moveItem([B, C, E], C.id, 'down')).toBeNull();
  });
  for (const [label, itemId] of [
    ['an inactive row', B.id],
    ['the last inactive row', E.id],
    ['an id not in rows', id(99)],
    ['an empty string', ''],
  ] as const) {
    it(`null: itemId is ${label} (up and down)`, async () => {
      const { moveItem } = await load();
      expect(moveItem(ROWS, itemId, 'up')).toBeNull();
      expect(moveItem(ROWS, itemId, 'down')).toBeNull();
    });
  }
  it('null: empty rows', async () => {
    const { moveItem } = await load();
    expect(moveItem([], A.id, 'up')).toBeNull();
    expect(moveItem([], A.id, 'down')).toBeNull();
  });
});

describe('menu.ts source: no locale-dependent comparison (R-T9; verifier checklist B6)', () => {
  it('menu.ts exists and contains neither localeCompare nor Intl', () => {
    const path = fileURLToPath(new URL('./menu.ts', import.meta.url));
    expect(existsSync(path), '08-B lib/menu.ts not built').toBe(true);
    const src = readFileSync(path, 'utf8');
    expect(src).not.toMatch(/localeCompare/);
    expect(src).not.toMatch(/\bIntl\b/);
  });
});
