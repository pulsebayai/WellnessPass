'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, isValidQuantity, type ErrorCopyContext } from '@wp/domain';
import { recordOpeningBalance, type LedgerWriteResult } from '@/app/console/actions';
import { FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { DialogAlert, fixSummary, parseCredits, serverAlert, type MemberDialogProps } from './RecordSubscriptionDialog';

// Add opening balance (spec UX §6; AC-12, UX-AC-12): credits 1–200 and a reason (3–200), checked here first. One live
// opening balance per membership: a stale page gets `opening_balance_exists` (alert) and the page refreshes behind
// the dialog, so the button disappears. One idempotency key per open, renewed on changed values after a send.

type Field = 'credits' | 'reason';
const FIELD_ORDER: Field[] = ['credits', 'reason'];

export function OpeningBalanceDialog({
  membershipId,
  name,
  centerName,
  viewer,
  balance,
  onClose,
  onDone,
  onRefresh,
  onReload,
}: MemberDialogProps & { balance: number | null }) {
  const id = useId();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const creditsRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const [credits, setCredits] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const focusNext = useRef<Field | null>(null);
  const ctx: ErrorCopyContext = { surface: 'ledger', name, center: centerName, viewer, quantityKind: 'opening_balance' };

  const showErrors = (next: Partial<Record<Field, string>>) => {
    setErrors(next);
    focusNext.current = FIELD_ORDER.find((f) => next[f]) ?? null;
  };

  useEffect(() => {
    if (busy || !focusNext.current) return;
    (focusNext.current === 'credits' ? creditsRef : reasonRef).current?.focus();
    focusNext.current = null;
  }, [errors, busy]);

  const quantity = parseCredits(credits);
  const quantityOk = isValidQuantity(quantity, 'opening_balance');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current || !online) return;
    setAlert(null);
    const trimmed = reason.trim();
    const local: Partial<Record<Field, string>> = {};
    if (!quantityOk) local.credits = errorCopy('invalid_quantity', ctx);
    if (trimmed.length < 3 || trimmed.length > 200) local.reason = errorCopy('reason_required', ctx);
    showErrors(local);
    if (Object.keys(local).length > 0) return;

    const values = { membershipId, credits: quantity, reason: trimmed };
    inFlight.current = true;
    setBusy(true);
    let r: LedgerWriteResult;
    try {
      r = await recordOpeningBalance({ ...values, idempotencyKey: nextKey(keyState.current, values) });
    } catch (err) {
      if (isRedirectError(err)) throw err;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    if (r.ok) {
      onDone(`Opening balance of ${quantity} credits added for ${name}.`);
      return;
    }
    switch (r.code) {
      case 'invalid_quantity':
        showErrors({ credits: errorCopy('invalid_quantity', ctx) });
        return;
      case 'reason_required':
        showErrors({ reason: errorCopy('reason_required', ctx) });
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
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={creditsRef}>
      <form onSubmit={submit} noValidate>
        <h2 id={titleId} className="text-xl font-semibold">
          {`Add opening balance for ${name}`}
        </h2>
        {summary && (
          <p role="alert" className="mt-2 text-sm font-medium text-danger">
            {summary}
          </p>
        )}
        <p className="mt-2 text-sm">
          Carries over credits from the paper register. A member can have one opening balance at {centerName}.
        </p>

        <label htmlFor={`${id}-credits`} className="mt-4 block text-sm font-medium">
          Credits
        </label>
        <input
          id={`${id}-credits`}
          ref={creditsRef}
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
          Credits left on their paper card, up to 200.
        </p>
        <FieldError id={`${id}-credits-error`} text={errors.credits} />

        <label htmlFor={`${id}-reason`} className="mt-4 block text-sm font-medium">
          Reason
        </label>
        <textarea
          id={`${id}-reason`}
          ref={reasonRef}
          name="reason"
          rows={3}
          maxLength={200}
          value={reason}
          disabled={busy}
          aria-invalid={errors.reason ? true : undefined}
          aria-describedby={describedBy('reason')}
          onChange={(e) => setReason(e.target.value)}
          className={`${inputClass} h-auto py-2`}
        />
        <p id={`${id}-reason-help`} className="mt-1 text-xs text-muted">
          For example: paper register page 12.
        </p>
        <FieldError id={`${id}-reason-error`} text={errors.reason} />

        <p aria-live="polite" className="mt-3 min-h-5 text-sm">
          {quantityOk && balance !== null ? `Balance after: ${balance + quantity} credits at ${centerName}.` : ''}
        </p>

        <DialogAlert id={`${id}-alert`} alert={alert} onReload={onReload} />

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !online} className={primaryButtonClass}>
            {busy ? 'Adding…' : 'Add opening balance'}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
