// AC-29 (03 A9, live-entries erratum): what the seed does with one fixture wallet. Pure; no I/O.
// Only LIVE entries count: a void row and the entry it voids are both ignored.
// No live entries → write (the seed (re-)enters the target); live entries exactly equal to the target → none;
// anything else → drift (the seed exits 4 and prints only the membership id). Order IDs compare exactly.

export type FixtureLedgerRow = {
  id: string;
  entry_type: string;
  quantity: number;
  voids_entry_id: string | null;
  order_ref: string | null;
};

export type FixtureWalletTarget = {
  membershipId: string;
  type: 'opening_balance' | 'grant';
  credits: number;
  orderId?: string;
};

export type FixtureWalletPlan = { action: 'write' } | { action: 'none' } | { action: 'drift'; membershipId: string };

export function planFixtureWallet(entries: readonly FixtureLedgerRow[], target: FixtureWalletTarget): FixtureWalletPlan {
  const voided = new Set(entries.map((e) => e.voids_entry_id).filter((v): v is string => v !== null));
  const live = entries.filter((e) => e.voids_entry_id === null && !voided.has(e.id));
  if (live.length === 0) return { action: 'write' };
  const [only] = live;
  if (
    live.length === 1 && only !== undefined &&
    only.entry_type === target.type &&
    only.quantity === target.credits &&
    (only.order_ref ?? null) === (target.orderId ?? null)
  ) {
    return { action: 'none' };
  }
  return { action: 'drift', membershipId: target.membershipId };
}
