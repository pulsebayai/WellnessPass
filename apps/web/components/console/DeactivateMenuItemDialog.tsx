'use client';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { setMenuItemActive, type MenuActionResult } from '@/app/console/actions';
import { Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import type { MenuRow } from '@/lib/menu';
import { MenuWriteContext, dialogErrorCopy, sendMenuAction } from './MenuItemDialog';

// Deactivate confirm of the Drinks menu (08-B B9; ux-08b.md §3c, §3d). Focus starts on the title so the consequence is
// read first; not styled as destructive (reversible). Same key rules as the Add / Rename dialog (D-48: the same key only
// after no answer). Page-level answers (ok, no_change, state_changed / not_found, forbidden, center_inactive) go to the
// editor and the dialog closes; `last_active_item` (a race) shows in the dialog and the page re-reads. A Next redirect
// rejection is rethrown.

const GENERIC = 'Something went wrong. Try again.';
const OFFLINE = 'Connect to the internet to save.';
const PAGE_CODES = new Set(['no_change', 'state_changed', 'not_found', 'forbidden', 'center_inactive']);
const disabledLook = 'aria-disabled:cursor-not-allowed aria-disabled:bg-line aria-disabled:text-ink';

export function DeactivateMenuItemDialog({
  centerId,
  centerName,
  item,
  lastIce = false,
  onClose,
}: {
  centerId: string;
  centerName: string;
  item: MenuRow;
  /** 10 ux §5.4 (I18): the item is the only active ice option. */
  lastIce?: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const slot = useContext(MenuWriteContext);
  const [alert, setAlert] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const focusAlert = useRef(false);
  const online = slot.online;

  useEffect(() => {
    if (!focusAlert.current || alert === null) return;
    focusAlert.current = false;
    alertRef.current?.focus();
  }, [alert]);

  const confirm = async () => {
    if (inFlight.current || busy || !online) return;
    if (!slot.start(item.kind)) return;
    inFlight.current = true;
    setAlert(null);
    setBusy(true);
    const idempotencyKey = nextKey(keyState.current, { itemId: item.id });
    let r: MenuActionResult;
    try {
      r = await sendMenuAction(() => setMenuItemActive({ idempotencyKey, centerId, itemId: item.id, active: false }));
    } finally {
      inFlight.current = false;
      setBusy(false);
      slot.stop();
    }
    if (r.ok || r.code !== 'error') keyState.current = { key: crypto.randomUUID(), sent: null };

    if (r.ok) {
      slot.report(item.kind, {
        type: 'ok',
        toast: `${item.label} deactivated. Members can no longer choose it.`,
        focus: { heading: item.kind },
      });
      onClose();
      return;
    }
    if (PAGE_CODES.has(r.code)) {
      slot.report(item.kind, { type: 'failure', code: r.code });
      onClose();
      return;
    }
    switch (r.code) {
      case 'last_active_item':
        focusAlert.current = true;
        setAlert(dialogErrorCopy(r.code, item.kind, centerName));
        router.refresh();
        return;
      case 'rate_limited':
      case 'idempotency_conflict':
        setAlert(dialogErrorCopy(r.code, item.kind, centerName));
        return;
      default:
        setAlert(GENERIC);
    }
  };

  const titleId = `${id}-title`;
  const title = `Deactivate ${item.label}?`;

  return (
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={titleRef}>
      <h2
        id={titleId}
        ref={titleRef}
        tabIndex={-1}
        className="text-xl font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
      >
        {title}
      </h2>
      <p className="mt-2 text-sm">
        {`Members and staff can no longer choose ${item.label} at ${centerName}. Orders already placed are not changed. You can reactivate it later.`}
      </p>
      {lastIce && (
        <p data-testid="menu-last-ice-note" className="mt-2 text-sm">
          {"It is the last active ice option, so members and staff won't be asked about ice."}
        </p>
      )}

      {alert !== null && (
        <div ref={alertRef} role="alert" tabIndex={-1} className="mt-3 flex gap-1 text-sm font-medium text-danger focus:outline-none">
          <span aria-hidden="true">!</span>
          <span>{alert}</span>
        </div>
      )}

      <div className="mt-6 flex flex-wrap gap-3">
        <button
          type="button"
          aria-disabled={busy || !online ? true : undefined}
          onClick={() => void confirm()}
          className={`${primaryButtonClass} ${disabledLook}`}
        >
          {busy ? 'Saving…' : 'Deactivate'}
        </button>
        <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
          Cancel
        </button>
      </div>
      {!online && <p className="mt-2 text-sm">{OFFLINE}</p>}
    </Modal>
  );
}
