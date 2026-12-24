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
type Dlg = { dialog: { contains: (n: unknown) => boolean; querySelectorAll: () => DlgNode[] }; title: DlgNode; control: DlgNode };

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
    return { dialog, title, control };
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

  it('(9) while on top: focusin on an element outside the dialog → its title is focused; focusin inside the dialog → nothing', async () => {
    const a = makeDialog();
    const h = await open(a);
    try {
      const out = outsideNode();
      a.title.focus.mockClear();
      fdoc.activeElement = out;
      fdoc.dispatchFocus('focusin', out);
      flushFrames();
      expect(a.title.focus).toHaveBeenCalledTimes(1);
      expect(fdoc.activeElement).toBe(a.title);

      a.title.focus.mockClear();
      a.control.focus();
      fdoc.dispatchFocus('focusin', a.control);
      flushFrames();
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
      // a focus escape is fixed by the top (B), never by A
      const out = outsideNode();
      fdoc.activeElement = out;
      fdoc.dispatchFocus('focusin', out);
      flushFrames();
      expect(b.title.focus).toHaveBeenCalledTimes(1);
      expect(a.title.focus).not.toHaveBeenCalled();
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
});
