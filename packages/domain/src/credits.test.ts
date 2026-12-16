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
import * as creditsModule from './credits';
import * as domain from './index';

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

// 07-B B8, ruled #7 (owner 15 Dec 14:56; spec-07b §9, B-2 (a), D-63 amended): 7 values, 'adjustment' last (enum order).
describe('LEDGER_ENTRY_TYPES = 7 enum values', () => {
  it('LEDGER_ENTRY_TYPES = 7, adjustment last (equals public.ledger_entry_type exactly, in enum order)', () => {
    expect([...LEDGER_ENTRY_TYPES]).toEqual([
      'grant',
      'grant_void',
      'opening_balance',
      'opening_balance_void',
      'debit',
      'refund',
      'adjustment',
    ]);
  });
});

// 07-B B8 (B-2 (a), D-63 amended, FR-B5): ADJUSTMENT_MAX and isValidAdjustment move verbatim from
// apps/web/lib/adjustment.ts into credits.ts (so sync-domain.sh copies them to the Deno side) and are exported by
// @wp/domain. Typecheck-safe red (06 W1 rule, plan B8): the new exports are read through the namespace objects with a
// cast, so before the builder's pass this fails as an assertion in `unit`, never in `typecheck`. The table is the 07-A
// one (apps/web/lib/adjustment.test.ts, UX-AC-2/3 vt half), typed here again.
type AdjustmentRules = { ADJUSTMENT_MAX: unknown; isValidAdjustment: unknown };
function adjustmentRules(from: object): { ADJUSTMENT_MAX: number; isValidAdjustment: (n: unknown, withVisit: boolean) => boolean } {
  const m = from as AdjustmentRules;
  expect(typeof m.isValidAdjustment, 'isValidAdjustment is exported').toBe('function');
  return m as { ADJUSTMENT_MAX: number; isValidAdjustment: (n: unknown, withVisit: boolean) => boolean };
}

describe('07-B adjustment rules in @wp/domain (B-2 (a))', () => {
  it('ADJUSTMENT_MAX is 100 and isValidAdjustment matches the 07-A table (from @wp/domain)', () => {
    const fromCredits = adjustmentRules(creditsModule);
    const fromDomain = adjustmentRules(domain);
    expect(fromCredits.ADJUSTMENT_MAX).toBe(100);
    expect(fromDomain.ADJUSTMENT_MAX).toBe(100);
    expect(fromDomain.isValidAdjustment).toBe(fromCredits.isValidAdjustment);
    const { isValidAdjustment } = fromDomain;

    // free adjustment: integers 1…100 either sign are valid
    for (const n of [1, 2, 50, 99, 100, -1, -2, -50, -100]) {
      expect(isValidAdjustment(n, false), String(n)).toBe(true);
    }
    // free adjustment: 0, beyond ±100, fractions and non-numbers are refused
    const bad: unknown[] = [
      0, -0, 101, -101, 1000, 2.5, -2.5, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
      '101', '2.5', '0', '−1', '5', '', null, undefined, true, {}, [],
    ];
    for (const n of bad) {
      expect(isValidAdjustment(n, false), `${typeof n} ${String(n)}`).toBe(false);
    }
    // linked to a visit: exactly +1 only
    expect(isValidAdjustment(1, true)).toBe(true);
    for (const n of [2, 100, -1, 0, 1.5, '1', null]) {
      expect(isValidAdjustment(n, true), `${typeof n} ${String(n)}`).toBe(false);
    }
  });
});
