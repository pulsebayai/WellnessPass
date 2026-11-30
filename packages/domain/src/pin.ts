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
