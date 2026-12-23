'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, isValidPin, suggestPin, type ErrorCode, type ErrorCopyContext } from '@wp/domain';
import { removeRole, resetPin, resetPlatformAdminPin, type PlatformAdminActionResult } from '@/app/console/actions';
import { ConfirmWithReasonDialog, type ConfirmOutcome } from '@/components/ui/ConfirmWithReasonDialog';
import { FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';
import { platformAdminErrorCopy, type PlatformAdminLocalCode } from '@/lib/platform-admins';
import { OneTimePinPanel } from './OneTimePinPanel';

// Row actions "Reset PIN" and "Remove" (spec UX §4b, §3c). Only shown where the viewer may act; the server
// (console-admin SQL) rejects anything else anyway (D-22). Props carry the masked phone only, never the full number
// (AC-34). The reset PIN is suggested here (suggestPin, owner R4), sent once in the action body and shown once from
// client state; "Done" unmounts the dialog (AC-33).
// 03 (spec UX §8, owner cut): the Reset PIN consequence depends on `pinScope` only. Staff surfaces always add the
// generic sentence and read nothing about memberships (UX-AC-18); member detail opens the same dialog with
// `pinScope="member"` after the server said the reset is allowed (O-2, decided in SQL).

/** spec UX §12 (02 staff consequence + 03 `reset.staff.generic`, `reset.member`). */
const RESET_STAFF = 'Their current PIN stops working and they are signed out. They sign in with a new temporary PIN and must change it.';
const RESET_STAFF_GENERIC = 'If they are also a member somewhere, this PIN is used there too.';
/** 12 ux §4b S-2 (`pinScope="platform_admin"`). */
const RESET_PLATFORM_ADMIN =
  'Their current PIN stops working and they are signed out everywhere. They sign in with this temporary PIN and must change it. The same PIN is used at any center where they are staff or a member.';
const RESET_MEMBER =
  'Their current PIN stops working and they are signed out. They use one PIN at all their centers, so the new temporary PIN works everywhere they sign in. They must change it at first sign-in.';

export const ROW_BUTTON =
  'h-12 rounded-xl border border-line px-4 text-sm font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50';
export const ROW_DANGER =
  'h-12 rounded-xl bg-[#f7e8df] px-4 text-sm font-semibold text-danger focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50';

export type PersonRef = { assignmentId: string; userId: string; name: string; maskedPhone: string };
/** What the Reset PIN dialog needs: the account, its display name here and the masked phone (never the full one). */
export type ResetTarget = Pick<PersonRef, 'userId' | 'name' | 'maskedPhone'>;
export type PinScope = 'staff' | 'member';

export function PersonRowActions({
  person,
  centerName,
  centerId,
  backToStaffAfterRemove = false,
}: {
  person: PersonRef;
  centerName: string;
  /** The row's center (A-43): a PIN reset is always sent for this center, never the server's active center. */
  centerId: string;
  /** Person detail (§4c): after Remove go back to Staff (the toast stays) instead of refreshing this page. */
  backToStaffAfterRemove?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const [open, setOpen] = useState<'remove' | 'reset' | null>(null);
  const ctx: ErrorCopyContext = { surface: 'person', name: person.name, center: centerName };
  const afterRemove = () => (backToStaffAfterRemove ? router.push('/console/staff') : router.refresh());

  const confirmRemove = async (reason: string, idempotencyKey: string): Promise<ConfirmOutcome> => {
    const r = await removeRole({ idempotencyKey, assignmentId: person.assignmentId, reason });
    if (r.ok) {
      toast(`${person.name} removed from ${centerName}.`);
      afterRemove();
      return { done: true };
    }
    switch (r.code) {
      case 'reason_required':
        return { reasonError: errorCopy('reason_required', ctx) };
      case 'already_removed':
        // State already reached: info toast, list refreshes.
        toast(errorCopy('already_removed', ctx));
        afterRemove();
        return { done: true };
      case 'not_found':
        router.refresh();
        return { alert: errorCopy('not_found', ctx) };
      case 'forbidden':
        return { alert: errorCopy('forbidden', ctx), reload: true };
      case 'cannot_remove_self':
      case 'rate_limited':
      case 'idempotency_conflict':
      case 'invalid_request':
        return { alert: errorCopy(r.code, ctx) };
      default:
        return { alert: errorCopy('error', ctx) };
    }
  };

  const close = () => setOpen(null);
  const reload = () => {
    setOpen(null);
    router.refresh();
  };

  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={!online} onClick={() => setOpen('reset')} className={ROW_BUTTON}>
        Reset PIN<span className="sr-only"> for {person.name}</span>
      </button>
      <button type="button" disabled={!online} onClick={() => setOpen('remove')} className={ROW_DANGER}>
        Remove<span className="sr-only"> {person.name}</span>
      </button>
      {open === 'remove' && (
        <ConfirmWithReasonDialog
          title={`Remove ${person.name} from ${centerName}?`}
          consequence="They lose access here at once. Their account and other centers are not affected."
          confirmLabel="Remove"
          busyLabel="Removing…"
          tone="danger"
          surface="person"
          onConfirm={confirmRemove}
          onClose={close}
          onReload={reload}
        />
      )}
      {open === 'reset' && <ResetPinDialog person={person} centerName={centerName} centerId={centerId} onClose={close} onReload={reload} />}
    </div>
  );
}

type Field = 'reason' | 'pin';

/** 12 (ux §4b): another platform admin's PIN, network-wide: no center is sent, the masked phone is shown under the
 * title and the platform consequence (S-2) replaces the center copy. */
type PlatformResetProps = { pinScope: 'platform_admin'; centerName?: undefined; centerId?: undefined };
type CenterResetProps = { pinScope?: PinScope; centerName: string; centerId: string };

/**
 * Reset PIN (spec UX §4b, 03 §8): consequence + Reason + Temporary PIN (as §4a), then the one-time PIN panel.
 * `pinScope` picks the consequence copy only (default staff); `centerId` is the center the dialog was opened for (D-30).
 * 12: `pinScope="platform_admin"` resets another platform admin (`resetPlatformAdminPin`, no center).
 */
export function ResetPinDialog({
  person,
  centerName,
  centerId,
  pinScope = 'staff',
  onClose,
  onReload,
}: {
  person: ResetTarget;
  onClose: () => void;
  onReload: () => void;
} & (CenterResetProps | PlatformResetProps)) {
  const platform = pinScope === 'platform_admin';
  const id = useId();
  const router = useRouter();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState(() => suggestPin());
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [shownPin, setShownPin] = useState<string | null>(null);
  const ctx: ErrorCopyContext = { surface: pinScope === 'member' ? 'member' : 'person', name: person.name, center: centerName };
  const titleId = `${id}-title`;
  // 12: platform admin copy (ux §4b) for the platform variant; the center variants keep errorCopy unchanged.
  const msg = (code: ErrorCode | PlatformAdminLocalCode): string =>
    platform ? platformAdminErrorCopy(code, { name: person.name }) : errorCopy(code as ErrorCode, ctx);
  const last4 = person.maskedPhone.startsWith('+91') ? person.maskedPhone.slice(-4) : '';

  const focusNext = useRef<Field | null>(null);

  const showErrors = (next: Partial<Record<Field, string>>) => {
    setErrors(next);
    focusNext.current = next.reason ? 'reason' : next.pin ? 'pin' : null;
  };

  // Focus the first invalid field once it is rendered enabled again (fields are disabled while a request is out).
  useEffect(() => {
    if (busy || !focusNext.current) return;
    (focusNext.current === 'reason' ? reasonRef : pinRef).current?.focus();
    focusNext.current = null;
  }, [errors, busy]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current || !online) return;
    setAlert(null);
    const trimmed = reason.trim();
    const local: Partial<Record<Field, string>> = {};
    if (trimmed.length < 3 || trimmed.length > 200) local.reason = errorCopy('reason_required', ctx);
    if (!isValidPin(pin)) local.pin = errorCopy('weak_pin', ctx);
    showErrors(local);
    if (Object.keys(local).length > 0) return;

    inFlight.current = true;
    setBusy(true);
    let r: Awaited<ReturnType<typeof resetPin>> | PlatformAdminActionResult;
    try {
      if (platform) {
        const values = { userId: person.userId, tempPin: pin, reason: trimmed };
        r = await resetPlatformAdminPin({ ...values, idempotencyKey: nextKey(keyState.current, values) });
      } else {
        const values = { userId: person.userId, centerId: centerId as string, tempPin: pin, reason: trimmed };
        r = await resetPin({ ...values, idempotencyKey: nextKey(keyState.current, values) });
      }
    } catch (e) {
      // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate.
      if (isRedirectError(e)) throw e;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    if (r.ok) {
      setShownPin(pin);
      setPin('');
      setReason('');
      router.refresh();
      return;
    }
    switch (r.code) {
      case 'reason_required':
        showErrors({ reason: msg('reason_required') });
        return;
      case 'weak_pin':
        showErrors({ pin: msg('weak_pin') });
        return;
      case 'not_found':
        showErrors({});
        router.refresh();
        setAlert({ text: msg('not_found'), reload: false });
        return;
      case 'forbidden':
        showErrors({});
        setAlert({ text: msg('forbidden'), reload: true });
        return;
      case 'cannot_reset_self':
      case 'rate_limited':
      case 'idempotency_conflict':
      case 'invalid_request':
        showErrors({});
        setAlert({ text: msg(r.code), reload: false });
        return;
      default:
        showErrors({});
        setAlert({ text: msg('error'), reload: false });
    }
  };

  if (shownPin) {
    return (
      <Modal labelledBy={titleId} onClose={onClose}>
        <OneTimePinPanel
          titleId={titleId}
          heading={`New temporary PIN for ${person.name}`}
          maskedPhone={person.maskedPhone}
          pin={shownPin}
          note="Any lockout is cleared."
          onDone={onClose}
        />
      </Modal>
    );
  }

  const describedBy = (f: Field, help?: string) =>
    [help ?? null, errors[f] ? `${id}-${f}-error` : null].filter(Boolean).join(' ') || undefined;
  const errorCount = (['reason', 'pin'] as const).filter((f) => errors[f]).length;

  return (
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={reasonRef}>
      <form onSubmit={submit} noValidate>
        <h2 id={titleId} className="text-xl font-semibold">
          {`Reset PIN for ${person.name}?`}
        </h2>
        {errorCount > 0 && (
          <p role="alert" className="mt-2 text-sm font-medium text-danger">
            {`Fix ${errorCount} field${errorCount === 1 ? '' : 's'} to continue.`}
          </p>
        )}
        {platform && (
          <p className="mt-2 text-sm text-muted">
            {last4 ? (
              <>
                <span aria-hidden="true" className="whitespace-nowrap">
                  {person.maskedPhone}
                </span>
                <span className="sr-only">phone ending {last4.split('').join(' ')}</span>
              </>
            ) : (
              <span className="whitespace-nowrap">{person.maskedPhone}</span>
            )}
          </p>
        )}
        <p className="mt-2 text-sm">
          {platform ? RESET_PLATFORM_ADMIN : pinScope === 'member' ? RESET_MEMBER : `${RESET_STAFF} ${RESET_STAFF_GENERIC}`}
        </p>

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
        <FieldError id={`${id}-reason-error`} text={errors.reason} />

        <label htmlFor={`${id}-pin`} className="mt-4 block text-sm font-medium">
          Temporary PIN
        </label>
        <div className="flex items-center gap-3">
          <input
            id={`${id}-pin`}
            ref={pinRef}
            type="text"
            inputMode="numeric"
            maxLength={6}
            autoComplete="off"
            spellCheck={false}
            value={pin}
            disabled={busy}
            aria-invalid={errors.pin ? true : undefined}
            aria-describedby={describedBy('pin', `${id}-pin-help`)}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            className={`${inputClass} font-mono tracking-widest`}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => setPin(suggestPin())}
            className="mt-1 whitespace-nowrap text-sm font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
          >
            New suggestion
          </button>
        </div>
        <p id={`${id}-pin-help`} className="mt-1 text-xs text-muted">
          Hand this over in person. They must change it at first sign-in. It doesn&apos;t expire.
        </p>
        <FieldError id={`${id}-pin-error`} text={errors.pin} />

        {alert && (
          <div role="alert" className="mt-3">
            <FieldError id={`${id}-alert`} text={alert.text} />
            {alert.reload && (
              <button type="button" onClick={onReload} className="mt-1 text-sm font-medium text-green underline">
                Reload
              </button>
            )}
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !online} className={primaryButtonClass}>
            {busy ? 'Saving…' : 'Reset PIN'}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
