// 03 step A2 (FR-9 as amended by the erratum, P-10 as ruled by the owner 3 Dec; AC-24, UX-AC-3 domain side):
// roster search classification and the privacy notice version stored with consent (D-42).
// Rule: trim; empty → all. Only digits, spaces and '+': strip spaces and '+'; 12 digits with leading 91 → drop 91;
// 11 digits with leading 0 → drop 0; then 4–10 digits → phone, < 4 → short, > 10 → phone (matches nothing).
// Otherwise ≥ 2 characters → name (trimmed), else short.
import { describe, expect, it } from 'vitest';
import { PRIVACY_NOTICE_VERSION, memberSearch } from './members';

describe('memberSearch short/name: E → short, E2E Mem → name', () => {
  it("'E' → short", () => {
    expect(memberSearch('E')).toEqual({ kind: 'short' });
  });
  it("' E ' (one character after trim) → short", () => {
    expect(memberSearch(' E ')).toEqual({ kind: 'short' });
  });
  it("'E2E Mem' → name 'E2E Mem'", () => {
    expect(memberSearch('E2E Mem')).toEqual({ kind: 'name', q: 'E2E Mem' });
  });
  it("'  E2E Mem  ' → name, trimmed", () => {
    expect(memberSearch('  E2E Mem  ')).toEqual({ kind: 'name', q: 'E2E Mem' });
  });
  it("'Ea' (2 letters) → name", () => {
    expect(memberSearch('Ea')).toEqual({ kind: 'name', q: 'Ea' });
  });
  it("'E2' (letter + digit, not digits-only) → name", () => {
    expect(memberSearch('E2')).toEqual({ kind: 'name', q: 'E2' });
  });
});

describe('memberSearch digits per FR-9 (P-10 as ruled)', () => {
  it.each([
    ['0001', '0001'],
    ['00001', '00001'],
    ['+91 90000 00001', '9000000001'],
    ['919000000001', '9000000001'],
    ['09000000001', '9000000001'],
    ['9000000001', '9000000001'],
    ['90000 00001', '9000000001'],
  ])('%s → phone %s', (q, digits) => {
    expect(memberSearch(q)).toEqual({ kind: 'phone', digits });
  });

  it("'12345678901' (11 digits, no leading 0) → phone '12345678901' (matches nothing, not short)", () => {
    expect(memberSearch('12345678901')).toEqual({ kind: 'phone', digits: '12345678901' });
  });

  it("'929000000001' (12 digits, not leading 91) → phone, kept whole", () => {
    expect(memberSearch('929000000001')).toEqual({ kind: 'phone', digits: '929000000001' });
  });

  it.each([['123'], ['1'], ['12'], [' 1 2 3 '], ['+91']])('%j (fewer than 4 digits) → short', (q) => {
    expect(memberSearch(q)).toEqual({ kind: 'short' });
  });
});

describe('memberSearch empty/blank: "" and "   " → all', () => {
  it.each([[''], ['   ']])('%j → all', (q) => {
    expect(memberSearch(q)).toEqual({ kind: 'all' });
  });
});

describe('PRIVACY_NOTICE_VERSION = r1-draft', () => {
  it('equals r1-draft', () => {
    expect(PRIVACY_NOTICE_VERSION).toBe('r1-draft');
  });
});
