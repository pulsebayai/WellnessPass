// AC-29 (03 A9, live-entries erratum, owner 3 Dec): planFixtureWallet(entries, target) decides what the seed does with
// one fixture wallet. It looks at LIVE entries only (an entry that has been voided and its void row are both ignored):
// no live entries → {action:'write'}; live entries exactly equal to the target → {action:'none'};
// anything else → {action:'drift', membershipId} (the seed exits 4, membership id only).
// Pure, in-memory: tests never write to a fixture wallet. Entries use the credit_ledger row shape the seed reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFixtureWallet } from '../fixture-wallets.ts';

type Entry = {
  id: string;
  entry_type: 'grant' | 'grant_void' | 'opening_balance' | 'opening_balance_void';
  quantity: number;
  voids_entry_id: string | null;
  order_ref: string | null;
};

const MID_A = '00000000-0000-4000-8000-00000000a001'; // fixture membership …0001 @ E2E Center (synthetic id)
const MID_B = '00000000-0000-4000-8000-00000000b001'; // fixture membership …0001 @ E2E Center B (synthetic id)

const OB_TARGET = { membershipId: MID_A, type: 'opening_balance', credits: 10 } as const;
const GRANT_TARGET = { membershipId: MID_B, type: 'grant', credits: 5, orderId: 'E2E-FIX-B-0001' } as const;

let n = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const ob = (quantity: number): Entry => ({ id: nextId(), entry_type: 'opening_balance', quantity, voids_entry_id: null, order_ref: null });
const grant = (quantity: number, orderRef: string): Entry =>
  ({ id: nextId(), entry_type: 'grant', quantity, voids_entry_id: null, order_ref: orderRef });
const voidOf = (e: Entry): Entry => ({
  id: nextId(),
  entry_type: e.entry_type === 'grant' ? 'grant_void' : 'opening_balance_void',
  quantity: -e.quantity,
  voids_entry_id: e.id,
  order_ref: null,
});

const WRITE = { action: 'write' };
const NONE = { action: 'none' };

test('planFixtureWallet [] → write', () => {
  assert.deepEqual(planFixtureWallet([], OB_TARGET), WRITE);
  assert.deepEqual(planFixtureWallet([], GRANT_TARGET), WRITE);
});

test('live = exact OB 10 → none', () => {
  assert.deepEqual(planFixtureWallet([ob(10)], OB_TARGET), NONE);
});

test('live = exact grant 5 E2E-FIX-B-0001 → none', () => {
  assert.deepEqual(planFixtureWallet([grant(5, 'E2E-FIX-B-0001')], GRANT_TARGET), NONE);
});

test('void pair ignored: target + a stray grant and its void → none', () => {
  const stray = grant(7, 'E2E-STRAY-0001');
  assert.deepEqual(planFixtureWallet([ob(10), stray, voidOf(stray)], OB_TARGET), NONE);
  const strayB = grant(3, 'E2E-STRAY-0002');
  assert.deepEqual(planFixtureWallet([grant(5, 'E2E-FIX-B-0001'), strayB, voidOf(strayB)], GRANT_TARGET), NONE);
  // a voided stray opening balance is ignored too
  const strayOb = ob(4);
  assert.deepEqual(planFixtureWallet([strayOb, voidOf(strayOb), grant(5, 'E2E-FIX-B-0001')], GRANT_TARGET), NONE);
});

test('voided target + exact re-entry → none', () => {
  const first = ob(10);
  assert.deepEqual(planFixtureWallet([first, voidOf(first), ob(10)], OB_TARGET), NONE);
  const g = grant(5, 'E2E-FIX-B-0001');
  assert.deepEqual(planFixtureWallet([g, voidOf(g), grant(5, 'E2E-FIX-B-0001')], GRANT_TARGET), NONE);
});

test('voided target alone (target + its void, no other live entry) → write (no live entries; seed re-enters)', () => {
  const first = ob(10);
  assert.deepEqual(planFixtureWallet([first, voidOf(first)], OB_TARGET), WRITE);
  const g = grant(5, 'E2E-FIX-B-0001');
  assert.deepEqual(planFixtureWallet([g, voidOf(g)], GRANT_TARGET), WRITE);
  // order of rows does not matter (void listed before the entry it voids)
  const g2 = grant(5, 'E2E-FIX-B-0001');
  assert.deepEqual(planFixtureWallet([voidOf(g2), g2], GRANT_TARGET), WRITE);
});

test('extra live grant / other amount / other order ID / extra live OB → drift', () => {
  const driftA = { action: 'drift', membershipId: MID_A };
  const driftB = { action: 'drift', membershipId: MID_B };
  // extra live grant
  assert.deepEqual(planFixtureWallet([ob(10), grant(2, 'E2E-STRAY-0003')], OB_TARGET), driftA);
  assert.deepEqual(planFixtureWallet([grant(5, 'E2E-FIX-B-0001'), grant(1, 'E2E-STRAY-0004')], GRANT_TARGET), driftB);
  // other amount
  assert.deepEqual(planFixtureWallet([ob(9)], OB_TARGET), driftA);
  assert.deepEqual(planFixtureWallet([grant(6, 'E2E-FIX-B-0001')], GRANT_TARGET), driftB);
  // other order ID
  assert.deepEqual(planFixtureWallet([grant(5, 'E2E-FIX-B-0002')], GRANT_TARGET), driftB);
  // other type with the target amount
  assert.deepEqual(planFixtureWallet([grant(10, 'E2E-STRAY-0005')], OB_TARGET), driftA);
  assert.deepEqual(planFixtureWallet([ob(5)], GRANT_TARGET), driftB);
  // extra live OB
  assert.deepEqual(planFixtureWallet([grant(5, 'E2E-FIX-B-0001'), ob(3)], GRANT_TARGET), driftB);
  // the target twice (live)
  assert.deepEqual(planFixtureWallet([ob(10), ob(10)], OB_TARGET), driftA);
  // voided target + a different live re-entry
  const first = ob(10);
  assert.deepEqual(planFixtureWallet([first, voidOf(first), ob(8)], OB_TARGET), driftA);
});

test('drift result = {action, membershipId} and no other field', () => {
  const r = planFixtureWallet([ob(10), grant(2, 'E2E-STRAY-0006')], OB_TARGET) as Record<string, unknown>;
  assert.deepEqual(Object.keys(r).sort(), ['action', 'membershipId']);
  assert.equal(r.action, 'drift');
  assert.equal(r.membershipId, MID_A);
});
