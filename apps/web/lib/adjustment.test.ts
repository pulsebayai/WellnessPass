// 07-A A8 (batch WA): web-local adjustment rules and copy (plan A8 interfaces; spec API "Adjust dialog: code → copy",
// UX §1a, §1e, §1f, §5; UX-AC-2/3 vt half, UX-AC-9 vt half). A-3 (a): these live in apps/web, not @wp/domain.
// Every expected string is typed here from the spec, never imported from the module.
//
// Loading (06 W1 rule): non-literal specifier + local type, so `typecheck` and `next build` stay green before the
// module exists; every test calls `load()` itself and fails alone with Vitest's missing-module error until the
// builder's pass.
import { describe, expect, it } from 'vitest';
import { errorCopy, ledgerEntryLabel, LEDGER_ENTRY_TYPES, type ErrorCode } from '@wp/domain';

type AdjustCopyContext = {
  name: string;
  center: string;
  quantity?: number;
  balance?: number;
  token?: string;
  viewer?: 'platform_admin' | 'center_admin';
};
type AdjustmentModule = {
  ADJUSTMENT_MAX: number;
  isValidAdjustment(n: unknown, withVisit: boolean): boolean;
  consoleLedgerLabel(entryType: string): string;
  adjustErrorCopy(code: string, ctx: AdjustCopyContext): string;
};
const ADJUSTMENT_MODULE: string = '@/lib/adjustment';
async function load(): Promise<AdjustmentModule> {
  return (await import(/* @vite-ignore */ ADJUSTMENT_MODULE)) as AdjustmentModule;
}

const NAME = 'E2E Tmp Member';
const CENTER = 'E2E Center';
const GENERIC = 'Something went wrong. Try again.';

describe('adjustment limits (UX-AC-2/3 vt half)', () => {
  it('ADJUSTMENT_MAX is 100', async () => {
    const { ADJUSTMENT_MAX } = await load();
    expect(ADJUSTMENT_MAX).toBe(100);
  });

  it('free adjustment: integers 1…100 either sign are valid', async () => {
    const { isValidAdjustment } = await load();
    for (const n of [1, 2, 50, 99, 100, -1, -2, -50, -100]) {
      expect(isValidAdjustment(n, false), String(n)).toBe(true);
    }
  });

  it('free adjustment: 0, beyond ±100, fractions and non-numbers are refused ("101", "2.5", "0", "−1")', async () => {
    const { isValidAdjustment } = await load();
    const bad: unknown[] = [
      0, -0, 101, -101, 1000, 2.5, -2.5, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
      '101', '2.5', '0', '−1', '5', '', null, undefined, true, {}, [],
    ];
    for (const n of bad) {
      expect(isValidAdjustment(n, false), `${typeof n} ${String(n)}`).toBe(false);
    }
  });

  it('linked to a visit: exactly +1 only', async () => {
    const { isValidAdjustment } = await load();
    expect(isValidAdjustment(1, true)).toBe(true);
    for (const n of [2, 100, -1, 0, 1.5, '1', null]) {
      expect(isValidAdjustment(n, true), `${typeof n} ${String(n)}`).toBe(false);
    }
  });
});

describe('consoleLedgerLabel (UX §1f)', () => {
  it("'adjustment' → 'Adjustment'", async () => {
    const { consoleLedgerLabel } = await load();
    expect(consoleLedgerLabel('adjustment')).toBe('Adjustment');
  });

  it('every existing entry type keeps its 03/05 console label; unknown → "Other entry"', async () => {
    const { consoleLedgerLabel } = await load();
    expect(consoleLedgerLabel('grant')).toBe('Subscription');
    expect(consoleLedgerLabel('grant_void')).toBe('Subscription voided');
    expect(consoleLedgerLabel('opening_balance')).toBe('Opening balance');
    expect(consoleLedgerLabel('opening_balance_void')).toBe('Opening balance voided');
    expect(consoleLedgerLabel('debit')).toBe('Shake');
    expect(consoleLedgerLabel('refund')).toBe('Refund');
    for (const t of LEDGER_ENTRY_TYPES) {
      expect(consoleLedgerLabel(t), t).toBe(ledgerEntryLabel(t, 'console'));
    }
    expect(consoleLedgerLabel('something_new')).toBe('Other entry');
  });
});

describe('adjustErrorCopy: codes answered by the dialog itself (UX §1e, §5; UX-AC-9 vt half)', () => {
  it('would_go_negative with the balance from the reply', async () => {
    const { adjustErrorCopy } = await load();
    expect(adjustErrorCopy('would_go_negative', { name: NAME, center: CENTER, quantity: 5, balance: 3 })).toBe(
      "You can't remove 5 credits: E2E Tmp Member's balance at E2E Center is now 3. The balance has been refreshed.",
    );
  });

  it('would_go_negative with balance 0 still names the balance (0 is a value, not missing)', async () => {
    const { adjustErrorCopy } = await load();
    expect(adjustErrorCopy('would_go_negative', { name: NAME, center: CENTER, quantity: 2, balance: 0 })).toBe(
      "You can't remove 2 credits: E2E Tmp Member's balance at E2E Center is now 0. The balance has been refreshed.",
    );
  });

  it('would_go_negative without a balance → the no-balance variant', async () => {
    const { adjustErrorCopy } = await load();
    expect(adjustErrorCopy('would_go_negative', { name: NAME, center: CENTER, quantity: 5 })).toBe(
      "You can't remove 5 credits: it would take E2E Tmp Member's balance at E2E Center below 0. The balance has been refreshed.",
    );
  });

  it('already_refunded → token already given back', async () => {
    const { adjustErrorCopy } = await load();
    expect(adjustErrorCopy('already_refunded', { name: NAME, center: CENTER, token: '012' })).toBe(
      'Token 012 already had its credit given back (refund or adjustment). Nothing was changed.',
    );
  });

  it('not_refundable → visit still in the queue', async () => {
    const { adjustErrorCopy } = await load();
    expect(adjustErrorCopy('not_refundable', { name: NAME, center: CENTER, token: '012' })).toBe(
      'Token 012 is still in the queue. Cancel it at the counter instead.',
    );
  });

  it('invalid_visit → generic (cannot happen from the UI)', async () => {
    const { adjustErrorCopy } = await load();
    expect(adjustErrorCopy('invalid_visit', { name: NAME, center: CENTER, token: '012' })).toBe(GENERIC);
  });

  it('invalid_quantity → max 100 (not the opening-balance 200)', async () => {
    const { adjustErrorCopy } = await load();
    expect(adjustErrorCopy('invalid_quantity', { name: NAME, center: CENTER })).toBe('Enter a whole number from 1 to 100.');
  });
});

describe('adjustErrorCopy: every other code goes to errorCopy(surface ledger) unchanged', () => {
  const cases: Array<{ code: ErrorCode; viewer?: 'platform_admin' | 'center_admin'; copy: string }> = [
    { code: 'forbidden', viewer: 'center_admin', copy: "You don't have permission to do this. Reload the page to see your current access." },
    { code: 'center_inactive', viewer: 'center_admin', copy: 'E2E Center is inactive.' },
    { code: 'center_inactive', viewer: 'platform_admin', copy: 'E2E Center is inactive. Reactivate it before changing members.' },
    { code: 'rate_limited', viewer: 'center_admin', copy: 'Too many changes in a short time. Wait a minute and try again.' },
    { code: 'idempotency_conflict', viewer: 'platform_admin', copy: 'This form changed after it was sent. Close it and try again.' },
    { code: 'error', viewer: 'center_admin', copy: GENERIC },
    { code: 'invalid_request', viewer: 'center_admin', copy: GENERIC },
    { code: 'reason_required', viewer: 'center_admin', copy: 'Enter a reason (at least 3 characters).' },
    {
      code: 'not_found',
      viewer: 'center_admin',
      copy: 'E2E Tmp Member is no longer on your member list at E2E Center. The page has been refreshed.',
    },
    { code: 'pin_change_required', viewer: 'center_admin', copy: 'Your access changed. Please sign in again.' },
  ];
  for (const c of cases) {
    it(`${c.code} (${c.viewer ?? 'no viewer'}) → existing copy`, async () => {
      const { adjustErrorCopy } = await load();
      const got = adjustErrorCopy(c.code, { name: NAME, center: CENTER, viewer: c.viewer, quantity: 5, balance: 3, token: '012' });
      expect(got).toBe(c.copy);
      expect(got).toBe(errorCopy(c.code, { surface: 'ledger', center: CENTER, name: NAME, viewer: c.viewer }));
    });
  }
});
