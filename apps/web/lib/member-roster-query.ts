import { maskPhoneIN, memberSearch } from '@wp/domain';

// Roster query helpers (03 A10; plan P-2, spec API → Reads → Roster, UX §2/§12, D-27). Pure: no network. The page
// builds its PostgREST read from these, so escaping, the phone suffix rule, the paging window and the cap live in one
// tested place.

/** Rows per page of the roster and the member-detail history (cumulative `?page=n`). */
export const ROSTER_PAGE_SIZE = 50;
/** PostgREST `max_rows` (local `supabase/config.jsonc`; hosted value confirmed at each release, policy 3(c)). */
export const POSTGREST_MAX_ROWS = 1000;
/** Last page whose read (`50·page + 1` rows) still fits under `max_rows`; page 20 would be silently cut. */
export const MAX_PAGE = Math.floor((POSTGREST_MAX_ROWS - 1) / ROSTER_PAGE_SIZE); // 19

/**
 * Escapes a user query for a PostgREST `ilike` value: `\`, `%` and `_` get a backslash so they match only themselves.
 * PostgREST turns every `*` into `%` and offers no escape for it, so a `*` is replaced by U+0001, a character no
 * typed name contains: a query with `*` then matches nothing instead of acting as a wildcard.
 */
export function escapeIlike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/\*/g, '\u0001');
}

export type RosterFilter = { kind: 'all' } | { kind: 'short' } | { kind: 'name'; ilike: string } | { kind: 'phone'; like: string };

/** Search box → roster filter (domain `memberSearch`): name = contains, phone = suffix of the stored E.164. */
export function rosterFilter(q: string | undefined): RosterFilter {
  const s = memberSearch(q ?? '');
  switch (s.kind) {
    case 'all':
    case 'short':
      return { kind: s.kind };
    case 'name':
      return { kind: 'name', ilike: `*${escapeIlike(s.q)}*` };
    case 'phone':
      return { kind: 'phone', like: `*${s.digits}` };
  }
}

/** `?page=` → pages shown: a whole number clamped to 1…MAX_PAGE; anything else → 1. */
export function parsePage(raw: string | string[] | undefined): number {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return 1;
  const n = Number(raw);
  if (n < 1) return 1;
  return Math.min(n, MAX_PAGE);
}

/** Cumulative read window: show `take` rows, ask for one more to know whether more exist. */
export function pageWindow(page: number): { limit: number; take: number } {
  const take = ROSTER_PAGE_SIZE * page;
  return { limit: take + 1, take };
}

export type ShowMoreState = 'more' | 'cap' | 'end';

/** `more` → "Show more" button; `cap` → the cap line in its place (no total claimed); `end` → neither (UX §2). */
export function showMoreState(rowCount: number, page: number): ShowMoreState {
  if (rowCount > ROSTER_PAGE_SIZE * page) return page === MAX_PAGE ? 'cap' : 'more';
  return 'end';
}

/** Spec §12 `members.cap` / `member.history.cap`; the number is computed from the paging constants. */
export function capText(kind: 'members' | 'history'): string {
  const n = MAX_PAGE * ROSTER_PAGE_SIZE;
  return kind === 'members'
    ? `Showing the first ${n} members. Search by name or the last 4 digits of their phone to find others.`
    : `Showing the newest ${n} entries. Older entries are kept and counted in the balance.`;
}

/** Replaces the full phone with `maskPhoneIN` before anything is rendered (D-27); the input rows are not changed. */
export function maskRosterRows<T extends { phone_e164: string }>(rows: T[]): (Omit<T, 'phone_e164'> & { phoneMasked: string })[] {
  return rows.map((row) => {
    const { phone_e164, ...rest } = row;
    return { ...rest, phoneMasked: maskPhoneIN(phone_e164) };
  });
}
