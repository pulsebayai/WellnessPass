// 05 B2 (batch WB1) — `useStaffQueue(centerId, intervalMs)` (spec "Polling contract", UX §0 7, §2a 3; D-57; plan B2;
// AC-19a, AC-28, UX-AC-15 data part).
// Contract (tester, WB1):
//   - Returns `{ rows, lastOkAt, status, refresh }`; reads ONLY through `fetchStaffQueue(centerId)` (lib/queue, the
//     shared timed client, D-53).
//   - One read on mount, then one every `intervalMs` (the platform staff interval, passed in) while the screen is
//     focused (`useIsFocused()` from expo-router, as 04 useVisitStatus), the app is in the foreground (AppState
//     `change`; the app starts active) and online (NetInfo, e.g. through lib/useOnline). Paused otherwise; exactly one
//     read on return. At most one read in flight (timer and refresh() both skip while one is pending).
//   - A re-render with the same props (e.g. a counter tab switch in the screen) causes no read.
//   - status: 'loading' before the first answer; 'live' after a good read; 'error' when the first read failed and no
//     read has succeeded yet; 'reconnecting' when the last poll failed after a good read; 'stale' once
//     `pollIsStale(lastOkAt, now, intervalMs)` (now − lastOkAt > 2 × interval); 'offline' while offline. A failed read
//     keeps the last rows (the list stays). `lastOkAt` = Date.now() of the last good read (ms).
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

type NetState = { isConnected: boolean; isInternetReachable: boolean };
const mockNet: { current: NetState; listeners: Set<(s: NetState) => void> } = {
  current: { isConnected: true, isInternetReachable: true },
  listeners: new Set(),
};
jest.mock('@react-native-community/netinfo', () => {
  const api = {
    addEventListener: jest.fn((l: (s: NetState) => void) => {
      mockNet.listeners.add(l);
      l(mockNet.current);
      return () => {
        mockNet.listeners.delete(l);
      };
    }),
    fetch: jest.fn(async () => mockNet.current),
    useNetInfo: jest.fn(() => mockNet.current),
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
      throw new Error('useStaffQueue reads through lib/queue only');
    }),
    rpc: jest.fn(),
    functions: { invoke: jest.fn() },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));

import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { fetchStaffQueue } from './queue';
import { supabase } from './supabase';
import { useStaffQueue } from './useStaffQueue';

declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>('path');

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const T0 = new Date('2026-12-10T05:11:55.000Z').getTime();
const row = (token: number) => ({ visit_id: `22222222-0000-4000-8000-${String(token).padStart(12, '0')}`, center_id: CENTER_A, token_no: token });
const R1 = [row(12)];
const R2 = [row(12), row(13)];

const mockFetch = jest.mocked(fetchStaffQueue);
const reads = () => mockFetch.mock.calls.length;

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
const setOnline = async (online: boolean) => {
  mockNet.current = { isConnected: online, isInternetReachable: online };
  await act(async () => {
    mockNet.listeners.forEach((l) => l(mockNet.current));
  });
  await flush();
};

type Props = { centerId: string; intervalMs: number };
const mount = async (intervalMs = 2000) => {
  const view = await renderHook((p: Props) => useStaffQueue(p.centerId, p.intervalMs), {
    initialProps: { centerId: CENTER_A, intervalMs },
  });
  await flush();
  return view;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockFocused.current = true;
  mockNet.current = { isConnected: true, isInternetReachable: true };
  mockNet.listeners.clear();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(R1 as never);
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
  // Every read is for the hook's own center, through lib/queue only.
  for (const call of mockFetch.mock.calls) expect(call[0]).toBe(CENTER_A);
  expect(jest.mocked(supabase.from)).not.toHaveBeenCalled();
  expect(jest.mocked(supabase.functions.invoke)).not.toHaveBeenCalled();
});

describe('useStaffQueue polling (AC-19a, AC-28)', () => {
  it('reads every intervalMs from the settings double (3000, not 5000)', async () => {
    const { result } = await mount(3000);
    expect(reads()).toBe(1);
    expect(result.current.status).toBe('live');
    expect(result.current.rows).toEqual(R1);
    expect(result.current.lastOkAt).toBe(T0);

    await advance(2_999);
    expect(reads()).toBe(1);
    await advance(1);
    expect(reads()).toBe(2); // t = 3000
    await advance(2_000);
    expect(reads()).toBe(2); // t = 5000: no read at a 5000 ms beat
    await advance(1_000);
    expect(reads()).toBe(3); // t = 6000
    await advance(24_000);
    expect(reads()).toBe(11); // t = 30000: 0, 3000, …, 30000
  });

  it('paused while unfocused / backgrounded / offline: 0 reads across 10 intervals; one read on return', async () => {
    const view = await mount(2000);
    expect(reads()).toBe(1);

    // Unfocused (e.g. Not served pushed over the home route).
    mockFocused.current = false;
    await view.rerender({ centerId: CENTER_A, intervalMs: 2000 });
    await advance(20_000);
    expect(reads()).toBe(1);
    mockFocused.current = true;
    await view.rerender({ centerId: CENTER_A, intervalMs: 2000 });
    await flush();
    expect(reads()).toBe(2);
    await advance(2_000);
    expect(reads()).toBe(3);

    // Backgrounded.
    await setAppState('background');
    await advance(20_000);
    expect(reads()).toBe(3);
    await setAppState('active');
    expect(reads()).toBe(4);
    await advance(2_000);
    expect(reads()).toBe(5);

    // Offline.
    await setOnline(false);
    expect(view.result.current.status).toBe('offline');
    await advance(20_000);
    expect(reads()).toBe(5);
    await setOnline(true);
    expect(reads()).toBe(6);
    expect(view.result.current.status).toBe('live');
    await advance(2_000);
    expect(reads()).toBe(7);
  });

  it('one read in flight (held read → no second read)', async () => {
    let release: (rows: unknown) => void = () => undefined;
    mockFetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve as (rows: unknown) => void;
        }) as never,
    );
    const { result } = await mount(2000);
    expect(reads()).toBe(1);
    expect(result.current.status).toBe('loading');
    expect(result.current.rows).toBeUndefined();

    await advance(20_000);
    expect(reads()).toBe(1);
    await act(async () => {
      void result.current.refresh();
    });
    await flush();
    expect(reads()).toBe(1);

    await act(async () => {
      release(R1);
    });
    await flush();
    expect(result.current.rows).toEqual(R1);
    await advance(2_000);
    expect(reads()).toBe(2);

    // refresh() when idle reads once, now.
    await act(async () => {
      await result.current.refresh();
    });
    expect(reads()).toBe(3);
  });

  it('after 2 × interval without success → stale', async () => {
    const { result } = await mount(2000);
    expect(result.current.status).toBe('live');
    expect(result.current.lastOkAt).toBe(T0);

    mockFetch.mockRejectedValue(new Error('read failed'));
    await advance(2_000); // t = 2000: failed once
    expect(result.current.status).toBe('reconnecting');
    expect(result.current.rows).toEqual(R1);
    expect(result.current.lastOkAt).toBe(T0);
    await advance(2_000); // t = 4000: 4000 is not > 2 × 2000
    expect(result.current.status).toBe('reconnecting');
    await advance(2_000); // t = 6000
    expect(result.current.status).toBe('stale');
    expect(result.current.rows).toEqual(R1); // the list stays
    expect(result.current.lastOkAt).toBe(T0);

    mockFetch.mockResolvedValue(R2 as never);
    await advance(2_000); // t = 8000
    expect(result.current.status).toBe('live');
    expect(result.current.rows).toEqual(R2);
    expect(result.current.lastOkAt).toBe(T0 + 8_000);
  });

  it('loading before the first answer; first read fails → error; a later success → live', async () => {
    mockFetch.mockRejectedValueOnce(new Error('read failed'));
    const { result } = await mount(2000);
    expect(reads()).toBe(1);
    expect(result.current.status).toBe('error');
    expect(result.current.rows).toBeUndefined();
    expect(result.current.lastOkAt).toBeNull();
    await advance(2_000);
    expect(reads()).toBe(2);
    expect(result.current.status).toBe('live');
    expect(result.current.rows).toEqual(R1);
  });

  it('tab switch causes no read', async () => {
    const view = await mount(2000);
    expect(reads()).toBe(1);
    // Re-renders with the same props (the screen switching counter tabs) read nothing.
    for (let i = 0; i < 5; i++) await view.rerender({ centerId: CENTER_A, intervalMs: 2000 });
    await advance(1_999);
    expect(reads()).toBe(1);
  });

  it('uses the timed client', () => {
    // Reads go through lib/queue, whose only client is the shared `supabase` (global.fetch = timedFetch, D-53).
    const hook = readFileSync(join(__dirname, 'useStaffQueue.ts'), 'utf8');
    const queue = readFileSync(join(__dirname, 'queue.ts'), 'utf8');
    expect(hook).toMatch(/from\s*['"]\.\/queue['"]/);
    expect(queue).toMatch(/import\s*\{[^}]*\bsupabase\b[^}]*\}\s*from\s*['"]\.\/supabase['"]/);
    for (const src of [hook, queue]) {
      expect(src).not.toMatch(/\bcreateClient\b/);
      expect(src).not.toMatch(/(^|[^.\w])fetch\s*\(/m);
      expect(src).not.toMatch(/XMLHttpRequest/);
    }
  });
});

// 05 B9 reviewer I-1 (Important, D-57): a client whose last good read is older than 2 × interval shows it is stale,
// even while a read is still in flight. On a black-holed link the poll read hangs until the 10 s REST abort (D-53); a
// tick that finds that read pending must still re-evaluate staleness (no second read: one read in flight), so the
// status turns 'stale' after 2 × interval (+ one tick), not at ≈ 12 s. The cases above only use reads that reject at
// once.
describe('useStaffQueue — stale while a read hangs (B9 reviewer I-1, D-57)', () => {
  it('first read ok (live); next read never answers → stale past 2 × interval + a tick, still one read in flight, rows kept', async () => {
    const { result } = await mount(2000);
    expect(reads()).toBe(1);
    expect(result.current.status).toBe('live');
    expect(result.current.lastOkAt).toBe(T0);

    // Every later read hangs (black-holed link): the promise never settles within the test.
    mockFetch.mockImplementation(() => new Promise<never>(() => undefined) as never);
    await advance(2_000); // t = 2000: read 2 starts and hangs
    expect(reads()).toBe(2);
    expect(result.current.status).toBe('live');

    await advance(4_000); // t = 6000: past 2 × 2000, ticks at 4000 and 6000 found read 2 in flight
    expect(reads()).toBe(2); // no second read while one is pending
    expect(result.current.status).toBe('stale');
    expect(result.current.status).not.toBe('live');
    expect(result.current.rows).toEqual(R1); // the list stays
    expect(result.current.lastOkAt).toBe(T0);
  });
});

// R1.1 follow-up Track B1 (maint 11-queue-polish; ruling architect 25 Dec, owner default). F-1: the hook numbers its
// reads. A counter goes up by one each time a read STARTS (a tick that finds a read in flight starts none and does not
// count); `startedSeq()` returns the number of the latest started read; `readSeq` is the number of the read whose rows
// are shown (null before the first good read); a failed read keeps it. `readStartedAt` is gone. NR-1:
// `refresh({ fresh: true })` with a read in flight waits for that read, then reads once more, and resolves only after a
// read that started after the call; with nothing in flight it is exactly one read. Plain `refresh()` is unchanged
// (skipped while a read is in flight). The numbers are compared only relative to each other (no fixed start value).
describe('useStaffQueue — read sequence (F-1) and fresh refresh (NR-1)', () => {
  type Held = { release: (rows: unknown) => void; fail: (e: unknown) => void };
  const holdRead = (): Held => {
    const h: Held = { release: () => undefined, fail: () => undefined };
    mockFetch.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          h.release = resolve as (rows: unknown) => void;
          h.fail = reject;
        }) as never,
    );
    return h;
  };

  it('F-1: one number per started read; readSeq = the read whose rows are shown; skipped in-flight ticks do not count; readStartedAt removed', async () => {
    const first = holdRead();
    const { result } = await mount(2000);
    expect(reads()).toBe(1);
    expect(result.current.readSeq).toBeNull(); // no good read yet
    const s1 = result.current.startedSeq();
    expect(typeof s1).toBe('number');
    expect('readStartedAt' in result.current).toBe(false);

    await advance(6_000); // ticks at 2000, 4000, 6000 find read 1 in flight: no read, no number
    expect(reads()).toBe(1);
    expect(result.current.startedSeq()).toBe(s1);

    await act(async () => {
      first.release(R1);
    });
    await flush();
    expect(result.current.rows).toEqual(R1);
    expect(result.current.readSeq).toBe(s1);
    expect(result.current.startedSeq()).toBe(s1);

    mockFetch.mockResolvedValueOnce(R2 as never);
    await advance(2_000); // t = 8000: read 2 starts and lands
    expect(reads()).toBe(2);
    expect(result.current.startedSeq()).toBe(s1 + 1);
    expect(result.current.readSeq).toBe(s1 + 1);
    expect(result.current.rows).toEqual(R2);

    // A refresh that reads counts too.
    await act(async () => {
      await result.current.refresh();
    });
    expect(reads()).toBe(3);
    expect(result.current.startedSeq()).toBe(s1 + 2);
    expect(result.current.readSeq).toBe(s1 + 2);
  });

  it('F-1: a failed read takes a number but keeps readSeq (and the rows) of the last good read', async () => {
    const { result } = await mount(2000);
    const s1 = result.current.readSeq;
    expect(s1).not.toBeNull();
    expect(result.current.startedSeq()).toBe(s1);

    mockFetch.mockRejectedValueOnce(new Error('read failed'));
    await advance(2_000);
    expect(reads()).toBe(2);
    expect(result.current.status).toBe('reconnecting');
    expect(result.current.startedSeq()).toBe((s1 as number) + 1);
    expect(result.current.readSeq).toBe(s1);
    expect(result.current.rows).toEqual(R1);

    await advance(2_000); // the next good read
    expect(result.current.readSeq).toBe((s1 as number) + 2);
  });

  it('NR-1: refresh({ fresh: true }) with nothing in flight → exactly one read; resolves after it, with its rows shown', async () => {
    const { result } = await mount(2000);
    expect(reads()).toBe(1);
    const before = result.current.startedSeq();
    mockFetch.mockResolvedValueOnce(R2 as never);
    await act(async () => {
      await result.current.refresh({ fresh: true });
    });
    expect(reads()).toBe(2);
    expect(result.current.startedSeq()).toBe(before + 1);
    expect(result.current.readSeq).toBe(before + 1);
    expect(result.current.rows).toEqual(R2);
    await flush();
    expect(reads()).toBe(2); // nothing queued behind it
  });

  it('NR-1: refresh({ fresh: true }) with a read held → no second request until it settles, then exactly one more; the promise waits for that one', async () => {
    const { result } = await mount(2000);
    expect(reads()).toBe(1);
    const held = holdRead();
    await advance(2_000); // t = 2000: read 2 starts and hangs
    expect(reads()).toBe(2);
    const heldSeq = result.current.startedSeq();

    let done = false;
    let p: Promise<void> = Promise.resolve();
    await act(async () => {
      p = result.current.refresh({ fresh: true }).then(() => {
        done = true;
      });
    });
    await flush();
    expect(reads()).toBe(2); // one read in flight: no second request
    expect(done).toBe(false);

    const follow = holdRead();
    await act(async () => {
      held.release(R1); // the held read settles (its rows predate the call)
    });
    await flush();
    expect(reads()).toBe(3); // exactly one more, at once (no poll wait)
    expect(result.current.startedSeq()).toBe(heldSeq + 1);
    expect(result.current.readSeq).toBe(heldSeq); // the held read's rows are shown meanwhile
    expect(done).toBe(false); // still waiting for the read that started after the call

    await act(async () => {
      follow.release(R2);
    });
    await act(async () => {
      await p;
    });
    expect(done).toBe(true);
    expect(result.current.readSeq).toBe(heldSeq + 1);
    expect(result.current.rows).toEqual(R2);
    await flush();
    expect(reads()).toBe(3); // no further read queued
  });

  it('NR-1: refresh({ fresh: true }) while the held read FAILS → still exactly one more read after it, and the promise waits for it', async () => {
    const { result } = await mount(2000);
    const held = holdRead();
    await advance(2_000);
    expect(reads()).toBe(2);

    let done = false;
    await act(async () => {
      void result.current.refresh({ fresh: true }).then(() => {
        done = true;
      });
    });
    await flush();
    expect(reads()).toBe(2);

    const follow = holdRead();
    await act(async () => {
      held.fail(new Error('read failed'));
    });
    await flush();
    expect(reads()).toBe(3);
    expect(done).toBe(false);
    await act(async () => {
      follow.release(R2);
    });
    await flush();
    expect(done).toBe(true);
    expect(result.current.rows).toEqual(R2);
  });

  it('plain refresh() while a read is in flight still skips: no extra read, now or after the held read settles; resolves without waiting', async () => {
    const { result } = await mount(2000);
    const held = holdRead();
    await advance(2_000);
    expect(reads()).toBe(2);

    let done = false;
    await act(async () => {
      void result.current.refresh().then(() => {
        done = true;
      });
    });
    await flush();
    expect(reads()).toBe(2);
    expect(done).toBe(true); // did not wait for the held read

    await act(async () => {
      held.release(R2);
    });
    await flush();
    expect(reads()).toBe(2); // nothing queued behind the held read
    await advance(1_999); // up to just before the next tick (t = 4000 − 1)
    expect(reads()).toBe(2);
  });
});
