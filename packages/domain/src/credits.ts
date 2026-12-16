/** Largest subscription grant; mirrored exactly by the M1 `credit_ledger_shape` check and `admin_record_grant`. */
export const GRANT_MAX = 100;
/** Largest opening balance; mirrored exactly by the M1 `credit_ledger_shape` check. */
export const OPENING_BALANCE_MAX = 200;
/** Largest credit adjustment either sign (D-63); mirrored by the 07 `credit_ledger_shape` check and `admin_adjust_credits`. */
export const ADJUSTMENT_MAX = 100;

/** `public.ledger_entry_type`, in enum order. debit/refund are reserved for 04/05; adjustment is 07 (D-63). */
export const LEDGER_ENTRY_TYPES = [
  'grant',
  'grant_void',
  'opening_balance',
  'opening_balance_void',
  'debit',
  'refund',
  'adjustment',
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

/** Integer with 1 ≤ |n| ≤ ADJUSTMENT_MAX; a visit-linked adjustment is exactly +1 (D-63). */
export function isValidAdjustment(n: unknown, withVisit: boolean): boolean {
  if (typeof n !== 'number' || !Number.isInteger(n)) return false;
  if (withVisit) return n === 1;
  const abs = Math.abs(n);
  return abs >= 1 && abs <= ADJUSTMENT_MAX;
}

export type QuantityKind = 'grant' | 'opening_balance';

const ORDER_ID_MAX = 64;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
/** A-13 `c_unsafe`: an Indian E.164 phone or a bcrypt prefix, unanchored (SQL `~ c_unsafe`). */
const UNSAFE = /\+91[6-9][0-9]{9}|\$2[aby]\$/;

/** Whole number in 1–100 (grant) or 1–200 (opening balance); anything that is not a number → false. */
export function isValidQuantity(n: number, kind: QuantityKind): boolean {
  const max = kind === 'grant' ? GRANT_MAX : OPENING_BALANCE_MAX;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max;
}

/** External order ID as stored: trimmed, 1–64 characters, no control characters, not the unsafe pattern; else null. Case kept. */
export function normalizeOrderId(s: string): string | null {
  const t = s.trim();
  const len = [...t].length;
  if (len < 1 || len > ORDER_ID_MAX) return null;
  if (CONTROL_CHARS.test(t) || UNSAFE.test(t)) return null;
  return t;
}

/** Balance = sum of all ledger entries (never stored, D-35). */
export function balanceOf(entries: readonly { quantity: number }[]): number {
  return entries.reduce((sum, e) => sum + e.quantity, 0);
}
