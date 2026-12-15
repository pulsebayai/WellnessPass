import type { LedgerEntryType } from './credits';

export type LedgerAudience = 'console' | 'android';

/** UX §0 ledger entry labels (03 spec); adjustment: 07-B B-2 (a). */
const LABELS: Record<LedgerEntryType, Record<LedgerAudience, string>> = {
  grant: { console: 'Subscription', android: 'Plan added' },
  grant_void: { console: 'Subscription voided', android: 'Plan removed (correction)' },
  opening_balance: { console: 'Opening balance', android: 'Carried over from your old card' },
  opening_balance_void: { console: 'Opening balance voided', android: 'Carry-over removed (correction)' },
  debit: { console: 'Shake', android: 'Shake' },
  refund: { console: 'Refund', android: 'Refund' },
  adjustment: { console: 'Adjustment', android: 'Correction' },
};

/** Label for a ledger entry type; an unknown type → "Other entry". */
export function ledgerEntryLabel(type: LedgerEntryType, audience: LedgerAudience): string {
  return Object.prototype.hasOwnProperty.call(LABELS, type) ? LABELS[type][audience] : 'Other entry';
}

/** Explicit sign with a true minus (U+2212): `+30`, `−30`. */
export function formatCreditChange(n: number): string {
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return '0';
}

/** Android balance unit: "1 shake left", "12 shakes left". */
export function shakesLeftText(n: number): string {
  return n === 1 ? '1 shake left' : `${n} shakes left`;
}
