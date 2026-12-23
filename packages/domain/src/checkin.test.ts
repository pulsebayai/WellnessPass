// 04 step A2 (FR-9; AC-6 domain side, AC-16, UX §0 token rule). checkin.ts is import-free (P-3): it is copied
// verbatim to supabase/functions/_shared/checkin.ts by scripts/sync-domain.sh (domain-sync.test.sh checks both).
// validateOrderSelection mirrors member_check_in step (3) (spec API): shake missing → shake_required first; then
// surprise not a boolean, no temperature, or (surprise) = (teaFlavorId present) → invalid_order.
import { describe, expect, it } from 'vitest';
import * as domain from './index';
import {
  CHECKIN_REFRESH_MS,
  CHECKIN_TIMEOUT_MS,
  INITIAL_ORDER_STATE,
  MENU_ITEM_KINDS,
  ORDER_KINDS,
  ORDER_STATES,
  SCAN_TO_SUBMIT_MAX_MS,
  VISIT_STATUSES,
  formatToken,
  normalizeScanToSubmitMs,
  validateOrderSelection,
} from './checkin';

describe('formatToken 1→001, 999→999, 1000→1000, 0/10000/2.5 throw', () => {
  it.each([
    [1, '001'],
    [12, '012'],
    [99, '099'],
    [100, '100'],
    [999, '999'],
    [1000, '1000'],
    [9999, '9999'],
  ])('%i → %s', (n, s) => {
    expect(formatToken(n)).toBe(s);
  });

  it.each([[0], [-1], [10000], [2.5], [Number.NaN], [Number.POSITIVE_INFINITY]])('%s throws', (n) => {
    expect(() => formatToken(n)).toThrow();
  });
});

// Test UUIDs (no meaning; any UUID-shaped id).
const TEA = '00000000-0000-4000-8000-000000000a01';
const TEMP = '00000000-0000-4000-8000-000000000a02';
const SHAKE = '00000000-0000-4000-8000-000000000a03';

type Selection = Parameters<typeof validateOrderSelection>[0];
/** Builds a selection that may be malformed on purpose (client bugs the server must refuse). */
const sel = (s: Record<string, unknown>) => s as unknown as Selection;

describe('validateOrderSelection table (AC-6)', () => {
  it.each([
    ['flavor + temperature + shake', { teaFlavorId: TEA, surprise: false, temperatureId: TEMP, shakeId: SHAKE }, null],
    ['surprise + temperature + shake', { teaFlavorId: null, surprise: true, temperatureId: TEMP, shakeId: SHAKE }, null],
    // no shake (tea-only rejected), checked before every tea rule (SQL step 3 order)
    ['no shake (null)', { teaFlavorId: TEA, surprise: false, temperatureId: TEMP, shakeId: null }, 'shake_required'],
    ['no shake (absent)', { teaFlavorId: TEA, surprise: false, temperatureId: TEMP }, 'shake_required'],
    ['no shake and no tea', { teaFlavorId: null, surprise: false, temperatureId: null, shakeId: null }, 'shake_required'],
    // tea / temperature / surprise rules
    ['no temperature (null)', { teaFlavorId: TEA, surprise: false, temperatureId: null, shakeId: SHAKE }, 'invalid_order'],
    ['no temperature (absent)', { teaFlavorId: TEA, surprise: false, shakeId: SHAKE }, 'invalid_order'],
    ['no tea choice', { teaFlavorId: null, surprise: false, temperatureId: TEMP, shakeId: SHAKE }, 'invalid_order'],
    ['both a flavor and surprise', { teaFlavorId: TEA, surprise: true, temperatureId: TEMP, shakeId: SHAKE }, 'invalid_order'],
    ['surprise null', { teaFlavorId: TEA, surprise: null, temperatureId: TEMP, shakeId: SHAKE }, 'invalid_order'],
    ['surprise absent', { teaFlavorId: TEA, temperatureId: TEMP, shakeId: SHAKE }, 'invalid_order'],
    ['surprise non-boolean "true"', { teaFlavorId: null, surprise: 'true', temperatureId: TEMP, shakeId: SHAKE }, 'invalid_order'],
    ['surprise non-boolean 1', { teaFlavorId: null, surprise: 1, temperatureId: TEMP, shakeId: SHAKE }, 'invalid_order'],
  ] as const)('%s → %s', (_name, s, expected) => {
    expect(validateOrderSelection(sel(s))).toBe(expected);
  });
});

describe('normalizeScanToSubmitMs −1, 0, 3600000, 3600001, 2.5, NaN, absent (AC-16)', () => {
  it('SCAN_TO_SUBMIT_MAX_MS = 3,600,000', () => {
    expect(SCAN_TO_SUBMIT_MAX_MS).toBe(3_600_000);
  });

  it.each([
    [0, 0],
    [1, 1],
    [12_345, 12_345],
    [3_600_000, 3_600_000],
  ])('in range %s → %s', (n, out) => {
    expect(normalizeScanToSubmitMs(n)).toBe(out);
  });

  it.each([
    ['-1', -1],
    ['3600001', 3_600_001],
    ['2.5', 2.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['absent (undefined)', undefined],
    ['null', null],
    ['numeric string', '1000'],
    ['boolean', true],
    ['object', { ms: 1000 }],
  ] as const)('out of range / not an integer: %s → null (never a refusal)', (_name, n) => {
    expect(normalizeScanToSubmitMs(n)).toBeNull();
  });
});

describe('CHECKIN_REFRESH_MS 10000, CHECKIN_TIMEOUT_MS 15000, enum arrays exact, INITIAL_ORDER_STATE', () => {
  it('timings (UX §8 refresh, §6 timeout)', () => {
    expect(CHECKIN_REFRESH_MS).toBe(10_000);
    expect(CHECKIN_TIMEOUT_MS).toBe(15_000);
  });

  it('arrays equal the M1 enums, in enum order', () => {
    expect([...ORDER_KINDS]).toEqual(['tea', 'shake']);
    // 11 A5 (E-11, FR-1): + ready after preparing.
    expect([...ORDER_STATES]).toEqual(['locked', 'queued', 'preparing', 'ready', 'served', 'completed', 'cancelled']);
    expect([...VISIT_STATUSES]).toEqual(['active', 'completed', 'cancelled']);
    expect([...MENU_ITEM_KINDS]).toEqual(['tea_flavor', 'tea_temperature', 'shake', 'shake_ice']);
  });

  it('INITIAL_ORDER_STATE: tea queued, shake locked (exactly)', () => {
    expect(INITIAL_ORDER_STATE).toEqual({ tea: 'queued', shake: 'locked' });
  });
});

describe('@wp/domain index exports the 04 modules', () => {
  it('checkin, qr and orderLabels are re-exported', () => {
    const d = domain as Record<string, unknown>;
    for (const name of [
      'formatToken', 'validateOrderSelection', 'normalizeScanToSubmitMs', 'INITIAL_ORDER_STATE', 'ORDER_STATES',
      'centerQrUrl', 'parseCenterQr', 'QR_BASE_URL', 'QR_BASE_URL_FINAL', 'QR_HOSTS',
      'orderStateLabel',
    ]) {
      expect(d[name], name).toBeDefined();
    }
  });
});

// 10 S8 (W-CONSOLE; spec AC-20, D-68). `MENU_ITEM_KINDS` gains 'shake_ice' (pinned above, the approved l.109 edit).
// `OrderSelection` gains an optional `iceId?: string | null` that `validateOrderSelection` ignores: ice is not a domain
// rule (it depends on the centre's menu, checked by SQL), so every result of the AC-6 table is unchanged with any
// `iceId`, and an `iceId` never turns a refusal into an acceptance. No new export.
describe('10 S8: validateOrderSelection ignores iceId (AC-20)', () => {
  const ICE = '00000000-0000-4000-8000-000000000a04';
  const base = { teaFlavorId: TEA, surprise: false, temperatureId: TEMP, shakeId: SHAKE };
  it.each([
    ['iceId null', null],
    ['iceId a UUID', ICE],
    ['iceId absent', undefined],
    ['iceId not a UUID (the server refuses it, the domain rule does not look)', 'x'],
    ['iceId a number', 1],
  ] as const)('complete selection + %s → null (accepted)', (_name, iceId) => {
    const s = iceId === undefined ? { ...base } : { ...base, iceId };
    expect(validateOrderSelection(sel(s))).toBeNull();
  });
  it.each([
    ['no shake', { ...base, shakeId: null }, 'shake_required'],
    ['no temperature', { ...base, temperatureId: null }, 'invalid_order'],
    ['flavor and surprise', { ...base, surprise: true }, 'invalid_order'],
    ['no tea choice', { ...base, teaFlavorId: null }, 'invalid_order'],
  ] as const)('%s + an ice choice → %s (ice never fixes a refusal)', (_name, s, expected) => {
    expect(validateOrderSelection(sel({ ...s, iceId: ICE }))).toBe(expected);
    expect(validateOrderSelection(sel({ ...s, iceId: null }))).toBe(expected);
  });
  it('the checkin module exports exactly the 04 names (no new export for ice)', async () => {
    const m = (await import('./checkin')) as Record<string, unknown>;
    expect(Object.keys(m).sort()).toEqual(
      [
        'CHECKIN_REFRESH_MS',
        'CHECKIN_TIMEOUT_MS',
        'INITIAL_ORDER_STATE',
        'MENU_ITEM_KINDS',
        'ORDER_KINDS',
        'ORDER_STATES',
        'SCAN_TO_SUBMIT_MAX_MS',
        'VISIT_STATUSES',
        'formatToken',
        'normalizeScanToSubmitMs',
        'validateOrderSelection',
      ].sort(),
    );
  });
});
