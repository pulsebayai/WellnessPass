// Gateway/runtime 5xx in rate-limit burst cases (issue #40; hosted dev run 47737679224; owner-approved 7 Dec,
// "Approve restart-on-503", without slower batches).
//
// A burst case counts calls 1..N for ONE actor and expects call N+1 → 429. When the edge platform (hosted gateway or
// the local edge runtime) answers a call itself, the function never sent that status, and whether the call used a
// rate-limit slot is unknowable, so retrying that one call would make the count unsound. Instead the WHOLE case
// restarts with a fresh actor (a fresh rate-limit key), at most MAX_GATEWAY_RESTARTS times; after that it fails.
//
// A gateway response = status in GATEWAY_STATUSES AND a body that is not the function's own error shape
// `{ok:false, code:<string>}`. A function-shaped answer is never a gateway response and is never retried, whatever its
// status (a 500 `{ok:false, code:'error'}` from the STATUS maps included).
//
// Why 500 is in the set (issue #40): the local runtime (supabase CLI 3.4.0, the CI version) answers worker failures
// itself with JSON `{code, message}` and no `ok` key: BOOT_ERROR 503, WORKER_ERROR 500 ("Function exited due to an
// error"), WORKER_LIMIT 546, other internal errors 500. Both #40 failures (runs 47468168673, 47475647485) logged
// "CPU time soft limit reached … early termination has been triggered" during the burst and no console-admin error
// line, while every function-made 500 in console-admin logs a fixed-text console.error first. Those 500s were the
// runtime's; their bodies were not recorded (the case kept statuses only). The body check decides each response at
// run time, so a function-shaped 500 still fails the case at once.
//
// Printed per restart (AC-33 log rules): label, attempt, call number, status, sb-request-id, x-sb-edge-region. Never
// a body, PIN, phone, name or token.

export const GATEWAY_STATUSES: readonly number[] = [500, 502, 503, 504, 546];
export const MAX_GATEWAY_RESTARTS = 2;

export type HttpRes = { status: number; body: unknown; headers: Headers };

/** True when `body` has the functions' error shape: a JSON object with `ok === false` and a string `code`
 * (`fail(code)` → `{ok:false, code}`; SQL results passed through verbatim may carry more keys). */
export function isFunctionErrorBody(body: unknown): boolean {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return false;
  const o = body as Record<string, unknown>;
  return o.ok === false && typeof o.code === 'string';
}

/** A platform-made 5xx: a gateway status and a body the function would never send. */
export function isGatewayResponse(r: HttpRes): boolean {
  return GATEWAY_STATUSES.includes(r.status) && !isFunctionErrorBody(r.body);
}

/** Thrown inside an attempt to abandon it; carries only the call number, status and platform ids (no body). */
export class GatewayRestart extends Error {
  constructor(readonly callNo: number, readonly status: number, readonly requestId: string, readonly region: string) {
    super(`gateway response at call ${callNo}: status ${status}, sb-request-id ${requestId}, x-sb-edge-region ${region}`);
    this.name = 'GatewayRestart';
  }
}

/** Throws GatewayRestart for the first gateway response in `rs`; `firstCallNo` = 1-based number of rs[0] in the case. */
export function throwIfGateway(rs: readonly HttpRes[], firstCallNo: number): void {
  const i = rs.findIndex(isGatewayResponse);
  if (i < 0) return;
  const r = rs[i];
  throw new GatewayRestart(firstCallNo + i, r.status, r.headers.get('sb-request-id') ?? '-', r.headers.get('x-sb-edge-region') ?? '-');
}

/** Runs `attempt` (the whole case; it must allocate a fresh actor each time) and restarts it on GatewayRestart, at
 * most `maxRestarts` times. Any other error (assertion failures included) propagates unchanged and is never retried. */
export async function restartOnGateway(
  label: string,
  attempt: (n: number) => Promise<void>,
  maxRestarts = MAX_GATEWAY_RESTARTS,
): Promise<void> {
  for (let n = 1; ; n++) {
    try {
      await attempt(n);
      return;
    } catch (e) {
      if (!(e instanceof GatewayRestart)) throw e;
      if (n > maxRestarts) {
        throw new Error(`${label}: ${e.message} on attempt ${n}; still a gateway response after ${maxRestarts} restarts`);
      }
      console.log(`[gateway-restart] ${label}: attempt ${n}: ${e.message}; restarting the case with a fresh actor`);
    }
  }
}
