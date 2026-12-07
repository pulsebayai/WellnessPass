// Unit tests for the pure helpers in test-utils/gateway.ts (issue #40, PR #57 verifier finding 2).
// No stack, no env, no network: runs in the ci.yml functions job (`deno test … supabase/tests/functions`) and
// locally with `deno test supabase/tests/functions/gateway-utils.test.ts`.
import { assert, assertEquals, assertInstanceOf, assertRejects } from 'jsr:@std/assert@1';
import {
  GatewayRestart, type HttpRes, isGatewayResponse, MAX_GATEWAY_RESTARTS, restartOnGateway, throwIfGateway,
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
