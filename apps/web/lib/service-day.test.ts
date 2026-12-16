// 08-A A3 (spec API §6, FR-2, Test strategy §3 rows A7 and A11; T-A3). Pure service-day helpers: the center-local date
// of an instant and the center-local hour of an ISO timestamp. FR-2: an unreadable timezone gives null, never an
// Asia/Kolkata (or any other) fallback date.
// Red at the test commit: `apps/web/lib/service-day.ts` does not exist ("Cannot find module" from load()).
import { describe, expect, it } from 'vitest';

type ServiceDay = {
  validTimezone(tz: unknown): string | null;
  centerServiceDay(tz: unknown, atMs: number): string | null;
  centerHour(tz: string, iso: string): number;
};
const SERVICE_DAY_MODULE: string = '@/lib/service-day';
const load = async () => (await import(/* @vite-ignore */ SERVICE_DAY_MODULE)) as ServiceDay;

const ms = (iso: string) => Date.parse(iso);
const INVALID: [string, unknown][] = [
  ["''", ''],
  ["'   '", '   '],
  ["'Not/AZone'", 'Not/AZone'],
  ['null', null],
  ['undefined', undefined],
  ['123', 123],
  ['{}', {}],
];

describe('service-day: validTimezone (row A7)', () => {
  it("returns a valid IANA zone unchanged: 'Asia/Kolkata', 'Pacific/Kiritimati', 'America/New_York'", async () => {
    const { validTimezone } = await load();
    expect(validTimezone('Asia/Kolkata')).toBe('Asia/Kolkata');
    expect(validTimezone('Pacific/Kiritimati')).toBe('Pacific/Kiritimati');
    expect(validTimezone('America/New_York')).toBe('America/New_York');
  });

  for (const [name, value] of INVALID) {
    it(`null for ${name}`, async () => {
      expect((await load()).validTimezone(value)).toBeNull();
    });
  }
});

describe('service-day: centerServiceDay (row A7, FR-2 no fallback)', () => {
  it('IST midnight: 18:29:59.999Z and 18:30:00.000Z give consecutive dates', async () => {
    const { centerServiceDay } = await load();
    expect(centerServiceDay('Asia/Kolkata', ms('2026-12-16T18:29:59.999Z'))).toBe('2026-12-16');
    expect(centerServiceDay('Asia/Kolkata', ms('2026-12-16T18:30:00.000Z'))).toBe('2026-12-17');
  });

  it('YYYY-MM-DD across a month end and a year end', async () => {
    const { centerServiceDay } = await load();
    expect(centerServiceDay('Asia/Kolkata', ms('2026-12-31T18:30:00.000Z'))).toBe('2027-01-01');
    expect(centerServiceDay('Asia/Kolkata', ms('2028-02-28T18:30:00.000Z'))).toBe('2028-02-29');
  });

  it('Pacific/Kiritimati and Pacific/Pago_Pago give different dates for the same instant', async () => {
    const { centerServiceDay } = await load();
    const at = ms('2026-12-16T12:00:00.000Z');
    expect(centerServiceDay('Pacific/Kiritimati', at)).toBe('2026-12-17'); // UTC+14
    expect(centerServiceDay('Pacific/Pago_Pago', at)).toBe('2026-12-16'); // UTC−11
  });

  for (const [name, value] of INVALID) {
    it(`null for timezone ${name}, never an Asia/Kolkata date`, async () => {
      const { centerServiceDay } = await load();
      // 18:30Z: Asia/Kolkata is already 17 Dec, UTC is still 16 Dec; neither may come back.
      expect(centerServiceDay(value, ms('2026-12-16T18:30:00.000Z'))).toBeNull();
    });
  }
});

describe('service-day: centerHour (row A11, hourCycle h23)', () => {
  it('Asia/Kolkata: 02:29:59.999Z → 7, 02:30:00.000Z → 8, 18:29:59.999Z → 23', async () => {
    const { centerHour } = await load();
    expect(centerHour('Asia/Kolkata', '2026-12-16T02:29:59.999Z')).toBe(7);
    expect(centerHour('Asia/Kolkata', '2026-12-16T02:30:00.000Z')).toBe(8);
    expect(centerHour('Asia/Kolkata', '2026-12-16T18:29:59.999Z')).toBe(23);
  });

  it('local midnight hour is 0, never 24 (h23)', async () => {
    const { centerHour } = await load();
    expect(centerHour('Asia/Kolkata', '2026-12-16T18:30:00.000Z')).toBe(0);
    expect(centerHour('Asia/Kolkata', '2026-12-16T19:29:59.999Z')).toBe(0);
  });

  it('accepts the Postgres timestamptz text form with microseconds and +00:00', async () => {
    const { centerHour } = await load();
    expect(centerHour('Asia/Kolkata', '2026-12-16T02:30:15.123999+00:00')).toBe(8);
    // API §9 #5: the sub-millisecond fraction never changes the hour; 0–6 fraction digits, +HH:MM or Z.
    expect(centerHour('Asia/Kolkata', '2026-12-16T18:29:59.999999+00:00')).toBe(23);
    expect(centerHour('Asia/Kolkata', '2026-12-16T18:30:00+00:00')).toBe(0);
    expect(centerHour('Asia/Kolkata', '2026-12-16T09:20:00.123456+00:00')).toBe(14);
  });

  it('Pacific/Kiritimati (UTC+14): 10:00Z → 0 next day', async () => {
    const { centerHour } = await load();
    expect(centerHour('Pacific/Kiritimati', '2026-12-16T10:00:00.000Z')).toBe(0);
    expect(centerHour('Pacific/Kiritimati', '2026-12-16T09:59:59.999Z')).toBe(23);
  });

  it('America/New_York DST start (14 Mar 2027): 06:59:59.999Z → 1 (EST), 07:00:00.000Z → 3 (EDT)', async () => {
    const { centerHour } = await load();
    expect(centerHour('America/New_York', '2027-03-14T06:59:59.999Z')).toBe(1);
    expect(centerHour('America/New_York', '2027-03-14T07:00:00.000Z')).toBe(3);
    expect(centerHour('America/New_York', '2027-03-14T15:00:00.000Z')).toBe(11);
  });
});
