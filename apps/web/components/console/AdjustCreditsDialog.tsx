'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { formatCreditChange, formatToken } from '@wp/domain';
import { adjustCredits, type LedgerWriteResult } from '@/app/console/actions';
import { dangerButtonClass, FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';
import { adjustErrorCopy, isValidAdjustment, type AdjustCopyContext } from '@/lib/adjustment';
import { DialogAlert, fixSummary, parseCredits } from './RecordSubscriptionDialog';

// Adjust credits (07-A; spec UX §1a–§1e, copy deck adjust.*; AC-9, D-30, D-41, D-63). Two steps in one dialog: Edit
// (nothing is sent) → Check (the only send). Opened from the member detail action row (free ±1…100) or from a history
// debit row, "Give back 1 credit…" (linked mode: fixed +1 for that visit). The send names the center the page was
// rendered for (`centerId` prop, D-30), never the active-center cookie. Idempotency key (D-48, spec ec54e2d): the same
// key only after no answer (the action rejected, or `code:'error'` = network error, timeout, 5xx), so a lost answer
// cannot double the adjustment; a new key after any definite answer (ok or a refusal, which must never be replayed)
// and once a value changed after a send (`nextKey`). One request in flight (`inFlight`); Esc, Back and Cancel are
// disabled while it is out (`Modal busy`). After success the dialog closes, the page refreshes from the server; focus
// returns to "Adjust credits" (Modal) or, in linked mode, to the history h2 after a success or whenever the opener row
// button is gone (any close path).

type Field = 'direction' | 'credits' | 'reason';
const FIELD_ORDER: Field[] = ['direction', 'credits', 'reason'];
type Direction = 'add' | 'remove';
type Step = 'edit' | 'check';

const HISTORY_HEADING_ID = 'history-heading';
const CHOOSE_DIRECTION = 'Choose add or remove.';
const QUANTITY_ERROR = 'Enter a whole number from 1 to 100.';
const REASON_ERROR = 'Enter a reason (at least 3 characters).';
const GENERIC = 'Something went wrong. Try again.';

/** Codes whose copy the dialog shows as is (adjustErrorCopy answers them or passes them to errorCopy). */
const ALERT_CODES = new Set<string>([
  'would_go_negative',
  'already_refunded',
  'not_refundable',
  'invalid_visit',
  'invalid_quantity',
  'not_found',
  'forbidden',
  'center_inactive',
  'reason_required',
  'rate_limited',
  'idempotency_conflict',
  'invalid_request',
  'error',
]);

const creditsWord = (n: number) => `${n} ${n === 1 ? 'credit' : 'credits'}`;
const spacedToken = (token: string) => token.split('').join(' ');

export type LinkedVisit = { visitId: string; tokenNo: number; date: string };

export function AdjustCreditsDialog({
  centerId,
  centerName,
  membershipId,
  memberName,
  balance,
  paused,
  viewer,
  linked,
  onClose,
}: {
  /** The center the member detail page was rendered for (D-30). */
  centerId: string;
  centerName: string;
  membershipId: string;
  /** Per-membership display name (O-1). */
  memberName: string;
  /** Current balance (server); the dialog is only offered when it is known. */
  balance: number;
  paused: boolean;
  viewer: 'platform_admin' | 'center_admin';
  /** "Give back 1 credit…" for this visit (fixed +1), or null for the top button. */
  linked: LinkedVisit | null;
  onClose(): void;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const focusHistory = useRef(false);
  const linkedMode = useRef(linked !== null);
  const addRef = useRef<HTMLInputElement>(null);
  const removeRef = useRef<HTMLInputElement>(null);
  const creditsRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const checkRef = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<Step>('edit');
  const [direction, setDirection] = useState<Direction | null>(linked ? 'add' : null);
  const [credits, setCredits] = useState(linked ? '1' : '');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const focusNext = useRef<Field | 'check' | 'change' | null>(null);
  const token = linked ? formatToken(linked.tokenNo) : undefined;

  const n = linked ? 1 : parseCredits(credits);
  const nOk = isValidAdjustment(n, false);
  const quantity = direction === 'remove' ? -n : n;
  const after = balance + quantity;

  const showErrors = (next: Partial<Record<Field, string>>) => {
    setErrors(next);
    focusNext.current = FIELD_ORDER.find((f) => next[f]) ?? null;
  };

  // Moves focus once the target is rendered and enabled: the first invalid field, the step-2 heading, or the Change
  // group after Back (fields are disabled while a request is out).
  useEffect(() => {
    if (busy || !focusNext.current) return;
    const target = focusNext.current;
    focusNext.current = null;
    if (target === 'check') checkRef.current?.focus();
    else if (target === 'change') (linked ? reasonRef : direction === 'remove' ? removeRef : addRef).current?.focus();
    else if (target === 'direction') addRef.current?.focus();
    else (target === 'credits' ? creditsRef : reasonRef).current?.focus();
  }, [errors, busy, step, linked, direction]);

  // Linked mode: the row button is gone after the refresh, so focus moves to the history h2 once the dialog is gone
  // (after Modal returned focus to the opener): always after a success, and on any other close (Cancel, Esc, Reload)
  // when the opener was gone, i.e. Modal could not return focus and it fell to <body>.
  useEffect(() => {
    const mode = linkedMode;
    const history = focusHistory;
    return () => {
      if (!mode.current) return;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (history.current || active === null || active === document.body) document.getElementById(HISTORY_HEADING_ID)?.focus();
      });
    };
  }, []);

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    setAlert(null);
    const trimmed = reason.trim();
    const local: Partial<Record<Field, string>> = {};
    if (!linked) {
      if (direction === null) local.direction = CHOOSE_DIRECTION;
      if (!nOk) local.credits = QUANTITY_ERROR;
      else if (direction === 'remove' && n > balance) local.credits = `You can remove at most ${balance} credits. The balance can't go below 0.`;
    }
    if (trimmed.length < 3 || trimmed.length > 200) local.reason = REASON_ERROR;
    showErrors(local);
    if (Object.keys(local).length > 0) return;
    focusNext.current = 'check';
    setStep('check');
  };

  const back = () => {
    setAlert(null);
    focusNext.current = 'change';
    setStep('edit');
  };

  const send = async () => {
    if (inFlight.current || !online) return;
    setAlert(null);
    const values = { centerId, membershipId, quantity: linked ? 1 : quantity, reason: reason.trim(), visitId: linked?.visitId ?? null };
    inFlight.current = true;
    setBusy(true);
    let r: LedgerWriteResult;
    try {
      r = await adjustCredits({ ...values, idempotencyKey: nextKey(keyState.current, values) });
    } catch (err) {
      // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate. Anything else is
      // no answer: the same key is sent again while the values are unchanged.
      if (isRedirectError(err)) throw err;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    // D-48: any definite answer (ok or a refusal) ends this key; only no answer (`error`) keeps it for the retry.
    if (r.ok || r.code !== 'error') keyState.current = { key: crypto.randomUUID(), sent: null };
    if (r.ok) {
      toast(
        linked
          ? `1 credit given back for ${memberName}, token ${token}.`
          : `${creditsWord(n)} ${quantity < 0 ? 'removed' : 'added'} for ${memberName} (adjustment).`,
      );
      if (linked) focusHistory.current = true;
      router.refresh();
      onClose();
      return;
    }
    const ctx: AdjustCopyContext = { name: memberName, center: centerName, viewer, quantity: Math.abs(values.quantity) };
    if (token !== undefined) ctx.token = token;
    switch (r.code) {
      case 'invalid_quantity':
        if (!linked) {
          setStep('edit');
          showErrors({ credits: QUANTITY_ERROR });
          return;
        }
        break;
      case 'reason_required':
        setStep('edit');
        showErrors({ reason: REASON_ERROR });
        return;
      case 'would_go_negative':
        // The balance changed behind the dialog: refresh, back to step 1 with the refreshed preview.
        if (r.balance !== undefined) ctx.balance = r.balance;
        setAlert({ text: adjustErrorCopy('would_go_negative', ctx), reload: false });
        router.refresh();
        setErrors({});
        focusNext.current = linked ? 'reason' : 'credits';
        setStep('edit');
        return;
    }
    const text = ALERT_CODES.has(r.code) ? adjustErrorCopy(r.code, ctx) : GENERIC;
    setAlert({ text, reload: r.code === 'forbidden' });
    if (r.code === 'not_found' || r.code === 'already_refunded') router.refresh();
  };

  const titleId = `${id}-title`;
  const describedBy = (f: Field) => [`${id}-${f}-help`, errors[f] ? `${id}-${f}-error` : null].filter(Boolean).join(' ');
  const summaryLine = fixSummary(FIELD_ORDER.filter((f) => errors[f]).length);
  const reload = () => {
    onClose();
    router.refresh();
  };
  const remove = !linked && direction === 'remove';
  const primaryLabel = busy ? (remove ? 'Removing…' : 'Adding…') : `${remove ? 'Remove' : 'Add'} ${creditsWord(n)}`;

  let preview: React.ReactNode = '';
  if (direction !== null && nOk) {
    preview =
      after < 0 ? (
        <span className="text-danger">
          <span aria-hidden="true">! </span>
          {`${memberName} has ${balance} credits at ${centerName}. You can remove at most ${balance}.`}
        </span>
      ) : (
        `Balance now: ${balance} → after: ${after} credits at ${centerName}.`
      );
  }

  return (
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={linked ? reasonRef : addRef}>
      <h2 id={titleId} className="text-xl font-semibold">
        {`Adjust credits for ${memberName}`}
      </h2>

      {step === 'edit' ? (
        <form onSubmit={review} noValidate>
          {summaryLine && (
            <p role="alert" className="mt-2 text-sm font-medium text-danger">
              {summaryLine}
            </p>
          )}
          <p className="mt-2 text-sm">
            {`Adds or removes credits at ${centerName} to correct the balance. ${memberName} sees the change in their history, but not the reason.`}
          </p>
          {paused && (
            <p role="status" className="mt-3 rounded-lg bg-line px-3 py-2 text-sm">
              Their membership is paused. The change is recorded, but they can&apos;t order until it is resumed.
            </p>
          )}

          {linked ? (
            <div className="mt-4 rounded-xl bg-mint/40 p-3 text-sm">
              <p data-testid="adjust-linked-visit">{`Visit: Token ${token} · ${linked.date} · Shake −1`}</p>
              <p className="mt-1 font-medium">Add 1 credit</p>
            </div>
          ) : (
            <>
              <fieldset className="mt-4" aria-describedby={errors.direction ? `${id}-direction-error` : undefined}>
                <legend className="text-sm font-medium">Change</legend>
                <div className="mt-1 flex flex-wrap gap-x-6">
                  <label className="flex min-h-12 cursor-pointer items-center gap-3">
                    <input
                      ref={addRef}
                      type="radio"
                      name={`${id}-direction`}
                      value="add"
                      checked={direction === 'add'}
                      disabled={busy}
                      onChange={() => setDirection('add')}
                      className="h-5 w-5 accent-green"
                    />
                    Add credits
                  </label>
                  <label className="flex min-h-12 cursor-pointer items-center gap-3">
                    <input
                      ref={removeRef}
                      type="radio"
                      name={`${id}-direction`}
                      value="remove"
                      checked={direction === 'remove'}
                      disabled={busy}
                      onChange={() => setDirection('remove')}
                      className="h-5 w-5 accent-green"
                    />
                    Remove credits
                  </label>
                </div>
                <FieldError id={`${id}-direction-error`} text={errors.direction} />
              </fieldset>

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
                A whole number from 1 to 100. For a plan the member bought, use Record subscription instead.
              </p>
              <FieldError id={`${id}-credits-error`} text={errors.credits} />
            </>
          )}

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
            {linked ? 'For example: shake was served but spilled; member asked on 11 Dec.' : 'For example: shake served twice on 9 Dec by mistake.'}
          </p>
          <FieldError id={`${id}-reason-error`} text={errors.reason} />

          <p data-testid="adjust-preview" aria-live="polite" className="mt-3 min-h-5 text-sm">
            {preview}
          </p>

          <DialogAlert id={`${id}-alert`} alert={alert} onReload={reload} />

          <div className="mt-6 flex flex-wrap gap-3">
            <button type="submit" disabled={busy || !online} className={primaryButtonClass}>
              Review change
            </button>
            <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div>
          <h3
            ref={checkRef}
            tabIndex={-1}
            className="mt-2 text-base font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
          >
            Check the change
          </h3>
          <div className="mt-3 rounded-xl bg-mint/40 p-3 text-sm">
            <dl data-testid="adjust-summary" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted">Change</dt>
              <dd>
                <span aria-hidden="true">{`${formatCreditChange(linked ? 1 : quantity)} ${n === 1 ? 'credit' : 'credits'}`}</span>
                <span className="sr-only">{`${creditsWord(n)} ${quantity < 0 ? 'removed' : 'added'}`}</span>
              </dd>
              {linked && (
                <>
                  <dt className="text-muted">Visit</dt>
                  <dd>
                    <span aria-hidden="true">{`Token ${token} · ${linked.date}`}</span>
                    <span className="sr-only">{`token ${spacedToken(token ?? '')} · ${linked.date}`}</span>
                  </dd>
                </>
              )}
              <dt className="text-muted">Reason</dt>
              <dd className="break-words">{reason.trim()}</dd>
              <dt className="text-muted">Balance</dt>
              <dd className="font-semibold">{`${balance} → ${after} credits at ${centerName}`}</dd>
            </dl>
          </div>
          <p className="mt-3 text-sm">This can&apos;t be undone. To reverse it, make another adjustment.</p>

          <DialogAlert id={`${id}-alert`} alert={alert} onReload={reload} />

          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" disabled={busy || !online} onClick={send} className={remove ? dangerButtonClass : primaryButtonClass}>
              {primaryLabel}
            </button>
            <button type="button" disabled={busy} onClick={back} className={secondaryButtonClass}>
              Back
            </button>
            <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
