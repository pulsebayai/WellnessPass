// console-admin (FR-4, D-22): privileged console writes. verify_jwt is off (A-35): the function verifies the caller
// itself (Bearer shape check, then GoTrue getUser), so the actor is always a live Auth user and every 401 is ours. Each action calls exactly one
// service-role SQL function that does authZ, the mutation, one audit row and idempotency in one transaction.
// POST {action, idempotencyKey (uuid), ...params}. No CORS headers: only the web server calls it.
// Never log request bodies, PINs, phones or names. The temporary PIN (tempPin) is excluded from the request hash,
// bcrypt-hashed (BCRYPT_COST) before it reaches SQL and never returned, logged or stored in clear (AC-33).
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { compensateCreated } from '../_shared/compensate.ts';
import { json } from '../_shared/http.ts';
import { normalizePhoneIN } from '../_shared/phone.ts';
import { BCRYPT_COST, isValidPin } from '../_shared/pin.ts';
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
/** account.create_or_attach input after the synchronous checks (phone and PIN are checked after admin_check_assign). */
type AttachInput = { centerId: string; role: 'staff' | 'center_admin'; displayName: string | null; phone: string | null; tempPin: string | null };
/** Either an early validation code (nothing sent to SQL), one SQL function call (`tempPin` → bcrypt into
 * `p_temp_pin_hash`), or the account.create_or_attach sequence (GoTrue + SQL, compensated). */
type Plan =
  | { code: string }
  | { fn: string; args: Record<string, unknown>; tempPin?: string }
  | { attach: AttachInput };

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

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

// Step 20: center actions. Step 21: account.create_or_attach, role.remove, account.reset_pin.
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
  'account.create_or_attach': (p) => {
    const displayName = optString(p.displayName);
    const phone = optString(p.phone);
    const tempPin = optString(p.tempPin);
    if (!isUuid(p.centerId) || displayName === BAD || phone === BAD || tempPin === BAD) return { code: 'invalid_request' };
    // Unknown strings never reach the staff_role enum cast; platform_admin is never assigned here.
    if (p.role !== 'staff' && p.role !== 'center_admin') return { code: 'invalid_role' };
    return { attach: { centerId: p.centerId, role: p.role, displayName, phone, tempPin } };
  },
  'role.remove': (p) => {
    const reason = optString(p.reason);
    if (!isUuid(p.assignmentId) || reason === BAD) return { code: 'invalid_request' };
    return { fn: 'admin_remove_role', args: { p_assignment_id: p.assignmentId, p_reason: reason } };
  },
  'account.reset_pin': (p) => {
    const reason = optString(p.reason);
    const tempPin = optString(p.tempPin);
    if (!isUuid(p.centerId) || !isUuid(p.userId) || reason === BAD || tempPin === BAD) return { code: 'invalid_request' };
    if (tempPin === null || !isValidPin(tempPin)) return { code: 'weak_pin' };
    return { fn: 'admin_reset_pin', args: { p_center_id: p.centerId, p_user_id: p.userId, p_reason: reason }, tempPin };
  },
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

type RpcResult = { data: unknown; error: { code?: string } | null };

/** Maps an SQL function result: ok → 200 verbatim; a known code → its status, body verbatim; anything else → 500. */
function sqlResponse(fn: string, res: RpcResult): Response {
  if (res.error) {
    console.error('console-admin: sql failed', fn, res.error.code);
    return fail('error');
  }
  const out = res.data as { ok?: unknown; code?: unknown } | null;
  if (out?.ok === true) return json(200, out);
  if (out && typeof out.code === 'string' && Object.hasOwn(STATUS, out.code)) return json(STATUS[out.code], out);
  console.error('console-admin: unexpected sql result', fn);
  return fail('error');
}

/** Id of the profile holding the phone, null when none, or 'error' when the read failed. */
async function profileIdByPhone(e164: string): Promise<string | null | 'error'> {
  const { data, error } = await admin.from('profiles').select('id').eq('phone_e164', e164).maybeSingle();
  if (error) {
    console.error('console-admin: profile lookup failed', error.code);
    return 'error';
  }
  return (data?.id as string | undefined) ?? null;
}

/** A-39 commit marker: a profiles row with id = userId (written by admin_create_or_attach in its transaction). */
async function profileExists(userId: string): Promise<boolean | 'error'> {
  const { data, error } = await admin.from('profiles').select('id').eq('id', userId).maybeSingle();
  if (error) return 'error';
  return data !== null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A-40: after GoTrue phone_exists, re-read the profile by phone up to 5 times (now, then every 200 ms), so a
 * concurrent creator's commit routes this request to the existing-phone path instead of account_conflict. */
async function profileIdAfterPhoneExists(e164: string): Promise<string | null | 'error'> {
  for (let i = 0; i < 5; i++) {
    if (i > 0) await sleep(200);
    const id = await profileIdByPhone(e164);
    if (id !== null) return id;
  }
  return null;
}

const isPhoneExists = (e: { code?: string; status?: number; message?: string }) =>
  e.code === 'phone_exists' || (e.status === 422 && /phone.*(already|exists)/i.test(e.message ?? ''));

/** Spec API → console-admin, account.create_or_attach: idempotent_response → admin_check_assign → isValidPin
 * (existing phones too, so the answer is no oracle) → phone → new phone only: GoTrue createUser + synthetic email
 * (01 sequence) → bcrypt → admin_create_or_attach. Compensation (A-38, A-39): in one finally, a GoTrue user created
 * by THIS request is deleted unless SQL answered ok with exactly that user, and only if its profile is provably absent. */
async function createOrAttach(base: Record<string, unknown>, a: AttachInput): Promise<Response> {
  // Replay first: a retry (any tempPin, A-5) gets the stored response and never creates a second GoTrue user.
  const replay = await admin.rpc('idempotent_response', base);
  if (replay.error || replay.data !== null) return sqlResponse('idempotent_response', replay);

  // Read-only authZ pre-check, so a refused call never creates a GoTrue user.
  const check = await admin.rpc('admin_check_assign', { p_actor: base.p_actor, p_center_id: a.centerId, p_role: a.role });
  if (check.error) return sqlResponse('admin_check_assign', check);
  if (check.data !== 'ok') {
    if (typeof check.data === 'string' && Object.hasOwn(STATUS, check.data)) return fail(check.data);
    console.error('console-admin: unexpected sql result', 'admin_check_assign');
    return fail('error');
  }

  if (a.tempPin === null || !isValidPin(a.tempPin)) return fail('weak_pin');
  const phone = a.phone === null ? null : normalizePhoneIN(a.phone);
  if (phone === null || !phone.ok) return fail('invalid_phone');
  const e164 = phone.e164;

  let existing = await profileIdByPhone(e164);
  if (existing === 'error') return fail('error');

  // A-38: one compensation path. `created` is a GoTrue user made by THIS request; the finally compensates it
  // (A-39 probe, never throws) unless SQL answered ok with exactly that user.
  let created: string | null = null;
  let keep = false;
  try {
    let pinHash: string | null = null;
    if (existing === null) {
      const cu = await admin.auth.admin.createUser({ phone: e164, phone_confirm: true });
      if (cu.error) {
        const status = (cu.error as { status?: number }).status ?? 0;
        const phoneExists = isPhoneExists(cu.error);
        // A truly concurrent create of the same phone passes GoTrue's duplicate pre-check and fails on its unique
        // index, which GoTrue reports as 500, not phone_exists: give it the same A-40 re-read, but never account_conflict.
        if (!phoneExists && status < 500) {
          console.error('console-admin: createUser failed', status);
          return fail('error');
        }
        // GoTrue knows the phone. A profile written meanwhile → attach (A-40 re-read); none → orphan (docs/test-data.md).
        existing = await profileIdAfterPhoneExists(e164);
        if (existing === 'error') return fail('error');
        if (existing === null && !phoneExists) {
          console.error('console-admin: createUser failed', status);
          return fail('error');
        }
        if (existing === null) {
          console.error('console-admin: account_conflict — GoTrue user without profile (see docs/test-data.md)');
          return fail('account_conflict');
        }
      } else {
        created = cu.data.user.id;
        const up = await admin.auth.admin.updateUserById(created, {
          email: `u-${created}@users.wellnesspass.invalid`,
          email_confirm: true,
        });
        if (up.error) {
          console.error('console-admin: synthetic email failed', (up.error as { status?: number }).status ?? 0);
          return fail('error');
        }
        pinHash = bcrypt.hashSync(a.tempPin, BCRYPT_COST);
      }
    }

    const res = await admin.rpc('admin_create_or_attach', {
      ...base,
      p_center_id: a.centerId,
      p_role: a.role,
      p_phone_e164: e164,
      p_display_name: a.displayName,
      p_new_user_id: created,
      p_temp_pin_hash: pinHash,
    });
    const out = res.data as { ok?: unknown; userId?: unknown } | null;
    if (created !== null && !res.error && out?.ok === true && out.userId === created) keep = true;
    return sqlResponse('admin_create_or_attach', res);
  } catch (err) {
    console.error('console-admin: create_or_attach threw', err instanceof Error ? err.name : 'unknown');
    return fail('error');
  } finally {
    if (created !== null && !keep) {
      await compensateCreated(created, {
        profileExists,
        deleteUser: (id) => admin.auth.admin.deleteUser(id),
        log: console.error,
      });
    }
  }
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

  const base = { p_actor: actor, p_request_id: p.idempotencyKey.toLowerCase(), p_request_hash: await requestHash(p) };
  if ('attach' in plan) return createOrAttach(base, plan.attach);
  const args: Record<string, unknown> = { ...base, ...plan.args };
  if (plan.tempPin !== undefined) args.p_temp_pin_hash = bcrypt.hashSync(plan.tempPin, BCRYPT_COST);
  return sqlResponse(plan.fn, await admin.rpc(plan.fn, args));
});
