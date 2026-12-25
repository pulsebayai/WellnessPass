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
  /** maint 11-queue-polish F-1: the number of the read whose rows are shown; null before the first good read. */
  readSeq: number | null;
  /** F-1: the number of the latest started read (it goes up when a read starts; a skipped tick takes none). */
  startedSeq(): number;
  status: StaffQueueStatus;
  /** Pull-to-refresh / Try again / after an action's answer: one read now (skipped while one is in flight).
   *  NR-1: with `fresh`, a read in flight is waited for and then one more read runs; resolves after a read that
   *  started after the call. */
  refresh(opts?: { fresh?: boolean }): Promise<void>;
};

/** Only `background` pauses (same rule as 04 useVisitStatus). */
const isForeground = (state: string | null | undefined) => state !== 'background';

type ReadState = {
  centerId: string;
  rows: StaffQueueRow[] | undefined;
  lastOkAt: number | null;
  readSeq: number | null;
  /** The last finished read failed. */
  lastFailed: boolean;
  /** Time the status was last evaluated (read finished, poll tick, polling resumed). */
  checkedAt: number;
};

const initial = (centerId: string): ReadState => ({
  centerId,
  rows: undefined,
  lastOkAt: null,
  readSeq: null,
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
  /** F-1: number of the latest started read. */
  const seq = useRef(0);
  /** NR-1: the read in flight (its center, number and promise), for `refresh({ fresh: true })`. */
  const flight = useRef<{ centerId: string; seq: number; promise: Promise<void> } | null>(null);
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

  const read = useCallback((): Promise<void> => {
    // One read in flight; a read for another (previous) center does not block this center's read.
    if (inFlight.current === centerId) return Promise.resolve();
    inFlight.current = centerId;
    seq.current += 1;
    const mySeq = seq.current;
    const promise = (async () => {
      try {
        const rows = await fetchStaffQueue(centerId);
        if (!mounted.current || current.current !== centerId) return;
        const now = Date.now();
        setState({ centerId, rows, lastOkAt: now, readSeq: mySeq, lastFailed: false, checkedAt: now });
      } catch {
        if (!mounted.current || current.current !== centerId) return;
        setState((prev) => ({
          ...(prev.centerId === centerId ? prev : initial(centerId)),
          lastFailed: true,
          checkedAt: Date.now(),
        }));
      } finally {
        if (inFlight.current === centerId) inFlight.current = null;
        if (flight.current?.seq === mySeq) flight.current = null;
      }
    })();
    if (inFlight.current === centerId) flight.current = { centerId, seq: mySeq, promise };
    return promise;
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

  const refresh = useCallback(
    async (opts?: { fresh?: boolean }) => {
      if (!online) return;
      if (!opts?.fresh) {
        await read();
        return;
      }
      // NR-1: wait for a read that started before the call (its rows may predate it), then read once more; a read
      // that started after the call (e.g. a poll tick in between) answers as well.
      const callSeq = seq.current;
      for (;;) {
        const f = flight.current;
        if (inFlight.current !== centerId || !f || f.centerId !== centerId) break;
        await f.promise;
        if (f.seq > callSeq || !mounted.current) return;
      }
      await read();
    },
    [online, read, centerId],
  );

  const startedSeq = useCallback(() => seq.current, []);

  const s = state.centerId === centerId ? state : initial(centerId);
  let status: StaffQueueStatus;
  if (!online) status = 'offline';
  else if (s.lastOkAt === null) status = s.lastFailed ? 'error' : 'loading';
  else if (pollIsStale(s.lastOkAt, s.checkedAt, intervalMs)) status = 'stale';
  else status = s.lastFailed ? 'reconnecting' : 'live';

  return { rows: s.rows, lastOkAt: s.lastOkAt, readSeq: s.readSeq, startedSeq, status, refresh };
}
