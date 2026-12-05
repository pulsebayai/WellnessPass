'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, type ErrorCopyContext } from '@wp/domain';
import { renameMember, type ActionResult } from '@/app/console/actions';
import { FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { DialogAlert, serverAlert, type MemberDialogProps } from './RecordSubscriptionDialog';

// Edit name (spec UX §8; AC-6, UX-AC-16): the per-membership display name at this center only (O-1, D-37). 2–80
// characters after trim. An unchanged value closes the dialog without a request; SQL `no_change` (a concurrent
// rename to the same value) is success, as `ok` (N4: toast "Name updated.").

export function EditMemberNameDialog({ membershipId, name, centerName, viewer, onClose, onDone, onRefresh, onReload }: MemberDialogProps) {
  const id = useId();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const focusField = useRef(false);
  const ctx: ErrorCopyContext = { surface: 'member', name, center: centerName, viewer };

  useEffect(() => {
    if (busy || !focusField.current) return;
    fieldRef.current?.focus();
    focusField.current = false;
  }, [error, busy]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current || !online) return;
    setAlert(null);
    const displayName = value.trim();
    if (displayName === name) {
      onClose();
      return;
    }
    if (displayName.length < 2 || displayName.length > 80) {
      setError(errorCopy('invalid_name', ctx));
      focusField.current = true;
      fieldRef.current?.focus();
      return;
    }
    setError(null);
    const values = { membershipId, displayName };
    inFlight.current = true;
    setBusy(true);
    let r: ActionResult;
    try {
      r = await renameMember({ ...values, idempotencyKey: nextKey(keyState.current, values) });
    } catch (err) {
      if (isRedirectError(err)) throw err;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    if (r.ok) {
      onDone('Name updated.');
      return;
    }
    if (r.code === 'invalid_name') {
      setError(errorCopy('invalid_name', ctx));
      focusField.current = true;
      return;
    }
    const a = serverAlert(r.code, ctx);
    setAlert({ text: a.text, reload: a.reload });
    if (a.refresh) onRefresh();
  };

  const titleId = `${id}-title`;
  return (
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={fieldRef}>
      <form onSubmit={submit} noValidate>
        <h2 id={titleId} className="text-xl font-semibold">
          Edit name
        </h2>
        <label htmlFor={`${id}-name`} className="mt-4 block text-sm font-medium">
          {`Name at ${centerName}`}
        </label>
        <input
          id={`${id}-name`}
          ref={fieldRef}
          type="text"
          maxLength={80}
          autoComplete="off"
          value={value}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={[`${id}-help`, error ? `${id}-error` : null].filter(Boolean).join(' ')}
          onChange={(e) => setValue(e.target.value)}
          className={inputClass}
        />
        <p id={`${id}-help`} className="mt-1 text-xs text-muted">
          Changes the name shown at {centerName} only. Their phone, PIN and other centers don&apos;t change.
        </p>
        <FieldError id={`${id}-error`} text={error} />

        <DialogAlert id={`${id}-alert`} alert={alert} onReload={onReload} />

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !online} className={primaryButtonClass}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
