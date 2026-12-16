// 07-A credit adjustment: limits, console label and dialog copy (spec API "Adjust dialog: code → copy", UX §1e/§1f/§5).
// 07-B (B-2 (a), D-63 amended): ADJUSTMENT_MAX, isValidAdjustment and the labels live in @wp/domain and are re-exported
// here; adjustErrorCopy stays web-local.
import { errorCopy, ledgerEntryLabel, type ErrorCode, type LedgerEntryType } from '@wp/domain';

export { ADJUSTMENT_MAX, isValidAdjustment } from '@wp/domain';

const GENERIC = 'Something went wrong. Try again.';

/** Console label for a ledger entry type ("Adjustment" for adjustment; "Other entry" if unknown). */
export function consoleLedgerLabel(entryType: string): string {
  return ledgerEntryLabel(entryType as LedgerEntryType, 'console');
}

export type AdjustCopyContext = {
  name: string;
  center: string;
  /** The positive number of credits (A10 passes |quantity|). */
  quantity?: number;
  balance?: number;
  token?: string;
  viewer?: 'platform_admin' | 'center_admin';
};

/** Copy for an adjust-dialog refusal; codes the dialog does not answer itself go to errorCopy (surface ledger). */
export function adjustErrorCopy(code: string, ctx: AdjustCopyContext): string {
  switch (code) {
    case 'would_go_negative': {
      const n = ctx.quantity ?? 0;
      return ctx.balance === undefined
        ? `You can't remove ${n} credits: it would take ${ctx.name}'s balance at ${ctx.center} below 0. The balance has been refreshed.`
        : `You can't remove ${n} credits: ${ctx.name}'s balance at ${ctx.center} is now ${ctx.balance}. The balance has been refreshed.`;
    }
    case 'already_refunded':
      return `Token ${ctx.token ?? ''} already had its credit given back (refund or adjustment). Nothing was changed.`;
    case 'not_refundable':
      return `Token ${ctx.token ?? ''} is still in the queue. Cancel it at the counter instead.`;
    case 'invalid_visit':
      return GENERIC;
    case 'invalid_quantity':
      return 'Enter a whole number from 1 to 100.';
    default:
      return errorCopy(code as ErrorCode, { surface: 'ledger', center: ctx.center, name: ctx.name, viewer: ctx.viewer });
  }
}
