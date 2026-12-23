import { errorCopy, formatToken, type ErrorCode } from '@wp/domain';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { AccessibilityInfo, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { usePollSettings } from '../../lib/usePollSettings';
import { useQueueAction, type QueueActionOutcome, type QueueActions } from '../../lib/useQueueAction';
import { useStaffQueue, type StaffQueue } from '../../lib/useStaffQueue';
import { BottomSheet } from '../BottomSheet';
import { ConnectionStatusLine } from '../ConnectionStatusLine';
import { OfflineBanner } from '../OfflineBanner';
import { CancelSheet, type CancelSheetResult } from './CancelSheet';
import { CounterTabBar } from './CounterTabBar';
import { GuestVisitSheet } from './GuestVisitSheet';
import { QueueOrderCard, tokenDigits } from './QueueOrderCard';
import { WaitingForTeaCard } from './WaitingForTeaCard';

// Staff Queue (05 B4b; architect ruling F2 (a), plan D-8): a component, not a route; the staff branch of the home
// route renders it in place (B5). Layout and behaviour per spec UX §0 6–9, §2a, §2b, §2e–§2g:
// - one `useStaffQueue` read feeds both tabs (strict FIFO by the tab's `queued_at`); a tab switch never reads;
// - one `useQueueAction` shared by every card; the screen wraps it to read once after each definite answer and to
//   keep a card that leaves its list mounted in place for its 800 ms beat (the read may already have dropped it);
// - both tab lists stay mounted (the hidden one is hidden from layout touches and TalkBack), so each keeps its scroll
//   position and any in-flight card shows its answer when its tab is shown again;
// - a refusal for a card on the visible tab shows at that card (focus-only); on the hidden tab it goes to the one
//   notice slot (polite, never focused, 8 s or the next tap); new orders on the visible tab are announced, never
//   focused; `forbidden` / `center_inactive` replace the queue (§2g); `unauthorized` / `pin_change_required` go
//   straight to `onAccessChanged` (the caller owns the 02 R9 sign-in path). Nothing here signs out.
// - B7 (UX §4): a card's "⋯" opens a one-row sheet "Token 012" → "Cancel visit…" → `CancelSheet` for that visit.
//   Success: the visit's cards hold "✓ Cancelled" in place for the beat, then collapse (focus per §0 9); one polite
//   toast for 4 s; one read. Access refusals take the same §2g path as card refusals.
// - 07-B B9 (spec-07b UX §B1, §B2.5, §B4): header "Add guest" opens `GuestVisitSheet` for this Queue's center. Leaving
//   its result → toast "Guest token {t} added.", one read, focus back to "Add guest"; closing on no answer → the
//   notice. This phone never announces its own guest's new tea: `ownGuests` holds the visit ids from the sheet's 200.

type Kind = 'tea' | 'shake';
type Section = 'tea' | 'shake' | 'waiting';
type AccessCode = 'forbidden' | 'center_inactive' | 'unauthorized' | 'pin_change_required';

type Props = {
  centerId: string;
  centerName: string;
  canChange: boolean;
  onChange(): void;
  onMore(): void;
  online: boolean;
  onAccessChanged(code: AccessCode): void;
  /** B5 (P-18, optional): the header center name, so the caller can move focus to it after "Change". */
  centerNameRef?: RefObject<ComponentRef<typeof Text> | null>;
  /** B5 (P-18, optional): the header "More" button, so focus can return to it when the More sheet closes. */
  moreButtonRef?: RefObject<ComponentRef<typeof View> | null>;
};

const BEAT_MS = 800;
const NOTICE_MS = 8_000;
const TOAST_MS = 4_000;
const SHEET_FOCUS_MS = 150;
const ACCESS_CODES = new Set(['forbidden', 'center_inactive', 'unauthorized', 'pin_change_required']);
const QUEUE_RETRY = "We couldn't confirm this change. Try again to check.";
const GUEST_UNCONFIRMED = "We couldn't confirm the last guest visit. Check the Tea queue for a new guest token before adding it again.";

const TEA_OPEN = new Set(['queued', 'preparing', 'ready', 'served']);
const SHAKE_OPEN = new Set(['queued', 'preparing', 'ready']);
const inTea = (r: StaffQueueRow) => TEA_OPEN.has(r.tea_state);
const inShake = (r: StaffQueueRow) => SHAKE_OPEN.has(r.shake_state);
const inWaiting = (r: StaffQueueRow) => r.shake_state === 'locked' && TEA_OPEN.has(r.tea_state);
const FILTER: Record<Section, (r: StaffQueueRow) => boolean> = { tea: inTea, shake: inShake, waiting: inWaiting };

const time = (iso: string | null) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};
const SORT_AT: Record<Section, (r: StaffQueueRow) => number> = {
  tea: (r) => time(r.tea_queued_at),
  shake: (r) => time(r.shake_queued_at),
  waiting: (r) => time(r.tea_queued_at),
};
const keyOf = (section: Section, r: StaffQueueRow) => (section === 'shake' ? `shake:${r.shake_order_id}` : `tea:${r.tea_order_id}`);
const tabOf = (section: Section): Kind => (section === 'tea' ? 'tea' : 'shake');

function fifo(section: Section, rows: readonly StaffQueueRow[]): StaffQueueRow[] {
  const at = SORT_AT[section];
  return [...rows].sort((a, b) => at(a) - at(b) || a.token_no - b.token_no);
}

const field = (body: unknown, key: string): unknown =>
  body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined;
const tokenFrom = (body: unknown): string | undefined => {
  const n = field(body, 'tokenNo');
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? formatToken(n) : undefined;
};

/**
 * §7 copy for a refusal on the queue surface; any code without queue copy → the generic queue line. 11-A (C-3, C-4):
 * `not_next` names the older token and `open_token_exists` the caller's own open token (or its other centre) from the
 * refusal body; `not_owner` names the holder from the row as last read (the re-read after the answer).
 */
function refusalCopy(
  code: string,
  body: unknown,
  section: Section,
  row: StaffQueueRow,
  centerId: string,
  centerName: string,
): string {
  try {
    switch (code) {
      case 'not_next':
        return errorCopy('not_next', { surface: 'queue', token: tokenFrom(body) });
      case 'open_token_exists': {
        const otherId = field(body, 'centerId');
        const otherName = field(body, 'centerName');
        if (typeof otherId === 'string' && otherId !== centerId) {
          return errorCopy('open_token_exists', {
            surface: 'queue',
            otherCenter: typeof otherName === 'string' && otherName !== '' ? otherName : undefined,
          });
        }
        return errorCopy('open_token_exists', { surface: 'queue', token: tokenFrom(body) });
      }
      case 'not_owner': {
        const tea = section !== 'shake';
        const holder = tea ? row.tea_owner_name : row.shake_owner_name;
        const isMine = tea ? row.tea_is_mine : row.shake_is_mine;
        return errorCopy('not_owner', {
          surface: 'queue',
          token: formatToken(row.token_no),
          ownerName: isMine !== true && holder ? holder : undefined,
        });
      }
      default:
        return errorCopy(code as ErrorCode, { surface: 'queue', token: formatToken(row.token_no), center: centerName }) ?? QUEUE_RETRY;
    }
  } catch {
    return QUEUE_RETRY;
  }
}

export function QueueScreen(props: Props) {
  const { centerId, centerName, canChange, onChange, onAccessChanged } = props;
  // The access screen belongs to the center it was raised for (a new center starts on its queue).
  const [access, setAccess] = useState<{ centerId: string; code: 'forbidden' | 'center_inactive' } | null>(null);
  const notify = useRef(onAccessChanged);
  notify.current = onAccessChanged;

  const handleAccess = useCallback(
    (code: AccessCode) => {
      if (code === 'forbidden') {
        notify.current('forbidden');
        setAccess({ centerId, code });
      } else if (code === 'center_inactive') {
        setAccess({ centerId, code });
      } else {
        notify.current(code);
      }
    },
    [centerId],
  );

  // Outer container shared by both branches: paddingTop 48 keeps the header (Change, More), the offline banner and the
  // access screen clear of the edge-to-edge status bar (B9 (i), #90).
  if (access && access.centerId === centerId) {
    const code = access.code;
    return (
      <View style={s.outer}>
        <AccessScreen
          title={code === 'forbidden' ? `You no longer have access to the queue at ${centerName}` : errorCopy('center_inactive', { surface: 'queue', center: centerName })}
          body={
            code === 'forbidden'
              ? 'Ask your center admin if this is a mistake.'
              : 'Queue actions are paused while the center is turned off. Ask your center admin.'
          }
          primary={canChange ? 'Choose another center' : 'OK'}
          onPrimary={canChange ? onChange : () => notify.current(code)}
        />
      </View>
    );
  }
  // Keyed by center: every mount (and every center) opens Tea with fresh in-memory state.
  return (
    <View style={s.outer}>
      <QueueWorkspace key={centerId} {...props} onAccess={handleAccess} />
    </View>
  );
}

function AccessScreen({ title, body, primary, onPrimary }: { title: string; body: string; primary: string; onPrimary(): void }) {
  const h1 = useRef<ComponentRef<typeof Text> | null>(null);
  useEffect(() => {
    if (h1.current) AccessibilityInfo.sendAccessibilityEvent(h1.current, 'focus');
  }, []);
  return (
    <View style={s.access}>
      <View style={s.accessRow}>
        <Text style={s.infoGlyph} importantForAccessibility="no">
          i
        </Text>
        <Text ref={h1} accessibilityRole="header" style={s.accessTitle}>
          {title}
        </Text>
      </View>
      <Text style={s.body}>{body}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={primary} onPress={onPrimary} style={s.primaryButton}>
        <Text style={s.primaryButtonText}>{primary}</Text>
      </Pressable>
    </View>
  );
}

type Held = { row: StaffQueueRow; section: Section | null };
/** `code`/`body`: kept for `not_owner`, whose holder name comes from the next read of the row (11-A). */
type PlaceLine = { text: string; n: number; code?: string; body?: unknown };
type Notice = { text: string; n: number };
type FocusTarget = { kind: 'card'; id: string } | { kind: 'heading'; tab: Kind };
/** The visit a "⋯" was pressed for, and the list it was pressed in (focus goes back there). */
type SheetTarget = { row: StaffQueueRow; section: Section };
type Toast = { text: string; n: number };

function QueueWorkspace({
  centerId,
  centerName,
  canChange,
  onChange,
  onMore,
  online,
  onAccess,
  centerNameRef,
  moreButtonRef,
}: Props & { onAccess(code: AccessCode): void }) {
  const interval = usePollSettings();
  const queue = useStaffQueue(centerId, interval);
  const actions = useQueueAction();
  const [tab, setTab] = useState<Kind>('tea');
  const [held, setHeld] = useState<Record<string, Held>>({});
  const [placeLines, setPlaceLines] = useState<Record<string, PlaceLine>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [menu, setMenu] = useState<SheetTarget | null>(null);
  const [menuTitle, setMenuTitle] = useState('');
  const [cancelTarget, setCancelTarget] = useState<SheetTarget | null>(null);
  const [cancelled, setCancelled] = useState<ReadonlySet<string>>(() => new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelOpen = useRef(false);
  cancelOpen.current = cancelTarget !== null;
  const menuFrom = useRef<SheetTarget | null>(null);
  const [guestOpen, setGuestOpen] = useState(false);
  const addGuestRef = useRef<ComponentRef<typeof View> | null>(null);
  /** Guest visits this phone created (from the sheet's 200): never announced here (I-3, §B2.5). Never pruned. */
  const ownGuests = useRef(new Set<string>());

  const mounted = useRef(true);
  const counter = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const heldRef = useRef(held);
  heldRef.current = held;
  const queueRef = useRef<StaffQueue>(queue);
  queueRef.current = queue;
  const onAccessRef = useRef(onAccess);
  onAccessRef.current = onAccess;
  /** Rows by card key as last rendered (the snapshot a leaving card keeps for its beat). */
  const rowsByKey = useRef(new Map<string, StaffQueueRow>());
  /** Card keys per section as last rendered (held ones included), and the keys the last read listed. */
  const shownKeys = useRef<Record<Section, string[]>>({ tea: [], shake: [], waiting: [] });
  const freshKeys = useRef<Record<Section, Set<string>>>({ tea: new Set(), shake: new Set(), waiting: new Set() });
  const summaryRefs = useRef(new Map<string, ComponentRef<typeof View>>());
  const summaryRefCallbacks = useRef(new Map<string, (n: ComponentRef<typeof View> | null) => void>());
  const moreRefs = useRef(new Map<string, ComponentRef<typeof View>>());
  const moreRefCallbacks = useRef(new Map<string, (n: ComponentRef<typeof View> | null) => void>());
  const headingRefs = useRef<Record<Kind, ComponentRef<typeof Text> | null>>({ tea: null, shake: null });

  useEffect(() => {
    mounted.current = true;
    const pending = timers.current;
    return () => {
      mounted.current = false;
      pending.forEach(clearTimeout);
      pending.clear();
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const later = useCallback((ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      if (mounted.current) fn();
    }, ms);
    timers.current.add(t);
  }, []);

  const clearNotice = useCallback(() => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = null;
    setNotice(null);
  }, []);

  const showNotice = useCallback((text: string) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    counter.current += 1;
    setNotice({ text, n: counter.current });
    noticeTimer.current = setTimeout(() => {
      noticeTimer.current = null;
      if (mounted.current) setNotice(null);
    }, NOTICE_MS);
  }, []);

  // The beat is over: drop the held snapshot; if the card is not on the list any more and its tab still shows,
  // move focus (the tap put it there) to the next card's summary, else to the tab heading. Nothing is announced.
  const release = useCallback((cardKey: string) => {
    const h = heldRef.current[cardKey];
    setHeld((prev) => {
      if (!(cardKey in prev)) return prev;
      const next = { ...prev };
      delete next[cardKey];
      return next;
    });
    if (!h || !h.section || tabOf(h.section) !== tabRef.current) return;
    const section = h.section;
    const fresh = freshKeys.current[section];
    if (fresh.has(cardKey)) return;
    const order = shownKeys.current[section];
    const after = order.slice(order.indexOf(cardKey) + 1).find((k) => fresh.has(k));
    setFocusTarget(after ? { kind: 'card', id: `${section}|${after}` } : { kind: 'heading', tab: tabOf(section) });
  }, []);

  useEffect(() => {
    if (!focusTarget) return;
    const node = focusTarget.kind === 'card' ? summaryRefs.current.get(focusTarget.id) : headingRefs.current[focusTarget.tab];
    if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    setFocusTarget(null);
  }, [focusTarget]);

  const afterOutcome = useCallback(
    (cardKey: string, outcome: QueueActionOutcome) => {
      if (!mounted.current) return;
      const confirmedOrChanged = outcome.kind === 'ok' || (outcome.kind === 'refused' && outcome.code === 'state_changed');
      if (confirmedOrChanged) {
        const row = rowsByKey.current.get(cardKey);
        if (row) {
          const kind: Kind = cardKey.startsWith('shake:') ? 'shake' : 'tea';
          const visible = tabRef.current;
          const section: Section | null = kind === 'tea' ? (visible === 'tea' ? 'tea' : 'waiting') : visible === 'shake' ? 'shake' : null;
          setHeld((prev) => ({ ...prev, [cardKey]: { row, section } }));
          later(BEAT_MS, () => release(cardKey));
        }
      }
      // One read after each definite answer (ok and every 4xx), not after "no answer".
      if (outcome.kind === 'ok' || outcome.kind === 'refused') void queueRef.current.refresh();
    },
    [later, release],
  );

  // The cards' shared action hook, wrapped: a tap clears the notice and that card's old line; the answer is followed
  // by one read (and the beat hold). Keys, bodies and the per-card lock stay `useQueueAction`'s.
  const queueAction = useMemo<QueueActions>(() => {
    const begin = (cardKey: string) => {
      clearNotice();
      setPlaceLines((prev) => {
        const keys = Object.keys(prev).filter((k) => k.endsWith(`|${cardKey}`));
        if (keys.length === 0) return prev;
        const next = { ...prev };
        keys.forEach((k) => delete next[k]);
        return next;
      });
    };
    return {
      send: async (cardKey, request) => {
        begin(cardKey);
        const outcome = await actions.send(cardKey, request);
        afterOutcome(cardKey, outcome);
        return outcome;
      },
      retry: async (cardKey) => {
        begin(cardKey);
        const outcome = await actions.retry(cardKey);
        afterOutcome(cardKey, outcome);
        return outcome;
      },
      pending: actions.pending,
      drop: actions.drop,
    };
  }, [actions, afterOutcome, clearNotice]);

  const onRefusal = useCallback(
    (section: Section, row: StaffQueueRow, code: string, body?: unknown) => {
      if (!mounted.current) return;
      if (code === 'forbidden' || code === 'center_inactive' || code === 'unauthorized' || code === 'pin_change_required') {
        onAccessRef.current(code);
        return;
      }
      const text = refusalCopy(code, body, section, row, centerId, centerName);
      const kind = tabOf(section);
      if (kind === tabRef.current) {
        counter.current += 1;
        const n = counter.current;
        setPlaceLines((prev) => ({ ...prev, [`${section}|${keyOf(section, row)}`]: { text, n, code, body } }));
      } else {
        showNotice(`Token ${formatToken(row.token_no)} on the ${kind} counter: ${text}`);
      }
    },
    [centerId, centerName, showNotice],
  );

  const noop = useCallback(() => undefined, []);

  // ---- B7: "⋯" → one-row sheet → cancel sheet ----
  const openMenu = useCallback(
    (row: StaffQueueRow, section: Section) => {
      clearNotice();
      const target = { row, section };
      menuFrom.current = target;
      setMenuTitle(`Token ${formatToken(row.token_no)}`);
      setMenu(target);
    },
    [clearNotice],
  );

  /** Focus back to the "⋯" the sheet came from, else that card's summary (UX §4 Sheet component). */
  const focusTrigger = useCallback((target: SheetTarget | null) => {
    if (!target) return null;
    const id = `${target.section}|${keyOf(target.section, target.row)}`;
    return moreRefs.current.get(id) ?? summaryRefs.current.get(id) ?? null;
  }, []);

  // The one-row sheet returns focus only when it closes without opening the cancel sheet.
  const menuReturnFocus = useCallback(() => (cancelOpen.current ? null : focusTrigger(menuFrom.current)), [focusTrigger]);

  const openCancel = useCallback(() => {
    const target = menuFrom.current;
    setMenu(null);
    if (target) setCancelTarget(target);
  }, []);

  const closeCancel = useCallback(() => {
    const target = cancelTarget;
    setCancelTarget(null);
    later(SHEET_FOCUS_MS, () => {
      const node = focusTrigger(target);
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    });
  }, [cancelTarget, focusTrigger, later]);

  const showToast = useCallback((text: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    counter.current += 1;
    setToast({ text, n: counter.current });
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null;
      if (mounted.current) setToast(null);
    }, TOAST_MS);
  }, []);

  const onCancelDone = useCallback(
    (result?: CancelSheetResult) => {
      const target = cancelTarget;
      setCancelTarget(null);
      if (!target) return;
      const { row, section } = target;
      // Hold every card of this visit that is on screen for the beat; focus follows the list "⋯" was pressed in.
      const teaKey = `tea:${row.tea_order_id}`;
      const shakeKey = `shake:${row.shake_order_id}`;
      const holds: Record<string, Held> = {};
      const teaRow = rowsByKey.current.get(teaKey);
      if (teaRow) holds[teaKey] = { row: teaRow, section: section === 'shake' ? null : section };
      const shakeRow = rowsByKey.current.get(shakeKey);
      if (shakeRow) holds[shakeKey] = { row: shakeRow, section: section === 'shake' ? 'shake' : null };
      setHeld((prev) => ({ ...prev, ...holds }));
      setCancelled((prev) => new Set(prev).add(row.visit_id));
      later(BEAT_MS, () => {
        setCancelled((prev) => {
          const next = new Set(prev);
          next.delete(row.visit_id);
          return next;
        });
        Object.keys(holds).forEach((k) => release(k));
      });
      const token = formatToken(row.token_no);
      // 07-B (UX §B6, P-B15): the cancel target's kind decides the toast; a guest is never refunded.
      showToast(
        row.visit_kind === 'guest'
          ? `Guest token ${token} cancelled.`
          : result?.refunded
            ? `Token ${token} cancelled. 1 credit refunded.`
            : `Token ${token} cancelled.`,
      );
      void queueRef.current.refresh();
    },
    [cancelTarget, later, release, showToast],
  );

  const onCancelRefused = useCallback((code: string) => {
    if (!mounted.current) return;
    if (ACCESS_CODES.has(code)) {
      setCancelTarget(null);
      onAccessRef.current(code as AccessCode);
      return;
    }
    // One read after each definite answer (e.g. visit_not_active: the visit has left the queue).
    void queueRef.current.refresh();
  }, []);

  // ---- 07-B B9: "Add guest" → GuestVisitSheet ----
  const openGuest = useCallback(() => {
    clearNotice();
    setGuestOpen(true);
  }, [clearNotice]);

  const focusAddGuest = useCallback(() => {
    later(SHEET_FOCUS_MS, () => {
      if (addGuestRef.current) AccessibilityInfo.sendAccessibilityEvent(addGuestRef.current, 'focus');
    });
  }, [later]);

  const onGuestCreated = useCallback((r: { visitId: string }) => {
    ownGuests.current.add(r.visitId);
  }, []);

  const onGuestAdded = useCallback(
    (r: { visitId: string; tokenNo: number }) => {
      // Before the read, so the read's new tea is never announced on this phone.
      ownGuests.current.add(r.visitId);
      setGuestOpen(false);
      showToast(`Guest token ${formatToken(r.tokenNo)} added.`);
      void queueRef.current.refresh();
      focusAddGuest();
    },
    [focusAddGuest, showToast],
  );

  const onGuestClose = useCallback(
    (r: { unconfirmed: boolean }) => {
      setGuestOpen(false);
      if (r.unconfirmed) showNotice(GUEST_UNCONFIRMED);
      focusAddGuest();
    },
    [focusAddGuest, showNotice],
  );

  const onGuestAccess = useCallback((code: AccessCode) => {
    setGuestOpen(false);
    if (mounted.current) onAccessRef.current(code);
  }, []);

  // Lists: the last read, plus any card holding its beat that the read no longer lists in that section.
  const rows = queue.rows;
  const lists = useMemo(() => {
    const out = {} as Record<Section, { shown: StaffQueueRow[]; fresh: StaffQueueRow[] }>;
    for (const section of ['tea', 'shake', 'waiting'] as const) {
      const fresh = fifo(section, (rows ?? []).filter(FILTER[section]));
      const freshSet = new Set(fresh.map((r) => keyOf(section, r)));
      const extra = Object.entries(held)
        .filter(([k, h]) => !freshSet.has(k) && FILTER[section](h.row) && keyOf(section, h.row) === k)
        .map(([, h]) => h.row);
      out[section] = { fresh, shown: extra.length ? fifo(section, [...fresh, ...extra]) : fresh };
    }
    return out;
  }, [rows, held]);

  const byKey = new Map<string, StaffQueueRow>();
  for (const section of ['tea', 'shake', 'waiting'] as const) {
    shownKeys.current[section] = lists[section].shown.map((r) => keyOf(section, r));
    freshKeys.current[section] = new Set(lists[section].fresh.map((r) => keyOf(section, r)));
    for (const r of lists[section].shown) byKey.set(keyOf(section, r), r);
  }
  rowsByKey.current = byKey;

  // New orders on the visible tab after a read (not the first): one polite announcement, never a focus move.
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!rows) return;
    const teaIds = rows.filter(inTea).map((r) => `tea:${r.tea_order_id}`);
    const shakeIds = rows.filter(inShake).map((r) => `shake:${r.shake_order_id}`);
    const prev = seen.current;
    seen.current = new Set([...(prev ?? []), ...teaIds, ...shakeIds]);
    if (!prev) return;
    const visible = tabRef.current;
    const acted = new Set([...Object.values(heldRef.current).map((h) => h.row.visit_id), ...ownGuests.current]);
    const fresh = rows.filter(
      (r) =>
        !acted.has(r.visit_id) &&
        (visible === 'tea' ? inTea(r) && !prev.has(`tea:${r.tea_order_id}`) : inShake(r) && !prev.has(`shake:${r.shake_order_id}`)),
    );
    if (fresh.length === 0) return;
    const message =
      fresh.length === 1
        ? `New ${visible} order, token ${tokenDigits(fresh[0]!.token_no)}.`
        : `${fresh.length} new ${visible} orders.`;
    AccessibilityInfo.announceForAccessibility(message);
  }, [rows]);

  const selectTab = useCallback(
    (kind: Kind) => {
      clearNotice();
      setTab(kind);
    },
    [clearNotice],
  );

  const onPullRefresh = useCallback(async () => {
    clearNotice();
    setRefreshing(true);
    try {
      await queueRef.current.refresh();
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, [clearNotice]);

  const summaryRef = (id: string) => {
    let cb = summaryRefCallbacks.current.get(id);
    if (!cb) {
      cb = (n) => {
        if (n) summaryRefs.current.set(id, n);
        else summaryRefs.current.delete(id);
      };
      summaryRefCallbacks.current.set(id, cb);
    }
    return cb;
  };

  const moreRef = (id: string) => {
    let cb = moreRefCallbacks.current.get(id);
    if (!cb) {
      cb = (n) => {
        if (n) moreRefs.current.set(id, n);
        else moreRefs.current.delete(id);
      };
      moreRefCallbacks.current.set(id, cb);
    }
    return cb;
  };

  const renderItem = (section: Section, row: StaffQueueRow) => {
    const key = keyOf(section, row);
    const id = `${section}|${key}`;
    const line = placeLines[id];
    const refuse = (code: string, body: unknown) => onRefusal(section, row, code, body);
    const more = () => openMenu(row, section);
    const endedLabel = cancelled.has(row.visit_id) ? '✓ Cancelled' : undefined;
    return (
      <View key={id} style={s.item}>
        {section === 'waiting' ? (
          <WaitingForTeaCard
            row={row}
            online={online}
            queueAction={queueAction}
            onMore={more}
            onRefusal={refuse}
            onConfirmed={noop}
            summaryRef={summaryRef(id)}
            moreRef={moreRef(id)}
            endedLabel={endedLabel}
          />
        ) : (
          <QueueOrderCard
            row={row}
            kind={section}
            online={online}
            queueAction={queueAction}
            onMore={more}
            onRefusal={refuse}
            onConfirmed={noop}
            summaryRef={summaryRef(id)}
            moreRef={moreRef(id)}
            endedLabel={endedLabel}
          />
        )}
        {line ? (
          <RefusalLine
            key={line.n}
            text={line.code === 'not_owner' ? refusalCopy(line.code, line.body, section, row, centerId, centerName) : line.text}
          />
        ) : null}
      </View>
    );
  };

  const teaCount = lists.tea.fresh.length;
  const shakeCount = lists.shake.fresh.length;
  const waitingCount = lists.waiting.fresh.length;
  const loaded = rows !== undefined;

  const list = (kind: Kind) => {
    const visible = tab === kind;
    const count = kind === 'tea' ? teaCount : shakeCount;
    const title = kind === 'tea' ? 'Tea queue' : 'Shake queue';
    const main = lists[kind].shown;
    const waiting = lists.waiting.shown;
    return (
      <View
        key={kind}
        style={[StyleSheet.absoluteFill, visible ? null : s.hiddenList]}
        pointerEvents={visible ? 'auto' : 'none'}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        accessibilityElementsHidden={!visible}
      >
        <ScrollView
          contentContainerStyle={s.listContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} accessibilityLabel="Refresh queue" colors={[colors.green]} />
          }
        >
          <Text
            ref={(n) => {
              headingRefs.current[kind] = n;
            }}
            accessibilityRole="header"
            accessibilityLabel={`${title}, ${count} orders`}
            style={s.heading}
          >
            {title}
          </Text>
          {main.map((r) => renderItem(kind, r))}
          {kind === 'tea' && main.length === 0 ? <EmptyCard text="No tea orders right now. New check-ins appear here." /> : null}
          {kind === 'shake' && main.length === 0 ? (
            <EmptyCard
              text={waiting.length > 0 ? 'No shakes to make yet.' : 'No shake orders right now. A shake joins this queue when its tea is done.'}
            />
          ) : null}
          {kind === 'shake' && waiting.length > 0 ? (
            <>
              <Text
                accessibilityRole="header"
                accessibilityLabel={`Waiting for tea, ${waitingCount} ${waitingCount === 1 ? 'visit' : 'visits'}`}
                style={s.subheading}
              >
                {`Waiting for tea · ${waitingCount}`}
              </Text>
              {waiting.map((r) => renderItem('waiting', r))}
            </>
          ) : null}
        </ScrollView>
      </View>
    );
  };

  return (
    <View style={s.screen}>
      {!online ? (
        <View style={s.bannerWrap}>
          <OfflineBanner />
        </View>
      ) : null}
      <View style={s.header}>
        <View style={s.headerText}>
          <Text style={s.eyebrow}>COUNTER</Text>
          <Text ref={centerNameRef} accessibilityRole="header" style={s.centerName}>
            {centerName}
          </Text>
        </View>
        <HeaderButton text="Add guest" label="Add guest visit" testID="queue-add-guest" buttonRef={addGuestRef} onPress={openGuest} />
        {canChange ? (
          <HeaderButton
            text="Change"
            label="Change center"
            onPress={() => {
              clearNotice();
              onChange();
            }}
          />
        ) : null}
        <HeaderButton
          text="More"
          label="More options"
          buttonRef={moreButtonRef}
          onPress={() => {
            clearNotice();
            onMore();
          }}
        />
      </View>
      <View style={s.status}>
        <ConnectionStatusLine status={queue.status} lastOkAt={queue.lastOkAt} online={online} onRetry={() => void queue.refresh()} />
      </View>
      <View accessibilityLiveRegion="polite" style={s.noticeSlot}>
        {notice ? (
          <View style={s.notice}>
            <Text style={s.infoGlyph} importantForAccessibility="no">
              i
            </Text>
            <Text style={s.noticeText}>{notice.text}</Text>
          </View>
        ) : null}
      </View>
      <View accessibilityLiveRegion="polite" style={s.noticeSlot}>
        {toast ? (
          <View key={toast.n} style={s.toast}>
            <Text style={s.infoGlyph} importantForAccessibility="no">
              ✓
            </Text>
            <Text style={s.noticeText}>{toast.text}</Text>
          </View>
        ) : null}
      </View>
      <View style={s.lists}>
        {loaded ? (
          <>
            {list('tea')}
            {list('shake')}
          </>
        ) : (
          <View style={s.listContent}>
            {/* No count before the first good read (designer ruling B4b, §2f). */}
            <Text accessibilityRole="header" style={s.heading}>
              {tab === 'tea' ? 'Tea queue' : 'Shake queue'}
            </Text>
            {queue.status === 'error' ? (
              <FirstLoadError onRetry={() => void queue.refresh()} />
            ) : (
              <Text style={s.body}>Loading the queue…</Text>
            )}
          </View>
        )}
      </View>
      <CounterTabBar
        selected={tab}
        teaCount={teaCount}
        shakeCount={shakeCount}
        waitingCount={waitingCount}
        countsKnown={loaded}
        onSelect={selectTab}
      />
      <BottomSheet visible={menu !== null} title={menuTitle} onClose={() => setMenu(null)} returnFocusTo={menuReturnFocus}>
        <Pressable accessibilityRole="button" accessibilityLabel="Cancel visit…" onPress={openCancel} style={s.menuRow}>
          <Text style={s.menuRowText}>Cancel visit…</Text>
        </Pressable>
      </BottomSheet>
      {cancelTarget ? (
        <CancelSheet
          key={`${cancelTarget.section}|${keyOf(cancelTarget.section, cancelTarget.row)}`}
          mode="cancel"
          row={cancelTarget.row}
          centerName={centerName}
          onDone={onCancelDone}
          onClose={closeCancel}
          onRefused={onCancelRefused}
        />
      ) : null}
      {guestOpen ? (
        <GuestVisitSheet
          centerId={centerId}
          centerName={centerName}
          online={online}
          onCreated={onGuestCreated}
          onAdded={onGuestAdded}
          onClose={onGuestClose}
          onAccess={onGuestAccess}
        />
      ) : null}
    </View>
  );
}

function HeaderButton({
  text,
  label,
  onPress,
  buttonRef,
  testID,
}: {
  text: string;
  label: string;
  onPress(): void;
  buttonRef?: RefObject<ComponentRef<typeof View> | null>;
  testID?: string;
}) {
  return (
    <Pressable ref={buttonRef} testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={s.headerButton}>
      <Text style={s.headerButtonText}>{text}</Text>
    </Pressable>
  );
}

/** A refusal for a card on the visible tab, at that card: focus-only (not a live region, not announced). */
function RefusalLine({ text }: { text: string }) {
  const ref = useRef<ComponentRef<typeof Text> | null>(null);
  useEffect(() => {
    if (ref.current) AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus');
  }, []);
  return (
    <View style={s.refusal}>
      <Text style={s.errorGlyph} importantForAccessibility="no">
        !
      </Text>
      <Text ref={ref} style={s.errorText}>
        {text}
      </Text>
    </View>
  );
}

function EmptyCard({ text }: { text: string }) {
  return (
    <View style={s.empty}>
      <Text style={s.body}>{text}</Text>
    </View>
  );
}

function FirstLoadError({ onRetry }: { onRetry(): void }) {
  const ref = useRef<ComponentRef<typeof Text> | null>(null);
  useEffect(() => {
    if (ref.current) AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus');
  }, []);
  return (
    <View style={s.loadError}>
      <View style={s.refusal}>
        <Text style={s.errorGlyph} importantForAccessibility="no">
          !
        </Text>
        <Text ref={ref} style={s.errorText}>
          We couldn't load the queue.
        </Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={onRetry} style={s.primaryButton}>
        <Text style={s.primaryButtonText}>Try again</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  outer: { flex: 1, paddingTop: 48, backgroundColor: colors.cream },
  screen: { flex: 1, backgroundColor: colors.cream },
  bannerWrap: { paddingHorizontal: 16, paddingTop: 8 },
  header: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', minHeight: 56, paddingHorizontal: 16, gap: 4, backgroundColor: colors.paper },
  headerText: { flex: 1, minWidth: 120, paddingVertical: 4 },
  eyebrow: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  centerName: { color: colors.ink, fontSize: 20, fontWeight: '600' },
  headerButton: { minHeight: 48, minWidth: 48, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 12 },
  headerButtonText: { color: colors.green, fontSize: 16, fontWeight: '600' },
  status: { paddingHorizontal: 16, paddingTop: 4 },
  noticeSlot: { paddingHorizontal: 16 },
  notice: { flexDirection: 'row', gap: 8, backgroundColor: colors.mint, borderRadius: radius.input, padding: 12, marginTop: 8 },
  noticeText: { flex: 1, color: colors.ink, fontSize: 16, fontWeight: '600' },
  toast: { flexDirection: 'row', gap: 8, backgroundColor: colors.mint, borderRadius: radius.input, padding: 12, marginTop: 8 },
  menuRow: { minHeight: 56, justifyContent: 'center', paddingHorizontal: 16, borderRadius: radius.input, backgroundColor: colors.dangerSoft },
  menuRowText: { color: colors.danger, fontSize: 18, fontWeight: '600' },
  infoGlyph: { color: colors.ink, fontWeight: '700', fontSize: 16 },
  lists: { flex: 1 },
  hiddenList: { opacity: 0 },
  listContent: { padding: 16, paddingBottom: 24, gap: 12 },
  heading: { color: colors.ink, fontSize: 18, fontWeight: '600' },
  subheading: { color: colors.ink, fontSize: 16, fontWeight: '600', marginTop: 8 },
  item: { gap: 8 },
  refusal: { flexDirection: 'row', gap: 8 },
  errorGlyph: { color: colors.danger, fontWeight: '700', fontSize: 16 },
  errorText: { flex: 1, color: colors.danger, fontSize: 16, fontWeight: '600' },
  empty: { borderWidth: 1, borderStyle: 'dashed', borderColor: colors.line, borderRadius: radius.card, backgroundColor: colors.paper, padding: 20 },
  body: { color: colors.ink, fontSize: 16 },
  loadError: { gap: 12, backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 16 },
  primaryButton: { minHeight: 56, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 8 },
  primaryButtonText: { color: colors.paper, fontWeight: '700', fontSize: 16, textAlign: 'center' },
  access: { flex: 1, padding: 24, gap: 16, backgroundColor: colors.cream },
  accessRow: { flexDirection: 'row', gap: 8 },
  accessTitle: { flex: 1, color: colors.ink, fontSize: 22, fontWeight: '700' },
});
