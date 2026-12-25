// 14 (plan S10; spec T6; ux §0, §2, UX-AC-W3): web build. While `open`: focus moves to the dialog title (made
// script-focusable with tabindex="-1", so Tab then reaches the first control after it), Tab and Shift+Tab stay inside
// the dialog (the title's closest role=dialog / aria-modal element), Esc calls `onEscape`; on close, focus returns to
// the element that had it before the dialog opened, if it is still in the page.
// R35 (S15c, spec §6.3): react-native-web's Modal closes on a document bubble keyup Escape, this hook on the capture
// keydown; so the handled Escape keydown is stopped and its matching keyup swallowed (capture listener while open; a
// one-shot capture listener after a close that came before the keyup, removed on the first Escape keyup or after 1 s).
// R47 (14-B B3, F-7): dialogs can stack (the cancel sheet opens from the token's one-row sheet). A module-level stack of
// open dialogs: on close, `before` is restored only if it is still in the page and the stack is then empty or `before`
// is inside the dialog now on top; while a dialog is on top, a capture `focusin` outside it focuses its title, and a
// `focusout` to nowhere (`relatedTarget` null, e.g. the closing sheet's DOM was removed) focuses its title next frame.
// R47b: each open dialog records `last`, the last element inside it that received focus while on top; an escape
// returns focus to `last` if it is still in the page and inside the dialog, else to the title.
// 14 maint dialog-focus (W-FOCUS, F-1): only the dialog on top handles keys (`onKey` returns unless on top), so one
// Escape closes only the top dialog and Tab never wraps into a lower one; only the top sets its keyup swallow. The hook
// returns `true`: on web it owns the title focus (BottomSheet then starts no title timer of its own).
import { useEffect, useRef, type RefObject } from 'react';

type Node_ = {
  focus?: () => void;
  tabIndex?: number;
  hasAttribute?: (n: string) => boolean;
  setAttribute?: (n: string, v: string) => void;
  closest?: (sel: string) => Node_ | null;
  contains?: (n: unknown) => boolean;
  querySelectorAll?: (sel: string) => ArrayLike<Node_>;
  getAttribute?: (n: string) => string | null;
};
type KeyEv = { key?: string; shiftKey?: boolean; preventDefault?: () => void; stopPropagation?: () => void };
type FocusEv = { target?: unknown; relatedTarget?: unknown };
type DialogGlobal = {
  document?: {
    activeElement?: Node_ | null;
    contains?: (n: unknown) => boolean;
    body?: unknown;
    addEventListener?: (t: string, f: (e: KeyEv & FocusEv) => void, capture?: boolean) => void;
    removeEventListener?: (t: string, f: (e: KeyEv & FocusEv) => void, capture?: boolean) => void;
  };
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
};

const KEYUP_SWALLOW_MS = 1000;

const FOCUSABLE = 'a[href],button,input,select,textarea,[tabindex]';
const DIALOG = '[role="dialog"],[aria-modal="true"]';

type OpenDialog = { title: () => Node_ | null; last: Node_ | null };
const openDialogs: OpenDialog[] = [];

function dialogOf(entry: OpenDialog | undefined): Node_ | null {
  return entry?.title()?.closest?.(DIALOG) ?? null;
}

function isInside(entry: OpenDialog, n: unknown): boolean {
  if (n === null || n === undefined) return false;
  if (n === entry.title()) return true;
  return !!dialogOf(entry)?.contains?.(n);
}

function focusTitle(node: Node_ | null): void {
  if (!node || typeof node.focus !== 'function') return;
  try {
    if (node.hasAttribute && !node.hasAttribute('tabindex')) node.setAttribute?.('tabindex', '-1');
    node.focus();
  } catch {
    /* ignore */
  }
}

function tabbables(dialog: Node_): Node_[] {
  const list = Array.from(dialog.querySelectorAll?.(FOCUSABLE) ?? []);
  return list.filter((n) => {
    const t = n.getAttribute?.('tabindex');
    return t === null || t === undefined || Number(t) >= 0;
  });
}

export function useWebDialog({ open, titleRef, onEscape }: { open: boolean; titleRef: RefObject<unknown>; onEscape: () => void }): boolean {
  const escRef = useRef(onEscape);
  escRef.current = onEscape;

  useEffect(() => {
    if (!open) return;
    const g = globalThis as unknown as DialogGlobal;
    const doc = g.document;
    if (!doc) return;
    const before = doc.activeElement ?? null;
    const title = () => titleRef.current as Node_ | null;
    const entry: OpenDialog = { title, last: null };
    openDialogs.push(entry);
    const onTop = () => openDialogs[openDialogs.length - 1] === entry;
    let frame: number | null = null;
    let guardFrame: number | null = null;
    if (g.requestAnimationFrame) frame = g.requestAnimationFrame(() => focusTitle(title()));
    else focusTitle(title());

    let swallowKeyUp = false;

    const onKey = (e: KeyEv) => {
      if (!onTop()) return;
      if (e.key === 'Escape') {
        e.preventDefault?.();
        e.stopPropagation?.();
        swallowKeyUp = true;
        escRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const dialog = title()?.closest?.(DIALOG);
      if (!dialog) return;
      const items = tabbables(dialog);
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = doc.activeElement ?? null;
      const inside = !!active && !!dialog.contains?.(active);
      if (!inside || (e.shiftKey ? active === first || active === title() : active === last)) {
        e.preventDefault?.();
        (e.shiftKey ? last : first).focus?.();
      }
    };
    const onKeyUp = (e: KeyEv) => {
      if (e.key !== 'Escape' || !swallowKeyUp) return;
      swallowKeyUp = false;
      e.stopPropagation?.();
    };
    const refocus = () => {
      const last = entry.last;
      if (last && last !== title() && last.focus && doc.contains?.(last) && dialogOf(entry)?.contains?.(last)) {
        try {
          last.focus();
          return;
        } catch {
          /* fall back to the title */
        }
      }
      focusTitle(title());
    };
    const onFocusIn = (e: FocusEv) => {
      if (!onTop()) return;
      if (isInside(entry, e.target)) {
        entry.last = (e.target as Node_ | null) ?? null;
        return;
      }
      refocus();
    };
    const onFocusOut = (e: FocusEv) => {
      if (!onTop() || (e.relatedTarget !== null && e.relatedTarget !== undefined)) return;
      const fix = () => {
        guardFrame = null;
        if (!onTop()) return;
        const active = doc.activeElement ?? null;
        if (active === null || active === doc.body || !isInside(entry, active)) refocus();
      };
      if (guardFrame !== null) g.cancelAnimationFrame?.(guardFrame);
      if (g.requestAnimationFrame) guardFrame = g.requestAnimationFrame(fix);
      else fix();
    };
    doc.addEventListener?.('keydown', onKey, true);
    doc.addEventListener?.('keyup', onKeyUp, true);
    doc.addEventListener?.('focusin', onFocusIn, true);
    doc.addEventListener?.('focusout', onFocusOut, true);
    return () => {
      if (frame !== null) g.cancelAnimationFrame?.(frame);
      if (guardFrame !== null) g.cancelAnimationFrame?.(guardFrame);
      doc.removeEventListener?.('keydown', onKey, true);
      doc.removeEventListener?.('keyup', onKeyUp, true);
      doc.removeEventListener?.('focusin', onFocusIn, true);
      doc.removeEventListener?.('focusout', onFocusOut, true);
      const at = openDialogs.indexOf(entry);
      if (at >= 0) openDialogs.splice(at, 1);
      if (swallowKeyUp) {
        swallowKeyUp = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const oneShot = (e: KeyEv) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation?.();
          if (timer !== null) clearTimeout(timer);
          doc.removeEventListener?.('keyup', oneShot, true);
        };
        doc.addEventListener?.('keyup', oneShot, true);
        timer = setTimeout(() => doc.removeEventListener?.('keyup', oneShot, true), KEYUP_SWALLOW_MS);
      }
      const top = openDialogs[openDialogs.length - 1];
      if (before && before.focus && doc.contains?.(before) && (!top || isInside(top, before))) {
        try {
          before.focus();
        } catch {
          /* ignore */
        }
      }
    };
  }, [open, titleRef]);

  return true;
}
