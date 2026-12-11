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

// ---------------------------------------------------------------------------------------------------------------------
// Hosted Deno cases: restart on a platform-made 5xx (maint nightly-green decision 5, owner ruling 11 Dec 2026;
// sdlc/maint/nightly-green.md §6.2 A). Hosted dev answered single calls with gateway 504/503 and empty or HTML bodies
// (runs 47921246002, 47737679224) and failed cases that our functions never answered.
//
// HOSTED is true only when SUPABASE_URL is a hosted project URL (https://<20-char ref>.supabase.co). Otherwise (PR CI,
// the local/ephemeral stack) `gatewayTest` IS `Deno.test` and fetch is not observed: the PR path is unchanged.
// On hosted, every response from SUPABASE_URL with status 500–599 is classified by its raw body text
// (`isPlatformResponse`, narrowed by the reviewer T4 I-3 fix to the ruling's wording "5xx with an empty or non-JSON
// body, or Cloudflare HTML"): a platform response is a 5xx whose body is empty/whitespace or does not parse as JSON
// (HTML included), or exactly one of the edge runtime's own limit answers in RUNTIME_LIMIT_ANSWERS. ANY other JSON is
// never a platform response: our `{ok:false, code:'error'}` 500, a PostgREST-shaped `{code, message, details, hint}`
// 500, a GoTrue-shaped `{code, msg}` 500, a runtime `WORKER_ERROR` 500 (our own function crashed) and any unknown JSON
// fail the case at once. A case registered with `gatewayTest` restarts
// (the whole case, at most MAX_GATEWAY_RESTARTS times) only when an attempt FAILED and that attempt saw a platform
// response; any other failure propagates unchanged. Each restart logs one line
// `gateway-restart <status> <case name>: attempt <n>, sb-request-id <id>, x-sb-edge-region <region>; restarting the case`
// (never a body, PIN, phone or token). Cases that run their own `restartOnGateway` (rate-limit bursts) stay on plain
// `Deno.test`, so no case ever gets more than MAX_GATEWAY_RESTARTS restarts.
// The observed 5xx response is handed to the caller rebuilt from its already-read text (same status, statusText,
// headers and body), so no half-read stream outlives an abandoned attempt.

const HOSTED_TARGET_RE = /^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/;
const TARGET = Deno.env.get('SUPABASE_URL') ?? '';

/** True only for a hosted Supabase project URL. */
export function isHostedTarget(url: string): boolean {
  return HOSTED_TARGET_RE.test(url);
}

/** True for this run's target when it is hosted (the nightly against dev); false locally and in PR CI. */
export const HOSTED: boolean = isHostedTarget(TARGET);

/** The edge runtime's own limit answers, counted as platform responses on hosted. Shape as recorded by the #40/#57
 * rule above (the runtime answers with JSON `{code, message}`, no `ok` key: BOOT_ERROR 503, WORKER_LIMIT 546; the
 * 546 body `{code:'WORKER_LIMIT', message:'Function failed due to not having enough compute resources'}` is also the
 * fixture of apps/web/lib/pin-change-network.test.ts). Matched exactly: that status, that code, a string message and
 * no other key. WORKER_ERROR 500 ("Function exited due to an error") is deliberately absent: it is our function
 * crashing, a product defect, not a platform limit. */
export const RUNTIME_LIMIT_ANSWERS: readonly { readonly status: number; readonly code: string }[] = [
  { status: 546, code: 'WORKER_LIMIT' },
  { status: 503, code: 'BOOT_ERROR' },
];

/** True when the parsed JSON `body` is exactly one of RUNTIME_LIMIT_ANSWERS for `status`. */
export function isRuntimeLimitAnswer(status: number, body: unknown): boolean {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return false;
  const keys = Object.keys(body).sort();
  if (keys.length !== 2 || keys[0] !== 'code' || keys[1] !== 'message') return false;
  const o = body as Record<string, unknown>;
  return typeof o.message === 'string' && RUNTIME_LIMIT_ANSWERS.some((a) => a.status === status && a.code === o.code);
}

/** A platform-made 5xx on hosted, decided from the raw body text: status 500–599 and the body is empty/whitespace,
 * not JSON (HTML included), or exactly a runtime limit answer. Any other JSON body → false (never restarts). */
export function isPlatformResponse(status: number, text: string): boolean {
  if (status < 500 || status > 599) return false;
  if (text.trim() === '') return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return true;
  }
  return isRuntimeLimitAnswer(status, parsed);
}

type PlatformHit = { status: number; requestId: string; region: string };
const platformHits: PlatformHit[] = [];

function observeTargetFetch(): void {
  const base = TARGET.replace(/\/+$/, '') + '/';
  const original = globalThis.fetch;
  const observed = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const res = await original(input, init);
    if (res.status < 500 || res.status > 599) return res;
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(base)) return res;
    let text = '';
    try {
      text = await res.text();
    } catch {
      text = '';
    }
    if (isPlatformResponse(res.status, text)) {
      platformHits.push({
        status: res.status,
        requestId: res.headers.get('sb-request-id') ?? '-',
        region: res.headers.get('x-sb-edge-region') ?? '-',
      });
    }
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  globalThis.fetch = observed as typeof fetch;
}
if (HOSTED) observeTargetFetch();

type CaseFn = (t: Deno.TestContext) => void | Promise<void>;

// Known limitation (reviewer T4, recorded for the owner, not redesigned): once an attempt has seen one platform
// response, ANY failure of that attempt restarts the case, so an intermittent product race that fails in the same
// attempt as a platform blip is excused (at most MAX_GATEWAY_RESTARTS times; each restart is logged).
function withPlatformRestart(name: string, fn: CaseFn): CaseFn {
  return async (t: Deno.TestContext) => {
    for (let n = 1; ; n++) {
      const mark = platformHits.length;
      try {
        await fn(t);
        return;
      } catch (e) {
        const hit = platformHits[mark];
        if (hit === undefined || n > MAX_GATEWAY_RESTARTS) throw e;
        console.log(
          `gateway-restart ${hit.status} ${name}: attempt ${n}, sb-request-id ${hit.requestId}, x-sb-edge-region ${hit.region}; restarting the case`,
        );
      }
    }
  };
}

function hostedTest(...args: unknown[]): void {
  const [a, b, c] = args;
  const register = Deno.test as (...x: unknown[]) => void;
  if (typeof a === 'string' && typeof b === 'function') {
    register(a, withPlatformRestart(a, b as CaseFn));
  } else if (typeof a === 'string' && typeof b === 'object' && b !== null && typeof c === 'function') {
    register(a, b, withPlatformRestart(a, c as CaseFn));
  } else if (typeof a === 'object' && a !== null && typeof (a as Deno.TestDefinition).fn === 'function') {
    const d = a as Deno.TestDefinition;
    register({ ...d, fn: withPlatformRestart(d.name, d.fn as CaseFn) });
  } else {
    register(...args);
  }
}

/** `Deno.test` locally; on hosted, the same registration with the platform-5xx restart above. */
export const gatewayTest: typeof Deno.test = HOSTED ? (hostedTest as unknown as typeof Deno.test) : Deno.test;
