'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, isValidQuantity, normalizeOrderId, type ErrorCode, type ErrorCopyContext } from '@wp/domain';
import { recordGrant, type LedgerWriteResult } from '@/app/console/actions';
import { FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';

// Record subscription (spec UX §5; AC-10/11, UX-AC-9/10). Credits 1–100 and the order ID are checked here first: an
// invalid value sends nothing. One idempotency key per dialog open, renewed when the values change after a send
// (nextKey), so a resubmit after a stored refusal (`order_id_taken`) is a new request. Nothing is logged.

/** What a member dialog shares with the page that opened it. */
export type MemberDialogProps = {
  membershipId: string;
  /** Per-membership display name (O-1). */
  name: string;
  centerName: string;
  viewer: 'platform_admin' | 'center_admin';
  onClose: () => void;
  /** Success: toast text; the page refreshes from the server. */
  onDone: (toast: string) => void;
  /** Page data changed behind the dialog (e.g. `not_found`, `opening_balance_exists`): refresh, dialog stays. */
  onRefresh: () => void;
  /** "Reload" after `forbidden`: close and refresh. */
  onReload: () => void;
};

/** Credits as typed: a whole number of digits only, else NaN (so isValidQuantity rejects 2.5, "", "1e2"). */
export function parseCredits(raw: string): number {
  const t = raw.trim();
  return /^\d{1,6}$/.test(t) ? Number(t) : NaN;
}

/**
 * Dialog alert line for a server code that belongs to no field (spec UX §11, 02 §10). `refresh`: the page data is
 * stale (the dialog stays open); `reload`: offer "Reload" (forbidden).
 */
export function serverAlert(code: ErrorCode, ctx: ErrorCopyContext): { text: string; reload: boolean; refresh: boolean } {
  switch (code) {
    case 'not_found':
      return { text: errorCopy('not_found', ctx), reload: false, refresh: true };
    case 'forbidden':
      return { text: errorCopy('forbidden', ctx), reload: true, refresh: false };
    case 'center_inactive':
    case 'rate_limited':
    case 'idempotency_conflict':
    case 'invalid_request':
    case 'opening_balance_exists':
    case 'would_go_negative':
    case 'not_voidable':
    case 'already_voided':
      return { text: errorCopy(code, ctx), reload: false, refresh: code === 'opening_balance_exists' || code === 'would_go_negative' };
    default:
      return { text: errorCopy('error', ctx), reload: false, refresh: false };
  }
}

/** "Fix N field(s) to continue." (spec UX §0 Client invalid). */
export function fixSummary(count: number): string | null {
  return count > 0 ? `Fix ${count} field${count === 1 ? '' : 's'} to continue.` : null;
}

/** Alert line under the fields, with "Reload" after `forbidden`. */
export function DialogAlert({ id, alert, onReload }: { id: string; alert: { text: string; reload: boolean } | null; onReload: () => void }) {
  if (!alert) return null;
  return (
    <div role="alert" className="mt-3">
      <FieldError id={id} text={alert.text} />
      {alert.reload && (
        <button type="button" onClick={onReload} className="mt-1 text-sm font-medium text-green underline">
          Reload
        </button>
      )}
    </div>
  );
}

type Field = 'credits' | 'orderId';
const FIELD_ORDER: Field[] = ['credits', 'orderId'];

export function RecordSubscriptionDialog({
  membershipId,
  name,
  centerName,
  viewer,
  balance,
  paused,
  onClose,
  onDone,
  onRefresh,
  onReload,
}: MemberDialogProps & {
  /** Current balance for the "Balance after" line; null when unknown (line hidden). */
  balance: number | null;
  paused: boolean;
}) {
  const id = useId();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const refs = { credits: useRef<HTMLInputElement>(null), orderId: useRef<HTMLInputElement>(null) };
  const [credits, setCredits] = useState('');
  const [orderId, setOrderId] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const focusNext = useRef<Field | null>(null);
  const ctx: ErrorCopyContext = { surface: 'ledger', name, center: centerName, viewer, quantityKind: 'grant' };

  const showErrors = (next: Partial<Record<Field, string>>) => {
    setErrors(next);
    focusNext.current = FIELD_ORDER.find((f) => next[f]) ?? null;
  };

  // Focus the first invalid field once it is rendered enabled again (fields are disabled while a request is out).
  useEffect(() => {
    if (busy || !focusNext.current) return;
    refs[focusNext.current].current?.focus();
    focusNext.current = null;
  }, [errors, busy]);

  const quantity = parseCredits(credits);
  const quantityOk = isValidQuantity(quantity, 'grant');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current || !online) return;
    setAlert(null);
    const normalized = normalizeOrderId(orderId);
    const local: Partial<Record<Field, string>> = {};
    if (!quantityOk) local.credits = errorCopy('invalid_quantity', ctx);
    if (normalized === null) local.orderId = errorCopy('invalid_order_id', ctx);
    showErrors(local);
    if (normalized === null || !quantityOk) return;

    const values = { membershipId, credits: quantity, orderId: normalized };
    inFlight.current = true;
    setBusy(true);
    let r: LedgerWriteResult;
    try {
      r = await recordGrant({ ...values, idempotencyKey: nextKey(keyState.current, values) });
    } catch (err) {
      // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate.
      if (isRedirectError(err)) throw err;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    if (r.ok) {
      onDone(`${quantity} credits added for ${name} (order ${normalized}).`);
      return;
    }
    switch (r.code) {
      case 'invalid_quantity':
        showErrors({ credits: errorCopy('invalid_quantity', ctx) });
        return;
      case 'invalid_order_id':
        showErrors({ orderId: errorCopy('invalid_order_id', ctx) });
        return;
      case 'order_id_taken':
        showErrors({ orderId: errorCopy('order_id_taken', { ...ctx, orderId: r.orderId ?? normalized }) });
        return;
      default: {
        showErrors({});
        const a = serverAlert(r.code, ctx);
        setAlert({ text: a.text, reload: a.reload });
        if (a.refresh) onRefresh();
      }
    }
  };

  const titleId = `${id}-title`;
  const describedBy = (f: Field) => [`${id}-${f}-help`, errors[f] ? `${id}-${f}-error` : null].filter(Boolean).join(' ');
  const summary = fixSummary(FIELD_ORDER.filter((f) => errors[f]).length);

  return (
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={refs.credits}>
      <form onSubmit={submit} noValidate>
        <h2 id={titleId} className="text-xl font-semibold">
          {`Record subscription for ${name}`}
        </h2>
        {summary && (
          <p role="alert" className="mt-2 text-sm font-medium text-danger">
            {summary}
          </p>
        )}
        <p className="mt-2 text-sm">Adds credits at {centerName} for a plan bought outside Wellness Pass.</p>
        {paused && (
          <p role="status" className="mt-3 rounded-lg bg-line px-3 py-2 text-sm">
            Their membership is paused. Credits are added, but they can&apos;t order until it is resumed.
          </p>
        )}

        <label htmlFor={`${id}-credits`} className="mt-4 block text-sm font-medium">
          Credits
        </label>
        <input
          id={`${id}-credits`}
          ref={refs.credits}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={credits}
          disabled={busy}
          aria-invalid={errors.credits ? true : undefined}
          aria-describedby={describedBy('credits')}
          onChange={(e) => setCredits(e.target.value)}
          className={inputClass}
        />
        <p id={`${id}-credits-help`} className="mt-1 text-xs text-muted">
          1 credit = 1 Tea + Shake Combo. Up to 100 per subscription.
        </p>
        <FieldError id={`${id}-credits-error`} text={errors.credits} />

        <label htmlFor={`${id}-orderId`} className="mt-4 block text-sm font-medium">
          Order ID
        </label>
        <input
          id={`${id}-orderId`}
          ref={refs.orderId}
          type="text"
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          value={orderId}
          disabled={busy}
          aria-invalid={errors.orderId ? true : undefined}
          aria-describedby={describedBy('orderId')}
          onChange={(e) => setOrderId(e.target.value)}
          className={inputClass}
        />
        <p id={`${id}-orderId-help`} className="mt-1 text-xs text-muted">
          From the purchase receipt. Each order ID can be recorded once at this center.
        </p>
        <FieldError id={`${id}-orderId-error`} text={errors.orderId} />

        <p aria-live="polite" className="mt-3 min-h-5 text-sm">
          {quantityOk && balance !== null ? `Balance after: ${balance + quantity} credits at ${centerName}.` : ''}
        </p>

        <DialogAlert id={`${id}-alert`} alert={alert} onReload={onReload} />

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !online} className={primaryButtonClass}>
            {busy ? 'Recording…' : 'Record subscription'}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
