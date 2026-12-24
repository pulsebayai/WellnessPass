// 05 staff queue rules (spec FR-9; plan A3, P-3, P-5 as amended by architect I-1).
// Import-free on purpose: scripts/sync-domain.sh copies this file verbatim to supabase/functions/_shared/queue.ts
// (queue-action imports validateQueueRequest from there), and domain-sync.test.sh checks both copies match.

/** Order kind; structurally equal to checkin.ts `OrderKind`. */
export type QueueOrderKind = 'tea' | 'shake';
/** Order state; structurally equal to checkin.ts `OrderState`. */
export type QueueOrderState = 'locked' | 'queued' | 'preparing' | 'ready' | 'served' | 'completed' | 'cancelled';

const ORDER_STATE_VALUES: readonly QueueOrderState[] = [
  'locked',
  'queued',
  'preparing',
  'ready',
  'served',
  'completed',
  'cancelled',
];

/** FR-9 (11: + ready): the next state for the staff primary action per kind and state (no entry = no staff action). */
export const STAFF_NEXT_STATE = {
  tea: { queued: 'preparing', preparing: 'ready', ready: 'served', served: 'completed' },
  shake: { queued: 'preparing', preparing: 'ready', ready: 'served' },
} as const;

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** The state the staff primary action moves an order to, or null (no staff edge, unknown kind or state). */
export function nextStaffState(kind: QueueOrderKind, state: QueueOrderState): QueueOrderState | null {
  if (typeof kind !== 'string' || typeof state !== 'string' || !hasOwn(STAFF_NEXT_STATE, kind)) return null;
  const edges: Record<string, QueueOrderState> = STAFF_NEXT_STATE[kind];
  return hasOwn(edges, state) ? (edges[state] ?? null) : null;
}

/** 11: an order is open (held by its owner, one per person) while preparing or ready. */
export const OPEN_ORDER_STATES = ['preparing', 'ready'] as const;
export type OpenOrderState = (typeof OPEN_ORDER_STATES)[number];

export function isOpenOrderState(s: unknown): s is OpenOrderState {
  return s === 'preparing' || s === 'ready';
}

/** 11: the queue-action a staff tap sends for an order in `state` ('start' picks up a queued order), or null. */
export function queueActionFor(state: QueueOrderState): 'start' | 'step' | null {
  if (state === 'queued') return 'start';
  if (state === 'preparing' || state === 'ready' || state === 'served') return 'step';
  return null;
}

/**
 * 11 B2 (N-4): an ISO-8601 instant as [epoch ms of the whole second, nanoseconds within the second], so Postgres
 * microseconds survive (Date.parse drops everything below 1 ms). An unparsable string → [NaN, 0].
 */
const ISO_INSTANT = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
export function instantParts(iso: string): [number, number] {
  const m = ISO_INSTANT.exec(iso.trim());
  if (!m) return [Date.parse(iso), 0];
  const zone = m[3] === undefined ? 'Z' : m[3].length === 3 ? `${m[3]}:00` : m[3];
  const sec = Date.parse(`${m[1]!.replace(' ', 'T')}${zone}`);
  const frac = (m[2] ?? '').slice(0, 9).padEnd(9, '0');
  return [sec, Number(frac)];
}

/**
 * 11 B2 (N-4): compares two ISO instants with sub-millisecond precision (negative = a first). 11 B9 (N-5): an
 * unparsable instant sorts last and two unparsable instants tie, so the order is antisymmetric.
 */
export function compareInstants(a: string, b: string): number {
  const [as, an] = instantParts(a);
  const [bs, bn] = instantParts(b);
  const aBad = Number.isNaN(as);
  const bBad = Number.isNaN(bs);
  if (aBad || bBad) return aBad === bBad ? 0 : aBad ? 1 : -1;
  if (as !== bs) return as < bs ? -1 : 1;
  return an === bn ? 0 : an < bn ? -1 : 1;
}

/** 11 B2: the FIFO order of queued rows — (queuedAt to the microsecond, tokenNo, orderId), the SQL order. */
export function compareFifo(
  a: { queuedAt: string; tokenNo: number; orderId: string },
  b: { queuedAt: string; tokenNo: number; orderId: string },
): number {
  const t = compareInstants(a.queuedAt, b.queuedAt);
  if (t !== 0) return t;
  if (a.tokenNo !== b.tokenNo) return a.tokenNo - b.tokenNo;
  return a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0;
}

/**
 * 11 (AR-6): the FIFO-first row among `queued` rows, by (queuedAt, tokenNo, orderId) — the SQL order of
 * queue_start_order. A client hint only: the server decides (not_next). Returns the row itself or null.
 */
export function fifoFirst<T extends { state: QueueOrderState; queuedAt: string; tokenNo: number; orderId: string }>(
  rows: readonly T[],
): T | null {
  let best: T | null = null;
  for (const r of rows) {
    if (r.state !== 'queued') continue;
    if (best === null || compareFifo(r, best) < 0) best = r;
  }
  return best;
}

export const VISIT_END_REASONS = ['served', 'staff_cancelled', 'day_closed'] as const;
export type VisitEndReason = (typeof VISIT_END_REASONS)[number];

/** 11 (AR-5): `advance` is retired (a pre-11 body is invalid_request); `takeover` in spec position 3 (A6). */
export const QUEUE_ACTIONS = ['start', 'step', 'takeover', 'tea_done', 'cancel', 'refund', 'guest'] as const;
export type QueueAction = (typeof QUEUE_ACTIONS)[number];

/** Client time limit for one queue-action call. */
export const QUEUE_ACTION_TIMEOUT_MS = 10_000;

/** Polling intervals (D-57, D-59). */
export const DEFAULT_POLL_INTERVAL_MS = 2_000;
export const POLL_INTERVAL_MIN_MS = 1_000;
export const POLL_INTERVAL_MAX_MS = 30_000;

/** An integer interval within 1000–30000 ms is kept; anything else falls back to the default (not the nearest bound). */
export function normalizePollInterval(n: unknown): number {
  if (typeof n !== 'number' || !Number.isInteger(n)) return DEFAULT_POLL_INTERVAL_MS;
  if (n < POLL_INTERVAL_MIN_MS || n > POLL_INTERVAL_MAX_MS) return DEFAULT_POLL_INTERVAL_MS;
  return n;
}

/** A client whose last good read is older than 2 × interval shows it is stale (D-57). */
export function pollIsStale(lastOkAtMs: number, nowMs: number, intervalMs: number): boolean {
  return nowMs - lastOkAtMs > 2 * intervalMs;
}

/** Clients re-read platform_settings every 10 min (D-59). */
export const SETTINGS_REFRESH_MS = 600_000;
/** TV: how long a served token stays on the board by default (D-59). */
export const SERVED_LINGER_DEFAULT_S = 60;

/** Cancel / refund reason bounds (trimmed length). */
export const REASON_MIN = 3;
export const REASON_MAX = 200;
/** A reason longer than this before trimming is a malformed request, not a missing reason. */
const REASON_RAW_MAX = 400;

export function isValidReason(s: unknown): boolean {
  if (typeof s !== 'string') return false;
  const n = s.trim().length;
  return n >= REASON_MIN && n <= REASON_MAX;
}

/** The app's Not served list covers this many service days (D-55). */
export const NOT_SERVED_WINDOW_DAYS = 7;

/** P-3: the `staff_queue` columns the app selects, in order (07-B: + `visit_kind`, D-65; 10: + ice_label, D-68; 11: + 14 owner/time columns, D-70; the view has 39). */
export const STAFF_QUEUE_COLUMNS = [
  'visit_id',
  'center_id',
  'service_day',
  'token_no',
  'visit_status',
  'member_name',
  'is_own',
  'tea_order_id',
  'tea_state',
  'tea_label',
  'temperature_label',
  'surprise',
  'tea_queued_at',
  'tea_state_changed_at',
  'shake_order_id',
  'shake_state',
  'shake_label',
  'shake_queued_at',
  'shake_state_changed_at',
  'refunded',
  'visit_kind',
  'ice_label',
  'tea_preparing_at',
  'tea_ready_at',
  'tea_served_at',
  'tea_owner_id',
  'tea_owner_name',
  'tea_is_mine',
  'tea_owner_since',
  'shake_preparing_at',
  'shake_ready_at',
  'shake_served_at',
  'shake_owner_id',
  'shake_owner_name',
  'shake_is_mine',
  'shake_owner_since',
] as const;
export type StaffQueueColumn = (typeof STAFF_QUEUE_COLUMNS)[number];

/** queue-action request bodies (spec API, queue-action step 5). */
export type QueueRequest =
  | { action: 'start'; idempotencyKey: string; orderId: string }
  | { action: 'step'; idempotencyKey: string; orderId: string; expectedState: QueueOrderState }
  | { action: 'takeover'; idempotencyKey: string; orderId: string; expectedOwnerId: string }
  | { action: 'tea_done'; idempotencyKey: string; visitId: string }
  | { action: 'cancel'; idempotencyKey: string; visitId: string; reason: string; refund: boolean }
  | { action: 'refund'; idempotencyKey: string; visitId: string; reason: string }
  | {
      action: 'guest';
      idempotencyKey: string;
      centerId: string;
      teaFlavorId: string | null;
      surprise: boolean;
      temperatureId: string | null;
      shakeId: string | null;
      /** 10 (D-68): optional; null or absent = no ice. Checked by SQL against the centre's menu. */
      iceId?: string | null;
    };

export type QueueRequestError = 'invalid_request' | 'invalid_transition' | 'reason_required';

/** Same check as member-checkin's idempotencyKey (hex 8-4-4-4-12, any version). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): boolean => typeof v === 'string' && UUID_RE.test(v);

const KEYS: Record<QueueAction, readonly string[]> = {
  start: ['action', 'idempotencyKey', 'orderId'],
  step: ['action', 'idempotencyKey', 'orderId', 'expectedState'],
  takeover: ['action', 'idempotencyKey', 'orderId', 'expectedOwnerId'],
  tea_done: ['action', 'idempotencyKey', 'visitId'],
  cancel: ['action', 'idempotencyKey', 'visitId', 'reason', 'refund'],
  refund: ['action', 'idempotencyKey', 'visitId', 'reason'],
  guest: ['action', 'idempotencyKey', 'centerId', 'teaFlavorId', 'surprise', 'temperatureId', 'shakeId'],
};

/** 10 (D-68): keys an action may carry in addition to its required KEYS. */
const OPTIONAL_KEYS: Partial<Record<QueueAction, readonly string[]>> = { guest: ['iceId'] };

/**
 * Checks a queue-action body. Order (P-5 / I-1): (1) invalid_request for any shape fault; (2) invalid_transition
 * for a `step` expectedState with no step edge for any kind (locked, queued, completed, cancelled; the body has no
 * kind, so shake `served` is left to SQL); (3) reason_required when reason is null or trimmed outside 3–200.
 */
export function validateQueueRequest(
  body: unknown,
): { ok: true; value: QueueRequest } | { ok: false; code: QueueRequestError } {
  const bad = { ok: false, code: 'invalid_request' } as const;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return bad;
  const b = body as Record<string, unknown>;
  if (!hasOwn(b, 'action')) return bad;
  const action = b.action;
  if (typeof action !== 'string' || !(QUEUE_ACTIONS as readonly string[]).includes(action)) return bad;
  const expected = KEYS[action as QueueAction];
  const optional = OPTIONAL_KEYS[action as QueueAction] ?? [];
  // Every required key present, and every present key required or optional for this action.
  if (!expected.every((k) => hasOwn(b, k))) return bad;
  if (!Object.keys(b).every((k) => expected.includes(k) || optional.includes(k))) return bad;
  if (!isUuid(b.idempotencyKey)) return bad;

  if (action === 'start') {
    if (!isUuid(b.orderId)) return bad;
    return { ok: true, value: b as QueueRequest };
  }

  if (action === 'takeover') {
    // 11 (AC-16): shape only; the owner compare-and-set is SQL's.
    if (!isUuid(b.orderId) || !isUuid(b.expectedOwnerId)) return bad;
    return { ok: true, value: b as QueueRequest };
  }

  if (action === 'step') {
    if (!isUuid(b.orderId)) return bad;
    const s = b.expectedState;
    if (typeof s !== 'string' || !(ORDER_STATE_VALUES as readonly string[]).includes(s)) return bad;
    if (s !== 'preparing' && s !== 'ready' && s !== 'served') return { ok: false, code: 'invalid_transition' };
    return { ok: true, value: b as QueueRequest };
  }

  if (action === 'guest') {
    // 07-B: shape only; the selection rules (shake_required, invalid_order) are checked by the caller
    // (queue-action: validateOrderSelection) and again in SQL, so this file stays import-free.
    if (!isUuid(b.centerId)) return bad;
    if (![b.teaFlavorId, b.temperatureId, b.shakeId].every((v) => v === null || isUuid(v))) return bad;
    if (typeof b.surprise !== 'boolean') return bad;
    if (hasOwn(b, 'iceId') && !(b.iceId === null || isUuid(b.iceId))) return bad;
    return { ok: true, value: b as QueueRequest };
  }

  if (!isUuid(b.visitId)) return bad;
  if (action === 'tea_done') return { ok: true, value: b as QueueRequest };

  const reason = b.reason;
  if (reason !== null && typeof reason !== 'string') return bad;
  if (typeof reason === 'string' && reason.length > REASON_RAW_MAX) return bad;
  if (action === 'cancel' && typeof b.refund !== 'boolean') return bad;
  if (!isValidReason(reason)) return { ok: false, code: 'reason_required' };
  return { ok: true, value: b as QueueRequest };
}
