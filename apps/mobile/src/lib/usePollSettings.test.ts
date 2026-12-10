// 05 B2 (batch WB1) — `usePollSettings(): number` (spec "Polling contract" settings refresh; D-59; plan B2; AC-19b).
// Contract (tester, WB1):
//   - Reads `fetchPollSettings()` (lib/queue; already normalized, 1000–30000 else 2000) at mount, on every return to
//     the foreground (AppState `change` → 'active' after 'background'), and every SETTINGS_REFRESH_MS (10 min).
//   - Returns DEFAULT_POLL_INTERVAL_MS (2000) until the first answer and when the first read fails; a later failure
//     keeps the last good value.
//   - The value feeds `useStaffQueue(centerId, usePollSettings())`: a new value applies to the following polls.
import { DEFAULT_POLL_INTERVAL_MS, SETTINGS_REFRESH_MS } from '@wp/domain';

const mockFocused = { current: true };
jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return { useIsFocused: jest.fn(() => mockFocused.current), useFocusEffect: jest.fn(), useRouter: jest.fn(() => nav), router: nav };
});
jest.mock('@react-native-community/netinfo', () => {
  const state = { isConnected: true, isInternetReachable: true };
  const api = {
    addEventListener: jest.fn((l: (s: typeof state) => void) => {
      l(state);
      return () => undefined;
    }),
    fetch: jest.fn(async () => state),
    useNetInfo: jest.fn(() => state),
  };
  return { __esModule: true, default: api, ...api };
});
jest.mock('./queue', () => ({
  fetchStaffQueue: jest.fn(),
  fetchUnservedVisits: jest.fn(),
  fetchPollSettings: jest.fn(),
  invokeQueueAction: jest.fn(),
}));
jest.mock('./supabase', () => ({
  supabase: {
    from: jest.fn(() => {
      throw new Error('settings are read through lib/queue only');
    }),
    rpc: jest.fn(),
    functions: { invoke: jest.fn() },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));

import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { fetchPollSettings, fetchStaffQueue } from './queue';
import { supabase } from './supabase';
import { usePollSettings } from './usePollSettings';
import { useStaffQueue } from './useStaffQueue';

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const T0 = new Date('2026-12-10T05:11:55.000Z').getTime();
const mockSettings = jest.mocked(fetchPollSettings);
const mockQueue = jest.mocked(fetchStaffQueue);
const settingsReads = () => mockSettings.mock.calls.length;

const flush = async () => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0);
  });
};
const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

let appStateHandlers: Array<(s: string) => void> = [];
let currentStateDesc: PropertyDescriptor | undefined;
const setAppState = async (state: string) => {
  await act(async () => {
    appStateHandlers.forEach((h) => h(state));
  });
  await flush();
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockFocused.current = true;
  mockSettings.mockReset();
  mockQueue.mockReset();
  mockQueue.mockResolvedValue([] as never);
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
});

afterEach(() => {
  if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
  expect(jest.mocked(supabase.from)).not.toHaveBeenCalled();
  expect(jest.mocked(supabase.functions.invoke)).not.toHaveBeenCalled();
});

describe('usePollSettings (AC-19b, D-59)', () => {
  it('start, foreground, every 10 min', async () => {
    expect(SETTINGS_REFRESH_MS).toBe(600_000);
    let release: (v: number) => void = () => undefined;
    mockSettings.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          release = resolve;
        }),
    );
    const { result } = await renderHook(() => usePollSettings());
    await flush();
    expect(settingsReads()).toBe(1);
    // Before the first answer: the default.
    expect(result.current).toBe(DEFAULT_POLL_INTERVAL_MS);
    expect(result.current).toBe(2000);
    await act(async () => {
      release(3000);
    });
    await flush();
    expect(result.current).toBe(3000);

    // Return to the foreground → one read.
    mockSettings.mockResolvedValueOnce(4000);
    await setAppState('background');
    await setAppState('active');
    expect(settingsReads()).toBe(2);
    expect(result.current).toBe(4000);

    // Every 10 min while open.
    mockSettings.mockResolvedValue(5000);
    const before = settingsReads();
    await advance(SETTINGS_REFRESH_MS - 1);
    expect(settingsReads()).toBe(before);
    await advance(1);
    expect(settingsReads()).toBe(before + 1);
    expect(result.current).toBe(5000);
    await advance(SETTINGS_REFRESH_MS);
    expect(settingsReads()).toBe(before + 2);
  });

  it('first failure → 2000', async () => {
    mockSettings.mockRejectedValueOnce(new Error('settings unavailable'));
    const { result } = await renderHook(() => usePollSettings());
    await flush();
    expect(settingsReads()).toBe(1);
    expect(result.current).toBe(2000);
  });

  it('later failure keeps last', async () => {
    mockSettings.mockResolvedValueOnce(5000);
    const { result } = await renderHook(() => usePollSettings());
    await flush();
    expect(result.current).toBe(5000);

    mockSettings.mockRejectedValue(new Error('settings unavailable'));
    await advance(SETTINGS_REFRESH_MS);
    expect(settingsReads()).toBe(2);
    expect(result.current).toBe(5000);
    await setAppState('background');
    await setAppState('active');
    expect(settingsReads()).toBe(3);
    expect(result.current).toBe(5000);
  });

  it('new value applies to the next poll', async () => {
    mockSettings.mockResolvedValueOnce(3000);
    await renderHook(() => useStaffQueue(CENTER_A, usePollSettings()));
    await flush();
    await advance(10_000); // settle on 3000
    let start = mockQueue.mock.calls.length;
    await advance(15_000);
    expect(mockQueue.mock.calls.length - start).toBe(5); // every 3000 ms

    // The 10-min settings read returns 5000: the queue polls every 5000 ms from then on.
    mockSettings.mockResolvedValue(5000);
    await advance(SETTINGS_REFRESH_MS);
    await advance(10_000); // settle on 5000
    start = mockQueue.mock.calls.length;
    await advance(15_000);
    expect(mockQueue.mock.calls.length - start).toBe(3); // every 5000 ms
    for (const call of mockQueue.mock.calls) expect(call[0]).toBe(CENTER_A);
  });
});
