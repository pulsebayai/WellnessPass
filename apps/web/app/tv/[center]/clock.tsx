'use client';
import { istDate, istTime } from '@/lib/tv-board-logic';
import { TV_COPY } from '@/lib/tv-labels';

// Presentational TV clock (06, spec API → clock.tsx): IST `HH:MM` of the server-corrected time from TvBoard's 1 s tick,
// or `--:--` before the first client tick (server HTML), so hydration matches. No own timer, no Intl.
export function Clock({ nowMs }: { nowMs: number | null }): React.JSX.Element {
  return (
    <p data-testid="tv-clock" className="tv-clock">
      {nowMs === null ? TV_COPY.clockPlaceholder : istTime(nowMs, false)}
    </p>
  );
}

// 09 (spec AC-13, ux §3.2): IST `Ddd D Mon` of the same server-corrected time, beside the clock; the placeholder (empty)
// before the first client tick, so hydration matches. Re-rendered by TvBoard's tick on every minute change, which
// covers 00:00 IST. No own timer, no Intl.
export function TvDate({ nowMs }: { nowMs: number | null }): React.JSX.Element {
  return (
    <p data-testid="tv-date" className="tv-date">
      {nowMs === null ? TV_COPY.datePlaceholder : istDate(nowMs)}
    </p>
  );
}
