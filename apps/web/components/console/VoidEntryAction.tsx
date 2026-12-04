'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { errorCopy, type ErrorCopyContext } from '@wp/domain';
import { voidEntry } from '@/app/console/actions';
import { ConfirmWithReasonDialog, type ConfirmOutcome } from '@/components/ui/ConfirmWithReasonDialog';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';
import { serverAlert } from './RecordSubscriptionDialog';

// "Void" on a live subscription or opening balance row (spec UX §3, §7; AC-13, UX-AC-13; O-4: whole entry only). The
// dialog shows the entry summary and "Balance now → after void"; there is no below-zero pre-check (owner cut): the
// server answers `would_go_negative`. After a void the page refreshes and focus goes to the history h2 (designer):
// this row's button is gone by then, so the focus is set when the refresh settles or when this button unmounts.

export type VoidableEntry = {
  id: string;
  kind: 'grant' | 'opening_balance';
  /** Order ID of a subscription; null for an opening balance. */
  orderRef: string | null;
  quantity: number;
  /** Pre-formatted on the server (center timezone). */
  date: string;
};

const HEADING_ID = 'history-heading';
const focusHeading = () => document.getElementById(HEADING_ID)?.focus();

export function VoidEntryAction({
  entry,
  name,
  centerName,
  viewer,
  balance,
}: {
  entry: VoidableEntry;
  name: string;
  centerName: string;
  viewer: 'platform_admin' | 'center_admin';
  /** Balance now (server); null when unknown (the summary line is then left out). */
  balance: number | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const focusAfter = useRef(false);
  const ctx: ErrorCopyContext = { surface: 'ledger', name, center: centerName, viewer };
  const grant = entry.kind === 'grant';

  useEffect(() => {
    if (pending || !focusAfter.current) return;
    focusAfter.current = false;
    focusHeading();
  }, [pending]);

  // The refreshed row no longer renders this button: focus the heading on the way out.
  useEffect(
    () => () => {
      if (focusAfter.current) requestAnimationFrame(focusHeading);
    },
    [],
  );

  const refresh = (thenFocus: boolean) => {
    if (thenFocus) focusAfter.current = true;
    startTransition(() => router.refresh());
  };

  const confirm = async (reason: string, idempotencyKey: string): Promise<ConfirmOutcome> => {
    const r = await voidEntry({ idempotencyKey, entryId: entry.id, reason });
    if (r.ok) {
      toast(`Entry voided. ${entry.quantity} credits removed for ${name}.`);
      refresh(true);
      return { done: true };
    }
    switch (r.code) {
      case 'reason_required':
        return { reasonError: errorCopy('reason_required', ctx) };
      case 'already_voided':
        // State already reached: info toast, history refreshes, dialog closes.
        toast(errorCopy('already_voided', ctx));
        refresh(true);
        return { done: true };
      default: {
        const a = serverAlert(r.code, ctx);
        if (a.refresh) refresh(false);
        return { alert: a.text, reload: a.reload };
      }
    }
  };

  const summary = (
    <div className="mt-3 rounded-xl bg-mint/40 p-3 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted">Entry</dt>
        <dd>{grant ? `Subscription · order ${entry.orderRef ?? ''}` : 'Opening balance'}</dd>
        <dt className="text-muted">Change</dt>
        <dd>{`+${entry.quantity} credits`}</dd>
        <dt className="text-muted">Date</dt>
        <dd>{entry.date}</dd>
      </dl>
      {balance !== null && <p className="mt-2 font-medium">{`Balance now: ${balance} → after void: ${balance - entry.quantity} credits`}</p>}
    </div>
  );

  return (
    <>
      <button
        type="button"
        disabled={!online}
        onClick={() => setOpen(true)}
        className="h-12 rounded-xl border border-danger px-4 text-sm font-semibold text-danger focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50"
      >
        Void<span className="sr-only">{grant ? ` subscription ${entry.orderRef ?? ''}` : ' opening balance'}</span>
      </button>
      {open && (
        <ConfirmWithReasonDialog
          title={grant ? 'Void this subscription?' : 'Void this opening balance?'}
          summary={summary}
          consequence={`Removes all ${entry.quantity} credits from ${name}'s balance at ${centerName}. The original entry stays in the history, marked as voided. This can't be undone.`}
          confirmLabel="Void entry"
          busyLabel="Voiding…"
          tone="danger"
          surface="ledger"
          onConfirm={confirm}
          onClose={() => setOpen(false)}
          onReload={() => {
            setOpen(false);
            refresh(false);
          }}
        />
      )}
    </>
  );
}
