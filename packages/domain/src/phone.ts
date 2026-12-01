export type PhoneResult = { ok: true; e164: string } | { ok: false; error: 'invalid_phone' };

/** Normalises an Indian mobile number to E.164 (+91XXXXXXXXXX). Mobile numbers start with 6–9. */
export function normalizePhoneIN(input: string): PhoneResult {
  let digits = input.replace(/[\s\-()]/g, '');
  if (digits.startsWith('+')) {
    if (!digits.startsWith('+91')) return { ok: false, error: 'invalid_phone' };
    digits = digits.slice(3);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (!/^[6-9]\d{9}$/.test(digits)) return { ok: false, error: 'invalid_phone' };
  return { ok: true, e164: `+91${digits}` };
}

/** Masks an Indian E.164 number for lists: only the last 4 digits are shown (`+91 •••••• 1234`). Anything else → `'•••'`. */
export function maskPhoneIN(e164: string): string {
  const m = /^\+91[6-9]\d{5}(\d{4})$/.exec(e164);
  return m ? `+91 •••••• ${m[1]}` : '•••';
}
