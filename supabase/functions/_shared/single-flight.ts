// Issue #11 / D-26: per-key single-flight. Calls with the same key run one after another in call order;
// different keys run concurrently. Module-level, so it applies per worker (isolate), not globally.
const tails = new Map<string, Promise<void>>();

export function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  // prev never rejects (see `tail` below), so fn runs only after the previous call has settled.
  const result = prev.then(() => fn());
  const tail = result.then(() => undefined, () => undefined);
  tails.set(key, tail);
  void tail.then(() => {
    // Remove the entry only if no later call has queued behind this one.
    if (tails.get(key) === tail) tails.delete(key);
  });
  return result;
}

/** Number of keys currently held (busy or queued). */
export function activeKeys(): number {
  return tails.size;
}
