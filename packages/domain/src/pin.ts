export const PIN_LENGTH = 6;

/** bcrypt cost for PIN hashes (D-26: 10 → 8 so a burst fits the Edge Function CPU budget). */
export const BCRYPT_COST = 8;

/** A PIN is exactly 6 digits, not all the same digit, and not a straight ascending/descending run. */
export function isValidPin(pin: string): boolean {
  if (!/^\d{6}$/.test(pin)) return false;
  if (/^(\d)\1{5}$/.test(pin)) return false;
  const d = [...pin].map(Number);
  const asc = d.every((v, i) => i === 0 || v === (d[i - 1]! + 1) % 10);
  const desc = d.every((v, i) => i === 0 || v === (d[i - 1]! + 9) % 10);
  return !asc && !desc;
}

/** Uniform integer in [0, max) from crypto.getRandomValues (rejection sampling; no non-crypto source). */
function cryptoRandomInt(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    const v = buf[0]!;
    if (v < limit) return v % max;
  }
}

/** Suggests a temporary PIN: draws 6-digit candidates until one passes isValidPin. The source can be injected for tests. */
export function suggestPin(randomInt: (max: number) => number = cryptoRandomInt): string {
  for (;;) {
    const pin = String(randomInt(1_000_000)).padStart(PIN_LENGTH, '0');
    if (isValidPin(pin)) return pin;
  }
}
