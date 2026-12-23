// 04 step A2 (P-2, N-3; UX §0 "Order state copy"): one shared label function for the status screen (04-B),
// the 05 console and the 06 TV board. orderLabels.ts is NOT synced to _shared (no Edge Function needs it).
// Contract: orderStateLabel(kind, state, token?) → { label, glyph, helper }. `helper` is null where UX §0 shows "—".
// The two "queued" helpers name the visit token, so the formatted token (formatToken output, e.g. "012") is an
// optional third argument; every other row ignores it.
import { describe, expect, it } from 'vitest';
import { orderStateLabel, staffOrderStateLabel } from './orderLabels';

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
    // 11 A8 (spec "11-A compatibility strings", C-3; E-11 ready rows): member `ready`, final ux §4 wording now.
    // `spoken` = the TalkBack label (the "!!" is not read); only the ready rows carry it.
    ['tea', 'ready', { label: 'Ready, Collect!!', glyph: '●', helper: 'Collect your tea at the tea counter.', spoken: 'Ready, collect' }],
    ['shake', 'ready', { label: 'Ready, Collect!!', glyph: '●', helper: 'Collect your shake at the shake counter.', spoken: 'Ready, collect' }],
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
    expect(orderStateLabel('tea', 'ready')).toEqual(orderStateLabel('tea', 'ready', '012'));
    expect(orderStateLabel('shake', 'ready')).toEqual(orderStateLabel('shake', 'ready', '012'));
  });

  // 05 A3, owner-approved contract change #15 (designer P-12, 9 Dec): `cancelled` now has its own copy (below);
  // every other pair not in the UX §0 table (tea locked, shake completed, unknown values) still → "Ask at the counter".
  it.each([
    ['tea', 'locked'],
    ['shake', 'completed'],
    ['tea', 'mystery_state'],
    ['shake', ''],
    ['coffee', 'queued'],
  ])('%s %s → Ask at the counter', (kind, state) => {
    expect(orderStateLabel(kind as never, state as never, '012')).toEqual(UNKNOWN);
  });
});

// 05 A3 (#15; designer P-12, 9 Dec): member `cancelled` label for tea and shake. Glyph ✕ = U+2715 (hidden from
// TalkBack, rendered in B6 as an ink-on-line pill). No helper. The token argument is ignored.
describe('cancelled (tea and shake) → Cancelled ✕, no helper (#15, P-12)', () => {
  const CANCELLED = { label: 'Cancelled', glyph: '\u2715', helper: null };
  it.each([['tea'], ['shake']] as const)('%s cancelled', (kind) => {
    expect(orderStateLabel(kind, 'cancelled', '012')).toEqual(CANCELLED);
    expect(orderStateLabel(kind, 'cancelled')).toEqual(CANCELLED);
    expect(orderStateLabel(kind, 'cancelled').glyph).toBe('✕');
  });
  it('cancelled is no longer "Ask at the counter"; an unknown state still is', () => {
    expect(orderStateLabel('tea', 'cancelled').label).not.toBe(UNKNOWN.label);
    expect(orderStateLabel('shake', 'cancelled').label).not.toBe(UNKNOWN.label);
    expect(orderStateLabel('tea', 'mystery_state' as never)).toEqual(UNKNOWN);
    expect(orderStateLabel('shake', 'mystery_state' as never)).toEqual(UNKNOWN);
  });
});

// 05 A3 (spec UX §0 item 2): staff pill + glyph + primary action + busy label + 800 ms confirmed label, per
// kind × state. null = the card is not on the staff queue (tea completed, shake served, cancelled, unknown).
// Staff and member wording differ on purpose ("Served, drinking" vs "Ready at the tea counter").
describe('staffOrderStateLabel every kind × state (UX §0 2)', () => {
  const START = { action: 'Start preparing', busy: 'Starting…', confirmed: '✓ Preparing' };
  const SERVE = { action: 'Mark served', busy: 'Marking served…', confirmed: '✓ Served' };
  // 11 A8 (spec "11-A compatibility strings", C-3; E-11): own `preparing` → Mark ready; own `ready` → Mark served.
  const READY = { action: 'Mark ready', busy: 'Marking ready…', confirmed: '✓ Ready' };
  it.each([
    ['tea', 'queued', { label: 'In queue', glyph: '○', ...START }],
    ['tea', 'preparing', { label: 'Preparing', glyph: '◐', ...READY }],
    ['tea', 'ready', { label: 'Ready', glyph: '●', ...SERVE }],
    ['tea', 'served', { label: 'Served, drinking', glyph: '●', action: 'Tea done', busy: 'Saving…', confirmed: '✓ Tea done' }],
    ['tea', 'locked', null],
    ['tea', 'completed', null],
    ['tea', 'cancelled', null],
    ['shake', 'locked', { label: 'Waiting for tea', glyph: '‖', action: null, busy: null, confirmed: null }],
    ['shake', 'queued', { label: 'In queue', glyph: '○', ...START }],
    ['shake', 'preparing', { label: 'Preparing', glyph: '◐', ...READY }],
    ['shake', 'ready', { label: 'Ready', glyph: '●', ...SERVE }],
    ['shake', 'served', null],
    ['shake', 'completed', null],
    ['shake', 'cancelled', null],
  ] as const)('%s %s', (kind, state, expected) => {
    expect(staffOrderStateLabel(kind, state)).toEqual(expected);
  });

  it.each([
    ['tea', 'mystery_state'],
    ['shake', ''],
    ['coffee', 'queued'],
  ])('unknown %s %s → null', (kind, state) => {
    expect(staffOrderStateLabel(kind as never, state as never)).toBeNull();
  });

  it('ellipsis is the single character U+2026 and the tick is U+2713', () => {
    expect(staffOrderStateLabel('tea', 'queued')?.busy).toBe('Starting\u2026');
    expect(staffOrderStateLabel('tea', 'served')?.confirmed).toBe('\u2713 Tea done');
    expect(staffOrderStateLabel('tea', 'preparing')?.busy).toBe('Marking ready\u2026');
    expect(staffOrderStateLabel('shake', 'preparing')?.confirmed).toBe('\u2713 Ready');
  });
});

// 11 A8 (spec "11-A compatibility strings", C-3): every string 11-A does not own stays as it is until 11-B.
describe('11-A compat: existing staff and member strings unchanged', () => {
  it('staff pill "In queue" ○ for queued, "Served, drinking" ● for tea served; member tea served "Ready at the tea counter"', () => {
    expect(staffOrderStateLabel('tea', 'queued')).toMatchObject({ label: 'In queue', glyph: '○' });
    expect(staffOrderStateLabel('tea', 'served')).toMatchObject({ label: 'Served, drinking', glyph: '●' });
    expect(orderStateLabel('tea', 'served')).toEqual({
      label: 'Ready at the tea counter',
      glyph: '●',
      helper: 'Collect your tea at the tea counter.',
    });
  });
  it('only the ready rows carry a spoken label', () => {
    for (const kind of ['tea', 'shake'] as const) {
      for (const state of ['locked', 'queued', 'preparing', 'served', 'completed', 'cancelled'] as const) {
        expect((orderStateLabel(kind, state) as { spoken?: string }).spoken).toBeUndefined();
      }
    }
  });
});
