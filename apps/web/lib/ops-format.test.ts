// 08-A A2 (spec API §7, Test strategy §1; UX §0.6 number formats; T-A3). Pure, web-local formatters for the queue
// monitor and daily counts. Expectations are typed here from UX §0.6 and plan A2, never imported from source.
// Red at the test commit: `apps/web/lib/ops-format.ts` does not exist ("Cannot find module" from load()).
import { describe, expect, it } from 'vitest';

// Non-literal specifier + local type, so typecheck/lint/`next build` stay green before the module exists.
type OpsFormat = {
  NO_DATA: string;
  formatCount(n: number): string;
  formatTokensUsed(highest: number): string;
  formatMonitorWaiting(ms: number): string;
  formatWaitStat(ms: number | null): string;
  formatPercent(part: number, whole: number): string;
  formatHourBucket(hour: number): string;
};
const OPS_FORMAT_MODULE: string = '@/lib/ops-format';
const load = async () => (await import(/* @vite-ignore */ OPS_FORMAT_MODULE)) as OpsFormat;

describe('ops-format: NO_DATA and counts (08-A A2, UX §0.6)', () => {
  it('NO_DATA is the em dash "—"', async () => {
    expect((await load()).NO_DATA).toBe('—');
  });

  it('formatCount: integer, en-IN grouping, zero is "0" never "—"', async () => {
    const { formatCount } = await load();
    expect(formatCount(0)).toBe('0');
    expect(formatCount(57)).toBe('57');
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1204)).toBe('1,204');
    expect(formatCount(9999)).toBe('9,999');
    // en-IN grouping (lakh): 1,23,456, not 123,456
    expect(formatCount(123456)).toBe('1,23,456');
    expect(formatCount(100000)).toBe('1,00,000');
  });

  it('formatTokensUsed: "{formatCount(highest)} of 9,999"', async () => {
    const { formatTokensUsed } = await load();
    expect(formatTokensUsed(1200)).toBe('1,200 of 9,999');
    expect(formatTokensUsed(57)).toBe('57 of 9,999');
    expect(formatTokensUsed(0)).toBe('0 of 9,999');
    expect(formatTokensUsed(9999)).toBe('9,999 of 9,999');
  });
});

describe('ops-format: formatMonitorWaiting (floor minutes; spec §1 boundaries)', () => {
  it('under one minute → "Under 1 min" (59,999 ms boundary)', async () => {
    const { formatMonitorWaiting } = await load();
    expect(formatMonitorWaiting(0)).toBe('Under 1 min');
    expect(formatMonitorWaiting(30_000)).toBe('Under 1 min');
    expect(formatMonitorWaiting(59_999)).toBe('Under 1 min');
  });

  it('minutes floored: 60,000 → "1 min", 239,999 → "3 min", 240,000 → "4 min", 3,599,999 → "59 min"', async () => {
    const { formatMonitorWaiting } = await load();
    expect(formatMonitorWaiting(60_000)).toBe('1 min');
    expect(formatMonitorWaiting(119_999)).toBe('1 min');
    expect(formatMonitorWaiting(239_999)).toBe('3 min');
    expect(formatMonitorWaiting(240_000)).toBe('4 min');
    expect(formatMonitorWaiting(3_599_999)).toBe('59 min');
  });

  it('an hour or more → "{h} h {m} min": 3,600,000 → "1 h 0 min", 1 h 5 min', async () => {
    const { formatMonitorWaiting } = await load();
    expect(formatMonitorWaiting(3_600_000)).toBe('1 h 0 min');
    expect(formatMonitorWaiting(3_900_000)).toBe('1 h 5 min');
    expect(formatMonitorWaiting(3_959_999)).toBe('1 h 5 min');
    expect(formatMonitorWaiting(2 * 3_600_000 + 59 * 60_000)).toBe('2 h 59 min');
  });
});

describe('ops-format: formatWaitStat (nearest second; spec §1 boundaries)', () => {
  it('null → "—"', async () => {
    expect((await load()).formatWaitStat(null)).toBe('—');
  });

  it('under 60 s → "{s} s", nearest second: 45,000 → "45 s", 59,499 → "59 s", 0 → "0 s"', async () => {
    const { formatWaitStat } = await load();
    expect(formatWaitStat(0)).toBe('0 s');
    expect(formatWaitStat(45_000)).toBe('45 s');
    expect(formatWaitStat(5_123)).toBe('5 s');
    expect(formatWaitStat(5_500)).toBe('6 s');
    expect(formatWaitStat(59_499)).toBe('59 s');
  });

  it('rounds up into minutes with s = 0 omitted: 59,500 → "1 min", 239,500 → "4 min"', async () => {
    const { formatWaitStat } = await load();
    expect(formatWaitStat(59_500)).toBe('1 min');
    expect(formatWaitStat(60_000)).toBe('1 min');
    expect(formatWaitStat(239_500)).toBe('4 min');
  });

  it('under 60 min → "{m} min {s} s": 245,000 → "4 min 5 s", 3,599,499 → "59 min 59 s"', async () => {
    const { formatWaitStat } = await load();
    expect(formatWaitStat(245_000)).toBe('4 min 5 s');
    expect(formatWaitStat(61_000)).toBe('1 min 1 s');
    expect(formatWaitStat(3_599_499)).toBe('59 min 59 s');
  });

  it('an hour or more (after rounding to the second) → "{h} h {m} min": 3,599,500 → "1 h 0 min", 1 h 12 min 5 s → "1 h 12 min"', async () => {
    const { formatWaitStat } = await load();
    expect(formatWaitStat(3_599_500)).toBe('1 h 0 min');
    expect(formatWaitStat(3_600_000)).toBe('1 h 0 min');
    expect(formatWaitStat(3_600_000 + 12 * 60_000 + 5_000)).toBe('1 h 12 min');
  });
});

describe('ops-format: formatWaitStat hour range (API §9 #2: round once to whole seconds, then floor minutes)', () => {
  it('1 h 12 min 40 s (4,360,000 ms) → "1 h 12 min" (remaining seconds dropped, never rounded into minutes)', async () => {
    expect((await load()).formatWaitStat(4_360_000)).toBe('1 h 12 min');
  });

  it('1 h 12 min 59 s → "1 h 12 min"; 1 h 12 min 59.499 s → "1 h 12 min"', async () => {
    const { formatWaitStat } = await load();
    expect(formatWaitStat(4_379_000)).toBe('1 h 12 min');
    expect(formatWaitStat(4_379_499)).toBe('1 h 12 min');
  });

  it('1 h 12 min 59.6 s (4,379,600 ms) → rounds to 4,380 s first → "1 h 13 min"', async () => {
    const { formatWaitStat } = await load();
    expect(formatWaitStat(4_379_600)).toBe('1 h 13 min');
    expect(formatWaitStat(4_379_500)).toBe('1 h 13 min');
  });

  it('minute range never rounds minutes: 4 min 59.4 s → "4 min 59 s", 4 min 59.5 s → "5 min"', async () => {
    const { formatWaitStat } = await load();
    expect(formatWaitStat(299_400)).toBe('4 min 59 s');
    expect(formatWaitStat(299_500)).toBe('5 min');
  });
});

describe('ops-format: formatPercent (whole percent, half up, "<1%", "—")', () => {
  it('whole 0 → "—"', async () => {
    const { formatPercent } = await load();
    expect(formatPercent(0, 0)).toBe('—');
  });

  it('> 0 and < 0.5 % → "<1%" (1/201); exactly 0.5 % → "1%" (1/200, half up)', async () => {
    const { formatPercent } = await load();
    expect(formatPercent(1, 201)).toBe('<1%');
    expect(formatPercent(1, 1000)).toBe('<1%');
    expect(formatPercent(1, 200)).toBe('1%');
  });

  it('whole percent, half up, no space', async () => {
    const { formatPercent } = await load();
    expect(formatPercent(0, 5)).toBe('0%');
    expect(formatPercent(7, 100)).toBe('7%');
    expect(formatPercent(1, 8)).toBe('13%'); // 12.5 → 13
    expect(formatPercent(1, 3)).toBe('33%');
    expect(formatPercent(2, 3)).toBe('67%');
    expect(formatPercent(5, 5)).toBe('100%');
    // 14.5 % exactly: half up → 15 (part/whole*100 is 14.499999999999998 in binary floating point)
    expect(formatPercent(29, 200)).toBe('15%');
  });

  // R2 N-8 (ux-08a.md §14 2, designer 16 Dec): part < whole never shows "100%"; mirrors "<1%".
  it('part < whole and half up would give 100 → ">99%" (199/200; 999/1000) (N-8)', async () => {
    const { formatPercent } = await load();
    expect(formatPercent(199, 200)).toBe('>99%');
    expect(formatPercent(999, 1000)).toBe('>99%');
  });

  it('only part = whole → "100%" (200/200; 1/1) (N-8)', async () => {
    const { formatPercent } = await load();
    expect(formatPercent(200, 200)).toBe('100%');
    expect(formatPercent(1, 1)).toBe('100%');
  });

  it('99.4 % still rounds to "99%", not ">99%" (N-8 boundary)', async () => {
    const { formatPercent } = await load();
    expect(formatPercent(994, 1000)).toBe('99%');
  });
});

describe('ops-format: formatHourBucket (12-hour, center-local, API §7 examples)', () => {
  it('the four API §7 examples: 7, 11, 12, 23', async () => {
    const { formatHourBucket } = await load();
    expect(formatHourBucket(7)).toBe('7–8 am');
    expect(formatHourBucket(11)).toBe('11 am – 12 pm');
    expect(formatHourBucket(12)).toBe('12–1 pm');
    expect(formatHourBucket(23)).toBe('11 pm – 12 am');
  });

  it('same half of day uses "–" with no spaces', async () => {
    const { formatHourBucket } = await load();
    expect(formatHourBucket(1)).toBe('1–2 am');
    expect(formatHourBucket(10)).toBe('10–11 am');
    expect(formatHourBucket(13)).toBe('1–2 pm');
    expect(formatHourBucket(22)).toBe('10–11 pm');
  });

  it('hour 0 → "12–1 am" (API §9 #1: both am, 0 shown as 12)', async () => {
    expect((await load()).formatHourBucket(0)).toBe('12–1 am');
  });
});
