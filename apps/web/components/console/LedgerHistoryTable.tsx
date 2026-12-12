'use client';
import { useState } from 'react';
import { formatToken } from '@wp/domain';
import { useOnline } from '@/components/ui/OfflineBanner';
import { AdjustCreditsDialog, type LinkedVisit } from './AdjustCreditsDialog';
import { VoidEntryAction, type VoidableEntry } from './VoidEntryAction';

// Member detail history (spec UX §3; AC-13, D-36): newest first, one row per ledger entry. The page reads it under
// the viewer's RLS and formats every value on the server; reasons and actors come from the admin-only notes. The
// Date cell of row i is a focus target (`#history-row-<i>`, "Show older entries" moves focus to the first new row);
// the h2 is the focus target after a void. Change = explicit sign with a true minus, plus visually hidden
// "N credits added/removed" for screen readers. Void only on a live subscription or opening balance, never on the
// viewer's own membership (D-41). Token (05 AC-23, UX §6): formatToken on `debit` and `refund` rows of a visit, empty
// otherwise; screen readers read it digit by digit ("token 0 1 2"). 07-A: also on `adjustment` rows linked to a visit.
// "Give back 1 credit…" (07-A, UX §1c, AC-9a) on a debit row the page marked `giveBack` (not own membership, visit
// completed or cancelled, nothing credited back yet); it opens the Adjust dialog linked to that visit. The dialog is
// held here, not in the row, so it stays open (with its alert) when a refresh removes the row button.

export type HistoryRow = {
  id: string;
  /** Console label (ledgerEntryLabel). */
  label: string;
  /** "+30" / "−30" (formatCreditChange). */
  change: string;
  quantity: number;
  /** Visit token on `debit` / `refund` / `adjustment` rows (ledger_history.visit_token_no); null otherwise. */
  tokenNo: number | null;
  visitId: string | null;
  /** ledger_history.visit_status of the linked visit; null without a visit. */
  visitStatus: string | null;
  /** ledger_history.visit_credit_returned: a refund or adjustment names the visit; null without a visit. */
  visitCreditReturned: boolean | null;
  /** Offer "Give back 1 credit…" (computed by the page, AC-9a). */
  giveBack: boolean;
  reference: string;
  by: string;
  date: string;
  /** "Voided 3 Dec" on a voided original. */
  voidedTag: string | null;
  /** Set on a live grant / opening balance: the Void action. */
  voidable: VoidableEntry | null;
};

export function LedgerHistoryTable({
  rows,
  centerId,
  centerName,
  membershipId,
  memberName,
  viewer,
  balance,
  paused,
  own,
}: {
  rows: HistoryRow[];
  /** The center the page was rendered for: a give-back is sent for it (D-30). */
  centerId: string;
  centerName: string;
  membershipId: string;
  memberName: string;
  viewer: 'platform_admin' | 'center_admin';
  balance: number | null;
  paused: boolean;
  own: boolean;
}) {
  const online = useOnline();
  const [linked, setLinked] = useState<LinkedVisit | null>(null);
  return (
    <div className="overflow-x-auto rounded-3xl border border-line bg-paper">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">History at {centerName}</caption>
        <thead className="border-b border-line text-muted">
          <tr>
            <th scope="col" className="px-4 py-3 font-medium">
              Date
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Entry
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Token
            </th>
            <th scope="col" className="px-4 py-3 text-right font-medium">
              Change
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Reference
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              By
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              <span className="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id} className="border-b border-line last:border-0">
              <td
                id={`history-row-${i}`}
                tabIndex={-1}
                className="whitespace-nowrap px-4 py-3 text-muted focus:outline-none focus:ring-2 focus:ring-inset focus:ring-green"
              >
                {r.date}
              </td>
              <td className="px-4 py-3">{r.label}</td>
              <td className="whitespace-nowrap px-4 py-3 tabular-nums">
                {r.tokenNo !== null ? (
                  <>
                    <span aria-hidden="true">{formatToken(r.tokenNo)}</span>
                    <span className="sr-only">{`token ${formatToken(r.tokenNo).split('').join(' ')}`}</span>
                  </>
                ) : null}
              </td>
              <td className="whitespace-nowrap px-4 py-3 text-right font-semibold tabular-nums">
                <span aria-hidden="true">{r.change}</span>
                <span className="sr-only">
                  {`${Math.abs(r.quantity)} ${Math.abs(r.quantity) === 1 ? 'credit' : 'credits'} ${r.quantity < 0 ? 'removed' : 'added'}`}
                </span>
              </td>
              <td className="px-4 py-3">{r.reference}</td>
              <td className="px-4 py-3">{r.by}</td>
              <td className="px-4 py-3">
                {r.voidedTag ? (
                  <span className="whitespace-nowrap rounded-full bg-line px-2 py-0.5 text-xs font-semibold text-ink">{r.voidedTag}</span>
                ) : r.voidable && !own ? (
                  <VoidEntryAction entry={r.voidable} name={memberName} centerName={centerName} viewer={viewer} balance={balance} />
                ) : r.giveBack && !own && balance !== null && r.visitId !== null && r.tokenNo !== null ? (
                  <button
                    type="button"
                    disabled={!online}
                    onClick={() => setLinked({ visitId: r.visitId as string, tokenNo: r.tokenNo as number, date: r.date })}
                    className="h-12 whitespace-nowrap rounded-xl border border-green px-4 text-sm font-semibold text-green focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50"
                  >
                    Give back 1 credit…<span className="sr-only">{` for token ${formatToken(r.tokenNo).split('').join(' ')}`}</span>
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {linked && balance !== null && (
        <AdjustCreditsDialog
          centerId={centerId}
          centerName={centerName}
          membershipId={membershipId}
          memberName={memberName}
          balance={balance}
          paused={paused}
          viewer={viewer}
          linked={linked}
          onClose={() => setLinked(null)}
        />
      )}
    </div>
  );
}
