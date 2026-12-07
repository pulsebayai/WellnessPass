// 04 step A2 (P-2, N-3; UX §0 "Order state copy"): one shared label function for the status screen (04-B),
// the 05 console and the 06 TV board. orderLabels.ts is NOT synced to _shared (no Edge Function needs it).
// Contract: orderStateLabel(kind, state, token?) → { label, glyph, helper }. `helper` is null where UX §0 shows "—".
// The two "queued" helpers name the visit token, so the formatted token (formatToken output, e.g. "012") is an
// optional third argument; every other row ignores it.
import { describe, expect, it } from 'vitest';
import { orderStateLabel } from './orderLabels';

const UNKNOWN = { label: 'Ask at the counter', glyph: 'i', helper: 'Please ask the staff at the counter.' };

describe('every kind × state + unknown → "Ask at the counter"', () => {
  it.each([
    ['tea', 'queued', { label: 'In queue', glyph: '○', helper: 'Wait for token 012 at the tea counter.' }],
    ['tea', 'preparing', { label: 'Being prepared', glyph: '◐', helper: 'Your tea is being made.' }],
    ['tea', 'served', { label: 'Ready at the tea counter', glyph: '●', helper: 'Collect your tea at the tea counter.' }],
    ['tea', 'completed', { label: 'Done', glyph: '✓', helper: null }],
    [
      'shake',
      'locked',
      {
        label: 'Waiting for tea',
        glyph: '‖',
        helper: 'Your shake is ordered. It joins the shake queue when your tea is done.',
      },
    ],
    ['shake', 'queued', { label: 'In queue', glyph: '○', helper: 'Wait for token 012 at the shake counter.' }],
    ['shake', 'preparing', { label: 'Being prepared', glyph: '◐', helper: 'Your shake is being made.' }],
    ['shake', 'served', { label: 'Served', glyph: '✓', helper: null }],
  ] as const)('%s %s (UX §0 row)', (kind, state, expected) => {
    expect(orderStateLabel(kind, state, '012')).toEqual(expected);
  });

  it('the token argument is used as given (4-digit token)', () => {
    expect(orderStateLabel('tea', 'queued', '1000').helper).toBe('Wait for token 1000 at the tea counter.');
    expect(orderStateLabel('shake', 'queued', '1000').helper).toBe('Wait for token 1000 at the shake counter.');
  });

  it('rows without a token in their copy are the same with or without the token argument', () => {
    expect(orderStateLabel('tea', 'preparing')).toEqual(orderStateLabel('tea', 'preparing', '012'));
    expect(orderStateLabel('shake', 'locked')).toEqual(orderStateLabel('shake', 'locked', '012'));
    expect(orderStateLabel('shake', 'served')).toEqual(orderStateLabel('shake', 'served', '012'));
  });

  // Not in the UX §0 table: tea locked/cancelled, shake completed/cancelled (05 cancel), unknown values.
  it.each([
    ['tea', 'locked'],
    ['tea', 'cancelled'],
    ['shake', 'completed'],
    ['shake', 'cancelled'],
    ['tea', 'mystery_state'],
    ['shake', ''],
    ['coffee', 'queued'],
  ])('%s %s → Ask at the counter', (kind, state) => {
    expect(orderStateLabel(kind as never, state as never, '012')).toEqual(UNKNOWN);
  });
});
