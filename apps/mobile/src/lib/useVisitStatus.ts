import { CHECKIN_REFRESH_MS, orderStateLabel, type OrderKind, type OrderState } from '@wp/domain';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState } from 'react-native';
import type { MyVisit } from './supabase';
import { useOnline } from './useOnline';
import { fetchActiveVisit } from './visits';

// Visit status reads (04 UX §8, O-4, R-6 Q10). One read on open, then one every CHECKIN_REFRESH_MS while the screen
// is focused, the app is in the foreground and online; pull-to-refresh reads once; at most one read in flight. The
// last read lives in memory only (nothing is written to the device). 05 swaps the polling for Realtime.

export type VisitStatus = {
  /** undefined = not read yet; null = no active visit at this center (ended or not found). */
  visit: MyVisit | null | undefined;
  /** The last read failed (first load: error state; later: "Couldn't update"). */
  failed: boolean;
  /** Time of the last successful read. */
  updatedAt: Date | null;
  online: boolean;
  refreshing: boolean;
  /** Pull-to-refresh / Try again: one read now (skipped while one is in flight). */
  refresh: () => Promise<void>;
};

/** Shake served or visit no longer active: the visit is over, polling stops. */
export function visitEnded(v: MyVisit): boolean {
  return v.status !== 'active' || v.shake_state === 'served';
}

const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
const KIND_NAME: Record<OrderKind, string> = { tea: 'Tea', shake: 'Shake' };

/** One foreground rule for the initializer and the listener (B10b N-2): only `background` stops polling. */
const isForeground = (state: string | null | undefined) => state !== 'background';

const changePart =(kind: OrderKind, state: OrderState) => `${KIND_NAME[kind]}: ${lowerFirst(orderStateLabel(kind, state).label)}.`;

export function useVisitStatus(centerId: string): VisitStatus {
  const focused = useIsFocused();
  const online = useOnline();
  const [foreground, setForeground] = useState(() => isForeground(AppState.currentState));
  const [visit, setVisit] = useState<MyVisit | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const last = useRef<{ tea: OrderState; shake: OrderState } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setForeground(isForeground(state)));
    return () => sub.remove();
  }, []);

  const read = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const next = await fetchActiveVisit(centerId);
      if (!mounted.current) return;
      const prev = last.current;
      if (next && prev) {
        // One polite announcement per read with every changed order, tea first (designer item 2, 7 Dec):
        // "Tea: done. Shake: in queue."; an unchanged read says nothing.
        const parts: string[] = [];
        if (next.tea_state !== prev.tea) parts.push(changePart('tea', next.tea_state));
        if (next.shake_state !== prev.shake) parts.push(changePart('shake', next.shake_state));
        if (parts.length > 0) AccessibilityInfo.announceForAccessibility(parts.join(' '));
      }
      last.current = next ? { tea: next.tea_state, shake: next.shake_state } : null;
      setVisit(next);
      setFailed(false);
      setUpdatedAt(new Date());
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      inFlight.current = false;
    }
  }, [centerId]);

  const over = visit === null || (visit !== undefined && visitEnded(visit));
  const polling = focused && foreground && online && !over;

  // Start (and resume after refocus, foreground or reconnect) with a read, then every 10 s.
  useEffect(() => {
    if (!polling) return;
    void read();
    const id = setInterval(() => void read(), CHECKIN_REFRESH_MS);
    return () => clearInterval(id);
  }, [polling, read]);

  const refresh = useCallback(async () => {
    if (inFlight.current || !online) return;
    setRefreshing(true);
    try {
      await read();
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, [online, read]);

  return { visit, failed, updatedAt, online, refreshing, refresh };
}
