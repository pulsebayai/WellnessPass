// 03 step A2 (FR-9; UX §0 ledger labels and quantities, §12 wallet.hero): one copy source for web and mobile.
import { describe, expect, it } from 'vitest';
import { formatCreditChange, ledgerEntryLabel, shakesLeftText } from './ledgerCopy';

describe('ledgerEntryLabel type × console/android incl. unknown → Other entry', () => {
  it.each([
    ['grant', 'console', 'Subscription'],
    ['grant', 'android', 'Plan added'],
    ['grant_void', 'console', 'Subscription voided'],
    ['grant_void', 'android', 'Plan removed (correction)'],
    ['opening_balance', 'console', 'Opening balance'],
    ['opening_balance', 'android', 'Carried over from your old card'],
    ['opening_balance_void', 'console', 'Opening balance voided'],
    ['opening_balance_void', 'android', 'Carry-over removed (correction)'],
    ['debit', 'console', 'Shake'],
    ['debit', 'android', 'Shake'],
    ['refund', 'console', 'Refund'],
    ['refund', 'android', 'Refund'],
  ] as const)('%s on %s → %s', (type, audience, label) => {
    expect(ledgerEntryLabel(type, audience)).toBe(label);
  });

  it.each([['console'], ['android']] as const)('unknown type on %s → Other entry', (audience) => {
    expect(ledgerEntryLabel('mystery_type' as never, audience)).toBe('Other entry');
    expect(ledgerEntryLabel('' as never, audience)).toBe('Other entry');
  });
});

describe('formatCreditChange +30 / −30 (U+2212)', () => {
  it('positive → explicit plus', () => {
    expect(formatCreditChange(30)).toBe('+30');
    expect(formatCreditChange(1)).toBe('+1');
  });
  it('negative → true minus U+2212, never hyphen-minus', () => {
    expect(formatCreditChange(-30)).toBe('−30');
    expect(formatCreditChange(-1)).toBe('−1');
    expect(formatCreditChange(-30)).not.toContain('-');
  });
});

describe('shakesLeftText 0/1/12', () => {
  it.each([
    [0, '0 shakes left'],
    [1, '1 shake left'],
    [12, '12 shakes left'],
  ])('%i → %s', (n, s) => {
    expect(shakesLeftText(n)).toBe(s);
  });
});

// 07-B B8 (B-2 (a), D-63 amended; UX-AC-B16 vt half): `adjustment` labels live in @wp/domain — console "Adjustment",
// Android "Correction". 'adjustment' is passed `as never` so this file typechecks before the builder adds the type
// (plan B8: typecheck-safe red; before the pass both rows read "Other entry").
describe('ledgerEntryLabel adjustment (07-B)', () => {
  it.each([
    ['adjustment', 'android', 'Correction'],
    ['adjustment', 'console', 'Adjustment'],
  ] as const)('%s on %s → %s', (type, audience, label) => {
    expect(ledgerEntryLabel(type as never, audience)).toBe(label);
  });
});
