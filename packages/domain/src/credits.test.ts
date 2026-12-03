// 03 step A2 (FR-9; AC-10, AC-11, AC-25 domain side): credit quantity, order ID and balance rules,
// shared by the console (client checks) and console-admin (Deno copy via scripts/sync-domain.sh).
// Mirrors the DB: credit_ledger_shape (grant 1–100, opening balance 1–200), admin_record_grant
// (btrim, 1–64, no control chars, A-13 unsafe pattern), ledger_entry_type enum.
import { describe, expect, it } from 'vitest';
import {
  GRANT_MAX,
  LEDGER_ENTRY_TYPES,
  OPENING_BALANCE_MAX,
  balanceOf,
  isValidQuantity,
  normalizeOrderId,
} from './credits';

describe('limits', () => {
  it('GRANT_MAX = 100, OPENING_BALANCE_MAX = 200', () => {
    expect(GRANT_MAX).toBe(100);
    expect(OPENING_BALANCE_MAX).toBe(200);
  });
});

describe('isValidQuantity grant 1–100 integer only', () => {
  it.each([
    [1, true],
    [30, true],
    [100, true],
    [0, false],
    [-1, false],
    [101, false],
    [2.5, false],
    [1.0000001, false],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
    [2 ** 31, false],
  ])('grant %s → %s', (n, ok) => {
    expect(isValidQuantity(n, 'grant')).toBe(ok);
  });

  it.each([['30'], [null], [undefined], [{}], [[30]], [true]])('non-number %j → false', (v) => {
    expect(isValidQuantity(v as unknown as number, 'grant')).toBe(false);
  });
});

describe('isValidQuantity opening_balance 1–200', () => {
  it.each([
    [1, true],
    [100, true],
    [101, true],
    [200, true],
    [0, false],
    [-5, false],
    [201, false],
    [2.5, false],
    [Number.NaN, false],
  ])('opening_balance %s → %s', (n, ok) => {
    expect(isValidQuantity(n, 'opening_balance')).toBe(ok);
  });

  it("'30' (string) → false", () => {
    expect(isValidQuantity('30' as unknown as number, 'opening_balance')).toBe(false);
  });
});

describe('normalizeOrderId trim/empty/64/65/control/unsafe/case kept', () => {
  it('trims surrounding whitespace', () => {
    expect(normalizeOrderId('  E2E-ORDER-0001  ')).toBe('E2E-ORDER-0001');
    expect(normalizeOrderId('\tE2E-ORDER-0001\n')).toBe('E2E-ORDER-0001');
  });

  it('keeps letter case and inner spaces', () => {
    expect(normalizeOrderId('e2e-Order-0001')).toBe('e2e-Order-0001');
    expect(normalizeOrderId('HL 2026 0001')).toBe('HL 2026 0001');
  });

  it("'' and blank → null", () => {
    expect(normalizeOrderId('')).toBeNull();
    expect(normalizeOrderId('   ')).toBeNull();
  });

  it('64 characters ok, 65 → null (length counted after trim)', () => {
    const s64 = 'A'.repeat(64);
    expect(normalizeOrderId(s64)).toBe(s64);
    expect(normalizeOrderId(`  ${s64}  `)).toBe(s64);
    expect(normalizeOrderId('A'.repeat(65))).toBeNull();
  });

  it.each([
    ['BEL \\u0007', 'E2E\u0007ORDER'],
    ['DEL \\u007f', 'E2E\u007fORDER'],
    ['NUL \\u0000', 'E2E\u0000ORDER'],
    ['tab inside', 'E2E\tORDER'],
    ['newline inside', 'E2E\nORDER'],
    ['\\u001f', 'E2E\u001fORDER'],
  ])('control character (%s) → null', (_label, s) => {
    expect(normalizeOrderId(s)).toBeNull();
  });

  it.each([
    ['+919000012345'],
    ['ORD+919000012345'],
    ['$2b$'],
    ['$2a$08$abc'],
    ['x$2y$y'],
  ])('unsafe pattern (A-13: phone or bcrypt prefix) %s → null', (s) => {
    expect(normalizeOrderId(s)).toBeNull();
  });

  it('look-alikes that are not the unsafe pattern stay valid', () => {
    expect(normalizeOrderId('919000012345')).toBe('919000012345');
    expect(normalizeOrderId('+915000012345')).toBe('+915000012345');
    expect(normalizeOrderId('$2c$')).toBe('$2c$');
  });
});

describe('balanceOf empty and mixed signs', () => {
  it('[] → 0', () => {
    expect(balanceOf([])).toBe(0);
  });

  it('sums quantities with mixed signs', () => {
    expect(balanceOf([{ quantity: 10 }])).toBe(10);
    expect(balanceOf([{ quantity: 30 }, { quantity: 12 }, { quantity: -30 }])).toBe(12);
    expect(balanceOf([{ quantity: 5 }, { quantity: -5 }])).toBe(0);
    expect(balanceOf([{ quantity: 200 }, { quantity: -1 }, { quantity: 1 }, { quantity: -1 }])).toBe(199);
  });
});

describe('LEDGER_ENTRY_TYPES = 6 enum values', () => {
  it('equals public.ledger_entry_type exactly, in enum order', () => {
    expect([...LEDGER_ENTRY_TYPES]).toEqual([
      'grant',
      'grant_void',
      'opening_balance',
      'opening_balance_void',
      'debit',
      'refund',
    ]);
  });
});
