// 14 (plan S10; spec T6; ux §0, §2, UX-AC-W3): web build. While `open`: focus moves to the dialog title (made
// script-focusable with tabindex="-1", so Tab then reaches the first control after it), Tab and Shift+Tab stay inside
// the dialog (the title's closest role=dialog / aria-modal element), Esc calls `onEscape`; on close, focus returns to
// the element that had it before the dialog opened, if it is still in the page.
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
type KeyEv = { key?: string; shiftKey?: boolean; preventDefault?: () => void };
type DialogGlobal = {
  document?: {
    activeElement?: Node_ | null;
    contains?: (n: unknown) => boolean;
    addEventListener?: (t: string, f: (e: KeyEv) => void, capture?: boolean) => void;
    removeEventListener?: (t: string, f: (e: KeyEv) => void, capture?: boolean) => void;
  };
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
};

const FOCUSABLE = 'a[href],button,input,select,textarea,[tabindex]';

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

export function useWebDialog({ open, titleRef, onEscape }: { open: boolean; titleRef: RefObject<unknown>; onEscape: () => void }): void {
  const escRef = useRef(onEscape);
  escRef.current = onEscape;

  useEffect(() => {
    if (!open) return;
    const g = globalThis as unknown as DialogGlobal;
    const doc = g.document;
    if (!doc) return;
    const before = doc.activeElement ?? null;
    const title = () => titleRef.current as Node_ | null;
    let frame: number | null = null;
    if (g.requestAnimationFrame) frame = g.requestAnimationFrame(() => focusTitle(title()));
    else focusTitle(title());

    const onKey = (e: KeyEv) => {
      if (e.key === 'Escape') {
        e.preventDefault?.();
        escRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const dialog = title()?.closest?.('[role="dialog"],[aria-modal="true"]');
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
    doc.addEventListener?.('keydown', onKey, true);
    return () => {
      if (frame !== null) g.cancelAnimationFrame?.(frame);
      doc.removeEventListener?.('keydown', onKey, true);
      if (before && before.focus && doc.contains?.(before)) {
        try {
          before.focus();
        } catch {
          /* ignore */
        }
      }
    };
  }, [open, titleRef]);
}
