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
