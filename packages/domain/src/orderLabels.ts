import type { OrderKind, OrderState } from './checkin';

/** Order state copy (04 UX §0): text + glyph (glyph hidden from TalkBack); helper null where UX §0 shows "—". */
export type OrderStateLabel = { label: string; glyph: string; helper: string | null };

const UNKNOWN: OrderStateLabel = { label: 'Ask at the counter', glyph: 'i', helper: 'Please ask the staff at the counter.' };

/**
 * Shared by the member status screen (04-B), the 05 console and the 06 TV board. `token` is the formatted visit
 * token (formatToken output, e.g. "012"); only the two "In queue" helpers use it. Any pair not in UX §0
 * (e.g. 05 cancel) → "Ask at the counter". Not synced to _shared (no Edge Function needs it, N-3).
 */
export function orderStateLabel(kind: OrderKind, state: OrderState, token?: string): OrderStateLabel {
  const tokenText = token === undefined ? 'your token' : `token ${token}`;
  if (kind === 'tea') {
    switch (state) {
      case 'queued':
        return { label: 'In queue', glyph: '○', helper: `Wait for ${tokenText} at the tea counter.` };
      case 'preparing':
        return { label: 'Being prepared', glyph: '◐', helper: 'Your tea is being made.' };
      case 'served':
        return { label: 'Ready at the tea counter', glyph: '●', helper: 'Collect your tea at the tea counter.' };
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
      case 'served':
        return { label: 'Served', glyph: '✓', helper: null };
      default:
        return { ...UNKNOWN };
    }
  }
  return { ...UNKNOWN };
}
