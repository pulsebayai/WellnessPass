// 14 S11 addendum (ruling R11; spec §3.12, T10 "S11 rulings tests"): `useWebTitle(title: string | null)`.
// - web `useWebTitle.web.ts` (loaded by explicit path): `useFocusEffect(useCallback(…, [title]))` from `expo-router`:
//   writes `document.title` on every focus of the enclosing route screen (Back to a still-mounted wallet re-applies
//   it) and when `title` changes while focused; `null` writes nothing (the child SignInScreen owns the title then).
// - native `useWebTitle.ts`: empty; accepts `null`; calls no hook.
// `expo-router`'s `useFocusEffect` is replaced by a stand-in with the same contract: the callback runs on mount and on
// a change of the callback while the screen is focused, and once on every focus event (`mockFocus.focus()`).
import { renderHook } from '@testing-library/react-native';
/* eslint-disable @typescript-eslint/no-require-imports -- the .web file is loaded by explicit path (jest resolves native) */

const mockFocus = {
  focused: true,
  listeners: new Set<() => void>(),
  focus() {
    this.focused = true;
    for (const l of [...this.listeners]) l();
  },
  blur() {
    this.focused = false;
  },
};

jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: jest.fn((cb: () => void | (() => void)) => {
      const latest = React.useRef(cb);
      latest.current = cb;
      React.useEffect(() => {
        if (mockFocus.focused) cb();
      }, [cb]);
      React.useEffect(() => {
        const l = () => {
          latest.current();
        };
        mockFocus.listeners.add(l);
        return () => {
          mockFocus.listeners.delete(l);
        };
      }, []);
    }),
  };
});

type Hook = (title: string | null) => void;
const loadWeb = (): Hook => (require('./useWebTitle.web') as { useWebTitle: Hook }).useWebTitle;
const loadNative = (): Hook => (require('./useWebTitle') as { useWebTitle: Hook }).useWebTitle;
const requireResolve = (require as unknown as { resolve: (id: string) => string }).resolve;

/** A minimal `document` whose title writes are recorded. */
let writes: string[] = [];
let current = 'Wellness Pass';
const g = globalThis as unknown as { document?: unknown };
let hadDocument = false;
let savedDocument: unknown;

beforeEach(() => {
  jest.clearAllMocks();
  mockFocus.focused = true;
  mockFocus.listeners.clear();
  writes = [];
  current = 'Wellness Pass';
  hadDocument = 'document' in g;
  savedDocument = g.document;
  const doc = {};
  Object.defineProperty(doc, 'title', {
    configurable: true,
    get: () => current,
    set: (v: string) => {
      writes.push(v);
      current = v;
    },
  });
  g.document = doc;
});
afterEach(() => {
  if (hadDocument) g.document = savedDocument;
  else delete g.document;
});

describe('14 S11 useWebTitle.web — focus-aware (R11)', () => {
  it('a string title is written on mount while focused', async () => {
    const useWebTitle = loadWeb();
    const h = await renderHook(() => useWebTitle('Your visit · Wellness Pass'));
    expect(current).toBe('Your visit · Wellness Pass');
    expect(writes).toEqual(['Your visit · Wellness Pass']);
    await h.unmount();
  });

  it('a second focus after another screen wrote its title re-applies it (Back to the still-mounted wallet)', async () => {
    const useWebTitle = loadWeb();
    const h = await renderHook(() => useWebTitle('Wellness Pass'));
    mockFocus.blur();
    current = 'Your visit · Wellness Pass'; // the pushed screen's title
    writes = [];
    mockFocus.focus();
    expect(current).toBe('Wellness Pass');
    expect(writes).toEqual(['Wellness Pass']);
    mockFocus.blur();
    mockFocus.focus();
    expect(writes).toEqual(['Wellness Pass', 'Wellness Pass']);
    await h.unmount();
  });

  it('null writes nothing: not on mount, not on focus', async () => {
    const useWebTitle = loadWeb();
    const h = await renderHook(() => useWebTitle(null));
    mockFocus.blur();
    mockFocus.focus();
    expect(writes).toEqual([]);
    expect(current).toBe('Wellness Pass');
    await h.unmount();
  });

  it('a title change while focused writes the new title; null after a string writes nothing more', async () => {
    const useWebTitle = loadWeb();
    const h = await renderHook(({ t }: { t: string | null }) => useWebTitle(t), { initialProps: { t: 'Sign in · Wellness Pass' as string | null } });
    await h.rerender({ t: 'Wellness Pass' });
    expect(current).toBe('Wellness Pass');
    expect(writes).toEqual(['Sign in · Wellness Pass', 'Wellness Pass']);
    await h.rerender({ t: null });
    mockFocus.focus();
    expect(writes).toEqual(['Sign in · Wellness Pass', 'Wellness Pass']);
    await h.unmount();
  });

  it('it goes through expo-router useFocusEffect (not a mount-only effect)', async () => {
    const router = require('expo-router') as { useFocusEffect: jest.Mock };
    const useWebTitle = loadWeb();
    const h = await renderHook(() => useWebTitle('Not found · Wellness Pass'));
    expect(router.useFocusEffect).toHaveBeenCalled();
    await h.unmount();
  });

  it('after unmount a focus event writes nothing', async () => {
    const useWebTitle = loadWeb();
    const h = await renderHook(() => useWebTitle('Wellness Pass'));
    await h.unmount();
    writes = [];
    mockFocus.focus();
    expect(writes).toEqual([]);
  });
});

describe('14 S11 useWebTitle — native (R11: empty, accepts null)', () => {
  it("'./useWebTitle' resolves to the native .ts file and accepts null without calling a hook", () => {
    expect(requireResolve('./useWebTitle').split(/[\\/]/).pop()).toBe('useWebTitle.ts');
    const router = require('expo-router') as { useFocusEffect: jest.Mock };
    const useWebTitle = loadNative();
    // Called outside a component: any React hook inside would throw.
    expect(useWebTitle(null)).toBeUndefined();
    expect(useWebTitle('Wellness Pass')).toBeUndefined();
    expect(router.useFocusEffect).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});
