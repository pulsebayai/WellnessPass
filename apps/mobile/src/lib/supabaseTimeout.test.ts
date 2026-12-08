// 04 B10d (A-48, D-53; spec API → Mobile network timeouts): the REAL shared client (`./supabase`, supabase-js 2.119.2)
// must bound every request through `global.fetch = timedFetch`. Only the edges are doubled: `./secureStorage` is an
// in-memory store and `globalThis.fetch` is a jest.fn whose requests never settle and ignore their signal (a
// black-holed link). Auto-refresh is stopped, so only the calls made here reach fetch. Every case asserts with
// "settled" flags after `jest.advanceTimersByTimeAsync`, so a red is an assertion failure, never a jest timeout.
// This file does not import `./timedFetch` (the limits are the spec's literal values), so S4 stays a guard.
// Order matters: S3 leaves an expired session in storage, so it runs last.
import { isAuthRetryableFetchError } from '@supabase/supabase-js';

jest.mock('./secureStorage', () => {
  const store = new Map<string, string>();
  return {
    mockStore: store,
    secureStorage: {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: async (key: string) => {
        store.delete(key);
      },
    },
  };
});
// The real client needs a key; supabase-js refuses an empty one.
jest.mock('./supabase', () => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://10.0.2.2:54321';
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-for-tests';
  return jest.requireActual('./supabase');
});

import { supabase } from './supabase';
import { loadMemberships } from './wallet';
import { createCheckInAttempt } from './checkin';

const { mockStore } = jest.requireMock('./secureStorage') as { mockStore: Map<string, string> };

type Call = { url: string; init: RequestInit | undefined };
let calls: Call[] = [];
const originalFetch = globalThis.fetch;

const urlOf = (input: unknown): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as { url?: string })?.url);
const callsTo = (part: string) => calls.filter((c) => c.url.includes(part));

/** Tracks how a promise settled without awaiting it. */
function track<T>(p: PromiseLike<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
  Promise.resolve(p).then(
    (value) => {
      state.settled = true;
      state.value = value;
    },
    (error: unknown) => {
      state.settled = true;
      state.error = error;
    },
  );
  return state;
}

/** Lets pending microtasks (token lookup, storage reads) run so the request reaches fetch, without moving the clock. */
const flush = async () => {
  for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(0);
};

beforeAll(async () => {
  await supabase.auth.initialize();
  await supabase.auth.stopAutoRefresh();
});

beforeEach(() => {
  jest.useFakeTimers();
  calls = [];
  globalThis.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    calls.push({ url: urlOf(input), init });
    return new Promise<Response>(() => undefined);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

describe('Supabase client request time limits (04 B10d, A-48 / D-53)', () => {
  it('S1 supabase.from("my_memberships").select("*") with a hanging fetch settles at 10 000 ms with data null, status 0, error.message "AbortError: Request timed out"; fetch called exactly once after 20 s more (no retry)', async () => {
    const r = track(supabase.from('my_memberships').select('*'));
    await flush();
    expect(callsTo('/rest/v1/my_memberships')).toHaveLength(1);

    await jest.advanceTimersByTimeAsync(9_999);
    expect(r.settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(r.settled).toBe(true);
    expect(r.error).toBeUndefined();
    const result = r.value as { data: unknown; status: number; error: { message: string } | null };
    expect(result.data).toBeNull();
    expect(result.status).toBe(0);
    expect(result.error?.message).toBe('AbortError: Request timed out');
    expect(callsTo('/rest/v1/my_memberships')[0]!.init?.signal?.aborted).toBe(true);

    // No postgrest-js retry of the GET.
    await jest.advanceTimersByTimeAsync(20_000);
    expect(callsTo('/rest/v1/my_memberships')).toHaveLength(1);
  });

  it('S2 loadMemberships() rejects after READ_TIMEOUT_MS', async () => {
    const r = track(loadMemberships());
    await flush();
    expect(callsTo('/rest/v1/my_memberships')).toHaveLength(1);

    await jest.advanceTimersByTimeAsync(9_999);
    expect(r.settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(r.settled).toBe(true);
    expect(r.error).toBeInstanceOf(Error);
    expect((r.error as Error).message).toBe('memberships_unavailable');
  });

  // Guard (green on arrival): characterization of D-48 through the real client. The check-in's own 15 s abort decides;
  // the wrapper's 20 s backstop must not change it.
  it('S4 guard createCheckInAttempt().submit(payload) with a hanging member-checkin fetch → pending at 14 999, { kind: "no_answer" } at 15 000; the fetch signal is aborted at 15 000; retry() sends a body with the same idempotencyKey', async () => {
    const attempt = createCheckInAttempt();
    const payload = {
      centerSlug: 'e2e-center',
      teaFlavorId: '11111111-0000-4000-8000-000000000001',
      surprise: false,
      temperatureId: '11111111-0000-4000-8000-000000000002',
      shakeId: '11111111-0000-4000-8000-000000000003',
    };
    const first = track(attempt.submit(payload));
    await flush();
    expect(callsTo('/functions/v1/member-checkin')).toHaveLength(1);
    const firstCall = callsTo('/functions/v1/member-checkin')[0]!;

    await jest.advanceTimersByTimeAsync(14_999);
    expect(first.settled).toBe(false);
    expect(firstCall.init?.signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(first.settled).toBe(true);
    expect(first.value).toEqual({ kind: 'no_answer' });
    expect(firstCall.init?.signal?.aborted).toBe(true);

    const second = track(attempt.retry());
    await flush();
    expect(callsTo('/functions/v1/member-checkin')).toHaveLength(2);
    const secondCall = callsTo('/functions/v1/member-checkin')[1]!;
    const key = (body: unknown) => (JSON.parse(String(body)) as { idempotencyKey: string }).idempotencyKey;
    expect(key(secondCall.init?.body)).toBe(key(firstCall.init?.body));
    await jest.advanceTimersByTimeAsync(15_000);
    expect(second.value).toEqual({ kind: 'no_answer' });
  });

  it('S3 expired stored session + hanging /auth/v1/token: getSession() settles by 31 s with an error for which isAuthRetryableFetchError is true; the stored session item is still in storage; no SIGNED_OUT event; ≤ 2 /token calls', async () => {
    const storageKey = (supabase.auth as unknown as { storageKey: string }).storageKey;
    const nowS = Math.floor(Date.now() / 1000);
    const stored = JSON.stringify({
      access_token: 'expired-access-token',
      refresh_token: 'refresh-token-for-tests',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: nowS - 3600,
      user: {
        id: '00000000-0000-4000-8000-000000000001',
        aud: 'authenticated',
        role: 'authenticated',
        email: 'u-00000000-0000-4000-8000-000000000001@users.wellnesspass.invalid',
        app_metadata: {},
        user_metadata: {},
        created_at: '2026-12-01T00:00:00.000Z',
      },
    });
    mockStore.set(storageKey, stored);
    const events: string[] = [];
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      events.push(event);
    });
    try {
      const r = track(supabase.auth.getSession());
      await flush();
      expect(callsTo('/auth/v1/token').length).toBeGreaterThanOrEqual(1);

      await jest.advanceTimersByTimeAsync(31_000);
      expect(r.settled).toBe(true);
      const result = r.value as { data: { session: unknown }; error: unknown } | undefined;
      expect(r.error).toBeUndefined();
      expect(result?.error).toBeTruthy();
      expect(isAuthRetryableFetchError(result?.error)).toBe(true);
      expect(mockStore.get(storageKey)).toBe(stored);
      expect(events).not.toContain('SIGNED_OUT');
      expect(callsTo('/auth/v1/token').length).toBeLessThanOrEqual(2);
    } finally {
      subscription.unsubscribe();
    }
  });
});
