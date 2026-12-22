// 09 S7 (batch W-CLOCK) — IST formatters for the visit-card time row (spec AC-17, FR-5; ux §1 N1–N3, §2.3, UX-AC-5,
// UX-AC-6, UX-AC-10; plan S7, Architect review P-10).
// Contract (plan S7, P-10 accepted):
//   - `apps/mobile/src/lib/istTime.ts`, pure, fixed +05:30 offset, no `Intl`, no `toLocale*`:
//     `istCheckInTime(iso: string): string | null`   → '21 Dec, 10:42 am'      (N1 without "Checked in ")
//     `istCheckInSpoken(iso: string): string | null` → '21 December, 10:42 am' (N3 without "Checked in ")
//     `istClockSeconds(epochMs: number): string`     → '10:42:07 am'           (N2 without "Now ")
//   - Day without a leading zero; month Jan…Dec (long names in the spoken form); 12-hour clock without a leading zero;
//     minutes and seconds two digits; lower-case am/pm after one space; no year.
//   - Unparsable `iso` (`Date.parse` is NaN) → null (never 'NaN', never 'Invalid Date').
// The device time zone is forced to a non-IST zone first, so a formatter that used the device's local time would fail.
// `process.env.TZ` is set as the spec asks, but jest's sandboxed `process.env` does not reach V8 (proven on an IST
// workspace: the offset stayed −330), so the zone is enforced by `forceNonIstDeviceZone()` (UTC−05:00 local getters,
// test-utils/deviceZone.ts), and the guard below asserts that it took effect.
process.env.TZ = 'America/New_York';

import { forceNonIstDeviceZone } from '../test-utils/deviceZone';
import { istCheckInSpoken, istCheckInTime, istClockSeconds } from './istTime';

let restoreZone: () => void;
beforeAll(() => {
  restoreZone = forceNonIstDeviceZone();
});
afterAll(() => {
  restoreZone();
});

declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>('path');

describe('test harness: device time zone is not IST', () => {
  it('non-IST device zone took effect (UTC−05:00: offset 300, local getters are New York time)', () => {
    expect(new Date(0).getTimezoneOffset()).not.toBe(-330);
    expect(new Date('2026-12-21T05:12:30Z').getTimezoneOffset()).toBe(300);
    // Local fields differ from IST for the UX-AC-5 instant (00:12 on 21 Dec local vs 10:42 IST).
    const d = new Date('2026-12-21T05:12:30Z');
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 21, 0, 12]);
    // Across the IST midnight the local day differs from the IST day (20 Dec 13:35 local vs 21 Dec 00:05 IST).
    const e = new Date('2026-12-20T18:35:00Z');
    expect([e.getDate(), e.getHours(), e.getDay()]).toEqual([20, 13, 0]);
    // UTC getters are untouched.
    expect(d.getUTCHours()).toBe(5);
  });
});

describe('istCheckInTime (N1, UX-AC-5)', () => {
  it.each([
    ['2026-12-21T05:12:30Z', '21 Dec, 10:42 am'],
    ['2026-12-20T18:35:00Z', '21 Dec, 12:05 am'],
    ['2026-12-21T06:30:00Z', '21 Dec, 12:00 pm'],
    // The my_visits shape (PostgREST timestamptz with +00:00 and milliseconds).
    ['2026-12-07T05:10:00.000+00:00', '7 Dec, 10:40 am'],
    ['2026-12-21T05:12:30.999+00:00', '21 Dec, 10:42 am'],
    // An offset other than UTC is honoured (same instant as the first row).
    ['2026-12-21T10:42:30+05:30', '21 Dec, 10:42 am'],
    // IST midnight edges: 18:29:59Z is still the previous IST day, 18:30Z is the next.
    ['2026-12-21T18:29:59Z', '21 Dec, 11:59 pm'],
    ['2026-12-21T18:30:00Z', '22 Dec, 12:00 am'],
    // Year and month boundaries, leap day, a single-digit day, a pm hour below 10.
    ['2026-12-31T18:30:00Z', '1 Jan, 12:00 am'],
    ['2028-02-28T18:30:00Z', '29 Feb, 12:00 am'],
    ['2027-03-04T15:35:00Z', '4 Mar, 9:05 pm'],
    ['2027-06-30T06:29:00Z', '30 Jun, 11:59 am'],
    ['2027-07-01T06:31:00Z', '1 Jul, 12:01 pm'],
  ])('%s → %s', (iso, expected) => {
    expect(istCheckInTime(iso)).toBe(expected);
  });

  it('every month short name, day without leading zero', () => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    months.forEach((mon, i) => {
      const mm = String(i + 1).padStart(2, '0');
      // 03:30Z = 9:00 am IST on the same date.
      expect(istCheckInTime(`2027-${mm}-05T03:30:00Z`)).toBe(`5 ${mon}, 9:00 am`);
    });
  });
});

describe('istCheckInSpoken (N3 label text)', () => {
  it.each([
    ['2026-12-21T05:12:30Z', '21 December, 10:42 am'],
    ['2026-12-20T18:35:00Z', '21 December, 12:05 am'],
    ['2026-12-21T06:30:00Z', '21 December, 12:00 pm'],
    ['2026-12-07T05:10:00.000+00:00', '7 December, 10:40 am'],
    ['2026-12-31T18:30:00Z', '1 January, 12:00 am'],
  ])('%s → %s', (iso, expected) => {
    expect(istCheckInSpoken(iso)).toBe(expected);
  });

  it('every month long name', () => {
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    months.forEach((mon, i) => {
      const mm = String(i + 1).padStart(2, '0');
      expect(istCheckInSpoken(`2027-${mm}-15T08:00:00Z`)).toBe(`15 ${mon}, 1:30 pm`);
    });
  });
});

describe('istClockSeconds (N2, UX-AC-6)', () => {
  it.each([
    ['2026-12-21T05:13:07Z', '10:43:07 am'],
    ['2026-12-21T05:13:08Z', '10:43:08 am'],
    ['2026-12-21T05:13:07.999Z', '10:43:07 am'],
    ['2026-12-21T18:29:59Z', '11:59:59 pm'],
    ['2026-12-21T18:30:00Z', '12:00:00 am'],
    ['2026-12-21T18:35:09Z', '12:05:09 am'],
    ['2026-12-21T06:30:00Z', '12:00:00 pm'],
    ['2026-12-21T15:35:03Z', '9:05:03 pm'],
    ['2026-12-21T06:29:59Z', '11:59:59 am'],
  ])('%s → %s', (iso, expected) => {
    expect(istClockSeconds(Date.parse(iso))).toBe(expected);
  });

  it('one full IST day in 1 s steps never shows NaN, always matches h:mm:ss am|pm', () => {
    const start = Date.parse('2026-12-20T18:30:00Z');
    const re = /^(?:[1-9]|1[0-2]):[0-5]\d:[0-5]\d (?:am|pm)$/;
    for (let t = start; t < start + 86_400_000; t += 997) {
      expect(istClockSeconds(t)).toMatch(re);
    }
  });
});

describe('unparsable check-in time → null (P-10, UX-AC-10)', () => {
  it.each([[''], ['not a date'], ['NaN'], ['2026-12-21T25:99:00Z'], ['Invalid Date']])('%j → null, both forms', (iso) => {
    expect(Number.isNaN(Date.parse(iso))).toBe(true);
    expect(istCheckInTime(iso)).toBeNull();
    expect(istCheckInSpoken(iso)).toBeNull();
  });
});

describe('source rules (spec API: fixed offset, no Intl)', () => {
  it('istTime.ts uses no Intl and no toLocale*', () => {
    const src = readFileSync(join(__dirname, 'istTime.ts'), 'utf8');
    expect(src).not.toMatch(/\bIntl\b/);
    expect(src).not.toMatch(/toLocale/);
  });
});
