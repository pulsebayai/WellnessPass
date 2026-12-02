// 02 step 1 — characterization of 01's signInWithPin status mapping (expected GREEN on 01 code).
// No 403 case on purpose: step 30 maps 403 pin_change_required; pinning today's 403 → 'error' here
// would force an unapproved test change later.
import { signInWithPin } from './auth';
import { supabase } from './supabase';

jest.mock('./supabase', () => ({
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon-key',
  supabase: { auth: { setSession: jest.fn(), signOut: jest.fn() } },
}));

const setSession = supabase.auth.setSession as unknown as jest.Mock;
const fetchMock = jest.fn();
const PHONE = '+919000000001';
const PIN = '482915';

const reply = (status: number, body: unknown) =>
  fetchMock.mockResolvedValueOnce({ ok: status >= 200 && status < 300, status, json: async () => body });

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  setSession.mockResolvedValue({ data: {}, error: null });
});

describe('signInWithPin (01 characterization)', () => {
  it('200 → {ok:true} and setSession called with both tokens', async () => {
    reply(200, { access_token: 'at-1', refresh_token: 'rt-1' });
    await expect(signInWithPin(PHONE, PIN)).resolves.toEqual({ ok: true });
    expect(setSession).toHaveBeenCalledWith({ access_token: 'at-1', refresh_token: 'rt-1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://fake.test/functions/v1/pin-login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ phone: PHONE, pin: PIN });
  });

  it('401 invalid → invalid', async () => {
    reply(401, { code: 'invalid' });
    await expect(signInWithPin(PHONE, PIN)).resolves.toEqual({ ok: false, code: 'invalid' });
    expect(setSession).not.toHaveBeenCalled();
  });

  it('400 invalid_request → invalid', async () => {
    reply(400, { code: 'invalid_request' });
    await expect(signInWithPin(PHONE, PIN)).resolves.toEqual({ ok: false, code: 'invalid' });
    expect(setSession).not.toHaveBeenCalled();
  });

  it('423 → locked + retryAfterMin', async () => {
    reply(423, { code: 'locked', retryAfterMin: 12 });
    await expect(signInWithPin(PHONE, PIN)).resolves.toEqual({ ok: false, code: 'locked', retryAfterMin: 12 });
    expect(setSession).not.toHaveBeenCalled();
  });

  it('429 → rate_limited', async () => {
    reply(429, { code: 'rate_limited' });
    await expect(signInWithPin(PHONE, PIN)).resolves.toEqual({ ok: false, code: 'rate_limited' });
    expect(setSession).not.toHaveBeenCalled();
  });

  it('fetch rejects or aborts → error', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(signInWithPin(PHONE, PIN)).resolves.toEqual({ ok: false, code: 'error' });

    // Abort: the request never answers; the 15 s client timeout aborts it.
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementationOnce(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
          }),
      );
      const pending = signInWithPin(PHONE, PIN);
      await jest.advanceTimersByTimeAsync(15_000);
      await expect(pending).resolves.toEqual({ ok: false, code: 'error' });
    } finally {
      jest.useRealTimers();
    }
    expect(setSession).not.toHaveBeenCalled();
  });

  it('setSession error → error', async () => {
    reply(200, { access_token: 'at-2', refresh_token: 'rt-2' });
    setSession.mockResolvedValueOnce({ data: {}, error: { message: 'invalid refresh token' } });
    await expect(signInWithPin(PHONE, PIN)).resolves.toEqual({ ok: false, code: 'error' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 02 step 30 (AC-29, AC-13 client mapping): added cases; the 7 characterization cases above are unchanged.
describe('signInWithPin: temporary PIN (02)', () => {
  it('403 pin_change_required → pin_change_required, no session', async () => {
    reply(403, { code: 'pin_change_required' });
    await expect(signInWithPin(PHONE, PIN)).resolves.toEqual({ ok: false, code: 'pin_change_required' });
    expect(setSession).not.toHaveBeenCalled();
  });
});

describe('changePinAndSignIn (02)', () => {
  const TEMP = '739146';
  const NEW = '593017';

  it('200 → {ok:true}, setSession with both tokens; POST {phone, currentPin, newPin} to pin-change', async () => {
    reply(200, { access_token: 'at-3', refresh_token: 'rt-3', expires_at: 1_900_000_000 });
    await expect(changePinAndSignIn(PHONE, TEMP, NEW)).resolves.toEqual({ ok: true });
    expect(setSession).toHaveBeenCalledWith({ access_token: 'at-3', refresh_token: 'rt-3' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://fake.test/functions/v1/pin-change');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'content-type': 'application/json', apikey: 'anon-key' });
    expect(JSON.parse(String(init.body))).toEqual({ phone: PHONE, currentPin: TEMP, newPin: NEW });
  });

  it.each([
    [400, { code: 'weak_pin' }, { ok: false, code: 'weak_pin' }],
    [400, { code: 'same_as_temporary' }, { ok: false, code: 'same_as_temporary' }],
    [401, { code: 'invalid' }, { ok: false, code: 'invalid' }],
    [409, { code: 'not_required' }, { ok: false, code: 'not_required' }],
    [423, { code: 'locked', retryAfterMin: 9 }, { ok: false, code: 'locked', retryAfterMin: 9 }],
    [429, { code: 'rate_limited' }, { ok: false, code: 'rate_limited' }],
  ])('%i %j → mapped, no session', async (status, body, expected) => {
    reply(status, body);
    await expect(changePinAndSignIn(PHONE, TEMP, NEW)).resolves.toEqual(expected);
    expect(setSession).not.toHaveBeenCalled();
  });
});

// Added import (kept at the end so the lines above stay unchanged; imports are hoisted).
import { changePinAndSignIn } from './auth';

// ---------------------------------------------------------------------------------------------------------------
// 02 step 30 follow-up (added): outcome unknown → 'network', never 'error'. The PIN may already be changed on the
// server, so the screen must show the network copy ("Sign in with your new PIN; if that fails, use your temporary
// PIN."), not "Something went wrong". Contract: {ok:false, code:'network'}; no session is written.
describe('changePinAndSignIn: outcome unknown → network (02)', () => {
  const TEMP = '739146';
  const NEW = '593017';
  const NETWORK = { ok: false, code: 'network' };

  it('fetch rejects (network lost) → network', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(changePinAndSignIn(PHONE, TEMP, NEW)).resolves.toEqual(NETWORK);
    expect(setSession).not.toHaveBeenCalled();
  });

  it('request aborted (AbortError, e.g. client timeout) → network', async () => {
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    await expect(changePinAndSignIn(PHONE, TEMP, NEW)).resolves.toEqual(NETWORK);
    expect(setSession).not.toHaveBeenCalled();
  });

  it('200 without tokens → network, setSession not called', async () => {
    reply(200, {});
    await expect(changePinAndSignIn(PHONE, TEMP, NEW)).resolves.toEqual(NETWORK);
    expect(setSession).not.toHaveBeenCalled();
  });

  it('200 with a non-JSON body → network, setSession not called', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON at position 0');
      },
    });
    await expect(changePinAndSignIn(PHONE, TEMP, NEW)).resolves.toEqual(NETWORK);
    expect(setSession).not.toHaveBeenCalled();
  });
});
