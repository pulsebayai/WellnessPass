import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/** Same foreground rule as useVisitStatus: only `background` stops the clock. */
const isForeground = (state: string | null | undefined) => state !== 'background';

const TICK_MS = 1000;

/**
 * The device clock (`Date.now()`, ms) for the visit-card time row (09 S7, P-11). One 1000 ms interval while `active`,
 * the screen is focused and the app is not in the background; none otherwise. On every (re)activation the value is
 * set to `Date.now()` at once, so the clock never shows the time it stopped at. No network read.
 */
export function useLiveClock(active: boolean): number {
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(() => isForeground(AppState.currentState));
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setForeground(isForeground(state)));
    return () => sub.remove();
  }, []);

  const running = active && focused && foreground;
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [running]);

  return now;
}
