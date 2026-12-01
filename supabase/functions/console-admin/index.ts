// console-admin (FR-4, D-22): privileged console writes. verify_jwt is off (A-35): the function verifies the caller
// itself (Bearer shape check, then GoTrue getUser), so the actor is always a live Auth user and every 401 is ours. Each action calls exactly one
// service-role SQL function that does authZ, the mutation, one audit row and idempotency in one transaction.
// POST {action, idempotencyKey (uuid), ...params}. No CORS headers: only the web server calls it.
// Never log request bodies, PINs, phones or names.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { json } from '../_shared/http.ts';
import { isValidCenterSlug } from '../_shared/slug.ts';

// Spec NFR: 120 calls per minute per actor (key console-admin:<actor_id>), fixed 60 s window in hit_rate_limit.
const ACTOR_LIMIT = 120;
const ACTOR_WINDOW_SECONDS = 60;

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

// Spec API → Error codes (console-admin rows). Anything else from SQL is a bug → 500.
const STATUS: Record<string, number> = {
  invalid_request: 400,
  weak_pin: 400,
  invalid_name: 400,
  invalid_slug: 400,
  invalid_timezone: 400,
  invalid_phone: 400,
  invalid_role: 400,
  reason_required: 400,
  unauthorized: 401,
  pin_change_required: 403,
  forbidden: 403,
  cannot_remove_self: 403,
  not_found: 404,
  method_not_allowed: 405,
  slug_taken: 409,
  name_taken: 409,
  already_assigned: 409,
  already_removed: 409,
  no_change: 409,
  center_inactive: 409,
  idempotency_conflict: 409,
  account_conflict: 409,
  rate_limited: 429,
  error: 500,
};

const fail = (code: string) => json(STATUS[code] ?? 500, { ok: false, code });

const BEARER_RE = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const MAX_AUTH_HEADER = 4096;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Record<string, unknown>;
/** Either an early validation code (nothing sent to SQL) or one SQL function call. */
type Plan = { code: string } | { fn: string; args: Record<string, unknown> };

const BAD = Symbol('bad');
/** Optional string param: absent/null → null; string → itself; any other type → BAD. */
function optString(v: unknown): string | null | typeof BAD {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' ? v : BAD;
}

function setActive(p: Params, active: boolean): Plan {
  const reason = optString(p.reason);
  if (typeof p.centerId !== 'string' || !UUID_RE.test(p.centerId) || reason === BAD) return { code: 'invalid_request' };
  return { fn: 'admin_set_center_active', args: { p_center_id: p.centerId, p_active: active, p_reason: reason } };
}

// Step 20: center actions. Step 21 adds account.create_or_attach, role.remove, account.reset_pin.
const ACTIONS: Record<string, (p: Params) => Plan> = {
  'center.create': (p) => {
    const name = optString(p.name);
    const slug = optString(p.slug);
    const location = optString(p.location);
    const timezone = optString(p.timezone); // null → SQL default Asia/Kolkata (A-12(3)); never defaulted here
    if (name === BAD || slug === BAD || location === BAD || timezone === BAD) return { code: 'invalid_request' };
    if (slug === null || !isValidCenterSlug(slug)) return { code: 'invalid_slug' };
    return { fn: 'admin_create_center', args: { p_name: name, p_slug: slug, p_location: location, p_timezone: timezone } };
  },
  'center.deactivate': (p) => setActive(p, false),
  'center.reactivate': (p) => setActive(p, true),
};

/** A-5: JSON with object keys sorted recursively and no whitespace. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** A-5 request_hash: lowercase hex SHA-256 of canonical {action, ...params} without idempotencyKey and tempPin. */
async function requestHash(body: Params): Promise<string> {
  const { idempotencyKey: _key, tempPin: _pin, ...rest } = body;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(rest)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Verified actor id, or the response to return (401, or 500 when Auth itself failed). */
async function actorFrom(req: Request): Promise<string | Response> {
  // A-35: cheap shape check (no GoTrue or DB call) before getUser; verify_jwt is off, the function owns every 401.
  const header = req.headers.get('authorization') ?? '';
  const m = header.length <= MAX_AUTH_HEADER ? BEARER_RE.exec(header) : null;
  if (!m) return fail('unauthorized');
  const { data, error } = await admin.auth.getUser(m[1]);
  if (error) {
    const status = (error as { status?: number }).status ?? 0;
    // Auth unreachable or failing is not a definite "access lost" answer (the console would sign the user out).
    if (status === 0 || status >= 500) {
      console.error('console-admin: getUser failed', status);
      return fail('error');
    }
    return fail('unauthorized');
  }
  return data.user?.id ?? fail('unauthorized');
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return fail('method_not_allowed');

  const actor = await actorFrom(req);
  if (actor instanceof Response) return actor;

  const rl = await admin.rpc('hit_rate_limit', { p_key: `console-admin:${actor}`, p_window_seconds: ACTOR_WINDOW_SECONDS });
  if (rl.error) {
    console.error('console-admin: rate limit failed', rl.error.code);
    return fail('error');
  }
  if ((rl.data as number) > ACTOR_LIMIT) return fail('rate_limited');

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail('invalid_request');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return fail('invalid_request');
  const p = body as Params;
  const handler = typeof p.action === 'string' && Object.hasOwn(ACTIONS, p.action) ? ACTIONS[p.action] : undefined;
  if (!handler || typeof p.idempotencyKey !== 'string' || !UUID_RE.test(p.idempotencyKey)) {
    return fail('invalid_request');
  }

  const plan = handler(p);
  if ('code' in plan) return fail(plan.code);

  const hash = await requestHash(p);
  const res = await admin.rpc(plan.fn, {
    p_actor: actor,
    p_request_id: p.idempotencyKey.toLowerCase(),
    p_request_hash: hash,
    ...plan.args,
  });
  if (res.error) {
    console.error('console-admin: sql failed', plan.fn, res.error.code);
    return fail('error');
  }
  const out = res.data as { ok?: unknown; code?: unknown } | null;
  if (out?.ok === true) return json(200, out);
  if (out && typeof out.code === 'string' && Object.hasOwn(STATUS, out.code)) return json(STATUS[out.code], out);
  console.error('console-admin: unexpected sql result', plan.fn);
  return fail('error');
});
