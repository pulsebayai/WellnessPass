import { formatToken } from '@wp/domain';
import type { MonitorRow } from '@/lib/queue-monitor-query';
import { waitingMs } from '@/lib/queue-monitor-logic';
import { formatCount, formatMonitorWaiting } from '@/lib/ops-format';
import { GuestTag } from './GuestTag';

// One counter panel of the queue monitor (08-A, ux-08a.md §1a 6, §1b, §1c): h2, count line, the open-order table (or the
// dashed empty card) and the context line. Server-safe markup (no hooks), rendered by the client QueueMonitor. Tokens,
// visit kind, states and waits only: no names, phones, drink labels or ids (UX rule 2). Nothing in a row is focusable.

type Kind = 'tea' | 'shake';

const COUNTER: Record<Kind, string> = { tea: 'Tea counter', shake: 'Shake counter' };
const CAPTION: Record<Kind, string> = {
  tea: 'Tea counter, open orders, longest wait first',
  shake: 'Shake counter, open orders, longest wait first',
};
const EMPTY: Record<Kind, string> = { tea: 'No tea orders waiting.', shake: 'No shake orders waiting.' };

/**
 * Console-only state cell (11-A compat, spec "11-A compatibility strings" row "console monitor"): final wording now,
 * while the staff app's `staffOrderStateLabel` keeps "In queue" until 11-B. Glyph hidden from screen readers.
 */
const STATE: Record<MonitorRow['state'], { glyph: string; label: string }> = {
  queued: { glyph: '○', label: 'New' },
  preparing: { glyph: '◐', label: 'Preparing' },
  ready: { glyph: '●', label: 'Ready' },
};

/** "{n} open · {q} new · {p} preparing · {r} ready"; zero: "0 open". */
function countLine(queued: number, preparing: number, ready: number): string {
  const n = queued + preparing + ready;
  return n === 0
    ? '0 open'
    : `${formatCount(n)} open · ${formatCount(queued)} new · ${formatCount(preparing)} preparing · ${formatCount(ready)} ready`;
}

/** Context line (UX-3 (a)), only when k > 0; singular for 1. */
function contextLine(kind: Kind, k: number): string {
  if (kind === 'tea') return k === 1 ? 'Also 1 tea served, waiting for Tea done.' : `Also ${formatCount(k)} teas served, waiting for Tea done.`;
  return k === 1 ? 'Also 1 shake locked until its tea is done.' : `Also ${formatCount(k)} shakes locked until their tea is done.`;
}

export function QueueCounterTable({
  kind,
  rows,
  serverNow,
  open,
  contextCount,
}: {
  kind: Kind;
  rows: MonitorRow[];
  serverNow: string;
  open: { queued: number; preparing: number; ready: number };
  contextCount: number;
}) {
  return (
    <div className="min-w-0 rounded-3xl border border-line bg-paper p-4 sm:p-6">
      <h2 className="text-lg font-semibold">{COUNTER[kind]}</h2>
      <p data-testid={`queue-count-${kind}`} className="mt-1 text-base text-ink">
        {countLine(open.queued, open.preparing, open.ready)}
      </p>

      {rows.length === 0 ? (
        <p data-testid={`queue-empty-${kind}`} className="mt-4 rounded-3xl border border-dashed border-line bg-paper p-6 text-center">
          {EMPTY[kind]}
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{CAPTION[kind]}</caption>
            <thead>
              <tr className="border-b border-line text-muted">
                <th scope="col" className="px-2 py-2 font-medium">
                  Token
                </th>
                <th scope="col" className="px-2 py-2 font-medium">
                  State
                </th>
                <th scope="col" className="px-2 py-2 font-medium">
                  Waiting
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const token = formatToken(row.tokenNo);
                const state = STATE[row.state];
                return (
                  <tr key={`${row.kind}-${row.tokenNo}`} data-testid={`queue-row-${row.kind}-${token}`} className="border-b border-line last:border-b-0">
                    <th scope="row" className="px-2 py-2 text-left font-normal">
                      <span aria-hidden="true" className="text-xl font-semibold tabular-nums">
                        {token}
                      </span>
                      <span className="sr-only">{`token ${token.split('').join(' ')}`}</span>
                      {row.visitKind === 'guest' && (
                        <>
                          {' '}
                          <GuestTag />
                        </>
                      )}
                    </th>
                    <td className="px-2 py-2">
                      <span aria-hidden="true">{state?.glyph ?? ''}</span> {state?.label ?? ''}
                    </td>
                    <td className="px-2 py-2 tabular-nums">{formatMonitorWaiting(waitingMs(row, serverNow))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {contextCount > 0 && (
        <p data-testid={`queue-context-${kind}`} className="mt-3 text-sm text-muted">
          {contextLine(kind, contextCount)}
        </p>
      )}
    </div>
  );
}
