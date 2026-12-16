// 08-A number formats for the queue monitor and daily counts (spec API §7 and §9 rulings; UX §0.6). Pure and
// web-local. Screen-reader variants are the components' job. Tokens use `formatToken` from `@wp/domain`.

export const NO_DATA = '—';

const COUNT_FORMAT = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** Integer count with en-IN grouping; 0 → '0'. */
export function formatCount(n: number): string {
  return COUNT_FORMAT.format(n);
}

/** '{formatCount(highest)} of 9,999' (the D-46 daily token cap). */
export function formatTokensUsed(highest: number): string {
  return `${formatCount(highest)} of ${formatCount(9999)}`;
}

/** Monitor waiting time, floor minutes: 'Under 1 min' | '{m} min' | '{h} h {m} min'. */
export function formatMonitorWaiting(ms: number): string {
  const totalMin = Math.floor(ms / 60_000);
  if (totalMin < 1) return 'Under 1 min';
  if (totalMin < 60) return `${totalMin} min`;
  return `${Math.floor(totalMin / 60)} h ${totalMin % 60} min`;
}

/**
 * Wait statistic (API §9 #2): round once to whole seconds (half up), then split by truncation:
 * '{s} s' | '{m} min {r} s' ('{m} min' when r = 0) | '{h} h {m} min' (remaining seconds dropped). null → NO_DATA.
 */
export function formatWaitStat(ms: number | null): string {
  if (ms === null) return NO_DATA;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r === 0 ? `${m} min` : `${m} min ${r} s`;
  }
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** Whole percent, half up (API §9 #3); whole 0 → NO_DATA; part > 0 below 0.5 % → '<1%'. */
export function formatPercent(part: number, whole: number): string {
  if (whole === 0) return NO_DATA;
  const pct = (part * 100) / whole;
  if (part > 0 && pct < 0.5) return '<1%';
  const rounded = Math.round(pct);
  if (part < whole && rounded >= 100) return '>99%'; // ux-08a.md §14 2: only part = whole shows "100%"
  return `${rounded}%`;
}

/** Center-local hour bucket (API §9 #1): '7–8 am', '11 am – 12 pm', '12–1 pm', '11 pm – 12 am'. */
export function formatHourBucket(hour: number): string {
  const end = hour + 1;
  const half = (h: number): 'am' | 'pm' => (h < 12 || h === 24 ? 'am' : 'pm');
  const twelve = (h: number): number => (h % 12 === 0 ? 12 : h % 12);
  const startHalf = half(hour);
  const endHalf = half(end);
  if (startHalf === endHalf) return `${twelve(hour)}–${twelve(end)} ${startHalf}`;
  return `${twelve(hour)} ${startHalf} – ${twelve(end)} ${endHalf}`;
}
