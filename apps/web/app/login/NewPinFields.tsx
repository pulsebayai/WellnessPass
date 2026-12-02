'use client';
import type { Ref } from 'react';
import { FieldError } from '@/components/ui/Modal';

const fieldClass =
  'h-12 rounded-xl border border-line bg-paper px-3 text-base tracking-[0.5em] outline-none focus:ring-2 focus:ring-green aria-[invalid=true]:border-danger';

const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);

/**
 * "New PIN" + "Confirm new PIN" (spec UX §1; 03 activation reuses it). Values live only in the parent's client state;
 * errors sit under their field. No `name` attributes: the values are never part of a submitted form.
 */
export function NewPinFields({
  newPin,
  confirm,
  onNewPin,
  onConfirm,
  newError,
  confirmError,
  disabled,
  newRef,
  confirmRef,
}: {
  newPin: string;
  confirm: string;
  onNewPin: (v: string) => void;
  onConfirm: (v: string) => void;
  newError: string | null;
  confirmError: string | null;
  disabled: boolean;
  newRef: Ref<HTMLInputElement>;
  confirmRef: Ref<HTMLInputElement>;
}) {
  return (
    <>
      <div className="flex flex-col">
        <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="new-pin">
          New PIN
          <input id="new-pin" ref={newRef} type="password" inputMode="numeric" autoComplete="new-password" maxLength={6}
            aria-invalid={newError ? true : undefined} aria-describedby={newError ? 'new-pin-error' : 'new-pin-rules'}
            className={fieldClass} value={newPin} onChange={(e) => onNewPin(digits(e.target.value))} disabled={disabled} />
        </label>
        <FieldError id="new-pin-error" text={newError} />
      </div>
      <div className="flex flex-col">
        <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="confirm-pin">
          Confirm new PIN
          <input id="confirm-pin" ref={confirmRef} type="password" inputMode="numeric" autoComplete="new-password" maxLength={6}
            aria-invalid={confirmError ? true : undefined} aria-describedby={confirmError ? 'confirm-pin-error' : undefined}
            className={fieldClass} value={confirm} onChange={(e) => onConfirm(digits(e.target.value))} disabled={disabled} />
        </label>
        <FieldError id="confirm-pin-error" text={confirmError} />
      </div>
    </>
  );
}
