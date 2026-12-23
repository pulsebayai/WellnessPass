'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { MENU_ITEM_KINDS, type MenuItemKind } from '@wp/domain';
import { reorderMenuItems, setMenuItemActive, type MenuActionResult } from '@/app/console/actions';
import { useOnline } from '@/components/ui/OfflineBanner';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useToast } from '@/components/ui/Toast';
import { compareInactive, moveItem, MENU_ITEMS_MAX, type MenuRow } from '@/lib/menu';
import { MENU_KIND_WORDS, joinKinds, menuErrorCopy, menuFullCopy } from '@/lib/menu-copy';
import { DeactivateMenuItemDialog } from './DeactivateMenuItemDialog';
import { MenuItemDialog, MenuWriteContext, type MenuWriteOutcome, type MenuWriteSlot } from './MenuItemDialog';
import type { ConsoleRole } from './nav';

// Drinks menu editor (08-B B8/B9; spec-08b API §4–§5 (R-B7A: `MenuActionResult` + `menuErrorCopy`); ux-08b.md §0, §2,
// §3, §3d; 10 ux §5: a fourth, optional section "Shake ice"). Sections in kind order; active items in an <ol> with Move up / Move down / Rename /
// Deactivate, inactive items in a <ul> sorted by `compareInactive`. Every write names `centerId` explicitly (D-30), one
// write in flight per page (synchronous ref; every write control aria-disabled meanwhile, never native disabled), one
// fresh idempotency key per send attempt (D-48: a move or reactivate is never retried with its key; after no answer the
// list re-reads and the next press is a new attempt). After every definite answer the page re-reads (router.refresh);
// the list always shows server state. Focus that depends on the new list (the moved item's button, "Move {name} up"
// after Reactivate) is applied once the refreshed `rows` prop lands. A Next redirect rejection is rethrown. Nothing is
// logged; no code and no id but item ids (keys and action args) reach the DOM. The Add / Rename / Deactivate dialogs
// send through this page's write slot (`MenuWriteContext`) and report page-level answers back here.

type Kind = MenuItemKind;
type AlertState = { text: string; reload: boolean };
type FocusRequest = { itemId: string; which: 'up' | 'down' | 'rename'; announce: boolean } | { heading: Kind };
type OpenDialog = { type: 'add'; kind: Kind } | { type: 'rename'; item: MenuRow } | { type: 'deactivate'; item: MenuRow } | null;

const MOVE_UNCONFIRMED = "We couldn't confirm the move. Check the list and try again.";
const GENERIC = 'Something went wrong. Try again.';
const NO_CHANGE = 'No change: the menu already shows this.';
const OFFLINE_LINE = 'Connect to the internet to change the menu.';

const HELP: Record<Kind, string> = {
  tea_flavor: 'Members choose one flavor. They can also pick “Surprise me”, which chooses one of the active flavors.',
  tea_temperature: 'Members choose one temperature for their tea. With one active temperature it is chosen for them.',
  shake: 'Members choose one shake. With one active shake it is chosen for them.',
  shake_ice:
    'Optional. While at least one is active, members and staff choose one with every shake; with one active option it is chosen for them. With none active, nobody is asked about ice.',
};

/** 10 (D-68): ice is optional, so it has no last-active rule, no missing-kinds entry and a non-warning empty card. */
const OPTIONAL_KIND: Kind = 'shake_ice';

const focusRing = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2';
const disabledLook = 'aria-disabled:cursor-not-allowed aria-disabled:bg-line aria-disabled:text-ink';
const iconButtonClass = `inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-line bg-paper text-lg text-ink ${focusRing} ${disabledLook}`;
const textButtonClass = `inline-flex h-12 items-center rounded-xl border border-line bg-paper px-4 text-sm font-medium text-ink ${focusRing} ${disabledLook}`;
const addButtonClass = `inline-flex h-12 w-full items-center justify-center rounded-xl border border-green bg-paper px-5 font-medium text-green md:w-auto ${focusRing} ${disabledLook}`;
const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

export function MenuEditor({
  centerId,
  centerName,
  rows,
  role,
}: {
  centerId: string;
  centerName: string;
  rows: MenuRow[];
  role: ConsoleRole;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [alerts, setAlerts] = useState<Partial<Record<Kind, AlertState>>>({});
  const [announcement, setAnnouncement] = useState('');
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const inFlight = useRef(false);
  const pendingFocus = useRef<FocusRequest | null>(null);
  const focusAlert = useRef<Kind | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const alertEls = useRef<Partial<Record<Kind, HTMLDivElement | null>>>({});

  const headingId = (kind: Kind) => `${id}-${kind}-title`;
  const buttonRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) buttons.current.set(key, el);
    else buttons.current.delete(key);
  };

  // Focus and the move announcement wait for the re-read list (ux-08b §2d: React may move DOM nodes and drop focus).
  useEffect(() => {
    const p = pendingFocus.current;
    if (!p) return;
    pendingFocus.current = null;
    if ('heading' in p) {
      document.getElementById(headingId(p.heading))?.focus();
      return;
    }
    buttons.current.get(`${p.itemId}:${p.which}`)?.focus();
    if (!p.announce) return;
    const item = rows.find((r) => r.id === p.itemId);
    if (!item) return;
    const active = rows.filter((r) => r.kind === item.kind && r.isActive);
    const position = active.findIndex((r) => r.id === item.id) + 1;
    if (position > 0) setAnnouncement(`${item.label} moved to position ${position} of ${active.length}.`);
    // Only a new read applies a request (headingId is derived from useId, stable for this instance).
  }, [rows]);

  // A section alert that asks for attention takes focus once rendered (after a closing dialog returned focus).
  useEffect(() => {
    const kind = focusAlert.current;
    if (!kind) return;
    focusAlert.current = null;
    alertEls.current[kind]?.focus();
  }, [alerts]);

  const blocked = busy || !online;

  /** Claims the page's one write slot and clears the section's alert (it stays until the next write there). */
  const start = (kind: Kind): boolean => {
    if (inFlight.current || !online) return false;
    inFlight.current = true;
    setBusy(true);
    setAlerts((a) => ({ ...a, [kind]: undefined }));
    return true;
  };
  const stop = () => {
    inFlight.current = false;
    setBusy(false);
  };

  const showAlert = (kind: Kind, text: string, reload: boolean, focus: boolean) => {
    if (focus) focusAlert.current = kind;
    setAlerts((a) => ({ ...a, [kind]: { text, reload } }));
  };

  /** Page-level answers shared by every write (ux-08b §3d, §2c). */
  const showFailure = (kind: Kind, code: string) => {
    switch (code) {
      case 'no_change':
        toast(NO_CHANGE);
        router.refresh();
        return;
      case 'state_changed':
      case 'not_found':
        showAlert(kind, menuErrorCopy(code, { kind, centerName, role }), false, true);
        router.refresh();
        return;
      case 'forbidden':
      case 'center_inactive':
        showAlert(kind, menuErrorCopy(code, { kind, centerName, role }), true, true);
        return;
      default:
        showAlert(kind, menuErrorCopy(code, { kind, centerName, role }), false, false);
    }
  };

  /** One server action under the page slot; no answer (a rejection) is `error`; a Next redirect propagates. */
  const send = async (kind: Kind, run: () => Promise<MenuActionResult>): Promise<MenuActionResult | null> => {
    if (!start(kind)) return null;
    try {
      try {
        return await run();
      } catch (err) {
        if (isRedirectError(err)) throw err;
        return { ok: false, code: 'error' };
      }
    } finally {
      stop();
    }
  };

  const move = async (kind: Kind, item: MenuRow, dir: 'up' | 'down') => {
    if (inFlight.current || !online) return;
    const kindRows = rows.filter((r) => r.kind === kind);
    const itemIds = moveItem(kindRows, item.id, dir);
    if (itemIds === null) return; // first up / last down: no call (F-3)
    const expectedItemIds = kindRows.map((r) => r.id);
    const r = await send(kind, () =>
      reorderMenuItems({ idempotencyKey: crypto.randomUUID(), centerId, kind, expectedItemIds, itemIds }),
    );
    if (r === null) return;
    if (r.ok) {
      pendingFocus.current = { itemId: item.id, which: dir, announce: true };
      router.refresh();
      return;
    }
    if (r.code === 'error') {
      // No answer: a lost answer may have moved the item, so the list re-reads.
      showAlert(kind, MOVE_UNCONFIRMED, false, false);
      router.refresh();
      return;
    }
    showFailure(kind, r.code);
  };

  const reactivate = async (kind: Kind, item: MenuRow) => {
    if (inFlight.current || !online) return;
    const r = await send(kind, () =>
      setMenuItemActive({ idempotencyKey: crypto.randomUUID(), centerId, itemId: item.id, active: true }),
    );
    if (r === null) return;
    if (r.ok) {
      toast(`${item.label} reactivated. Members can choose it again.`);
      pendingFocus.current = { itemId: item.id, which: 'up', announce: false };
      router.refresh();
      return;
    }
    if (r.code === 'error') {
      showAlert(kind, GENERIC, false, false);
      router.refresh();
      return;
    }
    showFailure(kind, r.code);
  };

  /** A dialog's page-level answer: toast + re-read (+ focus once the list lands), or the section alert. */
  const report = (kind: Kind, outcome: MenuWriteOutcome) => {
    if (outcome.type === 'failure') {
      showFailure(kind, outcome.code);
      return;
    }
    toast(outcome.toast);
    const f = outcome.focus;
    if (f !== null) pendingFocus.current = 'heading' in f ? { heading: f.heading } : { itemId: f.itemId, which: 'rename', announce: false };
    router.refresh();
  };

  const slot: MenuWriteSlot = { online, start, stop, report };

  /** Opens a dialog unless a write is out, the page is offline or the control is aria-disabled. */
  const open = (next: Exclude<OpenDialog, null>, disabled = false) => {
    if (inFlight.current || !online || disabled) return;
    setDialog(next);
  };

  const reload = (kind: Kind) => {
    setAlerts((a) => ({ ...a, [kind]: undefined }));
    router.refresh();
  };

  const missing = MENU_ITEM_KINDS.filter((k) => k !== OPTIONAL_KIND && !rows.some((r) => r.kind === k && r.isActive));

  return (
    <div className="mt-4">
      {missing.length > 0 && (
        <p data-testid="menu-notice" className="mt-4 rounded-xl bg-lime px-4 py-3 text-sm text-ink">
          <span aria-hidden="true">!</span>{' '}
          {`Members can't check in and staff can't add guests at ${centerName} until each list has at least one active item. Missing: ${joinKinds(
            missing.map((k) => MENU_KIND_WORDS[k].heading),
          )}.`}
        </p>
      )}
      {!online && <p className="mt-2 text-sm text-muted">{OFFLINE_LINE}</p>}

      {MENU_ITEM_KINDS.map((kind) => {
        const words = MENU_KIND_WORDS[kind];
        const kindRows = rows.filter((r) => r.kind === kind);
        const active = kindRows.filter((r) => r.isActive);
        const inactive = kindRows.filter((r) => !r.isActive).sort(compareInactive);
        const full = kindRows.length >= MENU_ITEMS_MAX;
        const alert = alerts[kind];
        const fullId = `${id}-${kind}-full`;
        return (
          <section
            key={kind}
            aria-labelledby={headingId(kind)}
            className="mt-6 rounded-3xl border border-line bg-paper p-4 sm:p-6"
          >
            <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0">
                <h2 id={headingId(kind)} tabIndex={-1} className="text-lg font-semibold focus:outline-none">
                  {words.heading}
                </h2>
                <p className="mt-1 text-sm text-muted">{HELP[kind]}</p>
              </div>
              <div className="md:max-w-xs md:shrink-0 md:text-right">
                <button
                  type="button"
                  aria-disabled={blocked || full ? true : undefined}
                  aria-describedby={full ? fullId : undefined}
                  onClick={() => open({ type: 'add', kind }, full)}
                  className={addButtonClass}
                >
                  {`Add ${words.singular}`}
                </button>
                {full && (
                  <p id={fullId} className="mt-1 text-sm text-muted md:text-left">
                    {menuFullCopy(kind)}
                  </p>
                )}
              </div>
            </div>

            <div
              data-testid={`menu-alert-${kind}`}
              role="alert"
              tabIndex={-1}
              ref={(el) => {
                alertEls.current[kind] = el;
              }}
              className={alert ? 'mt-4 rounded-xl border border-line p-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-green' : ''}
            >
              {alert && (
                <>
                  <p className="flex gap-1 text-sm font-medium text-danger">
                    <span aria-hidden="true">!</span>
                    <span>{alert.text}</span>
                  </p>
                  {alert.reload && (
                    <button type="button" onClick={() => reload(kind)} className={`mt-1 min-h-12 text-sm ${linkClass}`}>
                      Reload
                    </button>
                  )}
                </>
              )}
            </div>

            {active.length > 0 ? (
              <ol aria-label={`Active ${words.plural}, in the order members see them`} className="mt-4 list-decimal space-y-3 pl-6">
                {active.map((item, i) => {
                  const first = i === 0;
                  const last = i === active.length - 1;
                  const only = active.length === 1 && kind !== OPTIONAL_KIND;
                  return (
                    <li key={item.id} className="pl-1">
                      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                        <span className="min-w-0 break-words text-base text-ink">{item.label}</span>
                        <div className="flex flex-wrap gap-2 md:shrink-0">
                          <button
                            type="button"
                            ref={buttonRef(`${item.id}:up`)}
                            aria-label={first ? `Move ${item.label} up, already first` : `Move ${item.label} up`}
                            aria-disabled={blocked || first ? true : undefined}
                            onClick={() => void move(kind, item, 'up')}
                            className={iconButtonClass}
                          >
                            <span aria-hidden="true">↑</span>
                          </button>
                          <button
                            type="button"
                            ref={buttonRef(`${item.id}:down`)}
                            aria-label={last ? `Move ${item.label} down, already last` : `Move ${item.label} down`}
                            aria-disabled={blocked || last ? true : undefined}
                            onClick={() => void move(kind, item, 'down')}
                            className={iconButtonClass}
                          >
                            <span aria-hidden="true">↓</span>
                          </button>
                          <button
                            type="button"
                            ref={buttonRef(`${item.id}:rename`)}
                            aria-label={`Rename ${item.label}`}
                            aria-disabled={blocked ? true : undefined}
                            onClick={() => open({ type: 'rename', item })}
                            className={textButtonClass}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            aria-label={`Deactivate ${item.label}`}
                            aria-disabled={blocked || only ? true : undefined}
                            aria-describedby={only ? `menu-last-active-reason-${kind}` : undefined}
                            onClick={() => open({ type: 'deactivate', item }, only)}
                            className={textButtonClass}
                          >
                            Deactivate
                          </button>
                        </div>
                      </div>
                      {only && (
                        <p id={`menu-last-active-reason-${kind}`} className="mt-1 text-sm text-muted">
                          {`At least one ${words.singular} must stay active. Add or reactivate another first.`}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p
                data-testid={`menu-empty-${kind}`}
                className="mt-4 rounded-2xl border border-dashed border-line p-6 text-center text-sm"
              >
                {kind === OPTIONAL_KIND
                  ? kindRows.length === 0
                    ? "No ice options — members won't be asked."
                    : "No active ice options — members won't be asked. Reactivate one to ask them again."
                  : kindRows.length === 0
                    ? `No ${words.plural} yet. Add one so members can order.`
                    : `No active ${words.plural}. Reactivate one or add a new one so members can order.`}
              </p>
            )}

            {inactive.length > 0 && (
              <div className="mt-6">
                <h3 className="text-base font-semibold">{`Inactive ${words.plural}`}</h3>
                <p className="mt-1 text-sm text-muted">Not offered to members or staff. Reactivate to offer again.</p>
                <ul data-testid={`menu-inactive-${kind}`} className="mt-3 space-y-3">
                  {inactive.map((item) => (
                    <li key={item.id} className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="min-w-0 break-words text-base text-ink">{item.label}</span>
                        <StatusBadge status="inactive" />
                      </span>
                      <span className="flex flex-wrap gap-2 md:shrink-0">
                        <button
                          type="button"
                          ref={buttonRef(`${item.id}:rename`)}
                          aria-label={`Rename ${item.label}`}
                          aria-disabled={blocked ? true : undefined}
                          onClick={() => open({ type: 'rename', item })}
                          className={textButtonClass}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          aria-label={`Reactivate ${item.label}`}
                          aria-disabled={blocked ? true : undefined}
                          onClick={() => void reactivate(kind, item)}
                          className={textButtonClass}
                        >
                          Reactivate
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        );
      })}

      <p data-testid="menu-announcer" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <p className="mt-6 text-sm">
        <a href="/console/audit?category=menu" className={linkClass}>
          Every change is recorded in the Audit log.
        </a>
      </p>

      <MenuWriteContext.Provider value={slot}>
        {dialog?.type === 'add' && (
          <MenuItemDialog
            mode="add"
            centerId={centerId}
            centerName={centerName}
            kind={dialog.kind}
            siblings={rows.filter((r) => r.kind === dialog.kind)}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog?.type === 'rename' && (
          <MenuItemDialog
            mode="rename"
            centerId={centerId}
            centerName={centerName}
            kind={dialog.item.kind}
            item={dialog.item}
            siblings={rows.filter((r) => r.kind === dialog.item.kind)}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog?.type === 'deactivate' && (
          <DeactivateMenuItemDialog
            centerId={centerId}
            centerName={centerName}
            item={dialog.item}
            lastIce={
              dialog.item.kind === OPTIONAL_KIND &&
              rows.filter((r) => r.kind === OPTIONAL_KIND && r.isActive).length === 1 &&
              dialog.item.isActive
            }
            onClose={() => setDialog(null)}
          />
        )}
      </MenuWriteContext.Provider>
    </div>
  );
}
