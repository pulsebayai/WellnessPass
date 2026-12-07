// 04 B3 (AC-24, UX-AC-10 data layer; D-48; spec API `member-checkin`, UX §0 Idempotency + §6).
// `createCheckInAttempt()` → { submit(payload), retry(), reset() } is one order attempt on the Order screen:
//   - the idempotency key is made on the FIRST submit and frozen together with the payload;
//   - no answer (network error, no reply within CHECKIN_TIMEOUT_MS = 15 s, 5xx) → retry() resends the SAME key and
//     the SAME payload;
//   - any definite answer (2xx, 4xx) or reset() ("Change order") drops the key: the next submit makes a new one;
//   - while a request is in flight, a second submit/retry sends nothing (one request, UX-AC-9);
//   - the call is `supabase.functions.invoke('member-checkin', { body, region: 'ap-south-1' })`, the body holding every
//     request key explicitly (`teaFlavorId: null` when `surprise`), because the server hashes the body as sent.
// `supabase.functions.invoke` is a test double that behaves like supabase-js 2.119.2: 2xx → { data, error: null };
// non-2xx → { data: null, error: FunctionsHttpError(Response) } (the JSON body is read from `error.context`);
// network → { data: null, error: FunctionsFetchError }. A pending request settles as a network error when its
// `signal` aborts or its `timeout` option elapses, so any of the usual 15 s timeout mechanisms works with fake timers.
// The result's own shape is the builder's; these cases assert only that submit/retry resolve (never reject), that a
// definite answer's server body is carried in the result (searched anywhere inside it) and that a no-answer result
// carries no accepted visit.
import { CHECKIN_TIMEOUT_MS } from '@wp/domain';
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';

type InvokeOptions = { body?: unknown; region?: string; signal?: AbortSignal; timeout?: number; method?: string };
type InvokeReply = { data: unknown; error: unknown };
type Pending = { resolve: (r: InvokeReply) => void; options: InvokeOptions };

const mockInvoke = jest.fn<Promise<InvokeReply>, [string, InvokeOptions?]>();

jest.mock('./supabase', () => ({
  supabase: {
    functions: { invoke: (...args: [string, InvokeOptions?]) => mockInvoke(...args) },
    from: () => {
      throw new Error('check-in must not read tables');
    },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));

import { createCheckInAttempt } from './checkin';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FLAVOR = '11111111-0000-4000-8000-000000000001';
const TEMP = '11111111-0000-4000-8000-000000000002';
const SHAKE = '11111111-0000-4000-8000-000000000003';
const OTHER_SHAKE = '11111111-0000-4000-8000-000000000004';

const PAYLOAD = {
  centerSlug: 'e2e-center',
  teaFlavorId: FLAVOR,
  surprise: false,
  temperatureId: TEMP,
  shakeId: SHAKE,
  scanToSubmitMs: 4200,
};
const SURPRISE_PAYLOAD = { ...PAYLOAD, teaFlavorId: null, surprise: true };
const REQUEST_KEYS = ['centerSlug', 'idempotencyKey', 'shakeId', 'surprise', 'teaFlavorId', 'temperatureId'];

const OK_BODY = {
  ok: true,
  visitId: '22222222-0000-4000-8000-000000000001',
  centerId: 'aaaaaaaa-0000-4000-8000-00000000000a',
  centerName: 'E2E Center',
  tokenNo: 12,
  serviceDay: '2026-12-07',
  acceptedAt: '2026-12-07T04:45:00.123+00:00',
  balance: 2,
  tea: { orderId: '33333333-0000-4000-8000-000000000001', state: 'queued', flavorId: FLAVOR, label: 'Ginger', temperatureLabel: 'Hot', surprise: false },
  shake: { orderId: '33333333-0000-4000-8000-000000000002', state: 'locked', shakeId: SHAKE, label: 'Vanilla' },
};
const ACTIVE_VISIT_BODY = {
  ok: false,
  code: 'active_visit_exists',
  visitId: OK_BODY.visitId,
  tokenNo: 12,
  centerName: 'E2E Center',
};

// --- invoke double --------------------------------------------------------------------------------------------
let pending: Pending[] = [];

const answerOk = (body: unknown = OK_BODY): Promise<InvokeReply> => Promise.resolve({ data: body, error: null });
const answerHttp = (status: number, body: unknown): Promise<InvokeReply> =>
  Promise.resolve({
    data: null,
    error: new FunctionsHttpError(
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
    ),
  });
const answerNetwork = (): Promise<InvokeReply> =>
  Promise.resolve({ data: null, error: new FunctionsFetchError(new TypeError('Network request failed')) });
/** A request that never gets an answer unless its signal aborts / its timeout option elapses. */
const noAnswer = (_name: string, options: InvokeOptions = {}): Promise<InvokeReply> =>
  new Promise<InvokeReply>((resolve) => {
    const entry: Pending = { resolve, options };
    pending.push(entry);
    const fail = () => resolve({ data: null, error: new FunctionsFetchError(new Error('aborted')) });
    options.signal?.addEventListener('abort', fail);
    if (options.signal?.aborted) fail();
    if (typeof options.timeout === 'number') setTimeout(fail, options.timeout);
  });

const bodyOf = (n: number): Record<string, unknown> => {
  const raw = mockInvoke.mock.calls[n]![1]?.body;
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
};
const keyOf = (n: number) => bodyOf(n).idempotencyKey as string;
const withoutKey = (b: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'idempotencyKey'));

/** True when `needle` deep-equals `hay` or any value nested inside it. */
function holds(hay: unknown, needle: unknown, seen = new Set<unknown>()): boolean {
  try {
    expect(hay).toEqual(needle);
    return true;
  } catch {
    /* keep looking */
  }
  if (hay === null || typeof hay !== 'object' || seen.has(hay)) return false;
  seen.add(hay);
  return Object.values(hay as Record<string, unknown>).some((v) => holds(v, needle, seen));
}
/** A no-answer result never carries an accepted visit (no token, no visit id anywhere inside it). */
const noVisitIn = (r: unknown) => !JSON.stringify(r ?? null).includes(OK_BODY.visitId);

/** Lets resolved promises and their continuations run without moving the fake clock. */
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  jest.useFakeTimers();
  mockInvoke.mockReset();
  pending = [];
});

afterEach(() => {
  jest.useRealTimers();
});

it('key on first submit', async () => {
  const attempt = createCheckInAttempt();
  // Nothing is sent and no key exists before the member presses Place order.
  expect(mockInvoke).not.toHaveBeenCalled();

  mockInvoke.mockImplementationOnce(() => answerOk());
  const result = await attempt.submit(PAYLOAD);

  expect(mockInvoke).toHaveBeenCalledTimes(1);
  expect(mockInvoke.mock.calls[0]![0]).toBe('member-checkin');
  const body = bodyOf(0);
  expect(keyOf(0)).toMatch(UUID);
  // The body is exactly the payload plus the key: every request key sent explicitly, nothing added.
  expect(body).toEqual({ ...PAYLOAD, idempotencyKey: keyOf(0) });
  expect(holds(result, OK_BODY)).toBe(true);

  // Surprise me: teaFlavorId is sent as an explicit null, not omitted (D-48: the request hash covers the body as sent).
  mockInvoke.mockImplementationOnce(() => answerOk());
  await createCheckInAttempt().submit(SURPRISE_PAYLOAD);
  const surpriseBody = bodyOf(1);
  expect(Object.keys(surpriseBody).sort()).toEqual(expect.arrayContaining(REQUEST_KEYS));
  expect(Object.prototype.hasOwnProperty.call(surpriseBody, 'teaFlavorId')).toBe(true);
  expect(surpriseBody.teaFlavorId).toBeNull();
  expect(surpriseBody.surprise).toBe(true);
  expect(keyOf(1)).toMatch(UUID);
  // Two attempts never share a key.
  expect(keyOf(1)).not.toBe(keyOf(0));
});

it('network/15 s/5xx → same key + payload', async () => {
  // (a) network error → no answer; retry() resends the same key and the frozen payload, and the replayed accepted
  //     body (same token) is what the member then sees.
  const attempt = createCheckInAttempt();
  mockInvoke.mockImplementationOnce(() => answerNetwork());
  const first = await attempt.submit(PAYLOAD);
  expect(noVisitIn(first)).toBe(true);

  mockInvoke.mockImplementationOnce(() => answerOk());
  const replay = await attempt.retry();
  expect(mockInvoke).toHaveBeenCalledTimes(2);
  expect(keyOf(1)).toBe(keyOf(0));
  expect(bodyOf(1)).toEqual(bodyOf(0));
  expect(withoutKey(bodyOf(1))).toEqual(PAYLOAD);
  expect(holds(replay, OK_BODY)).toBe(true);

  // (b) no reply within CHECKIN_TIMEOUT_MS → no answer (not before), then the same key + payload again.
  mockInvoke.mockReset();
  const slow = createCheckInAttempt();
  mockInvoke.mockImplementationOnce(noAnswer);
  let settled = false;
  let timedOut: unknown;
  const p = slow.submit(SURPRISE_PAYLOAD).then((r: unknown) => {
    settled = true;
    timedOut = r;
  });
  await flush();
  expect(mockInvoke).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(CHECKIN_TIMEOUT_MS - 1);
  await flush();
  expect(settled).toBe(false);
  jest.advanceTimersByTime(1);
  await flush();
  await p;
  expect(settled).toBe(true);
  expect(noVisitIn(timedOut)).toBe(true);

  mockInvoke.mockImplementationOnce(() => answerOk());
  await slow.retry();
  expect(mockInvoke).toHaveBeenCalledTimes(2);
  expect(keyOf(1)).toBe(keyOf(0));
  expect(bodyOf(1)).toEqual(bodyOf(0));
  expect(withoutKey(bodyOf(1))).toEqual(SURPRISE_PAYLOAD);

  // (c) 5xx (`error`) → no answer: same key + payload; a second no-answer (503) keeps it frozen too.
  mockInvoke.mockReset();
  const fiveXx = createCheckInAttempt();
  mockInvoke.mockImplementationOnce(() => answerHttp(500, { ok: false, code: 'error' }));
  const r500 = await fiveXx.submit(PAYLOAD);
  expect(noVisitIn(r500)).toBe(true);
  mockInvoke.mockImplementationOnce(() => answerHttp(503, { ok: false, code: 'error' }));
  await fiveXx.retry();
  mockInvoke.mockImplementationOnce(() => answerOk());
  await fiveXx.retry();
  expect(mockInvoke).toHaveBeenCalledTimes(3);
  expect(new Set([keyOf(0), keyOf(1), keyOf(2)]).size).toBe(1);
  expect(bodyOf(1)).toEqual(bodyOf(0));
  expect(bodyOf(2)).toEqual(bodyOf(0));
  expect(withoutKey(bodyOf(2))).toEqual(PAYLOAD);

  // (d) "Change order" after no answer: reset() drops the key; the next order gets a new one (UX §6), and its
  //     active_visit_exists answer (the lost first request went through) is carried with token and centre.
  mockInvoke.mockReset();
  const changed = createCheckInAttempt();
  mockInvoke.mockImplementationOnce(() => answerNetwork());
  await changed.submit(PAYLOAD);
  changed.reset();
  const newOrder = { ...PAYLOAD, shakeId: OTHER_SHAKE };
  mockInvoke.mockImplementationOnce(() => answerHttp(409, ACTIVE_VISIT_BODY));
  const r409 = await changed.submit(newOrder);
  expect(mockInvoke).toHaveBeenCalledTimes(2);
  expect(keyOf(1)).toMatch(UUID);
  expect(keyOf(1)).not.toBe(keyOf(0));
  expect(withoutKey(bodyOf(1))).toEqual(newOrder);
  expect(holds(r409, ACTIVE_VISIT_BODY)).toBe(true);
});

it('2xx/4xx → new key', async () => {
  // Each definite answer ends the attempt's key: 200 accepted, 409 refusal, 400 order shape, 429 rate limit.
  const attempt = createCheckInAttempt();
  const answers: Array<[() => Promise<InvokeReply>, unknown]> = [
    [() => answerOk(), OK_BODY],
    [() => answerHttp(409, ACTIVE_VISIT_BODY), ACTIVE_VISIT_BODY],
    [() => answerHttp(400, { ok: false, code: 'shake_required' }), { ok: false, code: 'shake_required' }],
    [() => answerHttp(429, { ok: false, code: 'rate_limited' }), { ok: false, code: 'rate_limited' }],
    [() => answerHttp(409, { ok: false, code: 'no_credits', centerName: 'E2E Center', balance: 0 }),
      { ok: false, code: 'no_credits', centerName: 'E2E Center', balance: 0 }],
  ];
  for (const [answer, body] of answers) {
    mockInvoke.mockImplementationOnce(answer);
    const result = await attempt.submit(PAYLOAD);
    // The server's body (incl. code and extras such as tokenNo / centerName / balance) reaches the screen.
    expect(holds(result, body)).toBe(true);
  }
  expect(mockInvoke).toHaveBeenCalledTimes(answers.length);
  const keys = answers.map((_, i) => keyOf(i));
  for (const k of keys) expect(k).toMatch(UUID);
  expect(new Set(keys).size).toBe(answers.length);

  // After a definite answer, retry() does not resend the finished key: whatever it does, it never reuses it.
  mockInvoke.mockImplementation(() => answerOk());
  await attempt.retry();
  for (let i = answers.length; i < mockInvoke.mock.calls.length; i++) {
    expect(keys).not.toContain(keyOf(i));
  }
});

it('double submit → 1 call', async () => {
  const attempt = createCheckInAttempt();
  let release: (r: InvokeReply) => void = () => undefined;
  mockInvoke.mockImplementationOnce(
    () => new Promise<InvokeReply>((resolve) => {
      release = resolve;
    }),
  );
  mockInvoke.mockImplementation(() => answerOk());

  // A double tap (and a stray retry) while the first request is in flight sends nothing more.
  const p1 = attempt.submit(PAYLOAD);
  const p2 = attempt.submit(PAYLOAD);
  const p3 = attempt.retry();
  await flush();
  expect(mockInvoke).toHaveBeenCalledTimes(1);

  release({ data: OK_BODY, error: null });
  const [r1] = await Promise.allSettled([p1, p2, p3]);
  expect(r1.status).toBe('fulfilled');
  expect(holds((r1 as PromiseFulfilledResult<unknown>).value, OK_BODY)).toBe(true);
  expect(mockInvoke).toHaveBeenCalledTimes(1);
});

it('region ap-south-1', async () => {
  mockInvoke.mockImplementation(() => answerOk());
  await createCheckInAttempt().submit(PAYLOAD);
  const retrying = createCheckInAttempt();
  mockInvoke.mockImplementationOnce(() => answerNetwork());
  await retrying.submit(PAYLOAD);
  await retrying.retry();

  expect(mockInvoke).toHaveBeenCalledTimes(3);
  for (const [name, options] of mockInvoke.mock.calls) {
    expect(name).toBe('member-checkin');
    // supabase-js FunctionRegion.ApSouth1 === 'ap-south-1' (string enum).
    expect(options?.region).toBe('ap-south-1');
    expect((options?.method ?? 'POST').toUpperCase()).toBe('POST');
  }
});
