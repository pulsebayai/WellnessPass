// Platform staff poll interval (05 B2; D-59). Read at mount, on every return to the foreground and every
// SETTINGS_REFRESH_MS. DEFAULT_POLL_INTERVAL_MS until the first answer and after a failed first read; a later failure
// keeps the last good value. The value feeds `useStaffQueue(centerId, usePollSettings())`.
import { DEFAULT_POLL_INTERVAL_MS, SETTINGS_REFRESH_MS } from '@wp/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { fetchPollSettings } from './queue';

export function usePollSettings(): number {
  const [interval, setIntervalMs] = useState(DEFAULT_POLL_INTERVAL_MS);
  const mounted = useRef(true);
  const inFlight = useRef(false);

  const read = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const next = await fetchPollSettings();
      if (mounted.current) setIntervalMs(next);
    } catch {
      // First failure: the default stays; later failure: the last good value stays.
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void read();
    const id = setInterval(() => {
      if (AppState.currentState !== 'background') void read();
    }, SETTINGS_REFRESH_MS);
    let last: string | null | undefined = AppState.currentState;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && last !== 'active') void read();
      last = state;
    });
    return () => {
      mounted.current = false;
      clearInterval(id);
      sub.remove();
    };
  }, [read]);

  return interval;
}
