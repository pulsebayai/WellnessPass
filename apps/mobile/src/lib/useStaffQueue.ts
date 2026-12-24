// Staff queue polling (05 B2; spec "Polling contract", UX §0 7, §2a 3; D-57). One read on start, then one every
// `intervalMs` (the platform staff interval, D-59) while the screen is focused, the app is in the foreground and the
// device is online; paused otherwise, with one read on return. At most one read in flight. A failed read keeps the
// last rows. Reads only through lib/queue (shared timed client, D-53); the last rows live in memory only.
// 11 A4: rows carry the 14 owner/time columns of STAFF_QUEUE_COLUMNS (selected by lib/queue); no behaviour change.
import { pollIsStale } from '@wp/domain';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { fetchStaffQueue } from './queue';
import type { StaffQueueRow } from './supabase';
import { useOnline } from './useOnline';

export type StaffQueueStatus = 'loading' | 'live' | 'reconnecting' | 'stale' | 'offline' | 'error';

export type StaffQueue = {
  /** undefined = no good read yet. */
  rows: StaffQueueRow[] | undefined;
  /** Date.now() of the last good read (ms). */
  lastOkAt: number | null;
  /** 11 B9: Date.now() when the read that produced `rows` was started (ms); null before the first good read. */
  readStartedAt: number | null;
  status: StaffQueueStatus;
  /** Pull-to-refresh / Try again / after an action's answer: one read now (skipped while one is in flight). */
  refresh(): Promise<void>;
};

/** Only `background` pauses (same rule as 04 useVisitStatus). */
const isForeground = (state: string | null | undefined) => state !== 'background';

type ReadState = {
  centerId: string;
  rows: StaffQueueRow[] | undefined;
  lastOkAt: number | null;
  readStartedAt: number | null;
  /** The last finished read failed. */
  lastFailed: boolean;
  /** Time the status was last evaluated (read finished, poll tick, polling resumed). */
  checkedAt: number;
};

const initial = (centerId: string): ReadState => ({
  centerId,
  rows: undefined,
  lastOkAt: null,
  readStartedAt: null,
  lastFailed: false,
  checkedAt: Date.now(),
});

export function useStaffQueue(centerId: string, intervalMs: number): StaffQueue {
  const focused = useIsFocused();
  const online = useOnline();
  const [foreground, setForeground] = useState(() => isForeground(AppState.currentState));
  const [state, setState] = useState<ReadState>(() => initial(centerId));
  /** The center whose read is in flight (null = none). */
  const inFlight = useRef<string | null>(null);
  const mounted = useRef(true);
  const current = useRef(centerId);
  current.current = centerId;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setForeground(isForeground(s)));
    return () => sub.remove();
  }, []);

  const read = useCallback(async () => {
    // One read in flight; a read for another (previous) center does not block this center's read.
    if (inFlight.current === centerId) return;
    inFlight.current = centerId;
    const startedAt = Date.now();
    try {
      const rows = await fetchStaffQueue(centerId);
      if (!mounted.current || current.current !== centerId) return;
      const now = Date.now();
      setState({ centerId, rows, lastOkAt: now, readStartedAt: startedAt, lastFailed: false, checkedAt: now });
    } catch {
      if (!mounted.current || current.current !== centerId) return;
      setState((prev) => ({
        ...(prev.centerId === centerId ? prev : initial(centerId)),
        lastFailed: true,
        checkedAt: Date.now(),
      }));
    } finally {
      if (inFlight.current === centerId) inFlight.current = null;
    }
  }, [centerId]);

  const polling = focused && foreground && online;

  // Start and every return (focus, foreground, reconnect, other center): one read now.
  useEffect(() => {
    if (!polling) return;
    setState((prev) => (prev.centerId === centerId ? { ...prev, checkedAt: Date.now() } : initial(centerId)));
    void read();
  }, [polling, read, centerId]);

  // Then one read per interval; a new interval applies from the next beat without an extra read.
  useEffect(() => {
    if (!polling) return;
    const id = setInterval(() => {
      // A tick that finds this center's read still in flight skips reading but re-evaluates staleness, so a hung
      // read turns the status `stale` after 2 × interval (B9 reviewer I-1, D-57). Rows and lastOkAt are kept.
      if (inFlight.current === centerId) {
        setState((prev) => (prev.centerId === centerId ? { ...prev, checkedAt: Date.now() } : prev));
        return;
      }
      void read();
    }, intervalMs);
    return () => clearInterval(id);
  }, [polling, read, intervalMs, centerId]);

  const refresh = useCallback(async () => {
    if (!online) return;
    await read();
  }, [online, read]);

  const s = state.centerId === centerId ? state : initial(centerId);
  let status: StaffQueueStatus;
  if (!online) status = 'offline';
  else if (s.lastOkAt === null) status = s.lastFailed ? 'error' : 'loading';
  else if (pollIsStale(s.lastOkAt, s.checkedAt, intervalMs)) status = 'stale';
  else status = s.lastFailed ? 'reconnecting' : 'live';

  return { rows: s.rows, lastOkAt: s.lastOkAt, readStartedAt: s.readStartedAt, status, refresh };
}
