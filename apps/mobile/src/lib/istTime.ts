// IST (fixed +05:30, no DST) formatters for the visit-card time row (09 S7; ux §1 N1–N3). Pure: the device time zone
// is never used (UTC getters on a shifted instant only), so a phone set to another zone still shows India time.

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

type IstParts = { day: number; month: number; hour: number; minute: number; second: number };

function istParts(epochMs: number): IstParts {
  const d = new Date(epochMs + IST_OFFSET_MS);
  return {
    day: d.getUTCDate(),
    month: d.getUTCMonth(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

const two = (n: number) => String(n).padStart(2, '0');
const hour12 = (h: number) => (h % 12 === 0 ? 12 : h % 12);
const ampm = (h: number) => (h < 12 ? 'am' : 'pm');

function checkIn(iso: string, months: readonly string[]): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const p = istParts(ms);
  return `${p.day} ${months[p.month]}, ${hour12(p.hour)}:${two(p.minute)} ${ampm(p.hour)}`;
}

/** "21 Dec, 10:42 am" (N1 without "Checked in "); null if `iso` does not parse. */
export function istCheckInTime(iso: string): string | null {
  return checkIn(iso, MONTHS_SHORT);
}

/** "21 December, 10:42 am" (N3 without "Checked in "); null if `iso` does not parse. */
export function istCheckInSpoken(iso: string): string | null {
  return checkIn(iso, MONTHS_LONG);
}

/** "10:42:07 am" (N2 without "Now "); `epochMs` must be finite. */
export function istClockSeconds(epochMs: number): string {
  const p = istParts(epochMs);
  return `${hour12(p.hour)}:${two(p.minute)}:${two(p.second)} ${ampm(p.hour)}`;
}

const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** 11 B2: "10:42 am" (IST, no date); null if `iso` does not parse. */
export function istTimeOfDay(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const p = istParts(ms);
  return `${hour12(p.hour)}:${two(p.minute)} ${ampm(p.hour)}`;
}

/** 11 B2 (ux §2a 2): the Queue header clock, IST to the minute; `epochMs` must be finite. */
export function istHeaderClock(epochMs: number): { shown: string; spoken: string } {
  const p = istParts(epochMs);
  const weekday = new Date(epochMs + IST_OFFSET_MS).getUTCDay();
  const time = `${hour12(p.hour)}:${two(p.minute)} ${ampm(p.hour)}`;
  return {
    shown: `COUNTER · ${WEEKDAYS_SHORT[weekday]} ${p.day} ${MONTHS_SHORT[p.month]} · ${time}`,
    spoken: `Counter, ${WEEKDAYS_LONG[weekday]} ${p.day} ${MONTHS_LONG[p.month]}, ${time}`,
  };
}
