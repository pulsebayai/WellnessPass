// Removes PINs, phone numbers and tokens from error-tracking payloads (Sentry beforeSend / beforeBreadcrumb).
// Any key containing "pin" (pin, pin_hash, tempPin, newPin, currentPin, temp_pin, ...) is redacted.
const SENSITIVE_KEYS = /^(phone|phone_e164|password|authorization|apikey|cookies?)$|pin|token|secret/i;
// Indian mobile numbers with or without +91/91, spaced or not; not part of a longer digit run.
const PHONE = /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;
const PIN_FIELD = /("?pin"?\s*[:=]\s*"?)\d{4,8}/gi;

const scrubText = (s: string) => s.replace(PIN_FIELD, '$1[redacted]').replace(PHONE, '[phone]');

export function scrubEvent<T>(event: T, seen = new WeakSet<object>()): T {
  if (event === null || event === undefined) return event;
  if (typeof event === 'string') return scrubText(event) as T;
  if (typeof event !== 'object') return event;
  if (seen.has(event as object)) return event;
  seen.add(event as object);
  if (Array.isArray(event)) {
    for (let i = 0; i < event.length; i++) event[i] = scrubEvent(event[i], seen);
    return event;
  }
  const obj = event as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    obj[k] = SENSITIVE_KEYS.test(k) ? '[redacted]' : scrubEvent(obj[k], seen);
  }
  return event;
}
