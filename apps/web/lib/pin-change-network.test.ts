// 02 step 34 follow-up (reviewer step 34 nit #2, owner 3 Dec): the web `pinChange` must map a 5xx answer from
// pin-change to `network` ("outcome unknown"), as the mobile client does (apps/mobile/src/lib/auth.ts: status >= 500
// → network). A 500 can arrive after complete_pin_change_checked already stored the new PIN (e.g. the post-mint
// re-check or session write failed), so "Something went wrong" (which keeps the temporary PIN on the Set-a-new-PIN
// step) invites a retry with the old temporary PIN that then counts as a wrong attempt. The changePin action must show
// the UNCONFIRMED notice ("We couldn't confirm your new PIN…") and go back to the sign-in step instead.
// Real pinChange with a stubbed global fetch; no network. Fixture phone +91 90000 00341 only; PINs are test values.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
}));

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./access')>()),
  probeAccess: vi.fn(),
  requireConsoleAccess: vi.fn(),
}));

import * as access from '@/lib/access';
import { pinChange } from './supabase-server';
import { changePin } from '../app/login/actions';

const PHONE_LOCAL = '9000000341';
const PHONE = '+919000000341';
const TEMP_PIN = '482915';
const NEW_PIN = '736184';
const UNCONFIRMED = "We couldn't confirm your new PIN. Sign in with your new PIN; if that fails, use your temporary PIN.";
const GENERIC = 'Something went wrong. Try again.';

const fetchMock = vi.fn<typeof fetch>();

function answer(status: number, body: unknown, contentType = 'application/json') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  fetchMock.mockResolvedValue(new Response(text, { status, headers: { 'content-type': contentType } }));
}

/** 5xx answers seen from the pin-change function or its gateway: JSON error bodies (our own 500 `error`, the edge
 * runtime's WORKER_LIMIT 546, a gateway JSON) and non-JSON bodies (HTML / plain text / empty). */
const FIVE_XX_JSON: [string, number, unknown][] = [
  ['500 {code:"error"} (function error after the change may be stored)', 500, { code: 'error' }],
  ['500 {code:"invalid"} (a 5xx status wins over any code in the body)', 500, { code: 'invalid' }],
  ['502 gateway JSON without a known code', 502, { message: 'Bad Gateway' }],
  ['503 JSON {code:"error"}', 503, { code: 'error' }],
  ['546 WORKER_LIMIT JSON', 546, { code: 'WORKER_LIMIT', message: 'Function failed due to not having enough compute resources' }],
];
const FIVE_XX_NON_JSON: [string, number, string, string][] = [
  ['500 plain text', 500, 'Internal Server Error', 'text/plain'],
  ['502 HTML', 502, '<html><body>Bad Gateway</body></html>', 'text/html'],
  ['546 empty body', 546, '', 'text/plain'],
];

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pinChange: 5xx → network (reviewer step 34 #2; mobile parity)', () => {
  for (const [label, status, body] of FIVE_XX_JSON) {
    it(`${label} → { ok: false, code: "network" }`, async () => {
      answer(status, body);
      await expect(pinChange(PHONE, TEMP_PIN, NEW_PIN)).resolves.toEqual({ ok: false, code: 'network' });
    });
  }

  for (const [label, status, body, type] of FIVE_XX_NON_JSON) {
    it(`${label} → { ok: false, code: "network" } [guard]`, async () => {
      answer(status, body, type);
      await expect(pinChange(PHONE, TEMP_PIN, NEW_PIN)).resolves.toEqual({ ok: false, code: 'network' });
    });
  }

  // 4xx answers keep their codes: the function decided, so the outcome is known.
  for (const [status, body, expected] of [
    [401, { code: 'invalid' }, { ok: false, code: 'invalid' }],
    [400, { code: 'weak_pin' }, { ok: false, code: 'weak_pin' }],
    [409, { code: 'not_required' }, { ok: false, code: 'not_required' }],
    [423, { code: 'locked', retryAfterMin: 12 }, { ok: false, code: 'locked', retryAfterMin: 12 }],
    [429, { code: 'rate_limited' }, { ok: false, code: 'rate_limited' }],
    [400, { code: 'something_new' }, { ok: false, code: 'error' }],
  ] as const) {
    it(`${status} ${JSON.stringify(body)} → ${JSON.stringify(expected)} [guard]`, async () => {
      answer(status, body);
      await expect(pinChange(PHONE, TEMP_PIN, NEW_PIN)).resolves.toEqual(expected);
    });
  }

  it('fetch rejects (timeout / connection lost) → network [guard]', async () => {
    fetchMock.mockRejectedValue(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    await expect(pinChange(PHONE, TEMP_PIN, NEW_PIN)).resolves.toEqual({ ok: false, code: 'network' });
  });
});

describe('changePin on a 5xx: UNCONFIRMED notice, not "Something went wrong" (reviewer step 34 #2)', () => {
  const input = { phone: PHONE_LOCAL, currentPin: TEMP_PIN, newPin: NEW_PIN };

  for (const [label, status, body] of FIVE_XX_JSON) {
    it(`${label} → back to sign-in with the UNCONFIRMED alert; no admission check, no session`, async () => {
      answer(status, body);
      const r = await changePin(input);
      expect(r).toEqual({ back: true, kind: 'alert', notice: UNCONFIRMED });
      expect(JSON.stringify(r)).not.toContain(GENERIC);
      expect(access.probeAccess).not.toHaveBeenCalled();
    });
  }

  it('502 HTML → UNCONFIRMED [guard]', async () => {
    answer(502, '<html>Bad Gateway</html>', 'text/html');
    await expect(changePin(input)).resolves.toEqual({ back: true, kind: 'alert', notice: UNCONFIRMED });
  });

  it('500 response: neither PIN nor the phone appears in the result [guard]', async () => {
    answer(500, { code: 'error' });
    const r = JSON.stringify(await changePin(input));
    for (const secret of [TEMP_PIN, NEW_PIN, PHONE, PHONE_LOCAL]) expect(r).not.toContain(secret);
  });

  it('429 {code:"rate_limited"} keeps the Set-a-new-PIN step (not UNCONFIRMED) [guard]', async () => {
    answer(429, { code: 'rate_limited' });
    const r = await changePin(input);
    expect(r).not.toHaveProperty('back');
    expect(r).toHaveProperty('error');
  });
});
