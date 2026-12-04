'use client';
import { useState } from 'react';

// Consent box of the Add member dialog (O-7, D-42; spec UX §4, UX-AC-4). Unchecked by default; the submit button stays
// enabled, so an unchecked submit sends nothing and shows the error here, linked by aria-describedby, with focus moved
// to the box by the dialog. "Read the privacy notice" discloses the notice text in a scrollable, labelled box.

export const CONSENT_LABEL = 'I gave this person the Wellness Pass privacy notice, and they agreed to be added.';

/** Placeholder until the owner supplies the R1 wording (plan → Owner prerequisites, O-7). */
const NOTICE_TEXT =
  '[Privacy notice: wording to be supplied by the owner before R1. It will explain what Wellness Pass stores (name, phone, credits and visits at this center), why, and who to ask about it.]';

export function ConsentCheckbox({
  id,
  checked,
  disabled,
  error,
  inputRef,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled: boolean;
  /** Error copy under the box (consent_required), or null. */
  error: string | null | undefined;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onChange: (checked: boolean) => void;
}) {
  const [noticeOpen, setNoticeOpen] = useState(false);
  const errorId = `${id}-error`;
  const noticeId = `${id}-notice`;

  return (
    <div className="mt-4">
      <div className="flex items-start gap-3">
        <input
          id={id}
          ref={inputRef}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-1 h-5 w-5 shrink-0 accent-green focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
        />
        <label htmlFor={id} className="text-sm">
          {CONSENT_LABEL}
        </label>
      </div>
      {error && (
        <p id={errorId} className="mt-1 text-sm font-medium text-danger">
          <span aria-hidden="true">! </span>
          {error}
        </p>
      )}
      <button
        type="button"
        aria-expanded={noticeOpen}
        aria-controls={noticeId}
        onClick={() => setNoticeOpen((v) => !v)}
        className="mt-2 text-sm font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
      >
        Read the privacy notice
      </button>
      {noticeOpen && (
        <div
          id={noticeId}
          role="region"
          aria-label="Privacy notice"
          tabIndex={0}
          className="mt-2 max-h-40 overflow-y-auto rounded-xl border border-line p-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
        >
          {NOTICE_TEXT}
        </div>
      )}
    </div>
  );
}
