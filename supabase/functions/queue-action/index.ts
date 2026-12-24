// queue-action (05 FR-2, D-22): staff start / step / takeover (11: pick-up, owner-only steps and the audited
// takeover; `advance` retired → 400 invalid_request) / cancel / refund, the member's "Done with tea" and (07-B, D-65) the staff guest visit. verify_jwt is off
// (A-35): the function verifies the caller itself (Bearer shape check, then GoTrue getUser), so the actor is always a
// live Auth user and every 401 is ours. Each action calls exactly one service-role SQL function, which does authZ,
// the compare-and-set, the ledger write (refund), one audit row and idempotency in one transaction.
// POST bodies (spec API, validateQueueRequest): {action:'start', idempotencyKey, orderId} ·
// {action:'step', idempotencyKey, orderId, expectedState} (preparing | ready | served) ·
// {action:'takeover', idempotencyKey, orderId, expectedOwnerId} ·
// {action:'tea_done', idempotencyKey, visitId} · {action:'cancel', idempotencyKey, visitId, reason, refund} ·
// {action:'refund', idempotencyKey, visitId, reason} · {action:'guest', idempotencyKey, centerId, teaFlavorId,
// surprise, temperatureId, shakeId [, iceId]} (centerId is input, never authZ: SQL decides forbidden / center_inactive,
// A-6; 10, D-68: iceId null or absent = no ice, a UUID is passed as p_ice_id and checked by SQL).
// CORS only for the web-app origin list (`_shared/cors.ts`, D-71); no credentials.
// Never log request bodies, reasons, phones or names (D-32, AC-22): log lines carry fixed text, codes and statuses only.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { validateOrderSelection } from '../_shared/checkin.ts';
import { withCors } from '../_shared/cors.ts';
import { json } from '../_shared/http.ts';
import { validateQueueRequest, type QueueRequest } from '../_shared/queue.ts';

// Spec NFR: 120 calls per minute per actor (key queue-action:<actor_id>), fixed 60 s window in hit_rate_limit.
const ACTOR_LIMIT = 120;
const ACTOR_WINDOW_SECONDS = 60;
// Spec NFR: request body ≤ 4 KB.
const MAX_BODY_BYTES = 4096;

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

// Spec API → Error codes (05 additions, 07-B guest codes + reused codes, 11 start/step/takeover codes). Anything else from SQL
// is a bug → 500.
const STATUS: Record<string, number> = {
  invalid_request: 400,
  invalid_transition: 400,
  reason_required: 400,
  shake_required: 400,
  invalid_order: 400,
  unauthorized: 401,
  forbidden: 403,
  pin_change_required: 403,
  not_found: 404,
  method_not_allowed: 405,
  state_changed: 409,
  visit_not_active: 409,
  not_refundable: 409,
  already_refunded: 409,
  menu_item_unavailable: 409,
  center_inactive: 409,
  idempotency_conflict: 409,
  not_next: 409,
  open_token_exists: 409,
  not_owner: 409,
  owner_changed: 409,
  rate_limited: 429,
  error: 500,
};

const fail = (code: string) => json(STATUS[code] ?? 500, { ok: false, code });

const BEARER_RE = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const MAX_AUTH_HEADER = 4096;

/** A-5: JSON with object keys sorted recursively and no whitespace (same as console-admin, member-checkin). */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Spec API request_hash: lowercase hex SHA-256 of the canonical body as sent, without idempotencyKey. */
async function requestHash(body: QueueRequest): Promise<string> {
  const { idempotencyKey: _key, ...rest } = body;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(rest)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Verified actor id, or the response to return (401, or 500 when Auth itself failed). Copied from member-checkin. */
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
      console.error('queue-action: getUser failed', status);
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
    console.error('queue-action: sql failed', res.error.code);
    return fail('error');
  }
  const out = res.data as { ok?: unknown; code?: unknown } | null;
  if (out?.ok === true) return json(200, out);
  if (out && typeof out.code === 'string' && Object.hasOwn(STATUS, out.code)) return json(STATUS[out.code], out);
  console.error('queue-action: unexpected sql result');
  return fail('error');
}

/** One service-role SQL function per action (spec API step 7). */
function callAction(actor: string, q: QueueRequest, hash: string): Promise<RpcResult> {
  const common = { p_actor: actor, p_request_id: q.idempotencyKey.toLowerCase(), p_request_hash: hash };
  switch (q.action) {
    case 'start':
      return admin.rpc('queue_start_order', { ...common, p_order_id: q.orderId }) as unknown as Promise<RpcResult>;
    case 'step':
      return admin.rpc('queue_advance_order', {
        ...common,
        p_order_id: q.orderId,
        p_expected_state: q.expectedState,
      }) as unknown as Promise<RpcResult>;
    case 'takeover':
      return admin.rpc('queue_take_over_order', {
        ...common,
        p_order_id: q.orderId,
        p_expected_owner: q.expectedOwnerId,
      }) as unknown as Promise<RpcResult>;
    case 'tea_done':
      return admin.rpc('member_complete_tea', { ...common, p_visit_id: q.visitId }) as unknown as Promise<RpcResult>;
    case 'cancel':
      return admin.rpc('queue_cancel_visit', {
        ...common,
        p_visit_id: q.visitId,
        p_reason: q.reason,
        p_refund: q.refund,
      }) as unknown as Promise<RpcResult>;
    case 'refund':
      return admin.rpc('queue_refund_visit', {
        ...common,
        p_visit_id: q.visitId,
        p_reason: q.reason,
      }) as unknown as Promise<RpcResult>;
    case 'guest':
      return admin.rpc('queue_create_guest_visit', {
        ...common,
        p_center_id: q.centerId,
        p_tea_flavor_id: q.teaFlavorId,
        p_surprise: q.surprise,
        p_temperature_id: q.temperatureId,
        p_shake_id: q.shakeId,
        ...(q.iceId ? { p_ice_id: q.iceId } : {}),
      }) as unknown as Promise<RpcResult>;
  }
}

Deno.serve(withCors(async (req) => {
  // Spec API sequence: method → Bearer shape → getUser → rate limit → body → validation → hash → rpc → mapping.
  if (req.method !== 'POST') return fail('method_not_allowed');

  const actor = await actorFrom(req);
  if (actor instanceof Response) return actor;

  const rl = await admin.rpc('hit_rate_limit', { p_key: `queue-action:${actor}`, p_window_seconds: ACTOR_WINDOW_SECONDS });
  if (rl.error) {
    console.error('queue-action: rate limit failed', rl.error.code);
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

  // Validation first (P-5 / architect I-1): a shape, transition or reason fault is 400 before any SQL call, so no
  // idempotency row is written and a forbidden caller with a bad reason still gets 400.
  const v = validateQueueRequest(body);
  if (!v.ok) return fail(v.code);
  // 07-B guest: the 04 order selection rules (shake_required / invalid_order, 400) before any SQL call.
  if (v.value.action === 'guest') {
    const sel = validateOrderSelection(v.value);
    if (sel !== null) return fail(sel);
  }

  return sqlResponse(await callAction(actor, v.value, await requestHash(v.value)));
}));
