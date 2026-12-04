'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, type ErrorCopySurface } from '@wp/domain';
import { useOnline } from './OfflineBanner';
import { dangerButtonClass, FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from './Modal';

// Confirm with a reason (spec UX §0 "Reasons", §3c; shared with 05 refund and 07 overrides). The reason is 3–200
// characters after trim, checked here first: an invalid reason sends nothing (UX-AC-12). 03: optional read-only
// `summary` (e.g. the void entry summary, spec UX §7) above the consequence.

export type ConfirmOutcome =
  | { done: true }
  | { done?: false; reasonError?: string; alert?: string; reload?: boolean };

export function ConfirmWithReasonDialog({
  title,
  summary,
  consequence,
  confirmLabel,
  busyLabel = 'Saving…',
  tone,
  surface,
  onConfirm,
  onClose,
  onReload,
}: {
  title: string;
  /** Read-only content shown between the title and the consequence (03 void summary). */
  summary?: React.ReactNode;
  consequence: string;
  confirmLabel: string;
  busyLabel?: string;
  /** danger: Cancel has the initial focus; primary: the Reason field has it. */
  tone: 'danger' | 'primary';
  surface: ErrorCopySurface;
  onConfirm: (reason: string, idempotencyKey: string) => Promise<ConfirmOutcome>;
  onClose: () => void;
  onReload?: () => void;
}) {
  const id = useId();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const focusReason = useRef(false);

  // Focus Reason once it is rendered enabled again (it is disabled while a request is out).
  useEffect(() => {
    if (busy || !focusReason.current) return;
    reasonRef.current?.focus();
    focusReason.current = false;
  }, [reasonError, busy]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current || !online) return;
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 200) {
      setReasonError(errorCopy('reason_required', { surface }));
      setAlert(null);
      focusReason.current = true;
      reasonRef.current?.focus();
      return;
    }
    setReasonError(null);
    setAlert(null);
    inFlight.current = true;
    setBusy(true);
    let out: ConfirmOutcome;
    try {
      out = await onConfirm(trimmed, nextKey(keyState.current, trimmed));
    } catch (e) {
      // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate.
      if (isRedirectError(e)) throw e;
      out = { alert: errorCopy('error', { surface }) };
    }
    inFlight.current = false;
    setBusy(false);
    if (out.done) {
      onClose();
      return;
    }
    if (out.reasonError) {
      setReasonError(out.reasonError);
      focusReason.current = true;
    }
    if (out.alert) setAlert({ text: out.alert, reload: Boolean(out.reload) });
  };

  const titleId = `${id}-title`;
  const reasonErrorId = `${id}-reason-error`;
  return (
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={tone === 'danger' ? cancelRef : reasonRef}>
      <form onSubmit={submit} noValidate>
        <h2 id={titleId} className="text-xl font-semibold">
          {title}
        </h2>
        {reasonError && (
          <p role="alert" className="mt-2 text-sm font-medium text-danger">
            Fix 1 field to continue.
          </p>
        )}
        {summary}
        <p className="mt-2 text-sm">{consequence}</p>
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
          aria-invalid={reasonError ? true : undefined}
          aria-describedby={reasonError ? reasonErrorId : undefined}
          onChange={(e) => setReason(e.target.value)}
          className={`${inputClass} h-auto py-2`}
        />
        <FieldError id={reasonErrorId} text={reasonError} />
        {alert && (
          <div role="alert" className="mt-3">
            <FieldError id={`${id}-alert`} text={alert.text} />
            {alert.reload && onReload && (
              <button type="button" onClick={onReload} className="mt-1 text-sm font-medium text-green underline">
                Reload
              </button>
            )}
          </div>
        )}
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !online} className={tone === 'danger' ? dangerButtonClass : primaryButtonClass}>
            {busy ? busyLabel : confirmLabel}
          </button>
          <button type="button" ref={cancelRef} disabled={busy} onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
