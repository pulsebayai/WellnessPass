// 11 B2 (batch W-B-QUEUE) — `HeaderClock`: the Queue header's eyebrow line with a live date and time (ux §2a 2, §0 8,
// §7 queue.header.clock, §8 "HeaderClock (live date + time)"; UX-AC-20 clock part, UX-AC-23 clock part; plan B2).
// Contract (tester, B2; [open→pinned] = a detail ux/plan left open):
//   - `HeaderClock()` named export of apps/mobile/src/components/HeaderClock.tsx; renders with no props. [open→pinned]
//     an optional `testID` prop may exist; the default element carries testID `queue-header-clock` (spec §7: on the
//     Text whose own text a Maestro `{id, text}` selector matches).
//   - One Text, visible text exactly "COUNTER · {Ddd D Mmm} · {h:mm am|pm}", e.g. "COUNTER · Mon 21 Dec · 10:47 am":
//     short weekday, day without a leading zero, short month, 12-hour clock without a leading zero, two-digit minutes,
//     lower-case am/pm after one space, no seconds, no year.
//   - accessibilityLabel "Counter, {Weekday D Month}, {h:mm am|pm}", e.g. "Counter, Monday 21 December, 10:47 am".
//   - [open→pinned] Time zone: India time (fixed +05:30, as 09's `istTime` helpers; the pilot centres are
//     Asia/Kolkata). The device zone is forced to UTC−05:00 here, so a formatter that read device-local time fails.
//   - Updates on the minute from the device clock (09's `useLiveClock`, reused per plan B2): 10:47:30 → "10:47 am"
//     until 10:47:59, "10:48 am" at 10:48:00 without a read or a prop change.
//   - Not a live region: no `accessibilityLiveRegion` on the Text or any ancestor inside the component (ux §2a 2).
//   - Wraps at 320 dp / 200 % (UX-AC-23): no `numberOfLines`, no `ellipsizeMode`.
// Harness: expo-router `useIsFocused` double (useLiveClock reads it); AppState stays foreground.
process.env.TZ = 'America/New_York';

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
jest.mock('../lib/useOnline', () => ({ useOnline: jest.fn(() => true) }));
jest.mock('@react-native-community/netinfo', () => {
  const online = { isConnected: true, isInternetReachable: true };
  const api = {
    addEventListener: jest.fn((l: (s: typeof online) => void) => {
      l(online);
      return () => undefined;
    }),
    fetch: jest.fn(async () => online),
    useNetInfo: jest.fn(() => online),
  };
  return { __esModule: true, default: api, ...api };
});

import { act, render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { AppState } from 'react-native';
import { forceNonIstDeviceZone } from '../test-utils/deviceZone';

// Loaded through jest so the suite type-checks before the module exists (red = "Cannot find module './HeaderClock'").
const { HeaderClock } = jest.requireActual<{ HeaderClock: ComponentType<{ testID?: string }> }>('./HeaderClock');

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

let restoreZone: () => void;
beforeAll(() => {
  restoreZone = forceNonIstDeviceZone();
});
afterAll(() => {
  restoreZone();
});

const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
const clock = () => screen.getByTestId('queue-header-clock');
/** Own visible text of the clock element (nested Texts included), whitespace collapsed. */
const textOf = (el: unknown): string => {
  const out: string[] = [];
  const walk = (n: HostNode | string) => {
    if (typeof n === 'string') {
      out.push(n);
      return;
    }
    n.children.forEach(walk);
  };
  walk(el as HostNode);
  return out.join('').replace(/\s+/g, ' ').trim();
};
const ancestors = (el: unknown): HostNode[] => {
  const out: HostNode[] = [];
  let n = (el as HostNode).parent;
  while (n) {
    out.push(n);
    n = n.parent;
  }
  return out;
};

const at = (iso: string) => {
  jest.useFakeTimers({ now: new Date(iso).getTime(), doNotFake: ['nextTick', 'queueMicrotask'] });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockFocused.current = true;
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('HeaderClock (ux §2a 2, §7 queue.header.clock)', () => {
  it('"COUNTER · Mon 21 Dec · 10:47 am", label "Counter, Monday 21 December, 10:47 am" (India time on a non-IST phone)', async () => {
    // 05:17:30 UTC = 10:47:30 IST, Monday 21 December 2026 (00:17 on the New York device).
    at('2026-12-21T05:17:30.000Z');
    await render(<HeaderClock />);
    expect(textOf(clock())).toBe('COUNTER · Mon 21 Dec · 10:47 am');
    expect(clock().props.accessibilityLabel).toBe('Counter, Monday 21 December, 10:47 am');
    expect(screen.getByText('COUNTER · Mon 21 Dec · 10:47 am')).toBeOnTheScreen();
  });

  it('updates on the minute without a prop change: 10:47 until :59, 10:48 at the next minute', async () => {
    at('2026-12-21T05:17:30.000Z');
    await render(<HeaderClock />);
    expect(textOf(clock())).toBe('COUNTER · Mon 21 Dec · 10:47 am');
    await advance(29_000);
    expect(textOf(clock())).toBe('COUNTER · Mon 21 Dec · 10:47 am');
    await advance(1_000);
    expect(textOf(clock())).toBe('COUNTER · Mon 21 Dec · 10:48 am');
    expect(clock().props.accessibilityLabel).toBe('Counter, Monday 21 December, 10:48 am');
    await advance(60_000);
    expect(textOf(clock())).toBe('COUNTER · Mon 21 Dec · 10:49 am');
  });

  it.each([
    // IST midnight: 18:29:59Z is still Monday 21 in India; 18:30Z is Tuesday 22 at 12:00 am.
    ['2026-12-21T18:29:59.000Z', 'COUNTER · Mon 21 Dec · 11:59 pm', 'Counter, Monday 21 December, 11:59 pm'],
    ['2026-12-21T18:30:00.000Z', 'COUNTER · Tue 22 Dec · 12:00 am', 'Counter, Tuesday 22 December, 12:00 am'],
    // Noon, a single-digit day, a pm hour below 10, year and month boundaries.
    ['2026-12-21T06:30:00.000Z', 'COUNTER · Mon 21 Dec · 12:00 pm', 'Counter, Monday 21 December, 12:00 pm'],
    ['2027-01-03T12:35:00.000Z', 'COUNTER · Sun 3 Jan · 6:05 pm', 'Counter, Sunday 3 January, 6:05 pm'],
    ['2026-12-31T18:30:00.000Z', 'COUNTER · Fri 1 Jan · 12:00 am', 'Counter, Friday 1 January, 12:00 am'],
    ['2027-02-27T04:00:00.000Z', 'COUNTER · Sat 27 Feb · 9:30 am', 'Counter, Saturday 27 February, 9:30 am'],
    ['2026-12-23T09:31:00.000Z', 'COUNTER · Wed 23 Dec · 3:01 pm', 'Counter, Wednesday 23 December, 3:01 pm'],
    ['2026-12-24T03:15:00.000Z', 'COUNTER · Thu 24 Dec · 8:45 am', 'Counter, Thursday 24 December, 8:45 am'],
  ])('%s → "%s"', async (iso, shown, spoken) => {
    at(iso);
    await render(<HeaderClock />);
    expect(textOf(clock())).toBe(shown);
    expect(clock().props.accessibilityLabel).toBe(spoken);
  });

  it('not a live region; wraps (no numberOfLines / ellipsizeMode); the testID is on the Text itself', async () => {
    at('2026-12-21T05:17:30.000Z');
    await render(<HeaderClock />);
    const el = clock();
    expect(el.type).toBe('Text');
    for (const n of [el as unknown as HostNode, ...ancestors(el)]) {
      expect(n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive').toBe(false);
    }
    expect(el.props.numberOfLines ?? 0).toBe(0);
    expect(el.props.ellipsizeMode).toBeUndefined();
  });
});
