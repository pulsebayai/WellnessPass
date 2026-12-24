// 14 S15a (single: session; ruling R31, reviewer S15 I-1; spec §5 "Session-user changes", T6 "S15 ruling tests").
// `useWebSessionGuard(onUserChange: (userId: string | null) => void): void`, web file `useWebSessionGuard.web.ts`
// (loaded by its explicit path: jest-expo resolves the native file):
//   - one `supabase.auth.onAuthStateChange` subscription per mounted hook; the callback is kept in a ref, so a re-render
//     with a new callback uses it without a second subscription; unsubscribed on unmount;
//   - `known` starts `undefined` and is set by INITIAL_SESSION to its user id (or null); a signed-out start
//     (INITIAL_SESSION null) calls `onUserChange(null)` once; a sign-out calls it with null once; a different user id
//     calls it with that id; TOKEN_REFRESHED / USER_UPDATED / a same-user SIGNED_IN never call;
//   - an event before INITIAL_SESSION (SIGNED_IN) never calls, a later SIGNED_OUT does;
//   - never reads a token and never navigates (the route decides what to do with the call).
// The supabase client is replaced by a stand-in that records subscriptions and lets the test emit auth events.
import { renderHook } from '@testing-library/react-native';
/* eslint-disable @typescript-eslint/no-require-imports -- the .web file is loaded by explicit path (jest resolves native) */

type MockSession = { user: { id: string } };
type MockCb = (event: string, session: MockSession | null) => void;

const mockSubs: { cb: MockCb; unsubscribe: jest.Mock }[] = [];
const mockOnAuthStateChange = jest.fn((cb: MockCb) => {
  const entry = { cb, unsubscribe: jest.fn(() => undefined) };
  entry.unsubscribe.mockImplementation(() => {
    const i = mockSubs.indexOf(entry);
    if (i >= 0) mockSubs.splice(i, 1);
  });
  mockSubs.push(entry);
  return { data: { subscription: { unsubscribe: entry.unsubscribe } } };
});
const mockGetSession = jest.fn(async () => ({ data: { session: null }, error: null }));
const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn() };

jest.mock('./supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (cb: MockCb) => mockOnAuthStateChange(cb),
      getSession: () => mockGetSession(),
    },
  },
}));
jest.mock('expo-router', () => ({ router: mockRouter, useRouter: () => mockRouter }));

/** Token reads on any session the test emits (the guard must never read one). */
let tokenReads = 0;
function session(id: string): MockSession {
  const s = { user: { id } } as MockSession & { access_token?: string; refresh_token?: string };
  for (const k of ['access_token', 'refresh_token'] as const) {
    Object.defineProperty(s, k, {
      enumerable: true,
      get: () => {
        tokenReads += 1;
        return 'test-token-not-real';
      },
    });
  }
  return s;
}
const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';

function emit(event: string, s: MockSession | null): void {
  for (const sub of [...mockSubs]) sub.cb(event, s);
}

type Hook = (onUserChange: (userId: string | null) => void) => void;
const loadWeb = (): Hook => (require('./useWebSessionGuard.web') as { useWebSessionGuard: Hook }).useWebSessionGuard;

beforeEach(() => {
  jest.clearAllMocks();
  mockSubs.length = 0;
  tokenReads = 0;
});

afterEach(() => {
  expect(tokenReads).toBe(0); // never reads a token
  expect(mockGetSession).not.toHaveBeenCalled();
  for (const fn of Object.values(mockRouter)) expect(fn).not.toHaveBeenCalled(); // never navigates
});

describe('14 S15a useWebSessionGuard.web — R31 (spec §5, T6)', () => {
  it('(1) INITIAL_SESSION for user A → no call; one subscription', async () => {
    const useWebSessionGuard = loadWeb();
    const cb = jest.fn();
    const h = await renderHook(() => useWebSessionGuard(cb));
    expect(mockOnAuthStateChange).toHaveBeenCalledTimes(1);
    emit('INITIAL_SESSION', session(A));
    expect(cb).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('(2) after A, SIGNED_OUT → cb(null) once; a second SIGNED_OUT → no second call', async () => {
    const useWebSessionGuard = loadWeb();
    const cb = jest.fn();
    const h = await renderHook(() => useWebSessionGuard(cb));
    emit('INITIAL_SESSION', session(A));
    emit('SIGNED_OUT', null);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenLastCalledWith(null);
    emit('SIGNED_OUT', null);
    expect(cb).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('(3) INITIAL_SESSION null (signed-out start) → cb(null) once', async () => {
    const useWebSessionGuard = loadWeb();
    const cb = jest.fn();
    const h = await renderHook(() => useWebSessionGuard(cb));
    emit('INITIAL_SESSION', null);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenLastCalledWith(null);
    emit('SIGNED_OUT', null);
    expect(cb).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('(4) TOKEN_REFRESHED, USER_UPDATED and SIGNED_IN for the same user A → no call', async () => {
    const useWebSessionGuard = loadWeb();
    const cb = jest.fn();
    const h = await renderHook(() => useWebSessionGuard(cb));
    emit('INITIAL_SESSION', session(A));
    for (const ev of ['TOKEN_REFRESHED', 'USER_UPDATED', 'SIGNED_IN', 'TOKEN_REFRESHED']) emit(ev, session(A));
    expect(cb).not.toHaveBeenCalled();
    await h.unmount();
  });

  it("(5) SIGNED_IN for user B after A → cb('B') once", async () => {
    const useWebSessionGuard = loadWeb();
    const cb = jest.fn();
    const h = await renderHook(() => useWebSessionGuard(cb));
    emit('INITIAL_SESSION', session(A));
    emit('SIGNED_IN', session(B));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenLastCalledWith(B);
    emit('TOKEN_REFRESHED', session(B));
    emit('SIGNED_IN', session(B));
    expect(cb).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('(6) SIGNED_IN before any INITIAL_SESSION → no call; then SIGNED_OUT → cb(null)', async () => {
    const useWebSessionGuard = loadWeb();
    const cb = jest.fn();
    const h = await renderHook(() => useWebSessionGuard(cb));
    emit('SIGNED_IN', session(A));
    expect(cb).not.toHaveBeenCalled();
    emit('SIGNED_OUT', null);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenLastCalledWith(null);
    await h.unmount();
  });

  it('(7) a re-render with a new callback uses it; onAuthStateChange is still called once', async () => {
    const useWebSessionGuard = loadWeb();
    const first = jest.fn();
    const second = jest.fn();
    const h = await renderHook(({ cb }: { cb: (u: string | null) => void }) => useWebSessionGuard(cb), {
      initialProps: { cb: first as (u: string | null) => void },
    });
    emit('INITIAL_SESSION', session(A));
    await h.rerender({ cb: second });
    emit('SIGNED_OUT', null);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenLastCalledWith(null);
    expect(mockOnAuthStateChange).toHaveBeenCalledTimes(1);
    expect(mockSubs).toHaveLength(1);
    await h.unmount();
  });

  it('(8) unmount calls unsubscribe; later events never call', async () => {
    const useWebSessionGuard = loadWeb();
    const cb = jest.fn();
    const h = await renderHook(() => useWebSessionGuard(cb));
    emit('INITIAL_SESSION', session(A));
    const unsubscribe = mockOnAuthStateChange.mock.results[0]!.value.data.subscription.unsubscribe as jest.Mock;
    await h.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(mockSubs).toHaveLength(0);
    emit('SIGNED_OUT', null);
    emit('SIGNED_IN', session(B));
    expect(cb).not.toHaveBeenCalled();
  });
});
