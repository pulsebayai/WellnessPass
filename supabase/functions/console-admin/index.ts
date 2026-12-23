// console-admin (FR-4, D-22): privileged console writes. verify_jwt is off (A-35): the function verifies the caller
// itself (Bearer shape check, then GoTrue getUser), so the actor is always a live Auth user and every 401 is ours. Each action calls exactly one
// service-role SQL function that does authZ, the mutation, one audit row and idempotency in one transaction.
// POST {action, idempotencyKey (uuid), ...params}. No CORS headers: only the web server calls it.
// Never log request bodies, PINs, phones or names. The temporary PIN (tempPin) is excluded from the request hash,
// bcrypt-hashed (BCRYPT_COST) before it reaches SQL and never returned, logged or stored in clear (AC-33).
// 12 S3: platform_admin.add / .remove / .reset_pin (platform admin only, no centerId; SQL decides authZ).
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { compensateCreated } from '../_shared/compensate.ts';
import { isValidQuantity, normalizeOrderId } from '../_shared/credits.ts';
import { json } from '../_shared/http.ts';
import { PRIVACY_NOTICE_VERSION } from '../_shared/members.ts';
import { normalizePhoneIN } from '../_shared/phone.ts';
import { BCRYPT_COST, isValidPin } from '../_shared/pin.ts';
import { isValidReason } from '../_shared/queue.ts';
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
  consent_required: 400,
  invalid_quantity: 400,
  invalid_order_id: 400,
  invalid_value: 400,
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
  already_member: 409,
  order_id_taken: 409,
  opening_balance_exists: 409,
  would_go_negative: 409,
  already_voided: 409,
  not_voidable: 409,
  invalid_visit: 400,
  not_refundable: 409,
  already_refunded: 409,
  // 08-B B5 (spec API §1–§2, D-66).
  state_changed: 409,
  last_active_item: 409,
  menu_full: 409,
  // 12 S3 (spec API §1).
  already_platform_admin: 409,
  platform_admin_cap: 409,
  last_platform_admin: 409,
  cannot_reset_self: 403,
  rate_limited: 429,
  error: 500,
};

const fail = (code: string) => json(STATUS[code] ?? 500, { ok: false, code });

const BEARER_RE = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const MAX_AUTH_HEADER = 4096;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Record<string, unknown>;
/** account.create_or_attach / member.create_or_attach input after the synchronous checks (phone and PIN are checked
 * after the read-only pre-check). `checkFn(p_actor, ...checkArgs)` returns 'ok' or a code; `mutateFn` gets
 * `...base, ...mutateArgs, p_phone_e164, p_new_user_id, p_temp_pin_hash` (P-3: one shared path). */
type AttachInput = {
  phone: string | null;
  tempPin: string | null;
  checkFn: string;
  checkArgs: Record<string, unknown>;
  mutateFn: string;
  mutateArgs: Record<string, unknown>;
};
/** Either an early validation code (nothing sent to SQL), one SQL function call (`tempPin` → bcrypt into
 * `p_temp_pin_hash`), or the create_or_attach sequence (GoTrue + SQL, compensated). */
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

/** A JSON number that is an integer within Postgres `integer` (int4). */
const isInt4 = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= -2147483648 && v <= 2147483647;

// 08-B (spec API §1): local copy of `@wp/domain` MENU_ITEM_KINDS and the public.menu_item_kind enum, so an unknown
// string never reaches the enum cast (400, never 500). 10: + 'shake_ice' (D-68).
const MENU_KINDS: readonly string[] = ['tea_flavor', 'tea_temperature', 'shake', 'shake_ice'];
const MENU_IDS_MAX = 50;
const isMenuKind = (v: unknown): v is string => typeof v === 'string' && MENU_KINDS.includes(v);

/** An array of 1–50 UUID strings, unique case-insensitively (menu.reorder itemIds / expectedItemIds). */
function isMenuIdList(v: unknown): v is string[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > MENU_IDS_MAX || !v.every(isUuid)) return false;
  return new Set(v.map((id: string) => id.toLowerCase())).size === v.length;
}

/** menu.deactivate / menu.reactivate (spec API §1): one SQL function, p_active fixed by the action. */
function setMenuItemActive(p: Params, active: boolean): Plan {
  if (!isUuid(p.centerId) || !isUuid(p.itemId)) return { code: 'invalid_request' };
  return { fn: 'admin_set_menu_item_active', args: { p_center_id: p.centerId, p_item_id: p.itemId, p_active: active } };
}

/** member.pause / member.resume (spec API): one SQL function, status fixed by the action. */
function setStatus(p: Params, status: 'paused' | 'active'): Plan {
  const reason = optString(p.reason);
  if (!isUuid(p.membershipId) || reason === BAD) return { code: 'invalid_request' };
  return { fn: 'admin_set_membership_status', args: { p_membership_id: p.membershipId, p_status: status, p_reason: reason } };
}

// 02 step 20: center actions. Step 21: account.create_or_attach, role.remove, account.reset_pin. 03 A8: member.*, ledger.*.
// 05 A7: platform.settings. 07 A3: ledger.adjust. 08-B B5: menu.*. 12 S3: platform_admin.*.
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
    return {
      attach: {
        phone,
        tempPin,
        checkFn: 'admin_check_assign',
        checkArgs: { p_center_id: p.centerId, p_role: p.role },
        mutateFn: 'admin_create_or_attach',
        mutateArgs: { p_center_id: p.centerId, p_role: p.role, p_display_name: displayName },
      },
    };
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
  // 03 step A8 (spec API → console-admin actions).
  'member.create_or_attach': (p) => {
    const displayName = optString(p.displayName);
    const phone = optString(p.phone);
    const tempPin = optString(p.tempPin);
    if (!isUuid(p.centerId) || displayName === BAD || phone === BAD || tempPin === BAD) return { code: 'invalid_request' };
    // O-7 (P-3 (3)): consent is the literal true, checked before any SQL or GoTrue call; SQL re-checks p_consent.
    if (p.consent !== true) return { code: 'consent_required' };
    return {
      attach: {
        phone,
        tempPin,
        checkFn: 'admin_check_member',
        checkArgs: { p_center_id: p.centerId },
        mutateFn: 'admin_create_or_attach_member',
        mutateArgs: {
          p_center_id: p.centerId,
          p_display_name: displayName,
          p_consent: p.consent,
          p_notice_version: PRIVACY_NOTICE_VERSION,
        },
      },
    };
  },
  'member.update_name': (p) => {
    const displayName = optString(p.displayName);
    if (!isUuid(p.membershipId) || displayName === BAD) return { code: 'invalid_request' };
    return { fn: 'admin_update_member_name', args: { p_membership_id: p.membershipId, p_display_name: displayName } };
  },
  'member.pause': (p) => setStatus(p, 'paused'),
  'member.resume': (p) => setStatus(p, 'active'),
  'ledger.grant': (p) => {
    const orderId = optString(p.orderId);
    if (!isUuid(p.membershipId) || orderId === BAD) return { code: 'invalid_request' };
    // P-3 (4): a JSON integer in range, else invalid_quantity before SQL (an out-of-int4 value never reaches the cast).
    if (!isValidQuantity(p.credits as number, 'grant')) return { code: 'invalid_quantity' };
    // Server-side normalisation with the domain rule (A2 verifier note); SQL re-checks the stored value.
    const orderRef = orderId === null ? null : normalizeOrderId(orderId);
    if (orderRef === null) return { code: 'invalid_order_id' };
    return { fn: 'admin_record_grant', args: { p_membership_id: p.membershipId, p_credits: p.credits, p_order_ref: orderRef } };
  },
  'ledger.opening_balance': (p) => {
    const reason = optString(p.reason);
    if (!isUuid(p.membershipId) || reason === BAD) return { code: 'invalid_request' };
    if (!isValidQuantity(p.credits as number, 'opening_balance')) return { code: 'invalid_quantity' };
    return { fn: 'admin_record_opening_balance', args: { p_membership_id: p.membershipId, p_credits: p.credits, p_reason: reason } };
  },
  'ledger.void': (p) => {
    const reason = optString(p.reason);
    if (!isUuid(p.entryId) || reason === BAD) return { code: 'invalid_request' };
    return { fn: 'admin_void_entry', args: { p_entry_id: p.entryId, p_reason: reason } };
  },
  // 05 step A7 (spec API → Platform settings write; AC-19b, D-59). Each value must be a JSON integer within int4,
  // else invalid_value before any SQL call (a non-integer or out-of-int4 value never reaches the cast, so never 500);
  // the gate (forbidden) and the bounds (invalid_value) are decided by admin_set_platform_settings.
  'platform.settings': (p) => {
    const values = [p.staffPollIntervalMs, p.tvPollIntervalMs, p.tvServedLingerS];
    if (!values.every(isInt4)) return { code: 'invalid_value' };
    return {
      fn: 'admin_set_platform_settings',
      args: {
        p_staff_poll_interval_ms: p.staffPollIntervalMs,
        p_tv_poll_interval_ms: p.tvPollIntervalMs,
        p_tv_served_linger_s: p.tvServedLingerS,
      },
    };
  },
  // 07 step A3 (spec API → console-admin action ledger.adjust; D-30 explicit centerId, D-63). visitId absent/null →
  // null, else a UUID; quantity a JSON integer within int4, else invalid_quantity before any SQL call (never 500);
  // the range (±1…100, exactly +1 with a visit), the reason rule and every state code are decided by SQL.
  'ledger.adjust': (p) => {
    const reason = optString(p.reason);
    const visitId = p.visitId === undefined || p.visitId === null ? null : p.visitId;
    if (!isUuid(p.centerId) || !isUuid(p.membershipId) || (visitId !== null && !isUuid(visitId)) || reason === BAD) {
      return { code: 'invalid_request' };
    }
    if (!isInt4(p.quantity)) return { code: 'invalid_quantity' };
    return {
      fn: 'admin_adjust_credits',
      args: {
        p_center_id: p.centerId,
        p_membership_id: p.membershipId,
        p_quantity: p.quantity,
        p_reason: reason,
        p_visit_id: visitId,
      },
    };
  },
  // 08-B step B5 (spec API §1–§2, D-66, D-30 explicit centerId). Shape checks only; label rules (invalid_name), authZ
  // and every state code are decided by SQL. Labels are never logged (D-32).
  'menu.add': (p) => {
    if (!isUuid(p.centerId) || !isMenuKind(p.kind) || typeof p.label !== 'string') return { code: 'invalid_request' };
    return { fn: 'admin_add_menu_item', args: { p_center_id: p.centerId, p_kind: p.kind, p_label: p.label } };
  },
  'menu.rename': (p) => {
    if (!isUuid(p.centerId) || !isUuid(p.itemId) || typeof p.expectedLabel !== 'string' || typeof p.label !== 'string') {
      return { code: 'invalid_request' };
    }
    return {
      fn: 'admin_rename_menu_item',
      args: { p_center_id: p.centerId, p_item_id: p.itemId, p_expected_label: p.expectedLabel, p_label: p.label },
    };
  },
  'menu.deactivate': (p) => setMenuItemActive(p, false),
  'menu.reactivate': (p) => setMenuItemActive(p, true),
  'menu.reorder': (p) => {
    if (!isUuid(p.centerId) || !isMenuKind(p.kind) || !isMenuIdList(p.expectedItemIds) || !isMenuIdList(p.itemIds)) {
      return { code: 'invalid_request' };
    }
    return {
      fn: 'admin_reorder_menu_items',
      args: { p_center_id: p.centerId, p_kind: p.kind, p_expected_ids: p.expectedItemIds, p_item_ids: p.itemIds },
    };
  },
  // 12 step S3 (spec API §1, architect review I-3). No centerId is read: no center is involved (D-30); objects are
  // addressed by id and SQL derives everything. The add reason is checked here, before replay, pre-check and GoTrue
  // (not stored); remove/reset reason rules are SQL's.
  'platform_admin.add': (p) => {
    const displayName = optString(p.displayName);
    const phone = optString(p.phone);
    const tempPin = optString(p.tempPin);
    const reason = optString(p.reason);
    if (displayName === BAD || phone === BAD || tempPin === BAD || reason === BAD) return { code: 'invalid_request' };
    if (!isValidReason(reason)) return { code: 'reason_required' };
    return {
      attach: {
        phone,
        tempPin,
        checkFn: 'admin_check_platform_admin_add',
        checkArgs: {},
        mutateFn: 'admin_add_platform_admin',
        mutateArgs: { p_display_name: displayName, p_reason: reason },
      },
    };
  },
  'platform_admin.remove': (p) => {
    const reason = optString(p.reason);
    if (!isUuid(p.assignmentId) || reason === BAD) return { code: 'invalid_request' };
    return { fn: 'admin_remove_platform_admin', args: { p_assignment_id: p.assignmentId, p_reason: reason } };
  },
  'platform_admin.reset_pin': (p) => {
    const reason = optString(p.reason);
    const tempPin = optString(p.tempPin);
    if (!isUuid(p.userId) || reason === BAD || tempPin === BAD) return { code: 'invalid_request' };
    if (tempPin === null || !isValidPin(tempPin)) return { code: 'weak_pin' };
    return { fn: 'admin_reset_platform_admin_pin', args: { p_user_id: p.userId, p_reason: reason }, tempPin };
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

/** A-5 request_hash: lowercase hex SHA-256 of canonical {action, ...params} without idempotencyKey and tempPin
 * (consent and every other param included). */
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

type AttachSql = {
  /** Read-only authZ pre-check: 'ok' or a code. */
  check: () => PromiseLike<RpcResult>;
  /** The one mutating SQL function for the normalised phone (A-39 commit marker: the profile it writes for a new user). */
  mutate: (e164: string, newUserId: string | null, pinHash: string | null) => PromiseLike<RpcResult>;
};

/** Spec API → console-admin, account.create_or_attach and member.create_or_attach (P-3, one path):
 * idempotent_response → check (admin_check_assign / admin_check_member) → isValidPin (existing phones too, so the
 * answer is no oracle) → phone → new phone only: GoTrue createUser + synthetic email (01 sequence) → bcrypt →
 * mutate (admin_create_or_attach / admin_create_or_attach_member). Compensation (A-38, A-39): in one finally, a
 * GoTrue user created by THIS request is deleted unless SQL answered ok with exactly that user, and only if its
 * profile is provably absent. */
async function createOrAttach(base: Record<string, unknown>, a: AttachInput, sql: AttachSql): Promise<Response> {
  // Replay first: a retry (any tempPin, A-5) gets the stored response and never creates a second GoTrue user.
  const replay = await admin.rpc('idempotent_response', base);
  if (replay.error || replay.data !== null) return sqlResponse('idempotent_response', replay);

  // Read-only authZ pre-check, so a refused call never creates a GoTrue user.
  const check = await sql.check();
  if (check.error) return sqlResponse(a.checkFn, check);
  if (check.data !== 'ok') {
    if (typeof check.data === 'string' && Object.hasOwn(STATUS, check.data)) return fail(check.data);
    console.error('console-admin: unexpected sql result', a.checkFn);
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

    const res = await sql.mutate(e164, created, pinHash);
    const out = res.data as { ok?: unknown; userId?: unknown } | null;
    if (created !== null && !res.error && out?.ok === true && out.userId === created) keep = true;
    return sqlResponse(a.mutateFn, res);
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
  if ('attach' in plan) {
    const a = plan.attach;
    return createOrAttach(base, a, {
      check: () => admin.rpc(a.checkFn, { p_actor: actor, ...a.checkArgs }),
      mutate: (e164, newUserId, pinHash) =>
        admin.rpc(a.mutateFn, { ...base, ...a.mutateArgs, p_phone_e164: e164, p_new_user_id: newUserId, p_temp_pin_hash: pinHash }),
    });
  }
  const args: Record<string, unknown> = { ...base, ...plan.args };
  if (plan.tempPin !== undefined) args.p_temp_pin_hash = bcrypt.hashSync(plan.tempPin, BCRYPT_COST);
  return sqlResponse(plan.fn, await admin.rpc(plan.fn, args));
});
