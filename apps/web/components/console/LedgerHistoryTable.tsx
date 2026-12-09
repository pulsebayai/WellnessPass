import { formatToken } from '@wp/domain';
import { VoidEntryAction, type VoidableEntry } from './VoidEntryAction';

// Member detail history (spec UX §3; AC-13, D-36): newest first, one row per ledger entry. The page reads it under
// the viewer's RLS and formats every value on the server; reasons and actors come from the admin-only notes. The
// Date cell of row i is a focus target (`#history-row-<i>`, "Show older entries" moves focus to the first new row);
// the h2 is the focus target after a void. Change = explicit sign with a true minus, plus visually hidden
// "N credits added/removed" for screen readers. Void only on a live subscription or opening balance, never on the
// viewer's own membership (D-41). Token (05 AC-23, UX §6): formatToken on `debit` and `refund` rows of a visit, empty
// otherwise; screen readers read it digit by digit ("token 0 1 2").

export type HistoryRow = {
  id: string;
  /** Console label (ledgerEntryLabel). */
  label: string;
  /** "+30" / "−30" (formatCreditChange). */
  change: string;
  quantity: number;
  /** Visit token on `debit` / `refund` rows (ledger_history.visit_token_no); null otherwise. */
  tokenNo: number | null;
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
  centerName,
  memberName,
  viewer,
  balance,
  own,
}: {
  rows: HistoryRow[];
  centerName: string;
  memberName: string;
  viewer: 'platform_admin' | 'center_admin';
  balance: number | null;
  own: boolean;
}) {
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
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
