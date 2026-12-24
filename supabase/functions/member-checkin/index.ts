// member-checkin (04 FR-4, D-22): the member's combined tea + shake check-in. verify_jwt is off (A-35): the function
// verifies the caller itself (Bearer shape check, then GoTrue getUser), so the actor is always a live Auth user and every
// 401 is ours (a signed-out or reset-deleted session is refused by getUser, D-34 parity). It calls exactly one
// service-role SQL function, member_check_in, which does every guard, the debit, one audit row and idempotency in one
// transaction. POST {idempotencyKey (uuid), centerSlug, teaFlavorId (uuid|null), surprise (boolean), temperatureId
// (uuid), shakeId (uuid), scanToSubmitMs? (integer, metric only)}. CORS only for the web-app origin list (`_shared/cors.ts`, D-71); no credentials.
// Never log request bodies, phones or names (D-32): log lines carry fixed text, codes and statuses only.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { normalizeScanToSubmitMs, validateOrderSelection } from '../_shared/checkin.ts';
import { withCors } from '../_shared/cors.ts';
import { json } from '../_shared/http.ts';
import { isValidCenterSlug } from '../_shared/slug.ts';

// Spec NFR: 30 calls per minute per actor (key member-checkin:<actor_id>), fixed 60 s window in hit_rate_limit.
const ACTOR_LIMIT = 30;
const ACTOR_WINDOW_SECONDS = 60;
// Spec NFR: request body ≤ 4 KB.
const MAX_BODY_BYTES = 4096;

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

// Spec API → Error codes (04 additions + reused codes). Anything else from SQL is a bug → 500.
const STATUS: Record<string, number> = {
  invalid_request: 400,
  shake_required: 400,
  invalid_order: 400,
  unauthorized: 401,
  not_member: 403,
  pin_change_required: 403,
  center_not_found: 404,
  method_not_allowed: 405,
  center_inactive: 409,
  membership_paused: 409,
  no_credits: 409,
  active_visit_exists: 409,
  menu_item_unavailable: 409,
  idempotency_conflict: 409,
  rate_limited: 429,
  error: 500,
};

const fail = (code: string) => json(STATUS[code] ?? 500, { ok: false, code });

const BEARER_RE = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const MAX_AUTH_HEADER = 4096;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

type Params = Record<string, unknown>;

/** A-5: JSON with object keys sorted recursively and no whitespace (same as console-admin). */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Spec API request_hash: lowercase hex SHA-256 of the canonical body without idempotencyKey and scanToSubmitMs
 * (a retry with a new scan → submit time is the same request). */
async function requestHash(body: Params): Promise<string> {
  const { idempotencyKey: _key, scanToSubmitMs: _ms, ...rest } = body;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(rest)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Verified actor id, or the response to return (401, or 500 when Auth itself failed). Copied from console-admin
 * actorFrom (N-5). */
async function actorFrom(req: Request): Promise<string | Response> {
  // A-35: cheap shape check (no GoTrue or DB call) before getUser; verify_jwt is off, the function owns every 401.
  const header = req.headers.get('authorization') ?? '';
  const m = header.length <= MAX_AUTH_HEADER ? BEARER_RE.exec(header) : null;
  if (!m) return fail('unauthorized');
  const { data, error } = await admin.auth.getUser(m[1]);
  if (error) {
    const status = (error as { status?: number }).status ?? 0;
    // Auth unreachable or failing is not a definite "access lost" answer (the app would sign the user out).
    if (status === 0 || status >= 500) {
      console.error('member-checkin: getUser failed', status);
      return fail('error');
    }
    return fail('unauthorized');
  }
  return data.user?.id ?? fail('unauthorized');
}

/** Request body text, or null when it exceeds MAX_BODY_BYTES (read stops there, so an oversized body is never buffered). */
async function boundedText(req: Request): Promise<string | null> {
  if (req.body === null) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

type RpcResult = { data: unknown; error: { code?: string } | null };

/** Maps the SQL result: ok → 200 verbatim; a known code → its status, body verbatim; anything else → 500. */
function sqlResponse(res: RpcResult): Response {
  if (res.error) {
    console.error('member-checkin: sql failed', res.error.code);
    return fail('error');
  }
  const out = res.data as { ok?: unknown; code?: unknown } | null;
  if (out?.ok === true) return json(200, out);
  if (out && typeof out.code === 'string' && Object.hasOwn(STATUS, out.code)) return json(STATUS[out.code], out);
  console.error('member-checkin: unexpected sql result');
  return fail('error');
}

/** null/absent → null; a UUID → itself; anything else → undefined (invalid_request). */
function optUuid(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return isUuid(v) ? v : undefined;
}

Deno.serve(withCors(async (req) => {
  // Spec API sequence: method → Bearer shape → getUser → rate limit → body.
  if (req.method !== 'POST') return fail('method_not_allowed');

  const actor = await actorFrom(req);
  if (actor instanceof Response) return actor;

  const rl = await admin.rpc('hit_rate_limit', { p_key: `member-checkin:${actor}`, p_window_seconds: ACTOR_WINDOW_SECONDS });
  if (rl.error) {
    console.error('member-checkin: rate limit failed', rl.error.code);
    return fail('error');
  }
  if ((rl.data as number) > ACTOR_LIMIT) return fail('rate_limited');

  // JSON object ≤ 4 KB, checked before any field.
  let body: unknown;
  try {
    const text = await boundedText(req);
    if (text === null) return fail('invalid_request');
    body = JSON.parse(text);
  } catch {
    return fail('invalid_request');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return fail('invalid_request');
  const p = body as Params;

  if (!isUuid(p.idempotencyKey)) return fail('invalid_request');
  if (typeof p.centerSlug !== 'string' || !isValidCenterSlug(p.centerSlug)) return fail('center_not_found');

  // Ids UUID or null and surprise strictly boolean (architect: a non-boolean surprise is invalid_request here,
  // before validateOrderSelection).
  const teaFlavorId = optUuid(p.teaFlavorId);
  const temperatureId = optUuid(p.temperatureId);
  const shakeId = optUuid(p.shakeId);
  // 10 (D-68): optional ice choice, UUID or null/absent; SQL checks it against the centre's menu.
  const iceId = optUuid(p.iceId);
  if (
    teaFlavorId === undefined ||
    temperatureId === undefined ||
    shakeId === undefined ||
    iceId === undefined ||
    typeof p.surprise !== 'boolean'
  ) {
    return fail('invalid_request');
  }
  const selectionError = validateOrderSelection({ teaFlavorId, surprise: p.surprise, temperatureId, shakeId });
  if (selectionError !== null) return fail(selectionError);

  return sqlResponse(
    await admin.rpc('member_check_in', {
      p_actor: actor,
      p_request_id: p.idempotencyKey.toLowerCase(),
      p_request_hash: await requestHash(p),
      p_center_slug: p.centerSlug,
      p_tea_flavor_id: teaFlavorId,
      p_surprise: p.surprise,
      p_temperature_id: temperatureId,
      p_shake_id: shakeId,
      p_scan_to_submit_ms: normalizeScanToSubmitMs(p.scanToSubmitMs),
      // Sent only with a chosen ice item, so a No-ice centre's call is unchanged (AC-17).
      ...(iceId !== null ? { p_ice_id: iceId } : {}),
    }),
  );
}));
