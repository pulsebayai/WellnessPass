// Unit tests for the pure helpers in test-utils/gateway.ts (issue #40, PR #57 verifier finding 2).
// No stack, no env, no network: runs in the ci.yml functions job (`deno test … supabase/tests/functions`) and
// locally with `deno test supabase/tests/functions/gateway-utils.test.ts`.
import { assert, assertEquals, assertInstanceOf, assertRejects } from 'jsr:@std/assert@1';
import {
  GatewayRestart, type HttpRes, isGatewayResponse, MAX_GATEWAY_RESTARTS, restartOnGateway, throwIfGateway,
} from './test-utils/gateway.ts';
import {
  gatewayTest, HOSTED, isHostedTarget, isPlatformResponse, isRuntimeLimitAnswer, RUNTIME_LIMIT_ANSWERS,
} from './test-utils/gateway.ts';

function res(status: number, body: unknown, headers: Record<string, string> = {}): HttpRes {
  return { status, body, headers: new Headers(headers) };
}

/** An async attempt built from a sync body: a throw in `body` becomes a rejection, as in a real case. */
function attempt(body: (n: number) => void): (n: number) => Promise<void> {
  return async (n) => {
    await Promise.resolve();
    body(n);
  };
}

const FN_ERROR = { ok: false, code: 'error' };
const FN_400 = res(400, { ok: false, code: 'invalid_request' });

Deno.test('gateway: isGatewayResponse — 500 with the function error shape {ok:false,code:"error"} → false (never retried)', () => {
  assertEquals(isGatewayResponse(res(500, FN_ERROR)), false);
});

Deno.test('gateway: isGatewayResponse — 500 runtime body {code:"WORKER_ERROR",message} (no ok key) → true', () => {
  assertEquals(isGatewayResponse(res(500, { code: 'WORKER_ERROR', message: 'Function exited due to an error' })), true);
});

Deno.test('gateway: isGatewayResponse — 503 with a null body (non-JSON gateway page) → true', () => {
  assertEquals(isGatewayResponse(res(503, null)), true);
});

Deno.test('gateway: isGatewayResponse — 429 and 400 are never gateway responses, whatever the body', () => {
  for (const s of [429, 400]) {
    assertEquals(isGatewayResponse(res(s, null)), false, `${s} null body`);
    assertEquals(isGatewayResponse(res(s, { code: 'WORKER_ERROR', message: 'x' })), false, `${s} runtime-shaped body`);
    assertEquals(isGatewayResponse(res(s, { ok: false, code: 'rate_limited' })), false, `${s} function-shaped body`);
  }
});

Deno.test('gateway: isGatewayResponse — 546 with a function-shaped body → false', () => {
  assertEquals(isGatewayResponse(res(546, { ok: false, code: 'error' })), false);
});

Deno.test('gateway: isGatewayResponse — a non-string code {ok:false,code:1} and an array body are not function-shaped → true', () => {
  assertEquals(isGatewayResponse(res(500, { ok: false, code: 1 })), true, '{ok:false, code:1}');
  assertEquals(isGatewayResponse(res(502, [{ ok: false, code: 'error' }])), true, 'array body');
});

Deno.test('gateway: throwIfGateway — no gateway response in the batch → returns', () => {
  throwIfGateway(Array(10).fill(FN_400), 1);
  throwIfGateway([res(500, FN_ERROR), res(429, { ok: false, code: 'rate_limited' })], 31);
});

Deno.test('gateway: throwIfGateway — reports the call number, status and platform ids of the FIRST gateway response', () => {
  const rs = Array(10).fill(FN_400);
  rs[3] = res(503, null, { 'sb-request-id': 'req-a', 'x-sb-edge-region': 'ap-south-1' });
  rs[6] = res(502, null, { 'sb-request-id': 'req-b' });
  let caught: unknown = null;
  try {
    throwIfGateway(rs, 11);
  } catch (e) {
    caught = e;
  }
  assertInstanceOf(caught, GatewayRestart);
  assertEquals([caught.callNo, caught.status, caught.requestId, caught.region], [14, 503, 'req-a', 'ap-south-1']);
});

Deno.test('gateway: throwIfGateway — a gateway response at the LAST position of a batch is reported (call 30; missing headers → "-")', () => {
  const rs = Array(10).fill(FN_400);
  rs[9] = res(546, { code: 'WORKER_LIMIT', message: 'x' });
  let caught: unknown = null;
  try {
    throwIfGateway(rs, 21);
  } catch (e) {
    caught = e;
  }
  assertInstanceOf(caught, GatewayRestart);
  assertEquals([caught.callNo, caught.status, caught.requestId, caught.region], [30, 546, '-', '-']);
});

Deno.test('gateway: throwIfGateway — single-call batch (call 31)', () => {
  let caught: unknown = null;
  try {
    throwIfGateway([res(504, null)], 31);
  } catch (e) {
    caught = e;
  }
  assertInstanceOf(caught, GatewayRestart);
  assertEquals(caught.callNo, 31);
});

Deno.test('gateway: restartOnGateway — success on the first attempt runs it once', async () => {
  const seen: number[] = [];
  await restartOnGateway('unit', attempt((n) => {
    seen.push(n);
  }));
  assertEquals(seen, [1]);
});

Deno.test('gateway: restartOnGateway — gateway twice, then success → 3 attempts, resolves', async () => {
  assertEquals(MAX_GATEWAY_RESTARTS, 2);
  const seen: number[] = [];
  await restartOnGateway('unit', attempt((n) => {
    seen.push(n);
    if (n <= 2) throw new GatewayRestart(31, 503, '-', '-');
  }));
  assertEquals(seen, [1, 2, 3]);
});

Deno.test('gateway: restartOnGateway — 2 restarts, then a third gateway response → throws (3 attempts, no 4th)', async () => {
  const seen: number[] = [];
  const err = await assertRejects(() =>
    restartOnGateway('unit-label', attempt((n) => {
      seen.push(n);
      throw new GatewayRestart(n, 502, 'req', 'ap-south-1');
    }))
  );
  assertEquals(seen, [1, 2, 3]);
  assert(!(err instanceof GatewayRestart), 'the final error is a plain failure, not another restart signal');
  assert(err instanceof Error);
  assert(err.message.includes('unit-label'), err.message);
  assert(err.message.includes('after 2 restarts'), err.message);
});

Deno.test('gateway: restartOnGateway — a non-GatewayRestart error (an assertion failure) is never retried', async () => {
  const seen: number[] = [];
  const boom = new Error('assertion failed');
  const err = await assertRejects(() =>
    restartOnGateway('unit', attempt((n) => {
      seen.push(n);
      throw boom;
    }))
  );
  assertEquals(seen, [1]);
  assert(err === boom, 'the original error propagates unchanged');
});

Deno.test('gateway: restartOnGateway — a non-GatewayRestart error after one restart is not retried either', async () => {
  const seen: number[] = [];
  await assertRejects(
    () =>
      restartOnGateway('unit', attempt((n) => {
        seen.push(n);
        if (n === 1) throw new GatewayRestart(5, 500, '-', '-');
        throw new TypeError('bug');
      })),
    TypeError,
    'bug',
  );
  assertEquals(seen, [1, 2]);
});

// ---------------------------------------------------------------------------------------------------------------------
// maint nightly-green review-fix I-3 (reviewer T4, 11 Dec 2026): the hosted platform-5xx classifier
// `isPlatformResponse(status, text)` follows the owner ruling's wording (decision 5, §6.2 A): a 5xx with an empty or
// non-JSON body (Cloudflare HTML included), or exactly an edge runtime limit answer; never any other JSON. Pure: no
// stack, no env, no network (HOSTED is false here, so importing gateway.ts patches nothing).

Deno.test('gateway: isPlatformResponse — 5xx with an empty, whitespace, HTML or plain-text body → true', () => {
  const html = '<!DOCTYPE html><title>DNS resolution error | example.supabase.co | Cloudflare</title>';
  for (const s of [500, 502, 503, 504, 520, 546, 599]) {
    assertEquals(isPlatformResponse(s, ''), true, `${s} empty`);
    assertEquals(isPlatformResponse(s, '  \n'), true, `${s} whitespace`);
    assertEquals(isPlatformResponse(s, html), true, `${s} Cloudflare HTML`);
    assertEquals(isPlatformResponse(s, 'upstream request timeout'), true, `${s} plain text`);
    assertEquals(isPlatformResponse(s, '{"ok":false,'), true, `${s} truncated JSON`);
  }
});

Deno.test('gateway: isPlatformResponse — non-5xx statuses are never platform responses, whatever the body', () => {
  for (const s of [200, 400, 401, 404, 429, 499, 600]) {
    for (const t of ['', '<html></html>', '{"code":"WORKER_LIMIT","message":"x"}']) {
      assertEquals(isPlatformResponse(s, t), false, `${s} ${JSON.stringify(t)}`);
    }
  }
});

Deno.test('gateway: isPlatformResponse — our function error JSON {ok:false,code:"error"} 500 → false (never restarts)', () => {
  assertEquals(isPlatformResponse(500, JSON.stringify({ ok: false, code: 'error' })), false);
  assertEquals(isPlatformResponse(503, JSON.stringify({ ok: false, code: 'unavailable' })), false);
});

Deno.test('gateway: isPlatformResponse — a PostgREST-shaped {code,message,details,hint} 500 → false', () => {
  const pg = { code: 'XX000', message: 'internal error', details: null, hint: null };
  assertEquals(isPlatformResponse(500, JSON.stringify(pg)), false);
  assertEquals(isPlatformResponse(503, JSON.stringify({ ...pg, code: 'PGRST000' })), false);
});

Deno.test('gateway: isPlatformResponse — a GoTrue-shaped {code,msg} 500 → false', () => {
  assertEquals(isPlatformResponse(500, JSON.stringify({ code: 500, msg: 'Database error querying schema' })), false);
  assertEquals(isPlatformResponse(500, JSON.stringify({ code: 'unexpected_failure', msg: 'x', error_code: 'y' })), false);
});

Deno.test('gateway: isPlatformResponse — runtime WORKER_ERROR 500 (our function crashed) and unknown JSON → false', () => {
  assertEquals(isPlatformResponse(500, JSON.stringify({ code: 'WORKER_ERROR', message: 'Function exited due to an error' })), false);
  for (const t of ['{}', '[]', 'null', '"text"', '42', '{"message":"Internal Server Error"}', '{"error":"x"}']) {
    assertEquals(isPlatformResponse(502, t), false, t);
  }
});

Deno.test('gateway: isPlatformResponse — exact runtime limit answers: 546 WORKER_LIMIT and 503 BOOT_ERROR → true', () => {
  assertEquals(RUNTIME_LIMIT_ANSWERS.length, 2);
  assertEquals(
    isPlatformResponse(546, JSON.stringify({ code: 'WORKER_LIMIT', message: 'Function failed due to not having enough compute resources' })),
    true,
  );
  assertEquals(isPlatformResponse(503, JSON.stringify({ code: 'BOOT_ERROR', message: 'Function failed to start' })), true);
});

Deno.test('gateway: isPlatformResponse — near-misses of a limit answer are not platform responses', () => {
  const cases: [number, unknown][] = [
    [500, { code: 'WORKER_LIMIT', message: 'x' }], // right code, wrong status
    [546, { code: 'BOOT_ERROR', message: 'x' }], // code of another status
    [503, { code: 'WORKER_LIMIT', message: 'x' }],
    [546, { code: 'WORKER_LIMIT', message: 'x', ok: false }], // extra key
    [546, { code: 'WORKER_LIMIT', message: 'x', details: null, hint: null }], // PostgREST-like extra keys
    [546, { code: 'WORKER_LIMIT' }], // missing message
    [546, { code: 'WORKER_LIMIT', message: 1 }], // non-string message
    [546, { code: 'worker_limit', message: 'x' }], // case differs
    [546, { code: 'WORKER_LIMIT', msg: 'x' }], // GoTrue key name
    [546, [{ code: 'WORKER_LIMIT', message: 'x' }]], // array
  ];
  for (const [s, b] of cases) {
    assertEquals(isPlatformResponse(s, JSON.stringify(b)), false, `${s} ${JSON.stringify(b)}`);
  }
});

Deno.test('gateway: isRuntimeLimitAnswer — matches only the parsed exact shapes', () => {
  assertEquals(isRuntimeLimitAnswer(546, { code: 'WORKER_LIMIT', message: '' }), true);
  assertEquals(isRuntimeLimitAnswer(503, { message: 'm', code: 'BOOT_ERROR' }), true, 'key order irrelevant');
  assertEquals(isRuntimeLimitAnswer(546, null), false);
  assertEquals(isRuntimeLimitAnswer(546, 'WORKER_LIMIT'), false);
});

Deno.test('gateway: off hosted (local stack / PR CI), gatewayTest IS Deno.test (local path unchanged)', () => {
  assertEquals(HOSTED, isHostedTarget(Deno.env.get('SUPABASE_URL') ?? ''), 'HOSTED follows SUPABASE_URL');
  if (!HOSTED) assert(gatewayTest === Deno.test, 'gatewayTest === Deno.test off hosted');
  assertEquals(isHostedTarget('https://abcdefghijklmnopqrst.supabase.co'), true);
  assertEquals(isHostedTarget('http://127.0.0.1:54321'), false);
  assertEquals(isHostedTarget('https://abcdefghijklmnopqrst.supabase.co.evil.example'), false);
});
