'use client';
import { istTime } from '@/lib/tv-board-logic';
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
