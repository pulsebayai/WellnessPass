// 09 S7 (batch W-CLOCK) — `useLiveClock(active)`: the visit cards' 1 s device clock (spec AC-18, FR-5; ux §2.3, §2.5,
// UX-AC-6, UX-AC-7, UX-AC-8 hook half, UX-AC-9 hook half; plan S7, Architect review P-11).
// Contract (plan S7, P-11 accepted):
//   - `useLiveClock(active: boolean): number` (lib/useLiveClock.ts). Returns the device `Date.now()` in ms; the first
//     value is set on mount (`useState(() => Date.now())`), so it is never null/undefined.
//   - Exactly one 1000 ms interval while `active` && `useIsFocused()` (expo-router) && AppState is not `background`
//     (AppState `change` listener; same rule as useVisitStatus: only `background` stops it, `inactive` does not).
//     Each tick sets the value to `Date.now()`.
//   - No interval while blurred, backgrounded or `active = false`; the interval is cleared on blur, background,
//     `active → false` and unmount.
//   - On every (re)activation (refocus, foreground, `active → true`) the value is reset to `Date.now()` before the
//     interval starts, so the clock shows the current time at once, not the time it stopped at.
//   - Independent of the network (no NetInfo / useOnline read; ticks offline).
const mockFocused = { current: true };
jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    useIsFocused: jest.fn(() => mockFocused.current),
    useFocusEffect: jest.fn(),
    useRouter: jest.fn(() => nav),
    router: nav,
  };
});
// The clock must not depend on the connection: if the hook ever reads it, it reads "offline" and must still tick.
jest.mock('./useOnline', () => ({ useOnline: jest.fn(() => false) }));
jest.mock('@react-native-community/netinfo', () => {
  const offline = { isConnected: false, isInternetReachable: false };
  const api = {
    addEventListener: jest.fn((l: (s: typeof offline) => void) => {
      l(offline);
      return () => undefined;
    }),
    fetch: jest.fn(async () => offline),
    useNetInfo: jest.fn(() => offline),
  };
  return { __esModule: true, default: api, ...api };
});

import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { useLiveClock } from './useLiveClock';

declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>('path');

// 05:13:07 UTC = 10:43:07 am IST (UX-AC-6).
const T0 = new Date('2026-12-21T05:13:07.000Z').getTime();

type Props = { active: boolean };

let appStateHandlers: Array<(s: string) => void> = [];
let currentStateDesc: PropertyDescriptor | undefined;
let intervalSpy: jest.SpyInstance;
const setAppState = async (state: string) => {
  await act(async () => {
    appStateHandlers.forEach((h) => h(state));
  });
};
const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
/** setInterval calls with a 1000 ms delay made since the last reset. */
const oneSecondIntervals = () => intervalSpy.mock.calls.filter((c) => c[1] === 1000).length;

const mount = async (active = true) => {
  const view = await renderHook((p: Props) => useLiveClock(p.active), { initialProps: { active } });
  return view;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockFocused.current = true;
  appStateHandlers = [];
  currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, h: (s: string) => void) => {
    if (type === 'change') appStateHandlers.push(h);
    return {
      remove: () => {
        appStateHandlers = appStateHandlers.filter((x) => x !== h);
      },
    };
  }) as unknown as typeof AppState.addEventListener);
  intervalSpy = jest.spyOn(globalThis, 'setInterval');
});

afterEach(async () => {
  await act(async () => undefined);
  if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('useLiveClock (AC-18)', () => {
  it('mount: returns Date.now() at once (never null), one 1000 ms interval; each second the value is the new Date.now()', async () => {
    const view = await mount();
    expect(typeof view.result.current).toBe('number');
    expect(view.result.current).toBe(T0);
    expect(jest.getTimerCount()).toBe(1);
    expect(oneSecondIntervals()).toBe(1);

    await advance(999);
    expect(view.result.current).toBe(T0);
    await advance(1);
    expect(view.result.current).toBe(T0 + 1000);
    expect(view.result.current).toBe(Date.now());
    for (let i = 2; i <= 5; i++) {
      await advance(1000);
      expect(view.result.current).toBe(T0 + i * 1000);
    }
    // Still exactly one timer and still the one interval (not one per tick).
    expect(jest.getTimerCount()).toBe(1);
    expect(oneSecondIntervals()).toBe(1);
    await view.unmount();
  });

  it('re-render with the same props: no second interval, no reset', async () => {
    const view = await mount();
    await advance(2000);
    for (let i = 0; i < 5; i++) await view.rerender({ active: true });
    expect(jest.getTimerCount()).toBe(1);
    expect(oneSecondIntervals()).toBe(1);
    expect(view.result.current).toBe(T0 + 2000);
    await advance(1000);
    expect(view.result.current).toBe(T0 + 3000);
    await view.unmount();
  });

  it('unmount leaves no timer', async () => {
    const view = await mount();
    await advance(3000);
    await view.unmount();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('useLiveClock — pauses when not visible (UX-AC-7)', () => {
  it('blur → no timer, value frozen; refocus after 30 s → value = Date.now() at once, ticking again', async () => {
    const view = await mount();
    await advance(2000);
    expect(view.result.current).toBe(T0 + 2000);

    mockFocused.current = false;
    await view.rerender({ active: true });
    expect(jest.getTimerCount()).toBe(0);
    const frozen = view.result.current;
    await advance(30_000);
    expect(view.result.current).toBe(frozen);
    expect(jest.getTimerCount()).toBe(0);

    mockFocused.current = true;
    await view.rerender({ active: true });
    // Shows the current time immediately (not the stopped one), before any tick.
    expect(view.result.current).toBe(Date.now());
    expect(view.result.current).toBe(T0 + 32_000);
    expect(jest.getTimerCount()).toBe(1);
    await advance(1000);
    expect(view.result.current).toBe(T0 + 33_000);
    await view.unmount();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('background → no timer, value frozen; active again after 30 s → value = Date.now() at once, ticking again', async () => {
    const view = await mount();
    await advance(1000);

    await setAppState('background');
    expect(jest.getTimerCount()).toBe(0);
    const frozen = view.result.current;
    await advance(30_000);
    expect(view.result.current).toBe(frozen);

    await setAppState('active');
    expect(view.result.current).toBe(Date.now());
    expect(view.result.current).toBe(T0 + 31_000);
    expect(jest.getTimerCount()).toBe(1);
    await advance(1000);
    expect(view.result.current).toBe(T0 + 32_000);
    await view.unmount();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('inactive (not background) keeps ticking (same rule as useVisitStatus)', async () => {
    const view = await mount();
    await setAppState('inactive');
    expect(jest.getTimerCount()).toBe(1);
    await advance(1000);
    expect(view.result.current).toBe(T0 + 1000);
    await view.unmount();
  });

  it('mount while AppState.currentState is background → no timer; foreground → current time and one interval', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    const view = await mount();
    expect(view.result.current).toBe(T0);
    expect(jest.getTimerCount()).toBe(0);
    await advance(5000);
    expect(view.result.current).toBe(T0);

    await setAppState('active');
    expect(view.result.current).toBe(T0 + 5000);
    expect(jest.getTimerCount()).toBe(1);
    await view.unmount();
  });

  it('mount while blurred → no timer', async () => {
    mockFocused.current = false;
    const view = await mount();
    expect(view.result.current).toBe(T0);
    expect(jest.getTimerCount()).toBe(0);
    await advance(5000);
    expect(view.result.current).toBe(T0);
    await view.unmount();
  });
});

describe('useLiveClock — active flag (P-11, UX-AC-8 hook half)', () => {
  it('active=false → never a timer; value is a number (mount time)', async () => {
    const view = await mount(false);
    expect(view.result.current).toBe(T0);
    expect(jest.getTimerCount()).toBe(0);
    expect(oneSecondIntervals()).toBe(0);
    await advance(5000);
    expect(view.result.current).toBe(T0);
    expect(jest.getTimerCount()).toBe(0);
    await view.unmount();
  });

  it('false → true resets to Date.now() and starts one interval; true → false clears it', async () => {
    const view = await mount(false);
    await advance(7000);
    await view.rerender({ active: true });
    expect(view.result.current).toBe(T0 + 7000);
    expect(jest.getTimerCount()).toBe(1);
    await advance(1000);
    expect(view.result.current).toBe(T0 + 8000);

    await view.rerender({ active: false });
    expect(jest.getTimerCount()).toBe(0);
    const frozen = view.result.current;
    await advance(3000);
    expect(view.result.current).toBe(frozen);
    await view.unmount();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('useLiveClock — offline (UX-AC-9 hook half)', () => {
  it('ticks with the connection reported offline', async () => {
    const view = await mount();
    await advance(3000);
    expect(view.result.current).toBe(T0 + 3000);
    await view.unmount();
  });

  it('source: no network read (no useOnline / NetInfo / supabase import)', () => {
    const src = readFileSync(join(__dirname, 'useLiveClock.ts'), 'utf8');
    expect(src).not.toMatch(/useOnline|netinfo|supabase|fetch\(/i);
  });
});
