'use client';
import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';

// One-time secret panel (ui-reference; spec UX §4a, AC-33, UX-AC-10/17). Rendered from the dialog's client state
// only: the PIN never came from the server and is gone from the DOM once the dialog closes on "Done".

export function OneTimePinPanel({
  titleId,
  heading,
  maskedPhone,
  pin,
  note,
  secondary,
  onDone,
}: {
  titleId: string;
  heading: string;
  /** `+91 •••••• 1234`, or null when not shown. */
  maskedPhone: string | null;
  /** The temporary PIN; null for an existing account (no PIN shown). */
  pin: string | null;
  /** Extra line under the PIN (reset: "Any lockout is cleared."). */
  note?: string;
  /** Optional secondary action (03 Add member: "Open member" → member detail). Navigating unmounts the panel. */
  secondary?: { label: string; href: string };
  onDone: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  const last4 = maskedPhone?.startsWith('+91') ? maskedPhone.slice(-4) : null;
  const spaced = pin ? pin.split('').join(' ') : null;

  return (
    <div>
      <h2 id={titleId} ref={headingRef} tabIndex={-1} className="text-xl font-semibold focus:outline-none">
        {heading}
      </h2>
      {maskedPhone && (
        <p className="mt-2 text-sm text-muted">
          <span aria-hidden="true">{maskedPhone}</span>
          {last4 && <span className="sr-only">phone ending {last4.split('').join(' ')}</span>}
        </p>
      )}
      {spaced && (
        <>
          <p className="sr-only" aria-live="polite">
            Temporary PIN {spaced}. Hand it over in person. It won&apos;t be shown again.
          </p>
          <p aria-hidden="true" className="mt-4 font-mono text-[28px] font-semibold tracking-wide">
            {spaced}
          </p>
          <p className="mt-3 text-sm">
            Hand over this temporary PIN in person. It won&apos;t be shown again. They must change it at first sign-in.
          </p>
        </>
      )}
      {note && <p className="mt-2 text-sm">{note}</p>}
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" onClick={onDone} className={primaryButtonClass}>
          Done
        </button>
        {secondary && (
          <Link href={secondary.href} prefetch={false} className={`${secondaryButtonClass} inline-flex items-center`}>
            {secondary.label}
          </Link>
        )}
      </div>
    </div>
  );
}
