'use client';
import { useLayoutEffect, useRef } from 'react';

// Web dialog (ui-reference "Dialog"): paper modal 420 px, radius 18, native <dialog> opened with showModal(), so the
// page behind is inert; Tab / Shift+Tab wrap inside the dialog. Esc closes (unless busy); focus starts on
// `initialFocus` and returns to the element that opened it. Rendered only while open, so its contents leave the DOM
// on close.

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function Modal({
  labelledBy,
  onClose,
  busy = false,
  initialFocus,
  children,
}: {
  labelledBy: string;
  onClose: () => void;
  busy?: boolean;
  initialFocus?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!d.open) d.showModal();
    initialFocus?.current?.focus();
    return () => {
      if (d.open) d.close();
      if (opener?.isConnected) opener.focus();
    };
    // Open once per mount; initialFocus is a ref.
  }, []);

  // showModal() makes the page inert but lets Tab leave the dialog (to the browser UI); wrap it between the first and
  // last enabled, visible control instead (UX-AC-15). Other keys and Tab between inner controls stay native.
  const trapTab = (e: React.KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== 'Tab' || !ref.current) return;
    const controls = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => !el.matches(':disabled') && el.getClientRects().length > 0,
    );
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (!first || !last) return;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !ref.current.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !ref.current.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      onKeyDown={trapTab}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto w-[min(420px,calc(100vw-2rem))] rounded-[18px] border border-line bg-paper p-6 text-ink shadow-xl backdrop:bg-ink/40"
    >
      {children}
    </dialog>
  );
}

/** "!" + text under a field or in the dialog alert line; the copy sits in its own element (exact-text queries). */
export function FieldError({ id, text }: { id: string; text: string | null | undefined }) {
  if (!text) return null;
  return (
    <p id={id} className="mt-1 flex gap-1 text-sm font-medium text-danger">
      <span aria-hidden="true">!</span>
      <span>{text}</span>
    </p>
  );
}

export const inputClass =
  'mt-1 h-12 w-full rounded-xl border border-line bg-paper px-3 text-base text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green aria-[invalid=true]:border-danger';
export const primaryButtonClass =
  'h-12 rounded-xl bg-green px-5 font-semibold text-paper focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 disabled:opacity-50';
export const dangerButtonClass =
  'h-12 rounded-xl bg-[#f7e8df] px-5 font-semibold text-danger focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 disabled:opacity-50';
export const secondaryButtonClass =
  'h-12 rounded-xl border border-line px-5 font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50';

/** Key per dialog open, reused on retry of the same values; renewed once the values change after a send (a stored
 * answer for the old values would otherwise come back as `idempotency_conflict`). */
export function nextKey(state: { key: string; sent: string | null }, values: unknown): string {
  const sig = JSON.stringify(values);
  if (state.sent !== null && state.sent !== sig) state.key = crypto.randomUUID();
  state.sent = sig;
  return state.key;
}
