// 14 S15c (fast-lane batch W-S15C; ruling R35; spec §6.3 "R35 Escape once", T6 "S15 ruling tests"): one Escape press
// closes a web dialog once. react-native-web 0.21.4 `ModalContent` closes on a document **bubble** `keyup` Escape,
// while `useWebDialog.web.ts` closes on the capture `keydown`; so `useWebDialog.web.ts` (only) stops the handled
// Escape keydown, then swallows the matching Escape keyup: while open with a document **capture** `keyup` listener, and
// after a close that happened before the keyup with a one-shot capture listener that removes itself on the first
// Escape keyup or after 1000 ms. Other keys and an Escape keyup with no handled keydown before it pass.
// The document below is a hand-written stand-in with a capture and a bubble phase (no jsdom in jest-expo's default
// environment): capture listeners run first, then bubble listeners unless a listener stopped propagation. A bubble
// `keyup` spy stands in for RNW's `ModalContent` listener. The `.web` file is loaded by explicit path.
import { renderHook } from '@testing-library/react-native';
/* eslint-disable @typescript-eslint/no-require-imports -- the .web file is loaded by explicit path (jest resolves native) */

type Ev = {
  type: string;
  key: string;
  shiftKey: boolean;
  stopped: boolean;
  defaultPrevented: boolean;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
  preventDefault: () => void;
};
type Fn = (e: Ev) => void;
type Opts = boolean | { capture?: boolean; once?: boolean; passive?: boolean } | undefined;
type Entry = { fn: Fn; capture: boolean; once: boolean };

const isCapture = (o: Opts): boolean => (typeof o === 'boolean' ? o : !!o?.capture);

class StandInDocument {
  private readonly entries = new Map<string, Entry[]>();
  activeElement: unknown = null;

  addEventListener = (type: string, fn: Fn, opts?: Opts): void => {
    const list = this.entries.get(type) ?? [];
    const capture = isCapture(opts);
    if (list.some((e) => e.fn === fn && e.capture === capture)) return;
    list.push({ fn, capture, once: typeof opts === 'object' && !!opts?.once });
    this.entries.set(type, list);
  };

  removeEventListener = (type: string, fn: Fn, opts?: Opts): void => {
    const capture = isCapture(opts);
    this.entries.set(
      type,
      (this.entries.get(type) ?? []).filter((e) => !(e.fn === fn && e.capture === capture)),
    );
  };

  contains = (n: unknown): boolean => n !== null && n !== undefined;

  /** Number of listeners for `type` in one phase. */
  count(type: string, capture: boolean): number {
    return (this.entries.get(type) ?? []).filter((e) => e.capture === capture).length;
  }

  /** Dispatches like a key event whose target sits inside the document: capture phase, then bubble phase. */
  dispatch(type: 'keydown' | 'keyup', key: string, shiftKey = false): Ev {
    const ev: Ev = {
      type,
      key,
      shiftKey,
      stopped: false,
      defaultPrevented: false,
      stopPropagation() {
        this.stopped = true;
      },
      stopImmediatePropagation() {
        this.stopped = true;
      },
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const capture of [true, false]) {
      if (ev.stopped) break;
      for (const e of [...(this.entries.get(type) ?? [])].filter((x) => x.capture === capture)) {
        if (e.once) this.removeEventListener(type, e.fn, capture);
        e.fn(ev);
      }
    }
    return ev;
  }
}

type Focusable = { focus: jest.Mock; getAttribute: (n: string) => string | null; hasAttribute: (n: string) => boolean; setAttribute: jest.Mock };

const g = globalThis as unknown as Record<string, unknown>;
let doc: StandInDocument;
let rnwKeyUp: jest.Mock; // stands in for react-native-web ModalContent's document bubble keyup listener
let bubbleKeyDown: jest.Mock;
let savedRaf: unknown;
let savedCaf: unknown;

function focusable(): Focusable {
  const n: Focusable = {
    focus: jest.fn(() => {
      doc.activeElement = n;
    }),
    getAttribute: () => null,
    hasAttribute: () => true,
    setAttribute: jest.fn(),
  };
  return n;
}

type DialogHook = (a: { open: boolean; titleRef: { current: unknown }; onEscape: () => void }) => void;
const loadWeb = (): DialogHook => (require('./useWebDialog.web') as { useWebDialog: DialogHook }).useWebDialog;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  doc = new StandInDocument();
  g.document = doc;
  savedRaf = g.requestAnimationFrame;
  savedCaf = g.cancelAnimationFrame;
  delete g.requestAnimationFrame; // title focus runs at once; nothing waits on a frame
  delete g.cancelAnimationFrame;
  rnwKeyUp = jest.fn();
  bubbleKeyDown = jest.fn();
  doc.addEventListener('keyup', rnwKeyUp, false);
  doc.addEventListener('keydown', bubbleKeyDown, false);
});

afterEach(() => {
  jest.useRealTimers();
  delete g.document;
  if (savedRaf !== undefined) g.requestAnimationFrame = savedRaf;
  if (savedCaf !== undefined) g.cancelAnimationFrame = savedCaf;
});

const escapeUps = () => rnwKeyUp.mock.calls.filter(([e]) => (e as Ev).key === 'Escape').length;

async function openDialog(onEscape: jest.Mock, title: unknown = focusable()) {
  const useWebDialog = loadWeb();
  const titleRef = { current: title };
  const h = await renderHook(({ open }: { open: boolean }) => useWebDialog({ open, titleRef, onEscape }), {
    initialProps: { open: true },
  });
  return h;
}

describe('14 S15c useWebDialog.web — R35 Escape closes once (spec §6.3, T6)', () => {
  it('(1) Escape keydown → onEscape once, the keydown stops there, and the next Escape keyup never reaches RNW', async () => {
    const onEscape = jest.fn();
    const h = await openDialog(onEscape);
    const down = doc.dispatch('keydown', 'Escape');
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(down.stopped).toBe(true); // the handled Escape keydown is stopped (stopPropagation)
    expect(bubbleKeyDown).not.toHaveBeenCalled();
    doc.dispatch('keyup', 'Escape');
    expect(escapeUps()).toBe(0); // the matching Escape keyup is swallowed
    expect(onEscape).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('(2) an Escape keyup with no Escape keydown before it → reaches RNW', async () => {
    const onEscape = jest.fn();
    const h = await openDialog(onEscape);
    doc.dispatch('keyup', 'Escape');
    expect(escapeUps()).toBe(1);
    expect(onEscape).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('(3) a non-Escape keyup → reaches RNW, even between the Escape keydown and its keyup', async () => {
    const onEscape = jest.fn();
    const h = await openDialog(onEscape);
    doc.dispatch('keyup', 'Enter');
    expect(rnwKeyUp).toHaveBeenCalledTimes(1);
    doc.dispatch('keydown', 'Escape');
    doc.dispatch('keyup', 'a');
    expect(rnwKeyUp).toHaveBeenCalledTimes(2);
    expect((rnwKeyUp.mock.calls[1]![0] as Ev).key).toBe('a');
    doc.dispatch('keyup', 'Escape');
    expect(escapeUps()).toBe(0); // the Escape keyup itself is still swallowed
    await h.unmount();
  });

  it('(4) closed before the keyup → the one-shot swallows exactly one Escape keyup; a second passes', async () => {
    const onEscape = jest.fn();
    const h = await openDialog(onEscape);
    doc.dispatch('keydown', 'Escape');
    expect(onEscape).toHaveBeenCalledTimes(1);
    await h.rerender({ open: false }); // the parent closed the dialog on onEscape, before the key came up
    jest.advanceTimersByTime(500);
    doc.dispatch('keyup', 'Escape');
    expect(escapeUps()).toBe(0); // the first Escape keyup after the close is swallowed
    doc.dispatch('keyup', 'Escape');
    expect(escapeUps()).toBe(1); // a second Escape keyup passes
    expect(doc.count('keyup', true)).toBe(0); // no capture keyup listener left
    expect(doc.count('keydown', true)).toBe(0); // no capture keydown listener left
    await h.unmount();
  });

  it('(5) a one-shot that sees no keyup is gone after 1000 ms', async () => {
    const onEscape = jest.fn();
    const h = await openDialog(onEscape);
    doc.dispatch('keydown', 'Escape');
    await h.rerender({ open: false });
    jest.advanceTimersByTime(999);
    expect(doc.count('keyup', true)).toBeGreaterThanOrEqual(1); // the one-shot is still there at 999 ms
    jest.advanceTimersByTime(1);
    expect(doc.count('keyup', true)).toBe(0); // the one-shot removed itself at 1000 ms
    doc.dispatch('keyup', 'Escape');
    expect(escapeUps()).toBe(1); // a later Escape keyup reaches RNW
    await h.unmount();
  });

  it('(6) Tab trapping unchanged: Tab from the last control → first, Shift+Tab from the first → last; Tab is not stopped', async () => {
    const first = focusable();
    const last = focusable();
    const dialog = {
      querySelectorAll: () => [first, last],
      contains: (n: unknown) => n === first || n === last || n === title,
    };
    const title = { ...focusable(), closest: () => dialog };
    const onEscape = jest.fn();
    const h = await openDialog(onEscape, title);

    doc.activeElement = last;
    const tab = doc.dispatch('keydown', 'Tab');
    expect(tab.defaultPrevented).toBe(true);
    expect(first.focus).toHaveBeenCalledTimes(1);
    expect(bubbleKeyDown).toHaveBeenCalledTimes(1); // Tab keydown is not stopped

    doc.activeElement = first;
    const back = doc.dispatch('keydown', 'Tab', true);
    expect(back.defaultPrevented).toBe(true);
    expect(last.focus).toHaveBeenCalledTimes(1);
    expect(bubbleKeyDown).toHaveBeenCalledTimes(2);

    doc.dispatch('keyup', 'Tab');
    expect(rnwKeyUp).toHaveBeenCalledTimes(1);
    expect(onEscape).not.toHaveBeenCalled();
    await h.unmount();
  });
});

// ---------- 14-B B3 (architect ruling R47; F-7, red 51585439708: the cancel sheet opened from the token's one-row
// sheet left focus on `body`) ----------
// R47 contract (useWebDialog.web.ts only; no new export; R35 Escape/keyup and the Tab trap unchanged):
//   - a module-level stack of open dialogs; on close a dialog restores its `before` only if `before` is still in the
//     page AND (the stack is then empty OR `before` is inside the dialog now on top);
//   - while a dialog is on top: a capture `focusin` on an element outside it → its title is focused; a `focusout` whose
//     `relatedTarget` is null (focus fell to body, e.g. the closing sheet's DOM was removed) → its title is focused in
//     the next animation frame; a dialog that is not on top does neither; every listener is removed on close.
// The stand-in document below adds focus events (capture then bubble, with target / relatedTarget), a `body`, and a
// "removed from the page" set for `contains`. Nodes are plain objects; `focus()` makes the node `activeElement`.
type FocusEv = { type: string; target: unknown; relatedTarget: unknown; stopped: boolean; stopPropagation: () => void; preventDefault: () => void };

class FocusDocument extends StandInDocument {
  readonly removed = new Set<unknown>();
  readonly body = { tag: 'body' };
  constructor() {
    super();
    this.contains = (n: unknown): boolean => n !== null && n !== undefined && !this.removed.has(n);
  }
  dispatchFocus(type: 'focusin' | 'focusout', target: unknown, relatedTarget: unknown = null): FocusEv {
    const entries = this['entries'] as Map<string, { fn: (e: unknown) => void; capture: boolean; once: boolean }[]>;
    const ev: FocusEv = {
      type,
      target,
      relatedTarget,
      stopped: false,
      stopPropagation() {
        this.stopped = true;
      },
      preventDefault() {},
    };
    for (const capture of [true, false]) {
      if (ev.stopped) break;
      for (const e of [...(entries.get(type) ?? [])].filter((x) => x.capture === capture)) e.fn(ev);
    }
    return ev;
  }
}

type DlgNode = Focusable & { closest?: (sel: string) => unknown };
type Dlg = { dialog: { contains: (n: unknown) => boolean; querySelectorAll: () => DlgNode[] }; title: DlgNode; control: DlgNode; remove: (n: unknown) => void };

describe('14-B B3 useWebDialog.web — R47 stacked dialogs keep focus (F-7)', () => {
  let fdoc: FocusDocument;
  let frames: Array<(() => void) | null>;
  const flushFrames = () => {
    const run = frames;
    frames = [];
    for (const cb of run) cb?.();
  };

  function makeDialog(): Dlg {
    const members = new Set<unknown>();
    const dialog = { contains: (n: unknown) => members.has(n), querySelectorAll: () => [control] };
    const title: DlgNode = { ...focusable(), closest: () => dialog };
    // focusable() binds focus to its own object; rebind so `title` itself becomes activeElement
    title.focus = jest.fn(() => {
      fdoc.activeElement = title;
    });
    const control: DlgNode = focusable();
    control.focus = jest.fn(() => {
      fdoc.activeElement = control;
    });
    members.add(title);
    members.add(control);
    // R47b: a node removed from the DOM is neither in the page nor inside the dialog any more
    const remove = (n: unknown) => {
      members.delete(n);
      fdoc.removed.add(n);
    };
    return { dialog, title, control, remove };
  }

  function outsideNode(): DlgNode {
    const n: DlgNode = focusable();
    n.focus = jest.fn(() => {
      fdoc.activeElement = n;
    });
    return n;
  }

  async function open(d: Dlg) {
    const useWebDialog = loadWeb();
    const titleRef = { current: d.title };
    const h = await renderHook(({ open: o }: { open: boolean }) => useWebDialog({ open: o, titleRef, onEscape: jest.fn() }), {
      initialProps: { open: true },
    });
    flushFrames();
    return h;
  }

  beforeEach(() => {
    fdoc = new FocusDocument();
    doc = fdoc;
    g.document = fdoc;
    frames = [];
    g.requestAnimationFrame = (cb: () => void) => frames.push(cb);
    g.cancelAnimationFrame = (id: number) => {
      frames[id - 1] = null;
    };
  });

  it('(7) a dialog that closes while another is on top does not restore its `before`; focus stays in the top dialog', async () => {
    const trigger = outsideNode(); // e.g. the card's "⋯"
    trigger.focus();
    const a = makeDialog(); // the one-row "Token 012" sheet
    const hA = await open(a);
    expect(fdoc.activeElement).toBe(a.title);
    a.control.focus(); // "Cancel visit…" inside A has focus when B opens
    const b = makeDialog(); // the cancel sheet
    const hB = await open(b);
    try {
      expect(fdoc.activeElement).toBe(b.title);
      trigger.focus.mockClear();
      await hA.rerender({ open: false }); // A closes after B is on top
      flushFrames();
      expect(trigger.focus).not.toHaveBeenCalled(); // A's `before` is not inside B and the stack is not empty
      expect(fdoc.activeElement).toBe(b.title);
    } finally {
      await hB.unmount();
      await hA.unmount();
    }
  });

  it('(8) the last open dialog closes: focus returns to `before` if it is still in the page; nothing (no throw) if it was removed', async () => {
    const trigger = outsideNode();
    trigger.focus();
    const a = makeDialog();
    const hA = await open(a);
    await hA.rerender({ open: false });
    flushFrames();
    expect(fdoc.activeElement).toBe(trigger);
    await hA.unmount();

    const gone = outsideNode();
    gone.focus();
    const b = makeDialog();
    const hB = await open(b);
    fdoc.removed.add(gone);
    gone.focus.mockClear();
    await hB.rerender({ open: false });
    flushFrames();
    expect(gone.focus).not.toHaveBeenCalled();
    await hB.unmount();
  });

  // R47b (same step): changed from "focusin outside → title" to "→ the last control inside the dialog that had focus
  // while it was on top (title if none)". Inside focus is recorded from the capture `focusin`.
  it('(9) while on top: focusin outside → the last inside control that had focus (title if none); focusin inside → nothing', async () => {
    const a = makeDialog();
    const h = await open(a);
    try {
      // nothing recorded yet (only the title was focused by the hook) → the title
      const out = outsideNode();
      a.title.focus.mockClear();
      fdoc.activeElement = out;
      fdoc.dispatchFocus('focusin', out);
      flushFrames();
      expect(a.title.focus).toHaveBeenCalledTimes(1);
      expect(fdoc.activeElement).toBe(a.title);

      // focus inside: nothing moves, and the control is recorded as the dialog's last focused element
      a.title.focus.mockClear();
      a.control.focus();
      fdoc.dispatchFocus('focusin', a.control);
      flushFrames();
      expect(a.title.focus).not.toHaveBeenCalled();
      expect(fdoc.activeElement).toBe(a.control);

      // focus escapes → back to that control, not the title (R47b)
      a.control.focus.mockClear();
      const out2 = outsideNode();
      fdoc.activeElement = out2;
      fdoc.dispatchFocus('focusin', out2);
      flushFrames();
      expect(a.control.focus).toHaveBeenCalledTimes(1);
      expect(a.title.focus).not.toHaveBeenCalled();
      expect(fdoc.activeElement).toBe(a.control);
    } finally {
      await h.unmount();
    }
  });

  it('(10) while on top: focusout to body (relatedTarget null) → title focused in the next animation frame, not before; focusout to a control inside → nothing', async () => {
    const a = makeDialog();
    const h = await open(a);
    try {
      a.control.focus();
      a.title.focus.mockClear();
      fdoc.activeElement = fdoc.body; // the focused node's DOM went away (closing sheet) → focus on body
      fdoc.dispatchFocus('focusout', a.control, null);
      expect(a.title.focus).not.toHaveBeenCalled(); // not synchronously
      flushFrames();
      expect(a.title.focus).toHaveBeenCalledTimes(1);
      expect(fdoc.activeElement).toBe(a.title);

      a.title.focus.mockClear();
      fdoc.dispatchFocus('focusout', a.title, a.control);
      a.control.focus();
      flushFrames();
      expect(a.title.focus).not.toHaveBeenCalled();
      expect(fdoc.activeElement).toBe(a.control);
    } finally {
      await h.unmount();
    }
  });

  it('(11) only the top dialog guards focus; after every dialog closed no focusin/focusout listener is left', async () => {
    const a = makeDialog();
    const hA = await open(a);
    const b = makeDialog();
    const hB = await open(b);
    try {
      a.title.focus.mockClear();
      b.title.focus.mockClear();
      b.control.focus();
      fdoc.dispatchFocus('focusin', b.control); // outside A, inside B (the top)
      fdoc.dispatchFocus('focusout', b.title, b.control);
      flushFrames();
      expect(a.title.focus).not.toHaveBeenCalled(); // A is not on top
      expect(b.title.focus).not.toHaveBeenCalled(); // inside B: nothing to fix
      expect(fdoc.activeElement).toBe(b.control);
      // a focus escape is fixed by the top (B), never by A; R47b (same step): B recorded b.control above, so focus
      // returns to b.control, not B's title
      const out = outsideNode();
      b.control.focus.mockClear();
      fdoc.activeElement = out;
      fdoc.dispatchFocus('focusin', out);
      flushFrames();
      expect(b.control.focus).toHaveBeenCalledTimes(1);
      expect(b.title.focus).not.toHaveBeenCalled();
      expect(a.title.focus).not.toHaveBeenCalled();
      expect(a.control.focus).not.toHaveBeenCalled();
    } finally {
      await hB.rerender({ open: false });
      await hA.rerender({ open: false });
      flushFrames();
      for (const t of ['focusin', 'focusout']) {
        expect(fdoc.count(t, true) + fdoc.count(t, false)).toBe(0);
      }
      await hB.unmount();
      await hA.unmount();
    }
  });

  // ---------- R47b (same step): focus returns to the dialog's last focused control ----------
  it('(12) R47b: the recorded last control was removed from the DOM → an escape returns focus to the title', async () => {
    const a = makeDialog();
    const h = await open(a);
    try {
      a.control.focus();
      fdoc.dispatchFocus('focusin', a.control); // recorded
      a.remove(a.control); // e.g. the row re-rendered away
      a.control.focus.mockClear();
      a.title.focus.mockClear();
      const out = outsideNode();
      fdoc.activeElement = out;
      fdoc.dispatchFocus('focusin', out);
      flushFrames();
      expect(a.control.focus).not.toHaveBeenCalled();
      expect(a.title.focus).toHaveBeenCalledTimes(1);
      expect(fdoc.activeElement).toBe(a.title);
    } finally {
      await h.unmount();
    }
  });

  it('(13) R47b: focusout to body (relatedTarget null) → the last control is focused in the next animation frame, not before', async () => {
    const a = makeDialog();
    const h = await open(a);
    try {
      a.control.focus();
      fdoc.dispatchFocus('focusin', a.control); // recorded
      a.control.focus.mockClear();
      a.title.focus.mockClear();
      fdoc.activeElement = fdoc.body; // focus fell to body
      fdoc.dispatchFocus('focusout', a.control, null);
      expect(a.control.focus).not.toHaveBeenCalled(); // not synchronously
      flushFrames();
      expect(a.control.focus).toHaveBeenCalledTimes(1);
      expect(a.title.focus).not.toHaveBeenCalled();
      expect(fdoc.activeElement).toBe(a.control);
    } finally {
      await h.unmount();
    }
  });

  it('(14) R47b: a dialog that is not on top records nothing and moves nothing; on top again, an escape goes to its title', async () => {
    const a = makeDialog();
    const hA = await open(a);
    const b = makeDialog();
    const hB = await open(b);
    let bOpen = true;
    try {
      // focus lands inside A while B is on top: B (the top) pulls it back; A neither records nor moves anything
      a.title.focus.mockClear();
      a.control.focus.mockClear();
      b.title.focus.mockClear();
      fdoc.activeElement = a.control;
      fdoc.dispatchFocus('focusin', a.control);
      flushFrames();
      expect(a.title.focus).not.toHaveBeenCalled();
      expect(a.control.focus).not.toHaveBeenCalled();
      expect(fdoc.activeElement).toBe(b.title); // B had recorded nothing → its title

      await hB.rerender({ open: false });
      bOpen = false;
      flushFrames();
      // A is on top again: it never recorded a.control, so an escape returns to A's title
      a.title.focus.mockClear();
      a.control.focus.mockClear();
      const out = outsideNode();
      fdoc.activeElement = out;
      fdoc.dispatchFocus('focusin', out);
      flushFrames();
      expect(a.control.focus).not.toHaveBeenCalled();
      expect(a.title.focus).toHaveBeenCalledTimes(1);
      expect(fdoc.activeElement).toBe(a.title);
    } finally {
      if (bOpen) await hB.rerender({ open: false });
      await hB.unmount();
      await hA.unmount();
    }
  });
});

// ---------- 14 maint dialog-focus (batch W-FOCUS; architect ruling 25 Dec, sdlc/maint/14-dialog-focus.md; roadmap
// 14-B follow-up "stacked web dialogs — `onKey` needs an `onTop()` guard (Escape closes both, Tab can stick under the
// idle dialog)") ----------
// Contract (useWebDialog.web.ts only):
//   - `onKey` acts only for the dialog on top of the module stack (first line `if (!onTop()) return;`): with two open
//     dialogs one Escape calls only the top's `onEscape`; Tab / Shift+Tab wrap only inside the top dialog;
//   - the keyup swallow is per entry and only the top sets it, so the handled Escape's keyup is swallowed once and the
//     next Escape keyup reaches RNW;
//   - once the top closed, the lower dialog is on top again and gets the next Escape;
//   - the web hook returns `true` (BottomSheet: on web the hook owns the title focus, so no 150 ms timer).
// The stand-in document runs every capture listener of a phase (stopPropagation does not stop listeners on the same
// node, as in the DOM), so an unguarded lower dialog sees the same key event as the top.
describe('14 maint W-FOCUS useWebDialog.web — only the top dialog handles keys (F-1)', () => {
  type KNode = Focusable & { closest?: (sel: string) => unknown };
  type KDlg = { title: KNode; first: KNode; last: KNode; onEscape: jest.Mock };

  function node(): KNode {
    const n: KNode = focusable();
    n.focus = jest.fn(() => {
      doc.activeElement = n;
    });
    return n;
  }

  function makeKDialog(): KDlg {
    const first = node();
    const last = node();
    const title = node();
    const dialog = { querySelectorAll: () => [first, last], contains: (n: unknown) => n === first || n === last || n === title };
    title.closest = () => dialog;
    return { title, first, last, onEscape: jest.fn() };
  }

  async function openK(d: KDlg) {
    const useWebDialog = loadWeb();
    const titleRef = { current: d.title };
    return renderHook(({ open }: { open: boolean }) => useWebDialog({ open, titleRef, onEscape: d.onEscape }), {
      initialProps: { open: true },
    });
  }

  it('(15) stacked: one Escape calls only the top\'s onEscape; its keyup is swallowed once; after the top closes the lower one gets Escape', async () => {
    const a = makeKDialog(); // e.g. the staff "More" sheet
    const b = makeKDialog(); // e.g. the idle "Still there?" dialog, opened on top of it
    const hA = await openK(a);
    const hB = await openK(b);
    let bOpen = true;
    try {
      const down = doc.dispatch('keydown', 'Escape');
      expect(b.onEscape).toHaveBeenCalledTimes(1); // the top dialog handles the Escape
      expect(a.onEscape).not.toHaveBeenCalled(); // the lower dialog ignores a key while another dialog is on top
      expect(down.stopped).toBe(true);
      expect(bubbleKeyDown).not.toHaveBeenCalled();

      await hB.rerender({ open: false }); // the parent closed the top dialog on onEscape, before the key came up
      bOpen = false;
      doc.dispatch('keyup', 'Escape');
      expect(escapeUps()).toBe(0); // the handled Escape keyup is swallowed
      doc.dispatch('keyup', 'Escape');
      expect(escapeUps()).toBe(1); // a second Escape keyup reaches RNW (swallowed once only)
      expect(a.onEscape).not.toHaveBeenCalled();

      // the lower dialog is on top again: the next Escape is its own
      doc.dispatch('keydown', 'Escape');
      expect(a.onEscape).toHaveBeenCalledTimes(1); // the lower dialog gets Escape once it is on top
      expect(b.onEscape).toHaveBeenCalledTimes(1);
      doc.dispatch('keyup', 'Escape');
      expect(escapeUps()).toBe(1); // that Escape keyup is swallowed too
    } finally {
      if (bOpen) await hB.rerender({ open: false });
      await hA.rerender({ open: false });
      await hB.unmount();
      await hA.unmount();
    }
  });

  it('(16) stacked: Tab and Shift+Tab wrap only inside the top dialog; the lower dialog moves no focus', async () => {
    const a = makeKDialog();
    const b = makeKDialog();
    const hA = await openK(a);
    const hB = await openK(b);
    try {
      a.first.focus.mockClear();
      a.last.focus.mockClear();
      doc.activeElement = b.last;
      const tab = doc.dispatch('keydown', 'Tab');
      expect(tab.defaultPrevented).toBe(true);
      expect(b.first.focus).toHaveBeenCalledTimes(1); // Tab from the top dialog's last control → its first
      expect(a.first.focus).not.toHaveBeenCalled(); // the lower dialog never pulls focus on Tab
      expect(a.last.focus).not.toHaveBeenCalled();
      expect(doc.activeElement).toBe(b.first);

      doc.activeElement = b.first;
      const back = doc.dispatch('keydown', 'Tab', true);
      expect(back.defaultPrevented).toBe(true);
      expect(b.last.focus).toHaveBeenCalledTimes(1); // Shift+Tab from the top dialog's first control → its last
      expect(a.first.focus).not.toHaveBeenCalled();
      expect(a.last.focus).not.toHaveBeenCalled(); // the lower dialog never pulls focus on Shift+Tab
      expect(doc.activeElement).toBe(b.last);

      // a Tab in the middle of the top dialog is left to the browser by both
      b.first.focus.mockClear();
      b.last.focus.mockClear();
      doc.activeElement = b.first;
      const mid = doc.dispatch('keydown', 'Tab');
      expect(mid.defaultPrevented).toBe(false);
      expect(a.first.focus).not.toHaveBeenCalled();
      expect(b.first.focus).not.toHaveBeenCalled();
      expect(doc.activeElement).toBe(b.first);
      expect(a.onEscape).not.toHaveBeenCalled();
      expect(b.onEscape).not.toHaveBeenCalled();
    } finally {
      await hB.rerender({ open: false });
      await hA.rerender({ open: false });
      await hB.unmount();
      await hA.unmount();
    }
  });

  it('(17) the web hook returns true, open or closed (on web the hook owns the title focus)', async () => {
    const a = makeKDialog();
    const h = await openK(a);
    try {
      expect(h.result.current).toBe(true);
      await h.rerender({ open: false });
      expect(h.result.current).toBe(true);
    } finally {
      await h.unmount();
    }
  });
});
