// 03 step A10 (plan A10 "Tests first", P-2 as accepted with designer conditions and the architect re-check; spec API →
// Reads → Roster, UX §2/§3/§12, UX-AC-2/3/34, FR-9 `memberSearch`, D-27). Pure roster query helpers: ilike escaping,
// search filter (phone = suffix rule), cumulative paging capped by PostgREST max_rows, the Show-more state, the cap
// copy and server-side phone masking. No network. Fixture numbers (+91 90000 0xxxx) only.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { maskPhoneIN, memberSearch } from '@wp/domain';

// The module is loaded with a non-literal specifier and a local type copied from plan P-2, so this file type-checks
// before the module exists: `next build` type-checks test files too, and a missing module would stop the build and
// with it the red Playwright run of the same batch (W1, D-44). At runtime a missing module fails the whole file with
// "Cannot find module". The exact export lines are also checked against the source below.
type ShowMoreState = 'more' | 'cap' | 'end';
type RosterFilter = { kind: 'all' } | { kind: 'short' } | { kind: 'name'; ilike: string } | { kind: 'phone'; like: string };
type RosterModule = {
  ROSTER_PAGE_SIZE: number;
  POSTGREST_MAX_ROWS: number;
  MAX_PAGE: number;
  escapeIlike(s: string): string;
  rosterFilter(q: string | undefined): RosterFilter;
  parsePage(raw: string | string[] | undefined): number;
  pageWindow(page: number): { limit: number; take: number };
  showMoreState(rowCount: number, page: number): ShowMoreState;
  capText(kind: 'members' | 'history'): string;
  maskRosterRows<T extends { phone_e164: string }>(rows: T[]): (Omit<T, 'phone_e164'> & { phoneMasked: string })[];
};
const ROSTER_MODULE: string = '@/lib/member-roster-query';
const roster = (await import(/* @vite-ignore */ ROSTER_MODULE)) as RosterModule;
const {
  MAX_PAGE,
  POSTGREST_MAX_ROWS,
  ROSTER_PAGE_SIZE,
  capText,
  escapeIlike,
  maskRosterRows,
  pageWindow,
  parsePage,
  rosterFilter,
  showMoreState,
} = roster;

/**
 * What the database does with an ilike value sent through PostgREST: PostgREST turns every `*` into `%`, then Postgres
 * ILIKE treats `%` (any run), `_` (one character) as wildcards and `\` as the escape character. Returns whether `text`
 * matches the whole pattern.
 */
function postgrestIlike(pattern: string, text: string): boolean {
  const like = pattern.replace(/\*/g, '%');
  let re = '';
  for (let i = 0; i < like.length; i++) {
    const c = like[i]!;
    if (c === '\\') {
      const next = like[++i];
      if (next === undefined) throw new Error('dangling escape in LIKE pattern');
      re += next.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    } else if (c === '%') re += '[\\s\\S]*';
    else if (c === '_') re += '[\\s\\S]';
    else re += c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'iu').test(text);
}

/** "contains" pattern as the roster sends it: display_name=ilike.*<escaped>* */
const contains = (q: string) => `*${escapeIlike(q)}*`;

describe('escapeIlike % _ * \\', () => {
  it('escapeIlike % _ * \\: %, _ and \\ get a backslash; plain text is unchanged', () => {
    expect(escapeIlike('E2E Mem')).toBe('E2E Mem');
    expect(escapeIlike('%')).toBe('\\%');
    expect(escapeIlike('_')).toBe('\\_');
    expect(escapeIlike('\\')).toBe('\\\\');
    expect(escapeIlike('a%b_c\\d')).toBe('a\\%b\\_c\\\\d');
  });

  it('escapeIlike % _ * \\: no `*` reaches PostgREST (it would become a % wildcard)', () => {
    for (const q of ['*', 'a*b', '**', 'E2E*Mem']) expect(escapeIlike(q), q).not.toContain('*');
  });

  it('escapeIlike % _ * \\: each special character matches only itself in ILIKE, never acts as a wildcard', () => {
    // literal match still works
    for (const name of ['100% Pure', 'E2E_Mem', 'Back\\slash', 'E2E Member']) {
      expect(postgrestIlike(contains(name), name), name).toBe(true);
    }
    // % must not list everyone; _ must not match any single character; \ must not swallow the next character
    expect(postgrestIlike(contains('%'), 'E2E Member')).toBe(false);
    expect(postgrestIlike(contains('%%'), 'E2E Member')).toBe(false);
    expect(postgrestIlike(contains('E_E'), 'E2E Member')).toBe(false);
    expect(postgrestIlike(contains('a\\%'), 'a% off')).toBe(false);
    expect(postgrestIlike(contains('a\\%'), 'a\\% off')).toBe(true);
    // * is never a multi-character wildcard
    expect(postgrestIlike(contains('E*r'), 'E2E Member')).toBe(false);
    expect(postgrestIlike(contains('**'), 'E2E Member')).toBe(false);
  });
});

describe('rosterFilter (spec API → Reads → Roster; FR-9 memberSearch)', () => {
  it('rosterFilter short/name/phone suffix via memberSearch: empty or missing → all', () => {
    for (const q of [undefined, '', '   ']) expect(rosterFilter(q), String(q)).toEqual({ kind: 'all' });
  });

  it('rosterFilter short/name/phone suffix via memberSearch: "E" and "123" → short (no request)', () => {
    for (const q of ['E', '123', ' 1 2 ', '+91']) expect(rosterFilter(q), q).toEqual({ kind: 'short' });
  });

  it('rosterFilter short/name/phone suffix via memberSearch: name → contains, escaped, case kept', () => {
    expect(rosterFilter('E2E Mem')).toEqual({ kind: 'name', ilike: '*E2E Mem*' });
    expect(rosterFilter('  E2E Mem  ')).toEqual({ kind: 'name', ilike: '*E2E Mem*' });
    expect(rosterFilter('50%_off\\')).toEqual({ kind: 'name', ilike: contains('50%_off\\') });
  });

  it('rosterFilter short/name/phone suffix via memberSearch: phone → suffix like *<digits> (UX-AC-3)', () => {
    expect(rosterFilter('0001')).toEqual({ kind: 'phone', like: '*0001' });
    expect(rosterFilter('+91 90000 00001')).toEqual({ kind: 'phone', like: '*9000000001' });
    expect(rosterFilter('09000000001')).toEqual({ kind: 'phone', like: '*9000000001' });
    expect(rosterFilter('90000 00001')).toEqual({ kind: 'phone', like: '*9000000001' });
    // more than 10 digits → still a phone filter, matches nothing (no-results card)
    expect(rosterFilter('123456789012345')).toEqual({ kind: 'phone', like: '*123456789012345' });
  });

  it('rosterFilter short/name/phone suffix via memberSearch: suffix matches the stored E.164, a full number too', () => {
    const stored = '+919000000001';
    for (const q of ['0001', '00001', '9000000001', '+91 90000 00001']) {
      const f = rosterFilter(q);
      expect(f.kind, q).toBe('phone');
      if (f.kind === 'phone') expect(postgrestIlike(f.like, stored), q).toBe(true);
    }
    const other = rosterFilter('0002');
    expect(other.kind === 'phone' && postgrestIlike(other.like, stored)).toBe(false);
  });

  it('rosterFilter short/name/phone suffix via memberSearch: kind agrees with the domain memberSearch', () => {
    for (const q of ['', 'E', '123', 'E2E Mem', '0001', '+91 90000 00001', '09000000001', 'ab', '12 34', '12a']) {
      expect(rosterFilter(q).kind, q).toBe(memberSearch(q).kind);
    }
  });
});

describe('paging constants (P-2)', () => {
  it('ROSTER_PAGE_SIZE = 50, MAX_PAGE = 19', () => {
    expect(ROSTER_PAGE_SIZE).toBe(50);
    expect(MAX_PAGE).toBe(19);
  });

  it('POSTGREST_MAX_ROWS = 1000; MAX_PAGE = floor((POSTGREST_MAX_ROWS − 1) / ROSTER_PAGE_SIZE) = 19 (derived, asserted against the formula and the literal)', () => {
    expect(POSTGREST_MAX_ROWS).toBe(1000);
    expect(MAX_PAGE).toBe(Math.floor((POSTGREST_MAX_ROWS - 1) / ROSTER_PAGE_SIZE));
    expect(MAX_PAGE).toBe(19);
    // derived in the source, never typed (plan A10: export exactly this line)
    const src = readFileSync(fileURLToPath(new URL('./member-roster-query.ts', import.meta.url)), 'utf8');
    expect(src).toMatch(/export const POSTGREST_MAX_ROWS = 1000;/);
    expect(src).toMatch(/export const MAX_PAGE = Math\.floor\(\(POSTGREST_MAX_ROWS - 1\) \/ ROSTER_PAGE_SIZE\);/);
  });
});

describe('parsePage (P-2: integer, clamped to 1…MAX_PAGE; anything else → 1)', () => {
  it('parsePage: "0", "-3", "abc", "2.5", undefined, array → 1; "3" → 3; "19" → 19; "20", "999" → 19', () => {
    for (const raw of ['0', '-3', 'abc', '2.5', undefined, ['2', '3'], [], '']) {
      expect(parsePage(raw), JSON.stringify(raw)).toBe(1);
    }
    expect(parsePage('1')).toBe(1);
    expect(parsePage('3')).toBe(3);
    expect(parsePage('19')).toBe(19);
    expect(parsePage('20')).toBe(MAX_PAGE);
    expect(parsePage('999')).toBe(MAX_PAGE);
    expect(parsePage('999')).toBe(19);
  });
});

describe('pageWindow (cumulative: take = 50·page, limit = take + 1)', () => {
  it('pageWindow(1) = {limit 51, take 50}; pageWindow(3) = {limit 151, take 150}; pageWindow(19) = {limit 951, take 950}', () => {
    expect(pageWindow(1)).toEqual({ limit: 51, take: 50 });
    expect(pageWindow(3)).toEqual({ limit: 151, take: 150 });
    expect(pageWindow(19)).toEqual({ limit: 951, take: 950 });
  });

  it('pageWindow(MAX_PAGE).limit ≤ POSTGREST_MAX_ROWS (page 20 would be silently cut)', () => {
    expect(pageWindow(MAX_PAGE).limit).toBeLessThanOrEqual(POSTGREST_MAX_ROWS);
    expect(pageWindow(MAX_PAGE + 1).limit).toBeGreaterThan(POSTGREST_MAX_ROWS);
  });
});

describe('showMoreState (UX §2 paging cap, UX-AC-34)', () => {
  it('showMoreState(rowCount, page): (901, 18) → more; (951, 19) → cap; (950, 19) → end; (50, 1) → end; (51, 1) → more; (151, 3) → more', () => {
    expect(showMoreState(901, 18)).toBe('more');
    expect(showMoreState(951, 19)).toBe('cap');
    expect(showMoreState(950, 19)).toBe('end');
    expect(showMoreState(50, 1)).toBe('end');
    expect(showMoreState(51, 1)).toBe('more');
    expect(showMoreState(151, 3)).toBe('more');
  });

  it('showMoreState: empty and short pages → end [guard]', () => {
    expect(showMoreState(0, 1)).toBe('end');
    expect(showMoreState(12, 1)).toBe('end');
    expect(showMoreState(150, 3)).toBe('end');
  });

  it('showMoreState at MAX_PAGE uses the read limit of pageWindow(MAX_PAGE) [guard]', () => {
    expect(showMoreState(pageWindow(MAX_PAGE).limit, MAX_PAGE)).toBe('cap');
    expect(showMoreState(pageWindow(MAX_PAGE).take, MAX_PAGE)).toBe('end');
  });
});

describe('capText (spec §12, owner-approved 3 Dec; UX-AC-34)', () => {
  it('capText("members") = members.cap exact: "Showing the first 950 members. Search by name or the last 4 digits of their phone to find others."', () => {
    expect(capText('members')).toBe(
      'Showing the first 950 members. Search by name or the last 4 digits of their phone to find others.',
    );
  });

  it('capText("history") = member.history.cap exact: "Showing the newest 950 entries. Older entries are kept and counted in the balance."', () => {
    expect(capText('history')).toBe('Showing the newest 950 entries. Older entries are kept and counted in the balance.');
  });

  it('capText: 950 is computed as MAX_PAGE × ROSTER_PAGE_SIZE, never typed in the source', () => {
    expect(MAX_PAGE * ROSTER_PAGE_SIZE).toBe(950);
    const src = readFileSync(fileURLToPath(new URL('./member-roster-query.ts', import.meta.url)), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/\b950\b/);
  });
});

describe('module surface', () => {
  it('no hasMore export (replaced by showMoreState, architect re-check)', () => {
    expect('hasMore' in roster).toBe(false);
  });
});

describe('maskRosterRows (D-27: server masks before render)', () => {
  const rows = [
    { id: 'm-1', user_id: 'u-1', display_name: 'E2E Member', phone_e164: '+919000000001', status: 'active', balance: 10 },
    { id: 'm-2', user_id: 'u-2', display_name: 'E2E Member Two', phone_e164: '+919000000002', status: 'paused', balance: 3 },
  ];

  it('maskRosterRows leaves no 90000\\s?\\d{5}', () => {
    const out = maskRosterRows(rows);
    expect(JSON.stringify(out)).not.toMatch(/90000\s?\d{5}/);
    for (const r of out) expect(r).not.toHaveProperty('phone_e164');
  });

  it('maskRosterRows: phoneMasked = maskPhoneIN, other columns kept, order kept [guard]', () => {
    const out = maskRosterRows(rows);
    expect(out).toEqual([
      { id: 'm-1', user_id: 'u-1', display_name: 'E2E Member', phoneMasked: maskPhoneIN('+919000000001'), status: 'active', balance: 10 },
      { id: 'm-2', user_id: 'u-2', display_name: 'E2E Member Two', phoneMasked: maskPhoneIN('+919000000002'), status: 'paused', balance: 3 },
    ]);
    expect(out[0]!.phoneMasked).toBe('+91 •••••• 0001');
    // input rows are not mutated (the caller's rows still hold the phone only on the server)
    expect(rows[0]!.phone_e164).toBe('+919000000001');
  });
});
