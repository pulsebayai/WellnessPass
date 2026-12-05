/** Privacy notice version stored with every membership's consent (O-7, D-42). Final wording before R1. */
export const PRIVACY_NOTICE_VERSION = 'r1-draft';

export type MemberSearch =
  | { kind: 'all' }
  | { kind: 'name'; q: string }
  | { kind: 'phone'; digits: string }
  | { kind: 'short' };

/**
 * Roster search classification (FR-9 erratum, P-10). Trim; empty → all. Only digits, spaces and '+':
 * strip spaces and '+'; 12 digits with leading 91 → drop it; 11 digits with leading 0 → drop it;
 * then < 4 digits → short, else phone (> 10 digits matches nothing). Otherwise ≥ 2 characters → name, else short.
 */
export function memberSearch(q: string): MemberSearch {
  const t = q.trim();
  if (t === '') return { kind: 'all' };
  if (/^[0-9 +]+$/.test(t)) {
    let digits = t.replace(/[ +]/g, '');
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    return digits.length < 4 ? { kind: 'short' } : { kind: 'phone', digits };
  }
  return [...t].length >= 2 ? { kind: 'name', q: t } : { kind: 'short' };
}
