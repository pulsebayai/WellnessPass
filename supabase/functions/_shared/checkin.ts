// 04 check-in rules (spec FR-9), mirrored by the M1 enums and member_check_in step (3).
// Import-free on purpose: scripts/sync-domain.sh copies this file verbatim to supabase/functions/_shared (P-3).

/** M1 enum `order_kind`, in enum order. */
export const ORDER_KINDS = ['tea', 'shake'] as const;
export type OrderKind = (typeof ORDER_KINDS)[number];

/** M1 enum `order_state`, in enum order. 04 writes only queued (tea) and locked (shake); cancelled is reserved for 05. */
export const ORDER_STATES = ['locked', 'queued', 'preparing', 'ready', 'served', 'completed', 'cancelled'] as const;
export type OrderState = (typeof ORDER_STATES)[number];

/** M1 enum `visit_status`, in enum order. */
export const VISIT_STATUSES = ['active', 'completed', 'cancelled'] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

/** M1 enum `menu_item_kind`, in enum order. */
export const MENU_ITEM_KINDS = ['tea_flavor', 'tea_temperature', 'shake', 'shake_ice'] as const;
export type MenuItemKind = (typeof MENU_ITEM_KINDS)[number];

/** State each order is created in when the combined order is accepted (the shake unlocks when tea completes). */
export const INITIAL_ORDER_STATE: Readonly<{ tea: 'queued'; shake: 'locked' }> = { tea: 'queued', shake: 'locked' };

const TOKEN_MIN = 1;
const TOKEN_MAX = 9999;

/** Visit token for display: 1–999 → 3 digits zero-padded ("012"), 1000–9999 as is; anything else throws. */
export function formatToken(n: number): string {
  if (!Number.isInteger(n) || n < TOKEN_MIN || n > TOKEN_MAX) {
    throw new RangeError(`formatToken: token must be an integer from ${TOKEN_MIN} to ${TOKEN_MAX}`);
  }
  return String(n).padStart(3, '0');
}

export type OrderSelection = {
  teaFlavorId: string | null;
  surprise: boolean;
  temperatureId: string | null;
  shakeId: string | null;
  /** 10 (D-68): the shake's ice item, or null. Not checked here: only SQL knows whether the centre offers ice. */
  iceId?: string | null;
};

export type OrderSelectionError = 'shake_required' | 'invalid_order';

/**
 * Same rules and order as member_check_in step (3): no shake → shake_required (tea-only is never accepted);
 * then surprise not a boolean, no temperature, or (surprise) = (a flavor is chosen) → invalid_order.
 */
export function validateOrderSelection(s: OrderSelection): OrderSelectionError | null {
  if (s.shakeId === null || s.shakeId === undefined) return 'shake_required';
  if (typeof s.surprise !== 'boolean') return 'invalid_order';
  if (s.temperatureId === null || s.temperatureId === undefined) return 'invalid_order';
  const flavorChosen = s.teaFlavorId !== null && s.teaFlavorId !== undefined;
  if (s.surprise === flavorChosen) return 'invalid_order';
  return null;
}

/** Upper bound of the scan → Place order metric (visits.scan_to_submit_ms check). */
export const SCAN_TO_SUBMIT_MAX_MS = 3_600_000;

/** Metric only (AC-16): an integer 0–3,600,000 is kept; anything else becomes null, never a refusal. */
export function normalizeScanToSubmitMs(n: unknown): number | null {
  if (typeof n !== 'number' || !Number.isInteger(n)) return null;
  return n >= 0 && n <= SCAN_TO_SUBMIT_MAX_MS ? n : null;
}

/** Visit status screen periodic re-read (UX §8). */
export const CHECKIN_REFRESH_MS = 10_000;

/** Place order: no answer within this time counts as a network failure (UX §6). */
export const CHECKIN_TIMEOUT_MS = 15_000;
