import { compareFifo, compareInstants, errorCopy, formatToken, isOpenOrderState, type ErrorCode } from '@wp/domain';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Pressable, RefreshControl, ScrollView, StyleSheet, Text, Vibration, View } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps, webInertProps } from '../../lib/webProps';
import { usePollSettings } from '../../lib/usePollSettings';
import { useQueueAction, type QueueActionOutcome, type QueueActions } from '../../lib/useQueueAction';
import { useStaffQueue, type StaffQueue } from '../../lib/useStaffQueue';
import { BottomSheet } from '../BottomSheet';
import { ConnectionStatusLine } from '../ConnectionStatusLine';
import { HeaderClock } from '../HeaderClock';
import { OfflineBanner } from '../OfflineBanner';
import { CancelSheet, type CancelSheetResult } from './CancelSheet';
import { CounterTabBar, type CounterTab } from './CounterTabBar';
import { ElsewhereLine } from './ElsewhereLine';
import { GuestVisitSheet } from './GuestVisitSheet';
import { PostServeCard } from './PostServeCard';
import { QueueFilter, type QueueFilterValue } from './QueueFilter';
import { QueueOrderCard, tokenDigits, type StartGate } from './QueueOrderCard';
import { TakeOverSheet } from './TakeOverSheet';
import { WebQueueBar } from '../web/WebQueueBar';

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
// - 11 B2 (ux §2a–§2d, §2g): three tabs (Tea, Shake, Post-serve), the "My queue" / "All"
//   filter (screen memory only, shared by Tea and Shake, hidden on Post-serve), sections ("Your token", elsewhere line,
//   "New · n" / "Being made · n", "New · n"), strict FIFO to the microsecond, Start only on the first New card and only
//   while this phone holds no open token (else "Finish token … first"), the 800 ms arming of a card that moved into
//   first place, and the live header clock. Route params are never read (D-51).
// - 11 B3 (ux §2f): the Post-serve tab lists served teas whose shake is locked (`PostServeCard`, by served time, the
//   same list in both filters, empty card otherwise); the 05 "Waiting for tea" section on the Shake tab is gone.
// - 11 B4 (ux §2d, §2e, §2h, §2i): a colleague's open card in All carries "Take over" (disabled while this phone holds a
//   token or is offline) → `TakeOverSheet`; success: the card stays, "✓ Yours" beat, one vibration, toast, focus on
//   its primary, one read. Background notices come only from comparing reads of this phone's own open token, never
//   from its own taps: taken over → sticky "Token … was taken over by …" (until the next tap); gone → "Token … is no
//   longer in the queue." (8 s). A card holding its beat keeps its section even when the read moved it out (e.g. a
//   refused Start in My queue, a `not_owner` Mark served).

type Kind = 'tea' | 'shake';
type Section = 'tea' | 'shake' | 'postserve';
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
  /** 14-B B4 (R22, DC-4, optional): the web Queue bar's Sign out; StaffHome passes index's solicited sign-out. */
  onSignOut?: () => void;
};

const BEAT_MS = 800;
const NOTICE_MS = 8_000;
const TOAST_MS = 4_000;
const SHEET_FOCUS_MS = 150;
const ACCESS_CODES = new Set(['forbidden', 'center_inactive', 'unauthorized', 'pin_change_required']);
const QUEUE_RETRY = "We couldn't confirm this change. Try again to check.";
const GUEST_UNCONFIRMED = "We couldn't confirm the last guest visit. Check the Tea queue for a new guest token before adding it again.";

// 11 B2: a counter tab lists its kind's queued (New) and open (preparing/ready) orders; a served tea is Post-serve.
const ON_COUNTER = new Set(['queued', 'preparing', 'ready']);
const inTea = (r: StaffQueueRow) => ON_COUNTER.has(r.tea_state);
const inShake = (r: StaffQueueRow) => ON_COUNTER.has(r.shake_state);
// 11 B3 (ux §2f): Post-serve = a served tea whose shake is still locked (replaces the 05 "Waiting for tea" section).
const inPostServe = (r: StaffQueueRow) => r.tea_state === 'served' && r.shake_state === 'locked';
const FILTER: Record<Section, (r: StaffQueueRow) => boolean> = { tea: inTea, shake: inShake, postserve: inPostServe };

const keyOf = (section: Section, r: StaffQueueRow) => (section === 'shake' ? `shake:${r.shake_order_id}` : `tea:${r.tea_order_id}`);
const tabOf = (section: Section): CounterTab => section;
/** The counter a section's order belongs to (Post-serve cards are teas). */
const kindOf = (section: Section): Kind => (section === 'shake' ? 'shake' : 'tea');

const stateOf = (kind: Kind, r: StaffQueueRow) => (kind === 'tea' ? r.tea_state : r.shake_state);
const isMine = (kind: Kind, r: StaffQueueRow) => (kind === 'tea' ? r.tea_is_mine : r.shake_is_mine) === true;
const fifoKey = (kind: Kind, r: StaffQueueRow) => ({
  queuedAt: (kind === 'tea' ? r.tea_queued_at : r.shake_queued_at) ?? '',
  tokenNo: r.token_no,
  orderId: kind === 'tea' ? r.tea_order_id : r.shake_order_id,
});
/** Strict FIFO (ux §2c 3): `queued_at` to the microsecond, then token, then order id (queue_start_order's order). */
const byFifo = (kind: Kind) => (a: StaffQueueRow, b: StaffQueueRow) => compareFifo(fifoKey(kind, a), fifoKey(kind, b));
/** "Being made" (ux §2d): by start time (`*_preparing_at`, unchanged by a takeover), oldest first. */
const startedAt = (kind: Kind, r: StaffQueueRow) =>
  (kind === 'tea' ? (r.tea_preparing_at ?? r.tea_state_changed_at) : (r.shake_preparing_at ?? r.shake_state_changed_at)) ?? '';
const byStart = (kind: Kind) => (a: StaffQueueRow, b: StaffQueueRow) =>
  compareInstants(startedAt(kind, a), startedAt(kind, b)) || byFifo(kind)(a, b);
/** Post-serve (ux §2f): by the tea's served time, oldest first; ties in FIFO order. */
const byServed = (a: StaffQueueRow, b: StaffQueueRow) =>
  compareInstants(a.tea_served_at ?? a.tea_state_changed_at ?? '', b.tea_served_at ?? b.tea_state_changed_at ?? '') ||
  byFifo('tea')(a, b);

const tokens = (n: number) => `${n} ${n === 1 ? 'token' : 'tokens'}`;
const teas = (n: number) => `${n} ${n === 1 ? 'tea' : 'teas'}`;
const OTHER_CENTER_MS = 120_000;
const ARMING_MS = 800;
/** 11 B4: a read within this time after this phone's own answer on an order raises no background notice for it. */
const ACTED_MS = 10_000;
const ANOTHER_STAFF = 'another staff member';
const ownerIdOf = (kind: Kind, r: StaffQueueRow) => (kind === 'tea' ? r.tea_owner_id : r.shake_owner_id) ?? null;
const ownerNameOf = (kind: Kind, r: StaffQueueRow) => (kind === 'tea' ? r.tea_owner_name : r.shake_owner_name) ?? null;

type OpenToken = { kind: Kind; row: StaffQueueRow };
/** This phone's open (preparing/ready) order at this centre as last read (one per person, D-70). */
function myOpenToken(rows: readonly StaffQueueRow[]): OpenToken | null {
  for (const r of rows) {
    if (isOpenOrderState(r.tea_state) && r.tea_is_mine === true) return { kind: 'tea', row: r };
    if (isOpenOrderState(r.shake_state) && r.shake_is_mine === true) return { kind: 'shake', row: r };
  }
  return null;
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
        <Text style={s.infoGlyph} importantForAccessibility="no" {...webHiddenProps()}>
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
type Notice = { text: string; n: number; sticky?: boolean };
type FocusTarget = { kind: 'card'; id: string } | { kind: 'heading'; tab: CounterTab };
/** The visit a "⋯" was pressed for, and the list it was pressed in (focus goes back there). */
type SheetTarget = { row: StaffQueueRow; section: Section };
/** 11 B9: the card keys of a cancel target's visit (tea and shake). */
const cancelKeys = (target: SheetTarget | null): string[] =>
  target ? [`tea:${target.row.tea_order_id}`, `shake:${target.row.shake_order_id}`] : [];
type Toast = { text: string; n: number };
/** 11 B4: the colleague's open order the take-over sheet is open for (`id` = the card's list id). */
type TakeTarget = { key: string; id: string; kind: Kind; row: StaffQueueRow; ownerName: string | null };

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
  onSignOut,
}: Props & { onAccess(code: AccessCode): void }) {
  const interval = usePollSettings();
  const queue = useStaffQueue(centerId, interval);
  const actions = useQueueAction();
  const [tab, setTab] = useState<CounterTab>('tea');
  // 11 B2: screen memory only (every mount: Tea, My queue; D-51, no param, no storage).
  const [filter, setFilter] = useState<QueueFilterValue>('mine');
  /** 11 B2 (ux §2i row 4): an open token at another centre, known only from a refusal; shown for 2 min. */
  const [otherCenter, setOtherCenter] = useState<{ name: string; n: number } | null>(null);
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
  // 11 B4: takeover.
  const [takeTarget, setTakeTarget] = useState<TakeTarget | null>(null);
  /** Orders this phone took over (card key → the owner it replaced) until a read no longer shows that owner. */
  const [tookOver, setTookOver] = useState<Record<string, string>>({});
  const [takeoverBeats, setTakeoverBeats] = useState<ReadonlySet<string>>(() => new Set());
  const [primaryFocus, setPrimaryFocus] = useState<string | null>(null);
  const takeoverRefs = useRef(new Map<string, ComponentRef<typeof View>>());
  const takeoverRefCallbacks = useRef(new Map<string, (n: ComponentRef<typeof View> | null) => void>());
  const primaryRefs = useRef(new Map<string, ComponentRef<typeof View>>());
  const primaryRefCallbacks = useRef(new Map<string, (n: ComponentRef<typeof View> | null) => void>());
  /** Card key → time of this phone's last own tap that ends or loses the token (no background notice for it). */
  const acted = useRef(new Map<string, number>());
  /** 11 B8 / B9 N-2: card key → the last sent request leaves the token open and this phone's (Start, Mark ready),
   *  decided from the request itself (action, expectedState), never from the last rendered row. */
  const keepsOpen = useRef(new Map<string, boolean>());
  /** 11 B9 I-1: card keys whose in-flight or unanswered request ends the token (Mark served, Tea done). */
  const ending = useRef(new Set<string>());
  /** 11 B9 IR-1 (read-based rule): card key → the read number (`startedSeq()`, maint F-1) at an own ending tap
   *  (Mark served, Tea done, cancel) until the first good read started after it has landed (`readSeq > tapSeq`);
   *  that read raises no background notice for the card. */
  const ownTap = useRef(new Map<string, number>());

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
  const shownKeys = useRef<Record<Section, string[]>>({ tea: [], shake: [], postserve: [] });
  const freshKeys = useRef<Record<Section, Set<string>>>({ tea: new Set(), shake: new Set(), postserve: new Set() });
  const summaryRefs = useRef(new Map<string, ComponentRef<typeof View>>());
  const summaryRefCallbacks = useRef(new Map<string, (n: ComponentRef<typeof View> | null) => void>());
  const moreRefs = useRef(new Map<string, ComponentRef<typeof View>>());
  const moreRefCallbacks = useRef(new Map<string, (n: ComponentRef<typeof View> | null) => void>());
  const headingRefs = useRef<Record<CounterTab, ComponentRef<typeof Text> | null>>({ tea: null, shake: null, postserve: null });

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

  const showNotice = useCallback((text: string, sticky = false) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = null;
    counter.current += 1;
    setNotice({ text, n: counter.current, sticky });
    // 11 B4 (ux §2h): a sticky notice stays until the next tap on the Queue (clearNotice), no timer.
    if (sticky) return;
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
      // 11 B8 / B9 (ux §2h, UX-AC-10, UX-AC-14): only own taps that end or lose the token suppress the background
      // notice. An ending request (Mark served, Tea done) is stamped when it is sent (a read may land before its
      // answer) and keeps the stamp on no answer (it may have committed); a definite refusal clears it, except
      // `not_owner` / `state_changed`, which lose the token. An ok Start or Mark ready leaves the token open and this
      // phone's, so a colleague's takeover right after it still raises the notice.
      const wasEnding = ending.current.has(cardKey);
      if (outcome.kind !== 'no_answer') ending.current.delete(cardKey);
      // 11 B9 IR-1: the 10 s window runs from the no answer (the request's own 10 s limit), not from the send, so the
      // first good read after a black-holed link still finds this phone's own (possibly committed) tap.
      else if (wasEnding) acted.current.set(cardKey, Date.now());
      if (outcome.kind === 'ok') {
        if (keepsOpen.current.get(cardKey)) acted.current.delete(cardKey);
        else acted.current.set(cardKey, Date.now());
      } else if (outcome.kind === 'refused' && (outcome.code === 'not_owner' || outcome.code === 'state_changed')) {
        acted.current.set(cardKey, Date.now());
      } else if (outcome.kind === 'refused' && wasEnding) {
        acted.current.delete(cardKey);
        ownTap.current.delete(cardKey);
      }
      // 11 B4: `not_owner` holds the card for its beat too (the line shows at it, then it leaves).
      const confirmedOrChanged =
        outcome.kind === 'ok' || (outcome.kind === 'refused' && (outcome.code === 'state_changed' || outcome.code === 'not_owner'));
      if (confirmedOrChanged) {
        const row = rowsByKey.current.get(cardKey);
        if (row) {
          const kind: Kind = cardKey.startsWith('shake:') ? 'shake' : 'tea';
          const visible = tabRef.current;
          const section: Section | null =
            kind === 'tea' ? (visible === 'tea' ? 'tea' : visible === 'postserve' ? 'postserve' : null) : visible === 'shake' ? 'shake' : null;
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
        // 11 B9 N-2: from the request (a Mark served tapped on the confirmed state before the read is still ending).
        const step = request.action === 'step' ? request.expectedState : null;
        keepsOpen.current.set(cardKey, request.action === 'start' || step === 'preparing');
        if (step === 'ready' || step === 'served') {
          ending.current.add(cardKey);
          acted.current.set(cardKey, Date.now());
          ownTap.current.set(cardKey, queueRef.current.startedSeq());
        } else {
          ending.current.delete(cardKey);
        }
        const outcome = await actions.send(cardKey, request);
        afterOutcome(cardKey, outcome);
        return outcome;
      },
      retry: async (cardKey) => {
        begin(cardKey);
        if (ending.current.has(cardKey)) {
          acted.current.set(cardKey, Date.now());
          ownTap.current.set(cardKey, queueRef.current.startedSeq());
        }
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
      if (code === 'open_token_exists') {
        const otherId = field(body, 'centerId');
        const otherName = field(body, 'centerName');
        if (typeof otherId === 'string' && otherId !== centerId && typeof otherName === 'string' && otherName !== '') {
          counter.current += 1;
          const n = counter.current;
          setOtherCenter({ name: otherName, n });
          later(OTHER_CENTER_MS, () => setOtherCenter((prev) => (prev && prev.n === n ? null : prev)));
        }
      }
      if (tabOf(section) === tabRef.current) {
        counter.current += 1;
        const n = counter.current;
        setPlaceLines((prev) => ({ ...prev, [`${section}|${keyOf(section, row)}`]: { text, n, code, body } }));
      } else {
        showNotice(`Token ${formatToken(row.token_no)} on the ${kindOf(section)} counter: ${text}`);
      }
    },
    [centerId, centerName, later, showNotice],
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
      // 11 B4 / B9: this phone's own cancel raises no "no longer in the queue" notice (stamped at send, again here).
      acted.current.set(teaKey, Date.now());
      acted.current.set(shakeKey, Date.now());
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

  // 11 B9 I-1: an own cancel is stamped when it is sent (a read may land before its answer, or after a no answer that
  // committed); the stamp stays on no answer and a definite refusal other than `not_owner`/`state_changed` clears it.
  // IR-1: also re-stamped when the cancel ends with no answer and when the sheet closes in that state.
  const onCancelNoAnswer = useCallback(() => {
    const now = Date.now();
    cancelKeys(cancelTarget).forEach((k) => acted.current.set(k, now));
  }, [cancelTarget]);
  // IR-1 read-based rule: only the sends (submit, Try again) count as the own tap.
  const onCancelTap = useCallback(() => {
    const now = Date.now();
    const tapSeq = queueRef.current.startedSeq();
    cancelKeys(cancelTarget).forEach((k) => {
      acted.current.set(k, now);
      ownTap.current.set(k, tapSeq);
    });
  }, [cancelTarget]);

  const onCancelRefused = useCallback(
    (code: string) => {
      if (!mounted.current) return;
      if (code !== 'not_owner' && code !== 'state_changed')
        cancelKeys(cancelTarget).forEach((k) => {
          acted.current.delete(k);
          ownTap.current.delete(k);
        });
      if (ACCESS_CODES.has(code)) {
        setCancelTarget(null);
        onAccessRef.current(code as AccessCode);
        return;
      }
      // One read after each definite answer (e.g. visit_not_active: the visit has left the queue).
      void queueRef.current.refresh();
    },
    [cancelTarget],
  );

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

  // ---- 11 B4: "Take over" → TakeOverSheet ----
  const openTakeOver = useCallback(
    (row: StaffQueueRow, kind: Kind) => {
      clearNotice();
      const key = keyOf(kind, row);
      setTakeTarget({ key, id: `${kind}|${key}`, kind, row, ownerName: ownerNameOf(kind, row) });
    },
    [clearNotice],
  );

  const closeTakeOver = useCallback(
    (r?: { unconfirmed: boolean }) => {
      const target = takeTarget;
      setTakeTarget(null);
      if (!target) return;
      const focusBack = (afterRead: boolean) =>
        later(SHEET_FOCUS_MS, () => {
          // UX-AC-22: "Take over", or the card summary if the card has gone or (after the re-read, NR-1) is now mine.
          const current = rowsByKey.current.get(target.key);
          const summary = summaryRefs.current.get(target.id) ?? null;
          const take = takeoverRefs.current.get(target.id) ?? null;
          const node = afterRead && (!current || isMine(target.kind, current)) ? (summary ?? take) : (take ?? summary);
          if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
        });
      // 11 B9 N-6 (ux §2e, §13): closed after a no answer → one read at once (the takeover may have landed), with no
      // toast, beat or announcement; the retry key dies with the sheet. NR-1: focus is chosen once a read started
      // after the close has settled (a poll already in flight is waited for, then read once more).
      if (r?.unconfirmed) {
        void queueRef.current.refresh({ fresh: true }).then(
          () => focusBack(true),
          () => focusBack(true),
        );
      } else {
        focusBack(false);
      }
    },
    [later, takeTarget],
  );

  const onTakeOverDone = useCallback(() => {
    const target = takeTarget;
    setTakeTarget(null);
    if (!target) return;
    // 11 B9 N-1: a takeover is not an ending tap: a colleague taking the token back right after it raises the notice.
    const replaced = ownerIdOf(target.kind, target.row);
    if (replaced) setTookOver((prev) => ({ ...prev, [target.key]: replaced }));
    setTakeoverBeats((prev) => new Set(prev).add(target.key));
    later(BEAT_MS, () =>
      setTakeoverBeats((prev) => {
        const next = new Set(prev);
        next.delete(target.key);
        return next;
      }),
    );
    Vibration.vibrate(40);
    showToast(`Token ${formatToken(target.row.token_no)} is yours now.`);
    setPrimaryFocus(target.id);
    void queueRef.current.refresh();
  }, [later, showToast, takeTarget]);

  const onTakeOverRefused = useCallback((code: string) => {
    if (!mounted.current) return;
    if (ACCESS_CODES.has(code)) {
      setTakeTarget(null);
      onAccessRef.current(code as AccessCode);
      return;
    }
    // One read after each definite refusal (the sheet names the new holder from it).
    void queueRef.current.refresh();
  }, []);

  useEffect(() => {
    if (!primaryFocus) return;
    const node = primaryRefs.current.get(primaryFocus);
    if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    setPrimaryFocus(null);
  }, [primaryFocus]);

  // Lists: the last read, plus any card holding its beat that the read no longer lists in that section.
  const rows = queue.rows;
  const lists = useMemo(() => {
    const out = {} as Record<Section, { shown: StaffQueueRow[]; fresh: StaffQueueRow[] }>;
    for (const section of ['tea', 'shake', 'postserve'] as const) {
      const sort = section === 'postserve' ? byServed : byFifo(section);
      const fresh = (rows ?? []).filter(FILTER[section]).sort(sort);
      const freshSet = new Set(fresh.map((r) => keyOf(section, r)));
      const extra = Object.entries(held)
        .filter(([k, h]) => !freshSet.has(k) && FILTER[section](h.row) && keyOf(section, h.row) === k)
        .map(([, h]) => h.row);
      out[section] = { fresh, shown: extra.length ? [...fresh, ...extra].sort(sort) : fresh };
    }
    return out;
  }, [rows, held]);

  const myOpen = useMemo(() => {
    const fromRead = myOpenToken(rows ?? []);
    if (fromRead) return fromRead;
    // 11 B4: a confirmed takeover whose read has not landed yet.
    for (const r of rows ?? []) {
      if (tookOver[keyOf('tea', r)] && isOpenOrderState(r.tea_state)) return { kind: 'tea' as const, row: r };
      if (tookOver[keyOf('shake', r)] && isOpenOrderState(r.shake_state)) return { kind: 'shake' as const, row: r };
    }
    return null;
  }, [rows, tookOver]);

  // 11 B4: a takeover is this phone's until a read no longer shows the owner it replaced.
  useEffect(() => {
    if (!rows) return;
    setTookOver((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const next: Record<string, string> = {};
      for (const k of keys) {
        const kind: Kind = k.startsWith('shake:') ? 'shake' : 'tea';
        const r = rows.find((x) => keyOf(kind, x) === k);
        if (r && isOpenOrderState(stateOf(kind, r)) && ownerIdOf(kind, r) === prev[k]) next[k] = prev[k]!;
      }
      return Object.keys(next).length === keys.length ? prev : next;
    });
  }, [rows]);

  // 11 B4 (ux §2h): background changes to this phone's own open token, seen by comparing reads (never its own tap).
  const prevMine = useRef<{ key: string; kind: Kind; tokenNo: number } | null>(null);
  const readSeq = queue.readSeq;
  useEffect(() => {
    if (!rows) return;
    // 11 B9 IR-1: the first good read started after an own ending tap answers for that tap (it may show the tap's
    // effect however late it lands, e.g. after hung reads on a black-holed link); it is consumed here, so later reads
    // (a colleague's takeover) raise the notice again. The 10 s rule below still applies as well. Maint F-1: "started
    // after" is by read number (`readSeq > tapSeq`), not by clock, so a read started in the tap's millisecond is not it.
    const ownRead = new Set<string>();
    if (readSeq !== null) {
      for (const [k, tapSeq] of ownTap.current) {
        if (readSeq > tapSeq) {
          ownRead.add(k);
          ownTap.current.delete(k);
        }
      }
    }
    const prev = prevMine.current;
    const now = myOpenToken(rows);
    prevMine.current = now ? { key: keyOf(now.kind, now.row), kind: now.kind, tokenNo: now.row.token_no } : null;
    if (!prev || (now && keyOf(now.kind, now.row) === prev.key)) return;
    if (ownRead.has(prev.key)) return;
    const actedAt = acted.current.get(prev.key);
    if (actedAt !== undefined && Date.now() - actedAt < ACTED_MS) return;
    const token = formatToken(prev.tokenNo);
    const r = rows.find((x) => keyOf(prev.kind, x) === prev.key);
    if (r && isOpenOrderState(stateOf(prev.kind, r))) {
      showNotice(`Token ${token} was taken over by ${ownerNameOf(prev.kind, r) ?? ANOTHER_STAFF}.`, true);
    } else if (!r || stateOf(prev.kind, r) === 'cancelled') {
      showNotice(`Token ${token} is no longer in the queue.`);
    }
    // rows and readSeq change together (one good read, one state update).
  }, [rows, readSeq, showNotice]);

  // Per counter tab: the sections of the current filter (ux §2c/§2d), from the shown rows (held ones included).
  const sections = useMemo(() => {
    const out = {} as Record<
      Kind,
      { yours: StaffQueueRow[]; being: StaffQueueRow[]; fresh: StaffQueueRow[]; othersOpen: number; badge: number; firstNew: string | null }
    >;
    for (const kind of ['tea', 'shake'] as const) {
      const shown = lists[kind].shown;
      const freshRows = lists[kind].fresh;
      const queued = shown.filter((r) => stateOf(kind, r) === 'queued');
      const open = shown.filter((r) => isOpenOrderState(stateOf(kind, r)));
      const freshQueued = freshRows.filter((r) => stateOf(kind, r) === 'queued');
      const freshOpen = freshRows.filter((r) => isOpenOrderState(stateOf(kind, r)));
      const freshMine = freshOpen.filter((r) => isMine(kind, r));
      const first = freshQueued[0];
      let yours = filter === 'mine' ? open.filter((r) => isMine(kind, r) || tookOver[keyOf(kind, r)] !== undefined) : [];
      let being = filter === 'all' ? [...open].sort(byStart(kind)) : [];
      let newRows = queued;
      // 11 B4: a card holding its beat keeps the section it was in, with the row as last read (a refused Start in My
      // queue shows "Already started by …", a `not_owner` Mark served its line, then they leave).
      const placed = new Set([...yours, ...being, ...newRows].map((r) => keyOf(kind, r)));
      for (const [k, h] of Object.entries(held)) {
        if (placed.has(k) || keyOf(kind, h.row) !== k) continue;
        const current = shown.find((r) => keyOf(kind, r) === k) ?? h.row;
        const was = stateOf(kind, h.row);
        if (was === 'queued') newRows = [...newRows, current].sort(byFifo(kind));
        else if (isOpenOrderState(was) && filter === 'mine' && isMine(kind, h.row)) yours = [...yours, current];
        else if (isOpenOrderState(was) && filter === 'all') being = [...being, current].sort(byStart(kind));
      }
      out[kind] = {
        yours,
        being,
        fresh: newRows,
        othersOpen: freshOpen.length - freshMine.length,
        badge: freshQueued.length + (filter === 'mine' ? freshMine.length : freshOpen.length),
        firstNew: first ? keyOf(kind, first) : null,
      };
    }
    return out;
  }, [lists, filter, held, tookOver]);

  // Arming (ux §0 5): a card that becomes the usable first New card after a read (not the first read) shows its
  // Start disabled for 800 ms. Evaluated once per read (11 B9 N-3: in a layout effect keyed on the read, not in
  // render; it commits before paint, so no enabled frame is shown); the timer below re-renders when the window ends.
  const startableTea = myOpen ? null : sections.tea.firstNew;
  const startableShake = myOpen ? null : sections.shake.firstNew;
  const armPrev = useRef<{ rows: StaffQueueRow[] | undefined; startable: Record<Kind, string | null> | null }>({
    rows: undefined,
    startable: null,
  });
  const [armUntil, setArmUntil] = useState<Record<Kind, { key: string; at: number } | null>>({ tea: null, shake: null });
  useLayoutEffect(() => {
    const p = armPrev.current;
    if (!rows || rows === p.rows) return;
    const startable: Record<Kind, string | null> = { tea: startableTea, shake: startableShake };
    const prev = p.startable;
    p.rows = rows;
    p.startable = startable;
    if (!prev) return;
    const at = Date.now() + ARMING_MS;
    const armed = (['tea', 'shake'] as const).filter((k) => startable[k] !== null && startable[k] !== prev[k]);
    if (armed.length === 0) return;
    setArmUntil((u) => {
      const next = { ...u };
      for (const k of armed) next[k] = { key: startable[k]!, at };
      return next;
    });
  }, [rows, startableTea, startableShake]);
  const [, setArmTick] = useState(0);
  const armTea = armUntil.tea?.at ?? 0;
  const armShake = armUntil.shake?.at ?? 0;
  useEffect(() => {
    const now = Date.now();
    const ends = [armTea, armShake].filter((t) => t > now);
    if (ends.length === 0) return;
    const t = setTimeout(() => {
      if (mounted.current) setArmTick((n) => n + 1);
    }, Math.min(...ends) - now);
    return () => clearTimeout(t);
  }, [armTea, armShake]);
  const isArming = (kind: Kind, key: string) => {
    const u = armUntil[kind];
    return u !== null && u.key === key && Date.now() < u.at;
  };

  const byKey = new Map<string, StaffQueueRow>();
  for (const section of ['tea', 'shake', 'postserve'] as const) {
    const ordered =
      section === 'postserve' ? lists.postserve.shown : [...sections[section].yours, ...sections[section].being, ...sections[section].fresh];
    shownKeys.current[section] = ordered.map((r) => keyOf(section, r));
    freshKeys.current[section] = new Set(lists[section].fresh.map((r) => keyOf(section, r)));
    for (const r of lists[section].shown) byKey.set(keyOf(section, r), r);
  }
  rowsByKey.current = byKey;

  // New tokens on the visible counter tab after a read (not the first): one polite announcement, never a focus move.
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!rows) return;
    const teaIds = rows.filter(inTea).map((r) => `tea:${r.tea_order_id}`);
    const shakeIds = rows.filter(inShake).map((r) => `shake:${r.shake_order_id}`);
    const prev = seen.current;
    seen.current = new Set([...(prev ?? []), ...teaIds, ...shakeIds]);
    if (!prev) return;
    const visible = tabRef.current;
    if (visible === 'postserve') return;
    const acted = new Set([...Object.values(heldRef.current).map((h) => h.row.visit_id), ...ownGuests.current]);
    const fresh = rows.filter(
      (r) =>
        !acted.has(r.visit_id) &&
        stateOf(visible, r) === 'queued' &&
        !prev.has(visible === 'tea' ? `tea:${r.tea_order_id}` : `shake:${r.shake_order_id}`),
    );
    if (fresh.length === 0) return;
    const message =
      fresh.length === 1
        ? `New ${visible} token, ${tokenDigits(fresh[0]!.token_no)}.`
        : `${fresh.length} new ${visible} tokens.`;
    AccessibilityInfo.announceForAccessibility(message);
  }, [rows]);

  const selectTab = useCallback(
    (kind: CounterTab) => {
      clearNotice();
      setTab(kind);
    },
    [clearNotice],
  );

  const selectFilter = useCallback(
    (value: QueueFilterValue) => {
      clearNotice();
      setFilter(value);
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

  const refFor = (
    store: Map<string, ComponentRef<typeof View>>,
    callbacks: Map<string, (n: ComponentRef<typeof View> | null) => void>,
    id: string,
  ) => {
    let cb = callbacks.get(id);
    if (!cb) {
      cb = (n) => {
        if (n) store.set(id, n);
        else store.delete(id);
      };
      callbacks.set(id, cb);
    }
    return cb;
  };

  const gateFor = (kind: Kind, key: string): StartGate | undefined => {
    if (key !== sections[kind].firstNew) return 'inline';
    if (myOpen) return { finish: formatToken(myOpen.row.token_no) };
    return isArming(kind, key) ? 'arming' : undefined;
  };

  const renderItem = (section: Section, row: StaffQueueRow) => {
    const key = keyOf(section, row);
    const id = `${section}|${key}`;
    const line = placeLines[id];
    const refuse = (code: string, body: unknown) => onRefusal(section, row, code, body);
    const more = () => openMenu(row, section);
    const endedLabel = cancelled.has(row.visit_id) ? '✓ Cancelled' : undefined;
    const cardKind = kindOf(section);
    return (
      <View key={id} style={s.item}>
        {section === 'postserve' ? (
          <PostServeCard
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
            startGate={stateOf(section, row) === 'queued' ? gateFor(section, key) : undefined}
            takeOver={
              filter === 'all'
                ? {
                    blockedBy: myOpen ? formatToken(myOpen.row.token_no) : null,
                    onPress: () => openTakeOver(row, section),
                    buttonRef: refFor(takeoverRefs.current, takeoverRefCallbacks.current, id),
                  }
                : undefined
            }
            tookOver={tookOver[key] !== undefined}
            takeoverBeat={takeoverBeats.has(key)}
            primaryRef={refFor(primaryRefs.current, primaryRefCallbacks.current, id)}
          />
        )}
        {line ? (
          <RefusalLine
            key={line.n}
            testID={`queue-card-line-${cardKind}-${formatToken(row.token_no)}`}
            text={line.code === 'not_owner' ? refusalCopy(line.code, line.body, section, row, centerId, centerName) : line.text}
          />
        ) : null}
      </View>
    );
  };

  const teaCount = sections.tea.badge;
  const shakeCount = sections.shake.badge;
  const postServeCount = lists.postserve.fresh.length;
  const loaded = rows !== undefined;

  const sectionHeading = (key: string, text: string, label: string) => (
    <Text key={key} accessibilityRole="header" accessibilityLabel={label} style={s.subheading}>
      {text}
    </Text>
  );

  const list = (kind: Kind) => {
    const visible = tab === kind;
    const count = kind === 'tea' ? teaCount : shakeCount;
    const title = kind === 'tea' ? 'Tea queue' : 'Shake queue';
    const sec = sections[kind];
    const other: Kind = kind === 'tea' ? 'shake' : 'tea';
    const items: ReactNode[] = [];
    if (filter === 'mine') {
      if (sec.yours.length > 0) {
        items.push(sectionHeading('h-yours', 'Your token', 'Your token'));
        sec.yours.forEach((r) => items.push(renderItem(kind, r)));
      }
      if (myOpen && myOpen.kind === other) {
        const st = stateOf(other, myOpen.row);
        items.push(
          <ElsewhereLine
            key="elsewhere"
            kind={other}
            tokenNo={myOpen.row.token_no}
            state={st === 'ready' ? 'ready' : 'preparing'}
            onGoTo={() => selectTab(other)}
          />,
        );
      }
      if (otherCenter) items.push(<ElsewhereLine key="elsewhere-center" otherCenter={otherCenter.name} />);
    } else if (sec.being.length > 0) {
      items.push(sectionHeading('h-being', `Being made · ${sec.being.length}`, `Being made, ${tokens(sec.being.length)}`));
      sec.being.forEach((r) => items.push(renderItem(kind, r)));
    }
    if (sec.fresh.length > 0) {
      items.push(sectionHeading('h-new', `New · ${sec.fresh.length}`, `New, ${tokens(sec.fresh.length)}`));
      sec.fresh.forEach((r) => items.push(renderItem(kind, r)));
    }
    if (filter === 'mine' && sec.yours.length === 0 && sec.fresh.length === 0) {
      items.push(
        <EmptyCard
          key="empty"
          text={kind === 'tea' ? 'No new tea tokens. New check-ins appear here.' : 'No new shake tokens. A shake joins this queue when its tea is done.'}
        />,
      );
      if (sec.othersOpen > 0) {
        items.push(
          <Text key="others" style={s.muted}>
            {`${sec.othersOpen} being made by others. Choose All to see them.`}
          </Text>,
        );
      }
    }
    if (filter === 'all' && sec.being.length === 0 && sec.fresh.length === 0) {
      items.push(<EmptyCard key="empty" text={kind === 'tea' ? 'No tea tokens open right now.' : 'No shake tokens open right now.'} />);
    }
    return (
      <View
        key={kind}
        style={[StyleSheet.absoluteFill, visible ? null : s.hiddenList]}
        pointerEvents={visible ? 'auto' : 'none'}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        accessibilityElementsHidden={!visible}
        {...webInertProps(!visible)}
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
            accessibilityLabel={`${title}, ${tokens(count)}`}
            style={s.heading}
          >
            {title}
          </Text>
          {items}
        </ScrollView>
      </View>
    );
  };

  // Post-serve (ux §2f): served teas by served time, no filter; empty card when none.
  const postServeList = () => {
    const visible = tab === 'postserve';
    const shown = lists.postserve.shown;
    return (
      <View
        key="postserve"
        style={[StyleSheet.absoluteFill, visible ? null : s.hiddenList]}
        pointerEvents={visible ? 'auto' : 'none'}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        accessibilityElementsHidden={!visible}
        {...webInertProps(!visible)}
      >
        <ScrollView
          contentContainerStyle={s.listContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} accessibilityLabel="Refresh queue" colors={[colors.green]} />
          }
        >
          <Text
            ref={(n) => {
              headingRefs.current.postserve = n;
            }}
            accessibilityRole="header"
            accessibilityLabel={`Post-serve, ${teas(postServeCount)}`}
            style={s.heading}
          >
            Post-serve
          </Text>
          {shown.map((r) => renderItem('postserve', r))}
          {shown.length === 0 ? <EmptyCard text="No teas waiting for Tea done. Members usually tap Done with tea themselves." /> : null}
        </ScrollView>
      </View>
    );
  };

  const loadingTitle = tab === 'tea' ? 'Tea queue' : tab === 'shake' ? 'Shake queue' : 'Post-serve';

  return (
    <View style={s.screen}>
      {!online ? (
        <View style={s.bannerWrap}>
          <OfflineBanner />
        </View>
      ) : null}
      <View style={s.header}>
        <View style={s.headerText}>
          <HeaderClock />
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
      <WebQueueBar onRefresh={() => void queue.refresh()} onSignOut={onSignOut} />
      <View style={s.status}>
        <ConnectionStatusLine status={queue.status} lastOkAt={queue.lastOkAt} online={online} onRetry={() => void queue.refresh()} />
      </View>
      <View accessibilityLiveRegion="polite" style={s.noticeSlot}>
        {notice ? (
          <View style={s.notice}>
            <Text style={s.infoGlyph} importantForAccessibility="no" {...webHiddenProps()}>
              i
            </Text>
            <Text testID="queue-notice" style={s.noticeText}>
              {notice.text}
            </Text>
          </View>
        ) : null}
      </View>
      <View accessibilityLiveRegion="polite" style={s.noticeSlot}>
        {toast ? (
          <View key={toast.n} style={s.toast}>
            <Text style={s.infoGlyph} importantForAccessibility="no" {...webHiddenProps()}>
              ✓
            </Text>
            <Text style={s.noticeText}>{toast.text}</Text>
          </View>
        ) : null}
      </View>
      {tab !== 'postserve' ? (
        <View style={s.filter}>
          <QueueFilter value={filter} onChange={selectFilter} />
        </View>
      ) : null}
      <View style={s.lists}>
        {loaded ? (
          <>
            {list('tea')}
            {list('shake')}
            {postServeList()}
          </>
        ) : (
          <View style={s.listContent}>
            {/* No count before the first good read (designer ruling B4b, §2f). */}
            <Text accessibilityRole="header" style={s.heading}>
              {loadingTitle}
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
        postServeCount={postServeCount}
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
          onSending={onCancelTap}
          onNoAnswer={onCancelNoAnswer}
        />
      ) : null}
      {takeTarget ? (
        <TakeOverSheet
          key={takeTarget.id}
          row={byKey.get(takeTarget.key) ?? takeTarget.row}
          kind={takeTarget.kind}
          ownerName={takeTarget.ownerName}
          onDone={onTakeOverDone}
          onClose={closeTakeOver}
          onRefused={onTakeOverRefused}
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
function RefusalLine({ text, testID }: { text: string; testID: string }) {
  const ref = useRef<ComponentRef<typeof Text> | null>(null);
  useEffect(() => {
    if (ref.current) AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus');
  }, []);
  return (
    <View style={s.refusal}>
      <Text style={s.errorGlyph} importantForAccessibility="no" {...webHiddenProps()}>
        !
      </Text>
      <Text ref={ref} testID={testID} style={s.errorText}>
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
        <Text style={s.errorGlyph} importantForAccessibility="no" {...webHiddenProps()}>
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
  filter: { paddingHorizontal: 16, paddingTop: 8 },
  muted: { color: colors.muted, fontSize: 14 },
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
