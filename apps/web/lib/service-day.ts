// 08-A service-day helpers (spec API §6, §9 #5; FR-2). Pure. An unreadable timezone gives null: there is no
// fallback zone, so a broken center never shows another zone's day.

/** A non-empty string accepted by Intl.DateTimeFormat as a time zone; else null. */
export function validTimezone(tz: unknown): string | null {
  if (typeof tz !== 'string' || tz.trim() === '') return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** 'YYYY-MM-DD' of `atMs` in `tz` (Intl 'en-CA'); null when the timezone is unreadable (FR-2, no fallback). */
export function centerServiceDay(tz: unknown, atMs: number): string | null {
  const zone = validTimezone(tz);
  if (zone === null) return null;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(atMs);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Center-local hour 0–23 of a PostgREST timestamptz text (any fraction digits, `+HH:MM` or `Z`); midnight is 0. */
export function centerHour(tz: string, iso: string): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(Date.parse(iso)));
}
