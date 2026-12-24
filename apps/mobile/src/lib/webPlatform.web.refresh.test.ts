// 14 S15b (single: session, idle watcher; ruling R33, reviewer S15 N-1; spec §6.3 "R33 refresh takeover", T6 "S15
// ruling tests"). New file with its own supabase/auth stand-in: the S10 mock in `webPlatform.web.test.ts` is not edited.
// Why: auth-js 2.119.2 stops its auto-refresh ticker while the tab is hidden and restarts it from its own
// `visibilitychange` listener on window. When our capture listener signs out on a visible return it calls
// `stopImmediatePropagation()`, so auth-js never sees that event and its ticker stays stopped for the next sign-in.
// Contract (plan S15b, spec §6.3 R33):
//   - `let refreshOwned = false;` becomes true in `onVisibility` when `check()` returned true and the event was stopped;
//   - from then on: `SIGNED_IN` while `document.visibilityState === 'visible'` → `supabase.auth.startAutoRefresh()`
//     (`void … .catch(() => undefined)`); in `onVisibility` with `refreshOwned && sessionUserId`: hidden →
//     `stopAutoRefresh()`, visible and `check()` false → `startAutoRefresh()` (both `.catch`); the visible sign-out path
//     is unchanged (event stopped, no start);
//   - without a stopped event nothing changes (auth-js stays in charge: never a start or stop call from the watcher).
// Clock: jest modern fake timers; the tab "sleeps" by `setSystemTime` (no timer fires), as in the S10 hidden-tab case.
// jest-expo resolves native files, so the `.web` file is loaded by its explicit path. DOM = webGlobals `dom: true`.
import { installWebGlobals, type WebGlobals } from '../test-utils/webGlobals';
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

type MockSession = { user: { id: string }; access_token: string };
type MockAuthCb = (event: string, session: MockSession | null) => void;
type MockResult = { data: unknown; error: unknown };

const mockAuthState: { subs: MockAuthCb[]; roleAnswer: () => Promise<MockResult> } = {
  subs: [],
  roleAnswer: async () => ({ data: [], error: null }),
};
const mockStartAutoRefresh = jest.fn(async () => undefined);
const mockStopAutoRefresh = jest.fn(async () => undefined);

function mockEmit(event: string, session: MockSession | null): void {
  for (const cb of [...mockAuthState.subs]) cb(event, session);
}

function mockFrom() {
  let result: Promise<MockResult> | null = null;
  const run = () => (result ??= mockAuthState.roleAnswer());
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'in', 'limit', 'eq', 'order', 'abortSignal', 'maybeSingle']) q[method] = () => q;
  q.then = (ok: (v: MockResult) => unknown, bad?: (e: unknown) => unknown) => run().then(ok, bad);
  return q;
}

const mockSignOutLocal = jest.fn(async () => {
  await Promise.resolve();
  mockEmit('SIGNED_OUT', null);
});

jest.mock('./supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (cb: MockAuthCb) => {
        mockAuthState.subs.push(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                mockAuthState.subs = mockAuthState.subs.filter((f) => f !== cb);
              },
            },
          },
        };
      },
      getSession: async () => ({ data: { session: null }, error: null }),
      signOut: async () => ({ error: null }),
      startAutoRefresh: () => mockStartAutoRefresh(),
      stopAutoRefresh: () => mockStopAutoRefresh(),
    },
    from: () => mockFrom(),
  },
}));
jest.mock('./auth', () => ({ signOutLocal: () => mockSignOutLocal() }));

type Mod = { installWebPlatform: () => unknown; takeSignOutReason: () => 'idle' | 'user' | null };
function loadWeb(): Mod {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require('./webPlatform.web');
  });
  return mod as unknown as Mod;
}

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 24, 4, 30, 0); // 10:00 IST
const STAFF_A: MockSession = { user: { id: '00000000-0000-4000-8000-0000000000a1' }, access_token: 'test-token-a' };
const staffRows = async (): Promise<MockResult> => ({ data: [{ role: 'staff' }], error: null });
const memberRows = async (): Promise<MockResult> => ({ data: [], error: null });

let web: WebGlobals;
const g = globalThis as Record<string, unknown>;

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const input = () => web.windowEvents.dispatch('pointerdown', { key: 'a' });
/** Sets document.visibilityState and dispatches visibilitychange through the window listeners (where the watcher's
 *  capture listener sits); returns the event's stopImmediatePropagation spy. */
function setVisible(v: boolean): jest.Mock {
  const stop = jest.fn();
  web.dom!.document.visibilityState = v ? 'visible' : 'hidden';
  web.windowEvents.dispatch('visibilitychange', { stopImmediatePropagation: stop, stopPropagation: jest.fn() });
  return stop;
}
const refreshCalls = () => mockStartAutoRefresh.mock.calls.length + mockStopAutoRefresh.mock.calls.length;

/** Install, one pointerdown at T0, then INITIAL_SESSION for `session` with the role read settled. */
async function start(answer: () => Promise<MockResult>, session: MockSession | null = STAFF_A): Promise<Mod> {
  mockAuthState.roleAnswer = answer;
  const mod = loadWeb();
  mod.installWebPlatform();
  input();
  mockEmit('INITIAL_SESSION', session);
  await flush();
  return mod;
}

/** A staff tab hidden at T0 + 1 min returns at T0 + 31 min: the watcher signs out inside the visibility event and
 *  stops it (the takeover trigger). Returns the stop spy of that event. */
async function takeover(): Promise<jest.Mock> {
  await start(staffRows);
  jest.setSystemTime(T0 + MIN);
  setVisible(false);
  jest.setSystemTime(T0 + 31 * MIN);
  const stopped = setVisible(true);
  await flush();
  return stopped;
}

/** A fresh sign-in after the takeover: real input first (else the stale T0 input would sign out again), then
 *  SIGNED_IN and the role read settled. */
async function signInAgain(): Promise<void> {
  input();
  mockEmit('SIGNED_IN', STAFF_A);
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers({
    now: T0,
    doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'requestAnimationFrame', 'cancelAnimationFrame'],
  });
  jest.clearAllMocks();
  mockStartAutoRefresh.mockImplementation(async () => undefined);
  mockStopAutoRefresh.mockImplementation(async () => undefined);
  mockAuthState.subs = [];
  mockAuthState.roleAnswer = memberRows;
  delete g.__wpBooted;
  web = installWebGlobals({ dom: true });
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  mockAuthState.subs = [];
  web.restore();
  delete g.__wpBooted;
});

describe('14 S15b webPlatform.web — R33 refresh takeover after a stopped visibility event (spec §6.3, T6)', () => {
  it('(1) no stopped event: SIGNED_IN while visible and hide/show never call startAutoRefresh or stopAutoRefresh', async () => {
    await start(staffRows);
    mockEmit('SIGNED_IN', STAFF_A);
    await flush();
    setVisible(false);
    jest.setSystemTime(T0 + 10 * MIN);
    const stopped = setVisible(true); // within the limit: no sign-out, event not stopped
    await flush();
    expect(stopped).not.toHaveBeenCalled();
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    expect(refreshCalls()).toBe(0);

    // A member returning after 31 min: check() is false, nothing stopped, auth-js stays in charge.
    jest.clearAllTimers();
    mockAuthState.subs = [];
    web.restore();
    web = installWebGlobals({ dom: true });
    jest.setSystemTime(T0);
    await start(memberRows);
    setVisible(false);
    jest.setSystemTime(T0 + 31 * MIN);
    const memberStopped = setVisible(true);
    mockEmit('SIGNED_IN', STAFF_A);
    await flush();
    expect(memberStopped).not.toHaveBeenCalled();
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    expect(refreshCalls()).toBe(0);
  });

  it('(2) staff hidden > 30 min then visible → sign-out with the event stopped; a later visible SIGNED_IN → startAutoRefresh once', async () => {
    const stopped = await takeover();
    expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(mockStartAutoRefresh).not.toHaveBeenCalled(); // the visible sign-out path itself starts nothing

    await signInAgain();
    expect(mockStartAutoRefresh).toHaveBeenCalledTimes(1);
    expect(mockStopAutoRefresh).not.toHaveBeenCalled();
  });

  it('(3) after the takeover: hidden → stop once; visible within the limit → start once; visible past the limit → sign-out path, no start', async () => {
    await takeover();
    await signInAgain();
    mockStartAutoRefresh.mockClear();
    mockStopAutoRefresh.mockClear();
    const back = Date.now();

    setVisible(false);
    await flush();
    expect(mockStopAutoRefresh).toHaveBeenCalledTimes(1);
    expect(mockStartAutoRefresh).not.toHaveBeenCalled();

    jest.setSystemTime(back + 5 * MIN);
    const within = setVisible(true);
    await flush();
    expect(within).not.toHaveBeenCalled();
    expect(mockSignOutLocal).toHaveBeenCalledTimes(1); // only the takeover's
    expect(mockStartAutoRefresh).toHaveBeenCalledTimes(1);
    expect(mockStopAutoRefresh).toHaveBeenCalledTimes(1);

    setVisible(false);
    await flush();
    expect(mockStopAutoRefresh).toHaveBeenCalledTimes(2);
    mockStartAutoRefresh.mockClear();
    jest.setSystemTime(back + 40 * MIN); // the tab slept again: 35 min since the last input
    const past = setVisible(true);
    await flush();
    expect(mockSignOutLocal).toHaveBeenCalledTimes(2);
    expect(past).toHaveBeenCalledTimes(1);
    expect(mockStartAutoRefresh).not.toHaveBeenCalled();
  });

  it('(4) after the takeover, SIGNED_IN while hidden → no call; the next visible → start once', async () => {
    await takeover();
    setVisible(false); // signed out: nothing to manage
    await flush();
    await signInAgain(); // while hidden
    expect(refreshCalls()).toBe(0);

    const shown = setVisible(true);
    await flush();
    expect(shown).not.toHaveBeenCalled();
    expect(mockStartAutoRefresh).toHaveBeenCalledTimes(1);
    expect(mockStopAutoRefresh).not.toHaveBeenCalled();
  });

  it('(5) signed out after the takeover: hide/show call neither start nor stop', async () => {
    await takeover();
    setVisible(false);
    jest.setSystemTime(Date.now() + 2 * MIN);
    setVisible(true);
    await flush();
    expect(refreshCalls()).toBe(0);

    // Signed in again, then signed out by another path (another tab): hide/show still call neither.
    await signInAgain();
    mockStartAutoRefresh.mockClear();
    mockStopAutoRefresh.mockClear();
    mockEmit('SIGNED_OUT', null);
    await flush();
    setVisible(false);
    jest.setSystemTime(Date.now() + 2 * MIN);
    setVisible(true);
    await flush();
    expect(refreshCalls()).toBe(0);
  });

  it('(6) a rejecting startAutoRefresh or stopAutoRefresh is swallowed (no throw, no unhandled rejection)', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      mockStartAutoRefresh.mockImplementation(async () => {
        throw new Error('start refused');
      });
      mockStopAutoRefresh.mockImplementation(async () => {
        throw new Error('stop refused');
      });
      await takeover();
      expect(() => {
        input();
        mockEmit('SIGNED_IN', STAFF_A);
      }).not.toThrow();
      await flush();
      expect(() => setVisible(false)).not.toThrow();
      await flush();
      jest.setSystemTime(Date.now() + MIN);
      expect(() => setVisible(true)).not.toThrow();
      await flush();
      await new Promise<void>((r) => setImmediate(r));
      await new Promise<void>((r) => setImmediate(r));
      expect(mockStartAutoRefresh).toHaveBeenCalledTimes(2); // SIGNED_IN + visible within the limit
      expect(mockStopAutoRefresh).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
