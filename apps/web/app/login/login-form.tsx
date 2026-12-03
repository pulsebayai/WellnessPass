'use client';
import { type FormEvent, useActionState, useEffect, useRef, useState, useTransition } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { errorCopy, isValidPin } from '@wp/domain';
import { OfflineBanner, useOnline } from '@/components/ui/OfflineBanner';
import { changePin, signIn, type ChangePinState, type LoginState } from './actions';
import { NewPinFields } from './NewPinFields';

type Notice = { text: string; kind: 'alert' | 'status' };

export function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(signIn, {});
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [step, setStep] = useState<'sign_in' | 'set_pin'>('sign_in');
  const [notice, setNotice] = useState<Notice | null>(null);
  // The temporary PIN between the two steps: client memory only (owner R7), never rendered, stored or logged.
  const submittedPin = useRef('');
  const [tempPin, setTempPin] = useState<string | null>(null);
  const focusPin = useRef(false);
  const pinField = useRef<HTMLInputElement>(null);
  const online = useOnline();

  useEffect(() => {
    if (state.pinChangeRequired) {
      setTempPin(submittedPin.current);
      setStep('set_pin');
    }
    submittedPin.current = '';
    if (state.error || state.pinChangeRequired) setPin('');
  }, [state]);

  useEffect(() => {
    if (step === 'sign_in' && focusPin.current) {
      focusPin.current = false;
      pinField.current?.focus();
    }
  }, [step]);

  const submit = (form: FormData) => {
    submittedPin.current = String(form.get('pin') ?? '');
    setNotice(null);
    return action(form);
  };

  const backToSignIn = (next: Notice | null, focus = false) => {
    setTempPin(null);
    setPin('');
    setNotice(next);
    focusPin.current = focus;
    setStep('sign_in');
  };

  if (step === 'set_pin' && tempPin !== null) {
    return <SetPinStep phone={phone} tempPin={tempPin} online={online} onBack={backToSignIn} />;
  }

  const ready = phone.replace(/\D/g, '').length >= 10 && /^\d{6}$/.test(pin);
  const alertText = notice ? null : state.error;

  return (
    <form action={submit} className="flex flex-col gap-4" noValidate>
      <OfflineBanner online={online} />
      <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="phone">
        Phone number
        <span className="flex items-center rounded-xl border border-line bg-paper focus-within:ring-2 focus-within:ring-green">
          <span className="px-3 text-muted" aria-hidden="true">+91</span>
          <input id="phone" name="phone" inputMode="numeric" autoComplete="tel-national" required
            className="h-12 flex-1 rounded-r-xl bg-transparent pr-3 text-base outline-none"
            value={phone} onChange={(e) => setPhone(e.target.value)} disabled={pending} />
        </span>
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="pin">
        PIN
        <input id="pin" name="pin" ref={pinField} type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} required
          aria-describedby={alertText || notice ? 'login-error' : undefined}
          className="h-12 rounded-xl border border-line bg-paper px-3 text-base tracking-[0.5em] outline-none focus:ring-2 focus:ring-green"
          value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} disabled={pending} />
      </label>
      {alertText && <p id="login-error" role="alert" className="text-sm font-medium text-danger">{alertText}</p>}
      {notice?.kind === 'alert' && (
        <div className="flex gap-1 text-sm font-medium text-danger">
          <span aria-hidden="true">!</span>
          <p id="login-error" role="alert">{notice.text}</p>
        </div>
      )}
      {notice?.kind === 'status' && (
        <p id="login-error" role="status" className="rounded-lg bg-lime px-3 py-2 text-sm">{notice.text}</p>
      )}
      <button type="submit" disabled={!ready || pending || !online}
        className="h-12 rounded-xl bg-green font-semibold text-paper disabled:opacity-50">
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}

const MISMATCH = "PINs don't match.";

/** Spec UX §1 "Set a new PIN" (AC-27, UX-AC-7/8): same card, no URL change. */
function SetPinStep({
  phone,
  tempPin,
  online,
  onBack,
}: {
  phone: string;
  tempPin: string;
  online: boolean;
  onBack: (notice: Notice | null, focusPin?: boolean) => void;
}) {
  const [newPin, setNewPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [newError, setNewError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const newRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const focusNew = useRef(false);

  // Fields are disabled while saving; focus once they are enabled again.
  useEffect(() => {
    if (!saving && focusNew.current) {
      focusNew.current = false;
      newRef.current?.focus();
    }
  }, [saving]);

  const refuseNew = (copy: string) => {
    setNewPin('');
    setConfirm('');
    setNewError(copy);
  };

  const apply = (r: ChangePinState | undefined) => {
    if (!r) return;
    if ('back' in r) {
      onBack({ text: r.notice, kind: r.kind }, r.focusPin);
    } else if ('field' in r) {
      refuseNew(r.error);
      focusNew.current = true;
    } else {
      setAlert(r.error); // values kept
    }
  };

  const ready = /^\d{6}$/.test(newPin) && /^\d{6}$/.test(confirm);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!ready || saving || !online) return;
    setAlert(null);
    setNewError(null);
    setConfirmError(null);
    // Client checks before anything is sent (spec UX §1); the server checks again.
    if (!isValidPin(newPin)) {
      refuseNew(errorCopy('weak_pin', { surface: 'set_pin' }));
      newRef.current?.focus();
      return;
    }
    if (newPin === tempPin) {
      refuseNew(errorCopy('same_as_temporary', { surface: 'set_pin' }));
      newRef.current?.focus();
      return;
    }
    if (confirm !== newPin) {
      setConfirm('');
      setConfirmError(MISMATCH);
      confirmRef.current?.focus();
      return;
    }
    startSaving(async () => {
      let r: ChangePinState | undefined;
      try {
        r = await changePin({ phone, currentPin: tempPin, newPin });
      } catch (e) {
        // A successful change redirects to /console: Next rejects the action with its redirect, which must propagate.
        unstable_rethrow(e);
        // The request may have reached pin-change: the PIN may be saved (spec UX §1, network lost).
        r = {
          back: true,
          kind: 'alert',
          notice: "We couldn't confirm your new PIN. Sign in with your new PIN; if that fails, use your temporary PIN.",
        };
      }
      startSaving(() => apply(r));
    });
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <OfflineBanner online={online} />
      <h2 className="text-xl font-semibold">Set a new PIN</h2>
      <p className="text-sm">Welcome, this is your first sign-in. Choose a 6-digit PIN only you know.</p>
      <p id="new-pin-rules" className="text-sm text-muted">
        6 digits. No repeated or sequential digits (like 111111 or 123456). Not your temporary PIN.
      </p>
      <NewPinFields newPin={newPin} confirm={confirm} onNewPin={setNewPin} onConfirm={setConfirm}
        newError={newError} confirmError={confirmError} disabled={saving} newRef={newRef} confirmRef={confirmRef} />
      {alert && (
        <div className="flex gap-1 text-sm font-medium text-danger">
          <span aria-hidden="true">!</span>
          <p role="alert">{alert}</p>
        </div>
      )}
      <button type="submit" disabled={!ready || saving || !online}
        className="h-12 rounded-xl bg-green font-semibold text-paper disabled:opacity-50">
        {saving ? 'Saving…' : 'Save PIN and sign in'}
      </button>
      <button type="button" onClick={() => onBack(null)} disabled={saving}
        className="h-12 rounded-xl font-medium text-green underline-offset-4 hover:underline disabled:opacity-50">
        Back to sign in
      </button>
    </form>
  );
}
