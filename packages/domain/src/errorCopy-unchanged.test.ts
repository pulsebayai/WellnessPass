// 04 step A1 (characterization, spec Test strategy §2; AC-22): every 03 (code, surface, ctx) → copy pair is frozen.
// 04 may add codes, a surface ('checkin') and ctx fields (token); it may never change a 03 pair.
// The fixture __fixtures__/error-copy-03.json was RECORDED from the 03 code (errorCopy.ts unchanged since e0fb59e,
// 03 HEAD b1cdc4f; recorded at e5b2991), never hand-written:
//     WP_RECORD_ERROR_COPY=1 pnpm --filter @wp/domain exec vitest run src/errorCopy-unchanged.test.ts
// Record mode writes the file and then FAILS on purpose, so a recording run is never a green run. Re-recording
// after 03 changes a frozen pair and needs an owner ruling (Test strategy §5); 04 never re-records.
// Grid = 37 03 codes (hard-coded below, not ERROR_CODES, which 04 extends) × 7 03 surfaces × 6 ctx variants that
// reach every branch of errorCopy (none / two full contexts / pause / resume / role-only). A call that throws is
// recorded as {"throws": message}: a 03 throw is current behaviour too.
import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/error-copy-03.json';
import { ERROR_CODES, errorCopy, type ErrorCode, type ErrorCopyContext } from './errorCopy';

/** The 03 ERROR_CODES list (errorCopy.ts at 03 HEAD), in source order. */
const CODES_03 = [
  'invalid_request', 'weak_pin', 'same_as_temporary', 'invalid_name', 'invalid_slug', 'invalid_timezone',
  'invalid_phone', 'invalid_role', 'reason_required', 'invalid', 'unauthorized', 'pin_change_required', 'forbidden',
  'cannot_remove_self', 'not_found', 'method_not_allowed', 'not_required', 'slug_taken', 'name_taken',
  'already_assigned', 'already_removed', 'no_change', 'center_inactive', 'idempotency_conflict', 'account_conflict',
  'locked', 'rate_limited', 'error',
  'consent_required', 'already_member', 'invalid_quantity', 'invalid_order_id', 'order_id_taken',
  'opening_balance_exists', 'would_go_negative', 'already_voided', 'not_voidable',
] as const;

/** The 03 ErrorCopySurface union. */
const SURFACES_03 = ['sign_in', 'set_pin', 'center', 'person', 'console', 'member', 'ledger'] as const;

type Ctx = Omit<ErrorCopyContext, 'surface'>;
/** ctx variants (test data only: E2E names, E2E order IDs; no phone). */
const VARIANTS: Record<string, Ctx> = {
  none: {},
  full_a: {
    center: 'E2E Center', name: 'E2E Tmp Member', currentRole: 'staff', requestedRole: 'staff',
    viewer: 'center_admin', retryAfterMin: 15, direction: 'deactivate', slug: 'ab', quantityKind: 'grant',
    orderId: 'E2E-ORDER-0001',
  },
  full_b: {
    center: 'E2E Center B', name: 'E2E Staff', currentRole: 'center_admin', requestedRole: 'staff',
    viewer: 'platform_admin', retryAfterMin: 7, direction: 'reactivate', slug: 'demo', quantityKind: 'opening_balance',
    orderId: 'E2E-ORDER-0002',
  },
  pause: { center: 'E2E Center', name: 'E2E Tmp Member', direction: 'pause' },
  resume: {
    center: 'E2E Center B', name: 'E2E Tmp Member', direction: 'resume', currentRole: 'platform_admin',
    requestedRole: 'center_admin',
  },
  role_only: { currentRole: 'staff', requestedRole: 'center_admin', viewer: 'platform_admin' },
};

type Outcome = string | { throws: string };
type Fixture = {
  source: string;
  variants: Record<string, Ctx>;
  pairs: Record<string, Record<string, Record<string, Outcome>>>;
};

function outcome(code: string, surface: string, ctx: Ctx): Outcome {
  try {
    return errorCopy(code as ErrorCode, { ...ctx, surface } as ErrorCopyContext);
  } catch (e) {
    return { throws: e instanceof Error ? e.message : String(e) };
  }
}

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const RECORD = env.WP_RECORD_ERROR_COPY === '1';

describe.runIf(RECORD)('record mode (writes the fixture, then fails on purpose)', () => {
  it('records __fixtures__/error-copy-03.json from the current errorCopy', async () => {
    const pairs: Fixture['pairs'] = {};
    for (const code of CODES_03) {
      pairs[code] = {};
      for (const surface of SURFACES_03) {
        pairs[code]![surface] = {};
        for (const [v, ctx] of Object.entries(VARIANTS)) pairs[code]![surface]![v] = outcome(code, surface, ctx);
      }
    }
    const out: Fixture = { source: 'errorCopy.ts at 03 HEAD (recorded by errorCopy-unchanged.test.ts)', variants: VARIANTS, pairs };
    // Dynamic specifier: this package has no @types/node, and record mode runs only on demand.
    const fs = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as { writeFileSync(p: URL, d: string): void };
    fs.writeFileSync(new URL('./__fixtures__/error-copy-03.json', import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
    expect.fail('error-copy-03.json recorded; re-run without WP_RECORD_ERROR_COPY (a recording run is never green)');
  });
});

describe.skipIf(RECORD)('errorCopy: 03 pairs unchanged (A1 characterization)', () => {
  const fx = fixture as unknown as Fixture;
  // `?? {}`: the describe body is collected even in record mode; an empty fixture fails the coverage case below.
  const rows = Object.entries(fx.pairs ?? {}).flatMap(([code, bySurface]) =>
    Object.entries(bySurface).flatMap(([surface, byVariant]) =>
      Object.entries(byVariant).map(([variant, want]) => ({ code, surface, variant, want })),
    ),
  );

  it('fixture holds every 03 ERROR_CODES member × every 03 surface × every variant (so an empty fixture cannot pass)', () => {
    expect(Object.keys(fx.pairs).sort()).toEqual([...CODES_03].sort());
    for (const code of CODES_03) {
      expect(Object.keys(fx.pairs[code] ?? {}).sort(), code).toEqual([...SURFACES_03].sort());
      for (const surface of SURFACES_03) {
        expect(Object.keys(fx.pairs[code]?.[surface] ?? {}).sort(), `${code}/${surface}`).toEqual(Object.keys(VARIANTS).sort());
      }
    }
    expect(fx.variants).toEqual(VARIANTS);
    expect(rows.length).toBe(CODES_03.length * SURFACES_03.length * Object.keys(VARIANTS).length);
    // the recording holds real copy, not only throws
    expect(rows.filter((r) => typeof r.want === 'string').length).toBeGreaterThan(rows.length / 2);
  });

  it('every 03 code is still an ERROR_CODES member (04 adds codes, removes none)', () => {
    for (const code of CODES_03) expect(ERROR_CODES as readonly string[]).toContain(code);
  });

  it.each(rows.map((r) => [`${r.code} / ${r.surface} / ${r.variant}`, r] as const))(
    'every 03 (code, surface, ctx) → copy pair unchanged: %s',
    (_name, r) => {
      expect(outcome(r.code, r.surface, fx.variants[r.variant] ?? {})).toEqual(r.want);
    },
  );
});
