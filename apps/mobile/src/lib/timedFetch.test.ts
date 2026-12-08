// 04 B10d (A-48, D-53; spec API → Mobile network timeouts). `lib/timedFetch.ts` bounds every request the shared
// Supabase client makes, by URL class: `/functions/v1/` → FUNCTION_TIMEOUT_MS (CHECKIN_TIMEOUT_MS + 5 000),
// `/auth/v1/` → AUTH_TIMEOUT_MS (15 000), `/rest/v1/` → READ_TIMEOUT_MS (10 000), other → DEFAULT_TIMEOUT_MS (15 000).
// It combines the caller's signal by hand (no AbortSignal.timeout/any), REJECTS with an Error named 'AbortError'
// ("Request timed out" / "Request aborted"), never resolves with a synthetic Response, passes the base's Response and
// errors through unchanged, settles once and leaves no timer and no caller listener behind.
// Jest fake timers drive every limit; "settled" flags (not awaited promises) keep a red an assertion failure.
import { CHECKIN_TIMEOUT_MS } from '@wp/domain';
import {
  AUTH_TIMEOUT_MS,
  createTimedFetch,
  DEFAULT_TIMEOUT_MS,
  FUNCTION_TIMEOUT_MS,
  READ_TIMEOUT_MS,
  timeoutFor,
} from './timedFetch';

const BASE = 'http://10.0.2.2:54321';
const REST_URL = `${BASE}/rest/v1/my_memberships?select=*`;
const AUTH_URL = `${BASE}/auth/v1/token?grant_type=refresh_token`;
const FUNCTION_URL = `${BASE}/functions/v1/member-checkin`;

type Call = { input: unknown; init: RequestInit | undefined };

/** A base fetch whose requests never settle and ignore their signal (a black-holed link). */
function hangingBase() {
  const calls: Call[] = [];
  const base = jest.fn((input: unknown, init?: RequestInit) => {
    calls.push({ input, init });
    return new Promise<Response>(() => undefined);
  });
  return { base, calls };
}

/** Tracks how a promise settled without awaiting it. */
function track<T>(p: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
  p.then(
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

const flush = async () => {
  await jest.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('timedFetch (04 B10d, A-48 / D-53)', () => {
  it('T1 timeoutFor: …/functions/v1/x → 20000, …/auth/v1/token → 15000, …/rest/v1/my_memberships → 10000, other → 15000; FUNCTION_TIMEOUT_MS === CHECKIN_TIMEOUT_MS + 5000; READ_TIMEOUT_MS < CHECKIN_TIMEOUT_MS', () => {
    expect(timeoutFor(`${BASE}/functions/v1/x`)).toBe(20_000);
    expect(timeoutFor(`${BASE}/auth/v1/token`)).toBe(15_000);
    expect(timeoutFor(`${BASE}/rest/v1/my_memberships`)).toBe(10_000);
    expect(timeoutFor(`${BASE}/storage/v1/object/x`)).toBe(15_000);
    expect(timeoutFor('https://example.test/other')).toBe(15_000);
    expect(READ_TIMEOUT_MS).toBe(10_000);
    expect(AUTH_TIMEOUT_MS).toBe(15_000);
    expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
    expect(FUNCTION_TIMEOUT_MS).toBe(CHECKIN_TIMEOUT_MS + 5_000);
    expect(READ_TIMEOUT_MS).toBeLessThan(CHECKIN_TIMEOUT_MS);
  });

  it('T2 hanging read whose base ignores its signal: pending at 9 999 ms, rejects at 10 000 ms with name AbortError + message "Request timed out"; base signal aborted', async () => {
    const { base, calls } = hangingBase();
    const timed = createTimedFetch(() => base as unknown as typeof fetch);
    const r = track(timed(REST_URL, { method: 'GET' }));
    await flush();
    expect(base).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(9_999);
    expect(r.settled).toBe(false);
    expect(calls[0]!.init?.signal?.aborted).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    expect(r.settled).toBe(true);
    expect(r.value).toBeUndefined();
    expect(r.error).toBeInstanceOf(Error);
    expect((r.error as Error).name).toBe('AbortError');
    expect((r.error as Error).message).toBe('Request timed out');
    expect(calls[0]!.init?.signal?.aborted).toBe(true);
    expect(base).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('T3 hanging auth / functions URL rejects at 15 000 / 20 000, not before', async () => {
    const { base } = hangingBase();
    const timed = createTimedFetch(() => base as unknown as typeof fetch);
    const authCall = track(timed(AUTH_URL, { method: 'POST' }));
    const fnCall = track(timed(FUNCTION_URL, { method: 'POST' }));
    await flush();
    expect(base).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(14_999);
    expect(authCall.settled).toBe(false);
    expect(fnCall.settled).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    expect(authCall.settled).toBe(true);
    expect((authCall.error as Error).name).toBe('AbortError');
    expect((authCall.error as Error).message).toBe('Request timed out');
    expect(fnCall.settled).toBe(false);

    await jest.advanceTimersByTimeAsync(4_999);
    expect(fnCall.settled).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    expect(fnCall.settled).toBe(true);
    expect((fnCall.error as Error).name).toBe('AbortError');
    expect((fnCall.error as Error).message).toBe('Request timed out');
  });

  it('T4 caller signal aborted at 3 000 ms → rejects AbortError "Request aborted" at once; base signal aborted; jest.getTimerCount() === 0', async () => {
    const { base, calls } = hangingBase();
    const timed = createTimedFetch(() => base as unknown as typeof fetch);
    const caller = new AbortController();
    const r = track(timed(FUNCTION_URL, { method: 'POST', signal: caller.signal }));
    await flush();
    expect(base).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(3_000);
    expect(r.settled).toBe(false);
    caller.abort();
    await flush();

    expect(r.settled).toBe(true);
    expect((r.error as Error).name).toBe('AbortError');
    expect((r.error as Error).message).toBe('Request aborted');
    expect(calls[0]!.init?.signal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('T5 already-aborted caller signal → rejects, base never called', async () => {
    const { base } = hangingBase();
    const timed = createTimedFetch(() => base as unknown as typeof fetch);
    const caller = new AbortController();
    caller.abort();
    const r = track(timed(REST_URL, { signal: caller.signal }));
    await flush();

    expect(r.settled).toBe(true);
    expect((r.error as Error).name).toBe('AbortError');
    expect((r.error as Error).message).toBe('Request aborted');
    expect(base).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('T6 response before the limit → resolves with the same Response object; no timer left; caller listener removed (removeEventListener called with the added handler)', async () => {
    const response = { ok: true, status: 200 } as unknown as Response;
    let answer: (r: Response) => void = () => undefined;
    const base = jest.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    const timed = createTimedFetch(() => base as unknown as typeof fetch);
    const caller = new AbortController();
    const add = jest.spyOn(caller.signal, 'addEventListener');
    const remove = jest.spyOn(caller.signal, 'removeEventListener');

    const r = track(timed(REST_URL, { signal: caller.signal }));
    await flush();
    expect(base).toHaveBeenCalledTimes(1);
    const abortAdds = add.mock.calls.filter(([type]) => type === 'abort');
    expect(abortAdds).toHaveLength(1);
    const handler = abortAdds[0]![1];

    await jest.advanceTimersByTimeAsync(2_000);
    answer(response);
    await flush();

    expect(r.settled).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.value).toBe(response);
    expect(jest.getTimerCount()).toBe(0);
    expect(remove.mock.calls.some(([type, h]) => type === 'abort' && h === handler)).toBe(true);

    // Nothing fires later: the limit passes and the caller aborts without effect.
    await jest.advanceTimersByTimeAsync(20_000);
    caller.abort();
    await flush();
    expect(r.value).toBe(response);
    expect(r.error).toBeUndefined();
  });

  it('T7 base rejection (TypeError "Network request failed") passes through unchanged (same error object)', async () => {
    const failure = new TypeError('Network request failed');
    const base = jest.fn(() => Promise.reject(failure));
    const timed = createTimedFetch(() => base as unknown as typeof fetch);
    const r = track(timed(AUTH_URL, { method: 'POST' }));
    await flush();

    expect(r.settled).toBe(true);
    expect(r.error).toBe(failure);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("T8 method, headers, body forwarded unchanged; base gets a signal that is not the caller's", async () => {
    const { base, calls } = hangingBase();
    const timed = createTimedFetch(() => base as unknown as typeof fetch);
    const caller = new AbortController();
    const headers = { apikey: 'anon', 'Content-Type': 'application/json', 'x-region': 'ap-south-1' };
    const body = JSON.stringify({ idempotencyKey: '11111111-0000-4000-8000-000000000001', centerSlug: 'e2e-center' });
    track(timed(FUNCTION_URL, { method: 'POST', headers, body, signal: caller.signal, cache: 'no-store' }));
    await flush();

    expect(base).toHaveBeenCalledTimes(1);
    expect(calls[0]!.input).toBe(FUNCTION_URL);
    const init = calls[0]!.init!;
    expect(init.method).toBe('POST');
    expect(init.headers).toBe(headers);
    expect(init.body).toBe(body);
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBeDefined();
    expect(init.signal).not.toBe(caller.signal);
    expect(init.signal!.aborted).toBe(false);
  });

  it('T9 URL object and Request-like { url } inputs select the right limit', async () => {
    const { base, calls } = hangingBase();
    const timed = createTimedFetch(() => base as unknown as typeof fetch);
    const viaUrl = track(timed(new URL(REST_URL) as unknown as RequestInfo));
    const viaRequest = track(timed({ url: FUNCTION_URL } as unknown as RequestInfo));
    await flush();
    expect(base).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(9_999);
    expect(viaUrl.settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(viaUrl.settled).toBe(true);
    expect((viaUrl.error as Error).message).toBe('Request timed out');
    expect(viaRequest.settled).toBe(false);

    await jest.advanceTimersByTimeAsync(9_999);
    expect(viaRequest.settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(viaRequest.settled).toBe(true);
    expect((viaRequest.error as Error).name).toBe('AbortError');
    expect(calls[0]!.init?.signal?.aborted).toBe(true);
    expect(calls[1]!.init?.signal?.aborted).toBe(true);
  });

  it('T10 getBase resolved per call: replacing globalThis.fetch after createTimedFetch() is honoured', async () => {
    const original = globalThis.fetch;
    try {
      const timed = createTimedFetch();
      const first = { ok: true, status: 200, tag: 'first' } as unknown as Response;
      const second = { ok: true, status: 200, tag: 'second' } as unknown as Response;
      const fetchA = jest.fn(() => Promise.resolve(first));
      const fetchB = jest.fn(() => Promise.resolve(second));

      globalThis.fetch = fetchA as unknown as typeof fetch;
      const a = track(timed(REST_URL));
      await flush();
      globalThis.fetch = fetchB as unknown as typeof fetch;
      const b = track(timed(REST_URL));
      await flush();

      expect(fetchA).toHaveBeenCalledTimes(1);
      expect(fetchB).toHaveBeenCalledTimes(1);
      expect(a.value).toBe(first);
      expect(b.value).toBe(second);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });
});
