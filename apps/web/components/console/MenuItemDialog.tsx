'use client';
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import type { MenuItemKind } from '@wp/domain';
import { addMenuItem, renameMenuItem, type MenuActionResult } from '@/app/console/actions';
import { FieldError, Modal, inputClass, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { MENU_LABEL_MAX, normalizeMenuLabel, sameLabel, type MenuRow } from '@/lib/menu';
import { MENU_KIND_WORDS, menuErrorCopy, menuFullCopy, nameTakenCopy } from '@/lib/menu-copy';

// Add / Rename dialog of the Drinks menu (08-B B9; ux-08b.md §3a, §3b, §3d; spec-08b API §5, R-B7A). One component, two
// modes. Client checks before any call (UX-AC-B6): empty, > 40 code points, the label rule (`normalizeMenuLabel`), an
// unchanged name (rename), a duplicate in the kind (`sameLabel`, ASCII fold, the item itself excluded; SQL decides).
// Idempotency (D-48 as 07 amended): one key per dialog open, the same key only after no answer (a rejection or
// `code:'error'`), a new key after any definite answer or once the name changed (`nextKey`). The send claims the page's
// one write slot through `MenuWriteContext` (the editor disables every page write control meanwhile); answers that
// belong to the page (ok, no_change, state_changed / not_found, forbidden, center_inactive) are reported to the editor
// and the dialog closes; answers about the name or the dialog stay here. A Next redirect rejection is rethrown.

type Kind = MenuItemKind;

/** Where the page puts focus once the refreshed list lands (ux-08b §3b, §3c). */
export type MenuFocusAfter = { itemId: string; which: 'rename' } | { heading: Kind } | null;

/** A page-level answer of a dialog write (the editor shows it: toast, section alert, re-read, focus). */
export type MenuWriteOutcome = { type: 'ok'; toast: string; focus: MenuFocusAfter } | { type: 'failure'; code: string };

/** The editor's write slot, shared with its dialogs (one write in flight per page, ux-08b §0 4). */
export type MenuWriteSlot = {
  online: boolean;
  /** Claims the page's write slot; false while another write is out or offline. */
  start: (kind: Kind) => boolean;
  stop: () => void;
  report: (kind: Kind, outcome: MenuWriteOutcome) => void;
};

export const MenuWriteContext = createContext<MenuWriteSlot>({
  online: true,
  start: () => true,
  stop: () => undefined,
  report: () => undefined,
});

const GENERIC = 'Something went wrong. Try again.';
const OFFLINE = 'Connect to the internet to save.';
const PAGE_CODES = new Set(['no_change', 'state_changed', 'not_found', 'forbidden', 'center_inactive']);

/** Copy for the answers this dialog shows itself (the role only picks a `center_inactive` sentence, which the page shows). */
export function dialogErrorCopy(code: string, kind: Kind, centerName: string): string {
  return menuErrorCopy(code, { kind, centerName, role: 'center_admin' });
}

/** One send through a server action: a rejection is no answer (`error`), a Next redirect propagates. */
export async function sendMenuAction(run: () => Promise<MenuActionResult>): Promise<MenuActionResult> {
  try {
    return await run();
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, code: 'error' };
  }
}

const disabledLook = 'aria-disabled:cursor-not-allowed aria-disabled:bg-line aria-disabled:text-ink';

export function MenuItemDialog({
  mode,
  centerId,
  centerName,
  kind,
  item,
  siblings,
  onClose,
}: {
  mode: 'add' | 'rename';
  centerId: string;
  centerName: string;
  kind: Kind;
  /** The item to rename (rename mode). */
  item?: MenuRow;
  /** Every item of the kind as the page read it (active and inactive), for the duplicate hint. */
  siblings: MenuRow[];
  onClose: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const slot = useContext(MenuWriteContext);
  const words = MENU_KIND_WORDS[kind];
  const renaming = mode === 'rename' && item !== undefined;
  const [value, setValue] = useState(renaming ? item.label : '');
  const [error, setError] = useState<string | null>(null);
  const [nothing, setNothing] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const focusAlert = useRef(false);
  const online = slot.online;

  // Rename: the prefilled name is selected on open (Modal has already focused the field).
  useEffect(() => {
    if (renaming) inputRef.current?.select();
    // Once per open: `renaming` is fixed for the dialog's lifetime.
  }, []);

  useEffect(() => {
    if (!focusAlert.current || alert === null) return;
    focusAlert.current = false;
    alertRef.current?.focus();
  }, [alert]);

  const close = () => {
    // menu_full: the page re-reads on close, so the section shows the full state (ux-08b §3d).
    if (full) router.refresh();
    onClose();
  };

  const fieldError = (text: string) => {
    setError(text);
    inputRef.current?.focus();
  };

  const submit = async () => {
    if (inFlight.current || busy || full || !online) return;
    setNothing(false);
    setAlert(null);
    const trimmed = value.trim();
    if (trimmed.length === 0) return fieldError('Enter a name.');
    if ([...trimmed].length > MENU_LABEL_MAX) return fieldError('Use 40 characters or fewer.');
    const label = normalizeMenuLabel(value);
    if (label === null) return fieldError(dialogErrorCopy('invalid_name', kind, centerName));
    if (renaming && label === item.label) {
      setError(null);
      setNothing(true);
      return;
    }
    const duplicate = siblings.find((s) => s.id !== item?.id && sameLabel(label, s.label));
    if (duplicate) return fieldError(nameTakenCopy(kind, label, duplicate.isActive));
    setError(null);

    if (!slot.start(kind)) return;
    inFlight.current = true;
    setBusy(true);
    const idempotencyKey = nextKey(keyState.current, { label });
    let r: MenuActionResult;
    try {
      r = await sendMenuAction(() =>
        renaming
          ? renameMenuItem({ idempotencyKey, centerId, itemId: item.id, expectedLabel: item.label, label })
          : addMenuItem({ idempotencyKey, centerId, kind, label }),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
      slot.stop();
    }
    // D-48: any definite answer ends this key; only no answer (`error`) keeps it for the retry.
    if (r.ok || r.code !== 'error') keyState.current = { key: crypto.randomUUID(), sent: null };

    if (r.ok) {
      slot.report(kind, {
        type: 'ok',
        toast: renaming ? `Renamed to ${label}.` : `${label} added to ${words.plural}.`,
        focus: renaming ? { itemId: item.id, which: 'rename' } : null,
      });
      onClose();
      return;
    }
    if (PAGE_CODES.has(r.code)) {
      slot.report(kind, { type: 'failure', code: r.code });
      onClose();
      return;
    }
    switch (r.code) {
      case 'name_taken': {
        // The clashing item, if this page knows it; otherwise the active sentence.
        const clashId = 'itemId' in r ? r.itemId : undefined;
        const clash = siblings.find((s) => s.id === clashId);
        fieldError(nameTakenCopy(kind, label, clash ? clash.isActive : true));
        return;
      }
      case 'invalid_name':
        fieldError(dialogErrorCopy('invalid_name', kind, centerName));
        return;
      case 'menu_full':
        setFull(true);
        focusAlert.current = true;
        setAlert(menuFullCopy(kind));
        return;
      case 'rate_limited':
      case 'idempotency_conflict':
        setAlert(dialogErrorCopy(r.code, kind, centerName));
        return;
      default:
        setAlert(GENERIC);
    }
  };

  const titleId = `${id}-title`;
  const inputId = `${id}-name`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const title = renaming ? `Rename ${item.label}` : `Add ${words.singular}`;
  const primaryOff = busy || full || !online;

  return (
    <Modal labelledBy={titleId} onClose={close} busy={busy} initialFocus={inputRef}>
      <h2 id={titleId} tabIndex={-1} className="text-xl font-semibold focus:outline-none">
        {title}
      </h2>
      <p className="mt-2 text-sm">
        {renaming
          ? `New orders show the new name. Orders already placed keep “${item.label}”.`
          : 'Members and staff can choose it as soon as it is added. It goes at the end of the list; move it after.'}
      </p>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="mt-4"
      >
        <label htmlFor={inputId} className="block text-sm font-medium">
          Name
        </label>
        <input
          id={inputId}
          ref={inputRef}
          type="text"
          autoComplete="off"
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={[helpId, error ? errorId : null].filter(Boolean).join(' ')}
          onChange={(e) => {
            setValue(e.target.value);
            setNothing(false);
          }}
          className={inputClass}
        />
        <p id={helpId} className="mt-1 text-xs text-muted">
          1 to 40 characters. Members see this name in the app.
        </p>
        <FieldError id={errorId} text={error} />
        {nothing && (
          <p role="status" className="mt-1 text-sm">
            Nothing changed. Edit the name first.
          </p>
        )}

        {alert !== null && (
          <div ref={alertRef} role="alert" tabIndex={-1} className="mt-3 flex gap-1 text-sm font-medium text-danger focus:outline-none">
            <span aria-hidden="true">!</span>
            <span>{alert}</span>
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" aria-disabled={primaryOff ? true : undefined} className={`${primaryButtonClass} ${disabledLook}`}>
            {busy ? 'Saving…' : renaming ? 'Save name' : 'Add'}
          </button>
          <button type="button" disabled={busy} onClick={close} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
        {!online && <p className="mt-2 text-sm">{OFFLINE}</p>}
      </form>
    </Modal>
  );
}
