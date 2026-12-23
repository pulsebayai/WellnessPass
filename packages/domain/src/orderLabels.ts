import type { OrderKind, OrderState } from './checkin';

/** Order state copy (04 UX §0): text + glyph (glyph hidden from TalkBack); helper null where UX §0 shows "—". */
export type OrderStateLabel = { label: string; glyph: string; helper: string | null; spoken?: string };

const CANCELLED: OrderStateLabel = { label: 'Cancelled', glyph: '\u2715', helper: null };
/** Member `ready` (11-A C-3, final in 11 B1); `spoken` = TalkBack label and announcement (only these rows); "●" = Ready only. */
const READY = { label: 'Ready, Collect!!', glyph: '●', spoken: 'Ready, collect' } as const;
const UNKNOWN: OrderStateLabel = { label: 'Ask at the counter', glyph: 'i', helper: 'Please ask the staff at the counter.' };

/**
 * Shared by the member status screen (04-B), the 05 console and the 06 TV board. `token` is the formatted visit
 * token (formatToken output, e.g. "012"); only the two "In queue" helpers use it. `cancelled` (05, P-12) →
 * "Cancelled" ✕ (U+2715), no helper. Any other pair not in UX §0 → "Ask at the counter". Not synced to _shared
 * (no Edge Function needs it, N-3).
 */
export function orderStateLabel(kind: OrderKind, state: OrderState, token?: string): OrderStateLabel {
  const tokenText = token === undefined ? 'your token' : `token ${token}`;
  if ((kind === 'tea' || kind === 'shake') && state === 'cancelled') return { ...CANCELLED };
  if (kind === 'tea') {
    switch (state) {
      case 'queued':
        return { label: 'In queue', glyph: '○', helper: `Wait for ${tokenText} at the tea counter.` };
      case 'preparing':
        return { label: 'Being prepared', glyph: '◐', helper: 'Your tea is being made.' };
      case 'ready':
        return { ...READY, helper: 'Collect your tea at the tea counter.' };
      case 'served':
        // 11 B1 (ux §4): served = handed over; the "collect" moment is `ready`.
        return { label: 'Enjoy your tea', glyph: '✓', helper: "Tap Done with tea when you've finished." };
      case 'completed':
        return { label: 'Done', glyph: '✓', helper: null };
      default:
        return { ...UNKNOWN };
    }
  }
  if (kind === 'shake') {
    switch (state) {
      case 'locked':
        return {
          label: 'Waiting for tea',
          glyph: '‖',
          helper: 'Your shake is ordered. It joins the shake queue when your tea is done.',
        };
      case 'queued':
        return { label: 'In queue', glyph: '○', helper: `Wait for ${tokenText} at the shake counter.` };
      case 'preparing':
        return { label: 'Being prepared', glyph: '◐', helper: 'Your shake is being made.' };
      case 'ready':
        return { ...READY, helper: 'Collect your shake at the shake counter.' };
      case 'served':
        return { label: 'Served', glyph: '✓', helper: null };
      default:
        return { ...UNKNOWN };
    }
  }
  return { ...UNKNOWN };
}

/**
 * Staff queue card copy (05 UX §0 item 2): pill label + glyph, primary action, busy label while the server
 * confirms, and the 800 ms confirmed label. null = the order is not on the staff queue (tea locked/completed,
 * shake served/completed, cancelled, unknown). Staff wording differs from the member's on purpose.
 */
export type StaffOrderStateLabel = {
  label: string;
  glyph: string;
  action: string | null;
  busy: string | null;
  confirmed: string | null;
};

const STAFF_START = { action: 'Start preparing', busy: 'Starting\u2026', confirmed: '\u2713 Preparing' } as const;
/** 11-A (C-3): own `preparing` → Mark ready. */
const STAFF_READY = { action: 'Mark ready', busy: 'Marking ready\u2026', confirmed: '\u2713 Ready' } as const;
const STAFF_SERVE = { action: 'Mark served', busy: 'Marking served\u2026', confirmed: '\u2713 Served' } as const;

export function staffOrderStateLabel(kind: OrderKind, state: OrderState): StaffOrderStateLabel | null {
  if (kind !== 'tea' && kind !== 'shake') return null;
  switch (state) {
    case 'queued':
      return { label: 'New', glyph: '○', ...STAFF_START };
    case 'preparing':
      return { label: 'Preparing', glyph: '◐', ...STAFF_READY };
    case 'ready':
      return { label: 'Ready', glyph: '●', ...STAFF_SERVE };
    case 'served':
      return kind === 'tea'
        ? { label: 'Served, drinking', glyph: '✓', action: 'Tea done', busy: 'Saving\u2026', confirmed: '\u2713 Tea done' }
        : null;
    case 'locked':
      return kind === 'shake' ? { label: 'Waiting for tea', glyph: '‖', action: null, busy: null, confirmed: null } : null;
    default:
      return null;
  }
}
