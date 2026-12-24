// 05 step A3 (spec FR-9; plan A3, P-3, P-5 as amended by architect I-1; AC-19a domain side; UX §0 6/7).
// queue.ts is import-free: scripts/sync-domain.sh copies it verbatim to supabase/functions/_shared/queue.ts
// (queue-action imports validateQueueRequest from there; domain-sync.test.sh checks both copies and the
// no-import rule). It declares its own literal types (QueueOrderKind, QueueOrderState), structurally equal to
// checkin.ts OrderKind / OrderState.
//
// validateQueueRequest check order (P-5 / I-1):
//   (1) invalid_request  — any shape fault: not a plain object; unknown action; missing or extra key (a missing
//       `reason` key included); non-UUID id/key; expectedState not an order_state enum value; reason present but
//       neither a string nor null, or a string longer than 400 raw chars; refund not a boolean.
//   (2) invalid_transition — expectedState is an enum value with no staff edge for ANY kind (the body carries an
//       orderId, not the kind, so only locked / completed / cancelled are knowable here; `served` is a tea edge
//       and is left to SQL for shakes).
//   (3) reason_required — reason is null, or its trimmed length is outside 3–200.
// UUID = the member-checkin idempotencyKey check (hex 8-4-4-4-12, any version).
import { describe, expect, it } from 'vitest';
import * as domain from './index';
import {
  DEFAULT_POLL_INTERVAL_MS,
  NOT_SERVED_WINDOW_DAYS,
  POLL_INTERVAL_MAX_MS,
  POLL_INTERVAL_MIN_MS,
  QUEUE_ACTIONS,
  QUEUE_ACTION_TIMEOUT_MS,
  REASON_MAX,
  REASON_MIN,
  SERVED_LINGER_DEFAULT_S,
  SETTINGS_REFRESH_MS,
  STAFF_NEXT_STATE,
  STAFF_QUEUE_COLUMNS,
  VISIT_END_REASONS,
  OPEN_ORDER_STATES,
  compareInstants,
  fifoFirst,
  isOpenOrderState,
  isValidReason,
  nextStaffState,
  queueActionFor,
  normalizePollInterval,
  pollIsStale,
  validateQueueRequest,
} from './queue';

const KEY = '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f';
const ORDER = '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d';
const VISIT = 'c0ffee00-1234-4abc-9def-0123456789ab';

// 11 A5 (E-11, AC-22, P-5): `advance` is retired; a pre-11 client's body is refused as invalid_request. `start` takes
// a queued order (no expectedState); `step` moves preparing → ready → served and tea served → completed.
const OLD_ADVANCE = { action: 'advance', idempotencyKey: KEY, orderId: ORDER, expectedState: 'queued' } as const;
const START = { action: 'start', idempotencyKey: KEY, orderId: ORDER } as const;
const STEP = { action: 'step', idempotencyKey: KEY, orderId: ORDER, expectedState: 'preparing' } as const;
const OWNER = '5e4d3c2b-1a09-4f8e-b7d6-c5b4a3928170';
// 11 A6 (AC-16, AC-22): takeover {idempotencyKey, orderId, expectedOwnerId}; the owner check is SQL's.
const TAKEOVER = { action: 'takeover', idempotencyKey: KEY, orderId: ORDER, expectedOwnerId: OWNER } as const;
const TEA_DONE = { action: 'tea_done', idempotencyKey: KEY, visitId: VISIT } as const;
const CANCEL = { action: 'cancel', idempotencyKey: KEY, visitId: VISIT, reason: 'Member left', refund: false } as const;
const REFUND = { action: 'refund', idempotencyKey: KEY, visitId: VISIT, reason: 'Member left' } as const;

/** Copy of `body` without `key`. */
function without(body: Record<string, unknown>, key: string): Record<string, unknown> {
  const b = { ...body };
  delete b[key];
  return b;
}

const ALL_STATES = ['locked', 'queued', 'preparing', 'ready', 'served', 'completed', 'cancelled'] as const;
const KINDS = ['tea', 'shake'] as const;

// 11 A5 (E-11, spec API → @wp/domain): + `ready` between preparing and served for both kinds (7 edges).
describe('STAFF_NEXT_STATE exact; nextStaffState over every kind × state (7 edges, all else null)', () => {
  it('STAFF_NEXT_STATE is the 11 spec literal', () => {
    expect(STAFF_NEXT_STATE).toEqual({
      tea: { queued: 'preparing', preparing: 'ready', ready: 'served', served: 'completed' },
      shake: { queued: 'preparing', preparing: 'ready', ready: 'served' },
    });
  });

  const EDGES: Record<string, string> = {
    'tea queued': 'preparing',
    'tea preparing': 'ready',
    'tea ready': 'served',
    'tea served': 'completed',
    'shake queued': 'preparing',
    'shake preparing': 'ready',
    'shake ready': 'served',
  };
  const grid = KINDS.flatMap((k) => ALL_STATES.map((s) => [k, s, EDGES[`${k} ${s}`] ?? null] as const));
  it.each(grid)('%s %s → %s', (kind, state, next) => {
    expect(nextStaffState(kind, state)).toBe(next);
  });

  it('exactly 7 edges in the grid', () => {
    expect(grid.filter(([, , n]) => n !== null)).toHaveLength(7);
  });

  it.each([
    ['tea', 'mystery'],
    ['shake', ''],
    ['coffee', 'queued'],
  ])('unknown %s %s → null', (kind, state) => {
    expect(nextStaffState(kind as never, state as never)).toBeNull();
  });
});

describe('normalizePollInterval: 1000, 2000, 30000 kept; 999, 30001, 1500.5, NaN, "2000", null, undefined → 2000', () => {
  it.each([1000, 1001, 2000, 5000, 29999, 30000])('%s kept', (n) => {
    expect(normalizePollInterval(n)).toBe(n);
  });

  it.each([
    [999],
    [30001],
    [0],
    [-2000],
    [1500.5],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    ['2000'],
    [null],
    [undefined],
    [{}],
    [true],
  ])('%s → 2000 (default, not the nearest bound)', (n) => {
    expect(normalizePollInterval(n)).toBe(2000);
  });
});

describe('pollIsStale false at 2i, true at 2i + 1', () => {
  it.each([1000, 2000, 30000])('interval %i', (i) => {
    const last = 1_700_000_000_000;
    expect(pollIsStale(last, last, i)).toBe(false);
    expect(pollIsStale(last, last + i, i)).toBe(false);
    expect(pollIsStale(last, last + 2 * i, i)).toBe(false);
    expect(pollIsStale(last, last + 2 * i + 1, i)).toBe(true);
    expect(pollIsStale(last, last + 10 * i, i)).toBe(true);
  });
});

describe('constants exact (timeouts, bounds, SETTINGS_REFRESH_MS, SERVED_LINGER_DEFAULT_S, REASON_*, NOT_SERVED_WINDOW_DAYS, VISIT_END_REASONS, QUEUE_ACTIONS)', () => {
  it('numbers', () => {
    expect(QUEUE_ACTION_TIMEOUT_MS).toBe(10_000);
    expect(DEFAULT_POLL_INTERVAL_MS).toBe(2_000);
    expect(POLL_INTERVAL_MIN_MS).toBe(1_000);
    expect(POLL_INTERVAL_MAX_MS).toBe(30_000);
    expect(SETTINGS_REFRESH_MS).toBe(600_000);
    expect(SERVED_LINGER_DEFAULT_S).toBe(60);
    expect(REASON_MIN).toBe(3);
    expect(REASON_MAX).toBe(200);
    expect(NOT_SERVED_WINDOW_DAYS).toBe(7);
  });

  it('lists in order', () => {
    expect([...VISIT_END_REASONS]).toEqual(['served', 'staff_cancelled', 'day_closed']);
    // 11 A6 (AR-5, P-5 (b)): the final spec list; `takeover` in spec position 3.
    expect([...QUEUE_ACTIONS]).toEqual(['start', 'step', 'takeover', 'tea_done', 'cancel', 'refund', 'guest']);
  });

  it('./index re-exports queue (06 imports normalizePollInterval, pollIsStale, DEFAULT_POLL_INTERVAL_MS, SERVED_LINGER_DEFAULT_S)', () => {
    expect(domain.normalizePollInterval).toBe(normalizePollInterval);
    expect(domain.pollIsStale).toBe(pollIsStale);
    expect(domain.DEFAULT_POLL_INTERVAL_MS).toBe(2_000);
    expect(domain.SERVED_LINGER_DEFAULT_S).toBe(60);
    expect(domain.validateQueueRequest).toBe(validateQueueRequest);
    expect(domain.STAFF_QUEUE_COLUMNS).toBe(STAFF_QUEUE_COLUMNS);
    expect(domain.nextStaffState).toBe(nextStaffState);
  });

  it('./index re-exports the 11 helpers (A5)', () => {
    expect([typeof isOpenOrderState, typeof queueActionFor, typeof fifoFirst, Array.isArray(OPEN_ORDER_STATES)]).toEqual([
      'function',
      'function',
      'function',
      true,
    ]);
    expect(domain.OPEN_ORDER_STATES).toBe(OPEN_ORDER_STATES);
    expect(domain.isOpenOrderState).toBe(isOpenOrderState);
    expect(domain.queueActionFor).toBe(queueActionFor);
    expect(domain.fifoFirst).toBe(fifoFirst);
  });
});

// 11 A5 (spec API → @wp/domain, AR-6): open = preparing | ready; the client action for a state; the FIFO-first
// queued row (client hint only; SQL decides). Tie-break (queuedAt, tokenNo, orderId) = the SQL order.
describe('OPEN_ORDER_STATES / isOpenOrderState / queueActionFor (11 A5)', () => {
  it('OPEN_ORDER_STATES is exactly [preparing, ready]', () => {
    expect([...OPEN_ORDER_STATES]).toEqual(['preparing', 'ready']);
  });
  it.each(ALL_STATES.map((s) => [s, s === 'preparing' || s === 'ready'] as const))('isOpenOrderState(%s) → %s', (s, open) => {
    expect(isOpenOrderState(s)).toBe(open);
  });
  it.each([['mystery'], [''], [null], [undefined], [1]])('isOpenOrderState(%j) → false', (s) => {
    expect(isOpenOrderState(s as never)).toBe(false);
  });
  const ACTION_FOR: Record<string, 'start' | 'step' | null> = {
    locked: null,
    queued: 'start',
    preparing: 'step',
    ready: 'step',
    served: 'step',
    completed: null,
    cancelled: null,
  };
  it.each(ALL_STATES.map((s) => [s, ACTION_FOR[s]] as const))('queueActionFor(%s) → %s', (s, a) => {
    expect(queueActionFor(s)).toBe(a);
  });
  it.each([['mystery'], [''], [null], [undefined]])('queueActionFor(%j) → null', (s) => {
    expect(queueActionFor(s as never)).toBeNull();
  });
});

describe('fifoFirst (11 A5, AR-6)', () => {
  type Row = { state: (typeof ALL_STATES)[number]; queuedAt: string; tokenNo: number; orderId: string; tag: string };
  const r = (tag: string, state: Row['state'], queuedAt: string, tokenNo: number, orderId: string): Row => ({
    state,
    queuedAt,
    tokenNo,
    orderId,
    tag,
  });
  const T1 = '2026-12-23T04:00:00.000Z';
  const T2 = '2026-12-23T04:00:05.000Z';
  const T3 = '2026-12-23T04:01:00.000Z';
  const A = '00000000-0000-4000-8000-00000000000a';
  const B = '00000000-0000-4000-8000-00000000000b';

  it('empty list → null', () => expect(fifoFirst([])).toBeNull());
  it('no queued row → null (preparing, ready, served, locked are never picked)', () => {
    expect(fifoFirst([r('p', 'preparing', T1, 1, A), r('r', 'ready', T1, 2, A), r('s', 'served', T1, 3, A), r('l', 'locked', T1, 4, A)])).toBeNull();
  });
  it('earliest queuedAt wins, whatever the token and list order', () => {
    expect(fifoFirst([r('late', 'queued', T3, 1, A), r('early', 'queued', T1, 9, B), r('mid', 'queued', T2, 2, A)])?.tag).toBe('early');
  });
  it('an older non-queued row does not count', () => {
    expect(fifoFirst([r('prep', 'preparing', T1, 1, A), r('q', 'queued', T2, 2, A)])?.tag).toBe('q');
  });
  it('equal queuedAt → smaller tokenNo', () => {
    expect(fifoFirst([r('t7', 'queued', T1, 7, A), r('t3', 'queued', T1, 3, B)])?.tag).toBe('t3');
  });
  it('equal queuedAt and tokenNo → smaller orderId', () => {
    expect(fifoFirst([r('b', 'queued', T1, 5, B), r('a', 'queued', T1, 5, A)])?.tag).toBe('a');
  });
  it('returns the row object itself and does not reorder the input', () => {
    const rows = [r('x', 'queued', T2, 2, A), r('y', 'queued', T1, 1, B)];
    const copy = [...rows];
    expect(fifoFirst(rows)).toBe(rows[1]);
    expect(rows).toEqual(copy);
  });

  // 11 B2 — A13 reviewer nit N-4 (queue.ts:61): Postgres `timestamptz` has microseconds and the SQL FIFO compares them
  // (spec Part 5 FIFO SQL: `queued_at`, then token, then order id). `staff_queue` returns PostgREST timestamps with up
  // to 6 fraction digits ("…:00.000900+00:00"); `Date.parse` keeps only milliseconds, so two orders queued within one
  // millisecond tie and the token decides, against the SQL. Contract: the comparison keeps every fraction digit the
  // string carries (µs), compares instants (offsets honoured), and only an exact instant tie falls to tokenNo, orderId.
  describe('sub-millisecond queuedAt (N-4)', () => {
    it('same millisecond, earlier microsecond wins over a smaller token (the SQL order)', () => {
      const late = r('late-us', 'queued', '2026-12-23T04:00:00.000900+00:00', 3, A);
      const early = r('early-us', 'queued', '2026-12-23T04:00:00.000100+00:00', 5, B);
      expect(fifoFirst([late, early])?.tag).toBe('early-us');
      expect(fifoFirst([early, late])?.tag).toBe('early-us');
    });
    it('microseconds against a millisecond-only string: 04:00:00.0005 is after 04:00:00.000 and before 04:00:00.001', () => {
      const ms0 = r('ms0', 'queued', '2026-12-23T04:00:00.000Z', 9, B);
      const us500 = r('us500', 'queued', '2026-12-23T04:00:00.0005+00:00', 1, A);
      const ms1 = r('ms1', 'queued', '2026-12-23T04:00:00.001Z', 1, A);
      expect(fifoFirst([us500, ms0])?.tag).toBe('ms0');
      expect(fifoFirst([ms1, us500])?.tag).toBe('us500');
    });
    it('instants compare across offsets with microseconds (10:30:00.000200+05:30 is after 05:00:00.000100Z)', () => {
      const ist = r('ist', 'queued', '2026-12-23T10:30:00.000200+05:30', 1, A);
      const utc = r('utc', 'queued', '2026-12-23T05:00:00.000100+00:00', 2, B);
      expect(fifoFirst([ist, utc])?.tag).toBe('utc');
    });
    it('exact same instant written two ways ("…000100+00:00" and "…0001Z") is a tie → smaller tokenNo', () => {
      const x = r('t4', 'queued', '2026-12-23T05:00:00.000100+00:00', 4, A);
      const y = r('t2', 'queued', '2026-12-23T05:00:00.0001Z', 2, B);
      expect(fifoFirst([x, y])?.tag).toBe('t2');
    });
  });

  // 11 B9 reviewer N-5: `instantParts` maps an unparsable string to [NaN, 0], and `NaN !== x` made compareInstants
  // answer 1 for (bad, good) AND for (good, bad), so Array.prototype.sort got an inconsistent comparator (order then
  // depends on the input order). Contract: an unparsable instant sorts after every parsable one, two unparsable
  // instants tie (0, so compareFifo falls to tokenNo, orderId), and the comparator is antisymmetric.
  describe('compareInstants with unparsable input (B9 N-5)', () => {
    const T1 = '2026-12-23T04:00:00.000100+00:00';
    const T2 = '2026-12-23T04:00:01Z';
    const BAD = ['not-a-time', '', '2026-13-45T99:99:99Z'];
    const sign = (n: number) => (n > 0 ? 1 : n < 0 ? -1 : 0);

    it('unparsable sorts last: compare(bad, good) > 0 and compare(good, bad) < 0', () => {
      for (const bad of BAD) {
        for (const good of [T1, T2]) {
          expect(compareInstants(bad, good)).toBeGreaterThan(0);
          expect(compareInstants(good, bad)).toBeLessThan(0);
        }
      }
    });
    it('two unparsable instants tie (0), the same one included', () => {
      for (const a of BAD) for (const b of BAD) expect(compareInstants(a, b)).toBe(0);
    });
    it('antisymmetric over every pair of parsable and unparsable values; reflexive 0', () => {
      const all = [T1, T2, ...BAD];
      for (const a of all) {
        expect(compareInstants(a, a)).toBe(0);
        for (const b of all) expect(sign(compareInstants(a, b))).toBe(-sign(compareInstants(b, a)) || 0);
      }
    });
    it('sort puts parsable instants first in time order and unparsable ones last, whatever the input order', () => {
      const want = [T1, T2];
      for (const input of [
        ['not-a-time', T2, '', T1],
        [T2, 'not-a-time', T1, ''],
        ['', T1, 'not-a-time', T2],
      ]) {
        const out = [...input].sort(compareInstants);
        expect(out.slice(0, 2)).toEqual(want);
        expect(out.slice(2).sort()).toEqual(['', 'not-a-time']);
      }
    });
    it('fifoFirst: a row with an unparsable queuedAt never wins over a parsable one, in either order; two unparsable → tokenNo', () => {
      const bad = r('bad', 'queued', 'not-a-time', 1, A);
      const good = r('good', 'queued', T2, 9, B);
      expect(fifoFirst([bad, good])?.tag).toBe('good');
      expect(fifoFirst([good, bad])?.tag).toBe('good');
      const bad2 = r('bad2', 'queued', '', 0, B);
      expect(fifoFirst([bad, bad2])?.tag).toBe('bad2');
      expect(fifoFirst([bad2, bad])?.tag).toBe('bad2');
    });
  });
});

// 07-B B8, ruled #6 (owner 15 Dec 14:56; spec-07b §9): + 'visit_kind' (D-56 amended, D-65).
// 10 S6 (AC-20, D-68): + 'ice_label' after visit_kind. The view has 25 columns; the app selects these 22 (0038 keeps its 20-name subset check, N-1).
// 11 A4 (E-11, AC-19, R-5): + the 14 appended staff_queue columns after ice_label, in spec Part 6 order (36 names; the view has 39).
describe('STAFF_QUEUE_COLUMNS exact list', () => {
  it('STAFF_QUEUE_COLUMNS is exactly the 20 names + visit_kind + ice_label + the 14 11 columns (36)', () => {
    expect([...STAFF_QUEUE_COLUMNS]).toEqual([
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
    ]);
    expect(STAFF_QUEUE_COLUMNS).toHaveLength(36);
  });
});

describe('isValidReason table (2/3/200/201 trimmed, non-string)', () => {
  it.each([
    ['', false],
    ['ab', false],
    ['  ab  ', false],
    ['   ', false],
    ['abc', true],
    ['  abc  ', true],
    ['Member left', true],
    ['a'.repeat(200), true],
    [`  ${'a'.repeat(200)}  `, true],
    ['a'.repeat(201), false],
    [`\n${'a'.repeat(201)}\t`, false],
  ])('%j → %s', (s, ok) => {
    expect(isValidReason(s)).toBe(ok);
  });

  it.each([[null], [undefined], [3], [{}], [['abc']], [true]])('non-string %j → false', (v) => {
    expect(isValidReason(v)).toBe(false);
  });
});

describe('validateQueueRequest', () => {
  const ok = (body: unknown) => expect(validateQueueRequest(body)).toEqual({ ok: true, value: body });
  const fail = (body: unknown, code: 'invalid_request' | 'invalid_transition' | 'reason_required') =>
    expect(validateQueueRequest(body)).toEqual({ ok: false, code });

  describe('each shape ok', () => {
    it('start', () => ok({ ...START }));
    it.each(['preparing', 'ready', 'served'])('step expectedState %s', (s) => {
      ok({ ...STEP, expectedState: s });
    });
    it('tea_done', () => ok({ ...TEA_DONE }));
    it('cancel refund:false', () => ok({ ...CANCEL }));
    it('cancel refund:true', () => ok({ ...CANCEL, refund: true }));
    it('refund', () => ok({ ...REFUND }));
    it('reason at the bounds (3 and 200 chars)', () => {
      ok({ ...REFUND, reason: 'abc' });
      ok({ ...CANCEL, reason: 'a'.repeat(200) });
    });
    it('reason with surrounding whitespace, trimmed 3–200, raw ≤ 400 → ok', () => {
      expect(validateQueueRequest({ ...REFUND, reason: '  Member left  ' }).ok).toBe(true);
      expect(validateQueueRequest({ ...CANCEL, reason: `${' '.repeat(397)}abc` }).ok).toBe(true);
    });
    it('key order does not matter', () => {
      ok({ refund: true, reason: 'Member left', visitId: VISIT, idempotencyKey: KEY, action: 'cancel' });
    });
  });

  describe('invalid_request: not an object / unknown action', () => {
    it.each([[null], [undefined], ['start'], [42], [true], [[]], [[STEP]]])('%j', (b) => fail(b, 'invalid_request'));
    it.each([['done'], ['STEP'], ['Start'], [''], [null], [1]])('action %j', (a) => fail({ ...STEP, action: a }, 'invalid_request'));
    // 11 A5 (AC-22, P-5): a pre-11 client's `advance` body is refused as a shape fault, whatever its expectedState.
    it.each(['queued', 'preparing', 'served'])('retired action advance (expectedState %s)', (s) =>
      fail({ ...OLD_ADVANCE, expectedState: s }, 'invalid_request'),
    );
    it('advance with a start-shaped body', () => fail({ ...START, action: 'advance' }, 'invalid_request'));
    it('no action key', () => fail(without(TEA_DONE, 'action'), 'invalid_request'));
  });

  describe('invalid_request: missing key (incl. missing `reason`)', () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ['start', START, 'idempotencyKey'],
      ['start', START, 'orderId'],
      ['step', STEP, 'idempotencyKey'],
      ['step', STEP, 'orderId'],
      ['step', STEP, 'expectedState'],
      ['tea_done', TEA_DONE, 'idempotencyKey'],
      ['tea_done', TEA_DONE, 'visitId'],
      ['cancel', CANCEL, 'idempotencyKey'],
      ['cancel', CANCEL, 'visitId'],
      ['cancel', CANCEL, 'reason'],
      ['cancel', CANCEL, 'refund'],
      ['refund', REFUND, 'idempotencyKey'],
      ['refund', REFUND, 'visitId'],
      ['refund', REFUND, 'reason'],
    ];
    it.each(cases)('%s without %s', (_action, body, key) => fail(without(body, key), 'invalid_request'));
  });

  describe('invalid_request: extra key', () => {
    it.each([
      ['start + expectedState', { ...START, expectedState: 'queued' }],
      ['start + visitId', { ...START, visitId: VISIT }],
      ['start + expectedOwnerId', { ...START, expectedOwnerId: VISIT }],
      ['step + visitId', { ...STEP, visitId: VISIT }],
      ['step + reason', { ...STEP, reason: 'Member left' }],
      ['step + kind', { ...STEP, kind: 'tea' }],
      ['tea_done + orderId', { ...TEA_DONE, orderId: ORDER }],
      ['tea_done + expectedState', { ...TEA_DONE, expectedState: 'served' }],
      ['cancel + orderId', { ...CANCEL, orderId: ORDER }],
      ['cancel + centerId', { ...CANCEL, centerId: VISIT }],
      ['refund + refund flag', { ...REFUND, refund: true }],
      ['refund + extra', { ...REFUND, extra: 1 }],
    ])('%s', (_n, b) => fail(b, 'invalid_request'));
  });

  describe('invalid_request: bad UUID', () => {
    const BAD = [
      'not-a-uuid',
      '',
      '3f2b8c1e5d4a4c6b9e7f0a1b2c3d4e5f',
      '{3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f}',
      '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5',
      '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5fa',
      'zf2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f',
      ' 3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f',
      null,
      123,
    ];
    it.each(BAD)('idempotencyKey %j', (v) => {
      fail({ ...START, idempotencyKey: v }, 'invalid_request');
      fail({ ...STEP, idempotencyKey: v }, 'invalid_request');
      fail({ ...TEA_DONE, idempotencyKey: v }, 'invalid_request');
      fail({ ...CANCEL, idempotencyKey: v }, 'invalid_request');
      fail({ ...REFUND, idempotencyKey: v }, 'invalid_request');
    });
    it.each(BAD)('orderId / visitId %j', (v) => {
      fail({ ...START, orderId: v }, 'invalid_request');
      fail({ ...STEP, orderId: v }, 'invalid_request');
      fail({ ...TEA_DONE, visitId: v }, 'invalid_request');
      fail({ ...CANCEL, visitId: v }, 'invalid_request');
      fail({ ...REFUND, visitId: v }, 'invalid_request');
    });
  });

  describe('invalid_request: non-enum expectedState', () => {
    it.each([['Queued'], ['Ready'], ['waiting'], [''], [null], [1], [['ready']], [' ready']])('%j', (s) =>
      fail({ ...STEP, expectedState: s }, 'invalid_request'),
    );
  });

  describe('invalid_request: reason neither string nor null; reason > 400 raw', () => {
    it.each([[3], [true], [{}], [['Member left']], [undefined]])('reason %j', (r) => {
      fail({ ...CANCEL, reason: r }, 'invalid_request');
      fail({ ...REFUND, reason: r }, 'invalid_request');
    });
    it('401 raw chars (even if trimmed 3–200) → invalid_request', () => {
      fail({ ...CANCEL, reason: `${' '.repeat(398)}abc` }, 'invalid_request');
      fail({ ...REFUND, reason: 'a'.repeat(401) }, 'invalid_request');
    });
  });

  describe('invalid_request: refund not boolean', () => {
    it.each([['true'], [1], [0], [null], [undefined], [{}]])('refund %j', (v) => {
      fail({ ...CANCEL, refund: v }, 'invalid_request');
    });
  });

  describe('invalid_transition: enum non-edge expectedState', () => {
    // 11 A5 (AC-14): `queued` is no step edge (the only way out of queued is `start`).
    it.each(['locked', 'queued', 'completed', 'cancelled'])('step %s', (s) => fail({ ...STEP, expectedState: s }, 'invalid_transition'));
  });

  describe('reason_required: reason null; trimmed outside 3–200', () => {
    it.each([
      ['null', null],
      ['empty', ''],
      ['2 chars', 'ab'],
      ['whitespace only', '     '],
      ['2 chars padded', '   ab   '],
      ['201 chars', 'a'.repeat(201)],
      ['400 raw, 201 trimmed', `${'a'.repeat(201)}${' '.repeat(199)}`],
    ])('%s', (_n, r) => {
      fail({ ...CANCEL, reason: r }, 'reason_required');
      fail({ ...CANCEL, refund: true, reason: r }, 'reason_required');
      fail({ ...REFUND, reason: r }, 'reason_required');
    });
  });

  describe('precedence per P-5 / I-1', () => {
    it('shape fault beats invalid_transition', () => {
      fail({ ...STEP, expectedState: 'locked', idempotencyKey: 'bad' }, 'invalid_request');
      fail({ ...STEP, expectedState: 'cancelled', extra: true }, 'invalid_request');
      fail({ ...STEP, expectedState: 'completed', orderId: 'bad' }, 'invalid_request');
      fail({ ...STEP, expectedState: 'queued', orderId: 'bad' }, 'invalid_request');
    });
    it('shape fault beats reason_required', () => {
      fail({ ...CANCEL, reason: null, refund: 'yes' }, 'invalid_request');
      fail({ ...CANCEL, reason: 'ab', visitId: 'bad' }, 'invalid_request');
      fail({ ...REFUND, reason: null, extra: 1 }, 'invalid_request');
      fail({ ...REFUND, reason: '', idempotencyKey: 'bad' }, 'invalid_request');
      fail({ ...CANCEL, reason: 'a'.repeat(401), refund: true }, 'invalid_request');
    });
    it('missing `reason` key stays invalid_request (never reason_required)', () => {
      fail(without(CANCEL, 'reason'), 'invalid_request');
      fail(without({ ...CANCEL, refund: true }, 'reason'), 'invalid_request');
      fail(without(REFUND, 'reason'), 'invalid_request');
    });
    it('reason null is reason_required, not invalid_request (I-1)', () => {
      fail({ ...REFUND, reason: null }, 'reason_required');
      fail({ ...CANCEL, reason: null }, 'reason_required');
    });
  });

  it('does not throw on hostile input', () => {
    const proto = JSON.parse('{"__proto__": {"x": 1}, "action": "tea_done", "idempotencyKey": "' + KEY + '", "visitId": "' + VISIT + '"}');
    expect(() => validateQueueRequest(proto)).not.toThrow();
    expect(validateQueueRequest(proto)).toEqual({ ok: false, code: 'invalid_request' });
    expect(() => validateQueueRequest(Object.create(null))).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// 07-B step B3 (spec-07b API → `queue-action` action `guest`, AC-B3 400 invalid_request row, FR-B5; ruled #5 above).
// The guest body has exactly 7 keys: action, idempotencyKey, centerId, teaFlavorId, surprise, temperatureId, shakeId.
// Shape only: centerId and idempotencyKey UUIDs; teaFlavorId, temperatureId, shakeId each null or a UUID; surprise a
// boolean; anything else → invalid_request. The selection rules (shake_required, invalid_order) are NOT in
// validateQueueRequest (queue.ts stays import-free; queue-action runs validateOrderSelection after it), so a body with
// a null shake or a null temperature, or surprise true with a flavor, is still `ok` here.
// Red before B3: every `ok` case below (QUEUE_ACTIONS lacks 'guest', so a guest body is invalid_request). The
// invalid_request cases pass before B3 only vacuously (an unknown action is already invalid_request): they are
// listed as green on arrival, not as red evidence.
describe('validateQueueRequest guest (07-B B3, AC-B3, FR-B5)', () => {
  const CENTER = '5e1f0c2a-7b3d-4e9f-a1b2-c3d4e5f6a7b8';
  const FLAVOR = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const TEMP = '1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
  const SHAKE = '2c3d4e5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f';
  const GUEST = {
    action: 'guest',
    idempotencyKey: KEY,
    centerId: CENTER,
    teaFlavorId: FLAVOR,
    surprise: false,
    temperatureId: TEMP,
    shakeId: SHAKE,
  } as const;
  const SURPRISE = { ...GUEST, teaFlavorId: null, surprise: true } as const;
  const GUEST_KEYS = ['action', 'idempotencyKey', 'centerId', 'teaFlavorId', 'surprise', 'temperatureId', 'shakeId'];
  const ok = (body: unknown) => expect(validateQueueRequest(body)).toEqual({ ok: true, value: body });
  const bad = (body: unknown) => expect(validateQueueRequest(body)).toEqual({ ok: false, code: 'invalid_request' });

  describe('validateQueueRequest guest: the 7 keys → ok (value = the body)', () => {
    it('flavor chosen, surprise false', () => ok({ ...GUEST }));
    it('surprise true, teaFlavorId null', () => ok({ ...SURPRISE }));
    it('null temperature (selection rules are left to queue-action: shape only here)', () => ok({ ...GUEST, temperatureId: null }));
    it('null shake (shake_required is decided after validateQueueRequest)', () => ok({ ...GUEST, shakeId: null }));
    it('surprise true with a flavor, surprise false with a null flavor (invalid_order is decided after validateQueueRequest)', () => {
      ok({ ...GUEST, surprise: true });
      ok({ ...GUEST, teaFlavorId: null, surprise: false });
    });
    it('all three menu ids null', () => ok({ ...SURPRISE, temperatureId: null, shakeId: null }));
    it('upper-case UUIDs (same UUID check as the other actions)', () =>
      ok({ ...GUEST, idempotencyKey: KEY.toUpperCase(), centerId: CENTER.toUpperCase(), shakeId: SHAKE.toUpperCase() }));
    it('key order does not matter', () =>
      ok({ shakeId: SHAKE, temperatureId: TEMP, surprise: false, teaFlavorId: FLAVOR, centerId: CENTER, idempotencyKey: KEY, action: 'guest' }));
    it('the guest body has exactly the 7 spec keys (self-check of this fixture)', () => {
      expect(Object.keys(GUEST).sort()).toEqual([...GUEST_KEYS].sort());
    });
  });

  describe('validateQueueRequest guest: missing key → invalid_request', () => {
    it.each(GUEST_KEYS.filter((k) => k !== 'action'))('without %s', (k) => bad(without(GUEST, k)));
    it('without teaFlavorId on a surprise body (null must be sent, never omitted; D-48 hash)', () => bad(without(SURPRISE, 'teaFlavorId')));
  });

  describe('validateQueueRequest guest: extra key → invalid_request', () => {
    it.each([
      ['visitId', { ...GUEST, visitId: VISIT }],
      ['orderId', { ...GUEST, orderId: ORDER }],
      ['reason', { ...GUEST, reason: 'Member left' }],
      ['refund', { ...GUEST, refund: false }],
      ['centerSlug', { ...GUEST, centerSlug: 'e2e-center' }],
      ['scanToSubmitMs', { ...GUEST, scanToSubmitMs: 1000 }],
      ['name', { ...GUEST, name: 'Walk-in' }],
    ])('+ %s', (_k, b) => bad(b));
  });

  describe('validateQueueRequest guest: centerId / idempotencyKey not a UUID → invalid_request', () => {
    const BAD = ['', 'x', 'e2e-center', '5e1f0c2a7b3d4e9fa1b2c3d4e5f6a7b8', `{${CENTER}}`, ` ${CENTER}`, null, 1, true, [CENTER], {}];
    it.each(BAD)('centerId %j', (v) => bad({ ...GUEST, centerId: v }));
    it.each(BAD)('idempotencyKey %j', (v) => bad({ ...GUEST, idempotencyKey: v }));
  });

  describe('validateQueueRequest guest: a menu id neither null nor a UUID → invalid_request', () => {
    const BAD = ['', 'x', 1, 0, false, true, 'ginger', [FLAVOR], {}, `${FLAVOR}x`];
    it.each(BAD)('teaFlavorId %j', (v) => bad({ ...GUEST, teaFlavorId: v }));
    it.each(BAD)('temperatureId %j', (v) => bad({ ...GUEST, temperatureId: v }));
    it.each(BAD)('shakeId %j', (v) => bad({ ...GUEST, shakeId: v }));
  });

  describe('validateQueueRequest guest: surprise not a boolean → invalid_request', () => {
    it.each([['true'], ['false'], [null], [0], [1], [{}], [[]]])('surprise %j', (v) => bad({ ...GUEST, surprise: v }));
    it('surprise undefined (key present, value undefined)', () => bad({ ...GUEST, surprise: undefined }));
  });

  describe('validateQueueRequest guest: other actions keep their shapes (guest keys are not accepted there)', () => {
    it('start / step + centerId → invalid_request', () => {
      bad({ ...START, centerId: CENTER });
      bad({ ...STEP, centerId: CENTER });
    });
    it('tea_done with the guest keys → invalid_request', () => bad({ ...GUEST, action: 'tea_done' }));
    it('action "Guest" / "guests" → invalid_request', () => {
      bad({ ...GUEST, action: 'Guest' });
      bad({ ...GUEST, action: 'guests' });
    });
  });
});

// 10 S6 (spec AC-18, API → queue-action guest; D-68): guest accepts an optional 8th key `iceId` (null or UUID;
// anything else → invalid_request, key present with value undefined included); every other action keeps its exact
// key set, so `iceId` there is an extra key; the 07-B extra-key refusals stay refused with `iceId` present.
describe('validateQueueRequest guest iceId (10 S6, AC-18)', () => {
  const CENTER = '5e1f0c2a-7b3d-4e9f-a1b2-c3d4e5f6a7b8';
  const FLAVOR = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const TEMP = '1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
  const SHAKE = '2c3d4e5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f';
  const ICE = '3d4e5f6a-7b8c-4d9e-9f0a-2b3c4d5e6f7a';
  const GUEST = {
    action: 'guest',
    idempotencyKey: KEY,
    centerId: CENTER,
    teaFlavorId: FLAVOR,
    surprise: false,
    temperatureId: TEMP,
    shakeId: SHAKE,
  } as const;
  const GUEST_ICE = { ...GUEST, iceId: ICE } as const;
  const ok = (body: unknown) => expect(validateQueueRequest(body)).toEqual({ ok: true, value: body });
  const bad = (body: unknown) => expect(validateQueueRequest(body)).toEqual({ ok: false, code: 'invalid_request' });

  describe('8 keys with iceId null or a UUID → ok (value = the body)', () => {
    it('7 keys (no iceId) still ok', () => ok({ ...GUEST }));
    it('iceId a UUID', () => ok({ ...GUEST_ICE }));
    it('iceId null', () => ok({ ...GUEST, iceId: null }));
    it('iceId upper-case UUID', () => ok({ ...GUEST, iceId: ICE.toUpperCase() }));
    it('surprise body with iceId', () => ok({ ...GUEST_ICE, teaFlavorId: null, surprise: true }));
    it('shakeId null with iceId (shake_required is decided after validateQueueRequest)', () => ok({ ...GUEST_ICE, shakeId: null }));
    it('key order does not matter', () =>
      ok({ iceId: ICE, shakeId: SHAKE, temperatureId: TEMP, surprise: false, teaFlavorId: FLAVOR, centerId: CENTER, idempotencyKey: KEY, action: 'guest' }));
  });

  describe('iceId neither null nor a UUID → invalid_request', () => {
    const BAD = ['', 'x', 1, 0, false, true, 'with-ice', [ICE], {}, `${ICE}x`, ` ${ICE}`, `{${ICE}}`, '3d4e5f6a7b8c4d9e9f0a2b3c4d5e6f7a'];
    it.each(BAD)('iceId %j', (v) => bad({ ...GUEST, iceId: v }));
    it('iceId undefined (key present, value undefined)', () => bad({ ...GUEST, iceId: undefined }));
  });

  describe('a required guest key missing is still refused when iceId is present', () => {
    it.each(['idempotencyKey', 'centerId', 'teaFlavorId', 'surprise', 'temperatureId', 'shakeId'])('without %s', (k) =>
      bad(without(GUEST_ICE, k)),
    );
  });

  describe('07-B extra-key refusals unchanged with iceId present', () => {
    it.each([
      ['visitId', { ...GUEST_ICE, visitId: VISIT }],
      ['orderId', { ...GUEST_ICE, orderId: ORDER }],
      ['reason', { ...GUEST_ICE, reason: 'Member left' }],
      ['refund', { ...GUEST_ICE, refund: false }],
      ['centerSlug', { ...GUEST_ICE, centerSlug: 'e2e-center' }],
      ['scanToSubmitMs', { ...GUEST_ICE, scanToSubmitMs: 1000 }],
      ['name', { ...GUEST_ICE, name: 'Walk-in' }],
      ['iceCode', { ...GUEST_ICE, iceCode: 'with_ice' }],
    ])('+ %s', (_k, b) => bad(b));
  });

  describe('iceId on any other action → invalid_request (exact key sets unchanged)', () => {
    it.each([
      ['start', START],
      ['step', STEP],
      ['tea_done', TEA_DONE],
      ['cancel', CANCEL],
      ['refund', REFUND],
    ] as [string, Record<string, unknown>][])('%s + iceId (UUID and null)', (_a, body) => {
      bad({ ...body, iceId: ICE });
      bad({ ...body, iceId: null });
    });
    it('the same bodies without iceId still pass (guard)', () => {
      ok({ ...START });
      ok({ ...STEP });
      ok({ ...TEA_DONE });
      ok({ ...CANCEL });
      ok({ ...REFUND });
    });
  });
});

// 11 A6 (AC-16, AC-22, AR-5): the takeover request variant. Red before A6: QUEUE_ACTIONS lacks 'takeover', so every
// `ok` case below answers invalid_request; the refusal cases are guards (invalid_request before and after).
describe('validateQueueRequest: takeover (11 A6)', () => {
  const ok = (body: unknown) => expect(validateQueueRequest(body)).toEqual({ ok: true, value: body });
  const bad = (body: unknown) => expect(validateQueueRequest(body)).toEqual({ ok: false, code: 'invalid_request' });

  it('exact shape → ok, value = the body', () => ok({ ...TAKEOVER }));
  it('key order does not matter', () => ok({ expectedOwnerId: OWNER, orderId: ORDER, idempotencyKey: KEY, action: 'takeover' }));
  it('expectedOwnerId may equal any uuid (the owner check is SQL\'s)', () => ok({ ...TAKEOVER, expectedOwnerId: VISIT }));

  it.each(['idempotencyKey', 'orderId', 'expectedOwnerId'])('without %s → invalid_request', (k) => bad(without(TAKEOVER, k)));

  it.each([
    ['expectedState', 'preparing'],
    ['visitId', VISIT],
    ['reason', 'Member left'],
    ['iceId', VISIT],
    ['centerId', VISIT],
    ['ownerId', OWNER],
  ])('+ %s → invalid_request', (k, v) => bad({ ...TAKEOVER, [k]: v }));

  it.each([
    ['not-a-uuid'],
    [''],
    [null],
    [123],
    ['5e4d3c2b1a094f8eb7d6c5b4a3928170'],
    [' 5e4d3c2b-1a09-4f8e-b7d6-c5b4a3928170'],
  ])('bad uuid %j in expectedOwnerId / orderId / idempotencyKey → invalid_request', (v) => {
    bad({ ...TAKEOVER, expectedOwnerId: v });
    bad({ ...TAKEOVER, orderId: v });
    bad({ ...TAKEOVER, idempotencyKey: v });
  });

  it('action casing → invalid_request', () => {
    bad({ ...TAKEOVER, action: 'Takeover' });
    bad({ ...TAKEOVER, action: 'take_over' });
  });

  it('start and step bodies still refuse expectedOwnerId (exact key sets)', () => {
    bad({ ...START, expectedOwnerId: OWNER });
    bad({ ...STEP, expectedOwnerId: OWNER });
  });
});
