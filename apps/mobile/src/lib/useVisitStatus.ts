import { CHECKIN_REFRESH_MS, orderStateLabel, type OrderKind, type OrderState } from '@wp/domain';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Vibration } from 'react-native';
import type { MyVisit } from './supabase';
import { useOnline } from './useOnline';
import { fetchActiveVisit, fetchVisitById } from './visits';

// Visit status reads (04 UX §8, O-4, R-6 Q10). One read on open, then one every CHECKIN_REFRESH_MS while the screen
// is focused, the app is in the foreground and online; pull-to-refresh reads once; at most one read in flight. The
// last read lives in memory only (nothing is written to the device). R1 keeps the polling (D-57).
// 05 (C-1): the first read finds the active visit at the center; every later read reads that `visit_id` in any status,
// so the screen can show completed and cancelled; polling stops once the visit is no longer active. An active visit of
// an earlier service day (`is_current_day = false`) found by the first read is treated as ended (AC-32).
// Member vibration (owner Q-2; 11 B1, ux §4): one per read in which tea or shake turned `ready`, compared with the
// previous read on this screen while focused; never on `served`, never on the first read and never because of a route
// param (D-51).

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
  /** One read now after a member action (05); if a read is in flight, one more read follows it. */
  reread: () => Promise<void>;
};

/** Shake served or visit no longer active: the visit is over, polling stops. */
export function visitEnded(v: MyVisit): boolean {
  return v.status !== 'active' || v.shake_state === 'served';
}

const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
const KIND_NAME: Record<OrderKind, string> = { tea: 'Tea', shake: 'Shake' };

/** One foreground rule for the initializer and the listener (B10b N-2): only `background` stops polling. */
const isForeground = (state: string | null | undefined) => state !== 'background';

/** 11 B1: a label's `spoken` form wins ("Tea: ready, collect.", never "!!"). */
const changePart = (kind: OrderKind, state: OrderState) => {
  const l = orderStateLabel(kind, state);
  return `${KIND_NAME[kind]}: ${lowerFirst(l.spoken ?? l.label)}.`;
};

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
  const last = useRef<{ tea: OrderState; shake: OrderState; status: MyVisit['status'] } | null>(null);
  /** The visit found by the first read; every later read is by this id (C-1). */
  const visitId = useRef<string | null>(null);
  const again = useRef(false);
  const focusedRef = useRef(focused);
  focusedRef.current = focused;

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
      const id = visitId.current;
      let next = id ? await fetchVisitById(id) : await fetchActiveVisit(centerId);
      if (!mounted.current) return;
      // First read: an active visit of an earlier service day is over for the member (closed at the next check-in).
      if (!id && next && next.is_current_day === false) next = null;
      if (!id && next) visitId.current = next.visit_id;
      const prev = last.current;
      if (next && prev) {
        if (prev.status === 'active' && next.status === 'cancelled') {
          // Cancelled: this one announcement only, no per-order parts (P-12).
          AccessibilityInfo.announceForAccessibility('Your visit was cancelled.');
        } else {
          // One polite announcement per read with every changed order, tea first (designer item 2, 7 Dec):
          // "Tea: done. Shake: in queue."; an unchanged read says nothing.
          const parts: string[] = [];
          if (next.tea_state !== prev.tea) parts.push(changePart('tea', next.tea_state));
          if (next.shake_state !== prev.shake) parts.push(changePart('shake', next.shake_state));
          if (parts.length > 0 && prev.status === 'active' && next.status === 'completed') parts.push('Visit complete.');
          if (parts.length > 0) AccessibilityInfo.announceForAccessibility(parts.join(' '));
        }
        const readyNow =
          (next.tea_state === 'ready' && prev.tea !== 'ready') ||
          (next.shake_state === 'ready' && prev.shake !== 'ready');
        if (readyNow && focusedRef.current) Vibration.vibrate();
      }
      last.current = next ? { tea: next.tea_state, shake: next.shake_state, status: next.status } : null;
      setVisit(next);
      setFailed(false);
      setUpdatedAt(new Date());
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      inFlight.current = false;
    }
    if (again.current && mounted.current) {
      again.current = false;
      await read();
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

  const reread = useCallback(async () => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    await read();
  }, [read]);

  return { visit, failed, updatedAt, online, refreshing, refresh, reread };
}
