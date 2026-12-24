import {
  compareInstants,
  errorCopy,
  formatToken,
  isOpenOrderState,
  nextStaffState,
  queueActionFor,
  staffOrderStateLabel,
  type OrderState,
} from '@wp/domain';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { AccessibilityInfo, ActivityIndicator, Pressable, StyleSheet, Text, Vibration, View } from 'react-native';
import { istTimeOfDay } from '../../lib/istTime';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';
import type { QueueActionOutcome, QueueActions } from '../../lib/useQueueAction';
import { TryAgain } from '../TryAgain';
import { GUEST_SUMMARY_WORD, GUEST_TEA_HINT, GuestTag } from './GuestTag';

// Staff queue order card (05 UX §0 2–6, §2c, §2e, §2g). One primary per card from `staffOrderStateLabel`; the card
// changes only on the server's answer (no optimistic state). A confirmed answer shows the 800 ms beat ("✓ …",
// disabled, presses ignored), vibrates once and keeps the card in place; a state that leaves the tab collapses the
// card after the beat. No answer → danger line + Try again (same key/body); `state_changed` → info line from the
// reply; any other refusal → `onRefusal` (the screen decides). Focus moves to a line this card shows after a tap
// (focus or announce, never both).

export type QueueCardKind = 'tea' | 'shake';

const BEAT_MS = 800;
const OFFLINE_REASON = 'Connect to the internet to update orders.';
const ORDER_STATES: readonly OrderState[] = ['locked', 'queued', 'preparing', 'ready', 'served', 'completed', 'cancelled'];

const isOrderState = (v: unknown): v is OrderState => typeof v === 'string' && (ORDER_STATES as readonly string[]).includes(v);

/** Token digits for TalkBack: "012" → "0 1 2" (04 §0: tokens are read digit by digit). */
export function tokenDigits(tokenNo: number): string {
  return formatToken(tokenNo).split('').join(' ');
}

/** Whole minutes since `since` on the device clock: "Waiting 4 min" / "Waiting under 1 min" (owner Q-4). */
function waitingMinutes(since: string | null | undefined, now: number): number | null {
  if (!since) return null;
  const t = Date.parse(since);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 60_000));
}

/** Re-render every 15 s so "Waiting n min" keeps up between reads. */
function useMinuteClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [active]);
  return active ? now : Date.now();
}

/**
 * `startRefused`: an info line from `state_changed` on a Start (11-A: a re-read may name who started it).
 * `readSeen` (11 B2, N-3): the read after the refusal has been applied; the next state change clears the line.
 */
type Line = { tone: 'error' | 'info'; text: string; expected: OrderState; startRefused?: boolean; readSeen?: boolean };
type Beat = { from: OrderState; label: string | null };

type CardActionArgs = {
  cardKey: string;
  orderId: string;
  rowState: OrderState;
  /** 11-A: the row's `*_is_mine` (missing → false). */
  rowMine?: boolean;
  /** 11-A: the row's `*_owner_name` (null when unknown or not visible). */
  rowOwnerName?: string | null;
  online: boolean;
  queueAction: QueueActions;
  /** True while `state` keeps the card on its list (false → the card collapses after a beat). */
  stays: (state: OrderState) => boolean;
  /** `state_changed` info copy for a state that stays: the staff pill label. */
  stateLabel: (state: OrderState) => string | undefined;
  onRefusal(code: string, body: unknown): void;
  onConfirmed(): void;
};

/**
 * Per-card action state shared by `QueueOrderCard` and `PostServeCard`: sends `queueActionFor(state)` from the
 * shown state (11: `start` for a queued order, `step` with the expected state otherwise)
 * through the screen's `useQueueAction`, keeps the server-confirmed state until the next read changes the row,
 * runs the beat and owns the card's error/info line and its focus move.
 */
export function useCardAction(args: CardActionArgs) {
  const { cardKey, orderId, rowState, online, queueAction, stays, stateLabel, onRefusal, onConfirmed } = args;
  const rowMine = args.rowMine === true;
  const rowOwnerName = args.rowOwnerName ?? null;
  // `mine`: a confirmed answer on this phone makes the order this phone's (start/step keep the owner); a refusal
  // never does.
  const [override, setOverride] = useState<{ state: OrderState; base: OrderState; mine: boolean } | null>(null);
  const [beat, setBeat] = useState<Beat | null>(null);
  const [line, setLine] = useState<Line | null>(null);
  const [sending, setSending] = useState(false);
  const busyRef = useRef(false);
  const beatRef = useRef(false);
  const mounted = useRef(true);
  const beatTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowStateRef = useRef(rowState);
  rowStateRef.current = rowState;
  const rowOwnerRef = useRef({ mine: rowMine, name: rowOwnerName });
  rowOwnerRef.current = { mine: rowMine, name: rowOwnerName };
  const lineRef = useRef<ComponentRef<typeof Text> | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (beatTimer.current) clearTimeout(beatTimer.current);
    };
  }, []);

  // The server-confirmed state holds until a read changes the row; the row then wins.
  const active = override && override.base === rowState ? override : null;
  const state = active ? active.state : rowState;
  const mine = active ? active.mine : rowMine;

  // A read that moved the order away from the state a no-answer error was for clears it and drops the frozen key
  // (no beat, no vibration: nothing was confirmed to this phone). An info line is about the old row; it goes too.
  const prevRow = useRef(rowState);
  useEffect(() => {
    if (prevRow.current === rowState) return;
    prevRow.current = rowState;
    setOverride(null);
    if (!line) return;
    // 11-A (C-3): a refused Start whose re-read shows the order open and held by someone else names the holder;
    // without a name the 05 line stays. 11 B2 (N-3): only for that first read; a later state change clears it.
    if (line.startRefused && !line.readSeen && isOpenOrderState(rowState) && !rowMine) {
      setLine({
        ...line,
        readSeen: true,
        text: rowOwnerName ? errorCopy('state_changed', { surface: 'queue', ownerName: rowOwnerName }) : line.text,
      });
      return;
    }
    if (line.tone === 'error') {
      if (line.expected === rowState) return;
      queueAction.drop(cardKey);
    }
    setLine(null);
  }, [rowState, rowMine, rowOwnerName, line, queueAction, cardKey]);

  // Focus on a line this card just showed (focus-only: the line is not a live region and nothing is announced).
  useEffect(() => {
    if (!line) return;
    const node = lineRef.current;
    if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  }, [line]);

  const startBeat = useCallback((b: Beat) => {
    beatRef.current = true;
    setBeat(b);
    if (beatTimer.current) clearTimeout(beatTimer.current);
    beatTimer.current = setTimeout(() => {
      beatTimer.current = null;
      beatRef.current = false;
      if (mounted.current) setBeat(null);
    }, BEAT_MS);
  }, []);

  const handle = useCallback(
    (outcome: QueueActionOutcome, expected: OrderState) => {
      if (!mounted.current) return;
      const base = rowStateRef.current;
      switch (outcome.kind) {
        case 'ok': {
          const body = (outcome.body ?? {}) as { state?: unknown; noop?: unknown };
          const next = isOrderState(body.state) ? body.state : nextStaffState(kindOf(cardKey), expected);
          // 11 B2 (N-2): a noop ("already so") is not a pick-up by this phone; the next read decides whose it is.
          if (next) setOverride({ state: next, base, mine: body.noop !== true });
          startBeat({ from: expected, label: confirmedLabel(cardKey, expected) });
          Vibration.vibrate(40);
          onConfirmed();
          return;
        }
        case 'refused': {
          if (outcome.code === 'not_owner') {
            // 11 B4 (ux §2i): the token was taken over meanwhile; the screen shows the line, the card holds its place
            // for the beat without a primary (no second tap on a token that is no longer this phone's).
            onRefusal(outcome.code, outcome.body);
            startBeat({ from: expected, label: null });
            return;
          }
          if (outcome.code !== 'state_changed') {
            onRefusal(outcome.code, outcome.body);
            return;
          }
          const current = (outcome.body as { currentState?: unknown } | null)?.currentState;
          if (!isOrderState(current)) {
            setLine({ tone: 'info', text: errorCopy('state_changed', { surface: 'queue' }), expected });
            return;
          }
          setOverride({ state: current, base, mine: false });
          if (stays(current)) {
            // The read may already have landed (row open, held by someone else, named): say who started it.
            const startRefused = expected === 'queued';
            const owner = rowOwnerRef.current;
            const ownerName =
              startRefused && base === current && isOpenOrderState(current) && !owner.mine && owner.name ? owner.name : undefined;
            setLine({
              tone: 'info',
              text: errorCopy('state_changed', { surface: 'queue', state: stateLabel(current), ownerName }),
              expected,
              startRefused,
              readSeen: base === current,
            });
          } else {
            setLine({ tone: 'info', text: errorCopy('state_changed', { surface: 'queue' }), expected });
            startBeat({ from: expected, label: null });
          }
          return;
        }
        case 'no_answer':
          setLine({ tone: 'error', text: errorCopy('error', { surface: 'queue' }), expected });
          return;
        case 'idle':
          return;
      }
    },
    [cardKey, onConfirmed, onRefusal, startBeat, stateLabel, stays],
  );

  const run = useCallback(
    async (expected: OrderState, retry: boolean) => {
      if (!online || busyRef.current || beatRef.current || queueAction.pending(cardKey)) return;
      const action = queueActionFor(expected);
      if (!retry && action === null) return;
      busyRef.current = true;
      setSending(true);
      setLine(null);
      try {
        const outcome = retry
          ? await queueAction.retry(cardKey)
          : await queueAction.send(
              cardKey,
              action === 'start' ? { action: 'start', orderId } : { action: 'step', orderId, expectedState: expected },
            );
        handle(outcome, expected);
      } finally {
        busyRef.current = false;
        if (mounted.current) setSending(false);
      }
    },
    [cardKey, handle, online, orderId, queueAction],
  );

  const press = useCallback(() => void run(state, false), [run, state]);
  const retry = useCallback(() => {
    if (line?.tone === 'error') void run(line.expected, true);
  }, [line, run]);

  const busy = sending || queueAction.pending(cardKey);
  const leaving = !stays(state);
  return {
    /** State to show: the beat's starting state while a leaving card holds its place, else the current state. */
    shown: leaving && beat ? beat.from : state,
    state,
    /** 11-A: this phone holds the order (row `*_is_mine` or a confirmed answer here). */
    mine,
    beat,
    line,
    lineRef,
    busy,
    /** Nothing to render: the order left the list and its beat is over. */
    gone: leaving && !beat,
    disabled: !online || busy || beat !== null,
    press,
    retry,
  };
}

// cardKey = "<kind>:<orderId>"; the kind picks the confirmed label of the edge that was sent.
const kindOf = (cardKey: string): QueueCardKind => (cardKey.startsWith('shake:') ? 'shake' : 'tea');
const confirmedLabel = (cardKey: string, from: OrderState) => staffOrderStateLabel(kindOf(cardKey), from)?.confirmed ?? null;

/** "✓ Preparing" as two Texts: the glyph hidden from TalkBack, so the label never reads "✓". */
export function GlyphLabel({ text, style }: { text: string; style: object }) {
  const space = text.indexOf(' ');
  const glyph = text.startsWith('✓') && space > 0 ? text.slice(0, space) : null;
  const rest = glyph ? text.slice(space + 1) : text;
  return (
    <View style={s.labelRow}>
      {glyph ? (
        <Text style={style} importantForAccessibility="no" {...webHiddenProps()}>
          {glyph}
        </Text>
      ) : null}
      <Text style={style}>{rest}</Text>
    </View>
  );
}

type PrimaryProps = {
  testID: string;
  /** Optional (11 B4): the primary itself, so the screen can move focus to it after a takeover. */
  buttonRef?: Ref<ComponentRef<typeof View>>;
  action: string;
  busyLabel: string | null;
  digits: string;
  busy: boolean;
  beatLabel: string | null;
  disabled: boolean;
  onPress: () => void;
};

/** Full-width primary (≥ 56 dp): next action, busy label + hidden spinner, or the "✓" beat (mint, ink). */
export function QueuePrimary({ testID, buttonRef, action, busyLabel, digits, busy, beatLabel, disabled, onPress }: PrimaryProps) {
  const text = beatLabel ?? (busy && busyLabel ? busyLabel : action);
  const spoken = beatLabel ? beatLabel.replace(/^✓\s*/, '') : text;
  const tone = beatLabel ? s.beat : disabled ? s.disabled : s.enabled;
  const ink = beatLabel || disabled ? s.inkText : s.paperText;
  return (
    <Pressable
      ref={buttonRef}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${spoken}, token ${digits}`}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      style={[s.primary, tone]}
    >
      {busy && !beatLabel ? (
        <ActivityIndicator
          color={colors.ink}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          {...webHiddenProps()}
        />
      ) : null}
      <GlyphLabel text={text} style={[s.primaryText, ink]} />
    </Pressable>
  );
}

/** Card line under the primary: danger "!" for no answer (with Try again), info "i" for state_changed. */
export function CardLine({
  line,
  lineRef,
  onRetry,
  testID,
}: {
  line: Line;
  lineRef: ReturnType<typeof useCardAction>['lineRef'];
  onRetry: () => void;
  /** 11 B2: `queue-card-line-<kind>-<token>` on the line's Text (QueueOrderCard). */
  testID?: string;
}) {
  if (line.tone === 'error') {
    return (
      <View style={s.lineBlock}>
        <View style={s.infoRow}>
          <Text style={s.errorGlyph} importantForAccessibility="no" {...webHiddenProps()}>
            !
          </Text>
          <Text ref={lineRef} testID={testID} style={s.errorText}>
            {line.text}
          </Text>
        </View>
        <TryAgain onPress={onRetry} />
      </View>
    );
  }
  return (
    <View style={s.infoRow}>
      <Text style={s.infoGlyph} importantForAccessibility="no" {...webHiddenProps()}>
        i
      </Text>
      <Text ref={lineRef} testID={testID} style={s.infoText}>
        {line.text}
      </Text>
    </View>
  );
}

/** "⋯" overflow (48 × 48, top right of the card, away from the bottom primary). */
export function MoreButton({
  testID,
  digits,
  disabled,
  onPress,
  buttonRef,
}: {
  testID: string;
  digits: string;
  disabled: boolean;
  onPress: () => void;
  buttonRef?: Ref<ComponentRef<typeof View>>;
}) {
  return (
    <Pressable
      ref={buttonRef}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`More for token ${digits}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={s.more}
    >
      <Text style={[s.moreText, disabled ? s.mutedText : null]}>⋯</Text>
    </Pressable>
  );
}

/**
 * 11 B2 (ux §2c New card table, §0 5): how the screen gates a `queued` card's Start. Absent = a usable Start (the card
 * rendered alone). `arming`: Start shown disabled (the 800 ms after it moved into first place); `inline`: not first in
 * line, no primary; `finish`: this phone holds open token `finish`, Start replaced by a disabled "Finish token … first".
 */
export type StartGate = 'arming' | 'inline' | { finish: string };

const IN_LINE = 'In line. Start the oldest token first.';

type Props = {
  row: StaffQueueRow;
  kind: QueueCardKind;
  online: boolean;
  queueAction: QueueActions;
  onMore(row: StaffQueueRow, kind: QueueCardKind): void;
  onRefusal(code: string, body: unknown): void;
  onConfirmed(): void;
  /** Optional (B4b): the card summary element, so the screen can move focus to it when the card above collapses. */
  summaryRef?: Ref<ComponentRef<typeof View>>;
  /** Optional (B7): the "⋯" button, so focus can return to it when the cancel sheet closes. */
  moreRef?: Ref<ComponentRef<typeof View>>;
  /** Optional (B7): the visit was just cancelled; the card holds its place with this beat label (e.g. "✓ Cancelled"). */
  endedLabel?: string;
  /** Optional (11 B2): the screen's FIFO / one-open-token gate for a queued card. */
  startGate?: StartGate;
  /**
   * Optional (11 B4, ux §2d): "Take over" on a colleague's open card (the screen passes it in All only). `blockedBy`:
   * this phone's own open token ("Finish token {mine} first."), else null.
   */
  takeOver?: { blockedBy: string | null; onPress(): void; buttonRef?: Ref<ComponentRef<typeof View>> };
  /** Optional (11 B4): this phone took the order over (confirmed); it is this phone's until a read says otherwise. */
  tookOver?: boolean;
  /** Optional (11 B4): the "✓ Yours" beat on the primary after a confirmed takeover. */
  takeoverBeat?: boolean;
  /** Optional (11 B4): the primary, for the focus move after a takeover. */
  primaryRef?: Ref<ComponentRef<typeof View>>;
};

/** 10 (ux §3, I9/I10): the shake with its ice label when the order has one, else the shake alone (unchanged). */
const hasIce = (row: StaffQueueRow): row is StaffQueueRow & { ice_label: string } =>
  typeof row.ice_label === 'string' && row.ice_label !== '';
export const shakeDrinks = (row: StaffQueueRow): string => (hasIce(row) ? `${row.shake_label} · ${row.ice_label}` : row.shake_label);
export const spokenShakeDrinks = (row: StaffQueueRow): string =>
  hasIce(row) ? `${row.shake_label}, ${row.ice_label.toLowerCase()}` : row.shake_label;

const staysOnQueue = (kind: QueueCardKind) => (state: OrderState) => staffOrderStateLabel(kind, state)?.action != null;
const pillLabel = (kind: QueueCardKind) => (state: OrderState) => staffOrderStateLabel(kind, state)?.label;
const STAYS = { tea: staysOnQueue('tea'), shake: staysOnQueue('shake') } as const;
const LABEL = { tea: pillLabel('tea'), shake: pillLabel('shake') } as const;

const minutesWord = (n: number) => (n === 1 ? 'minute' : 'minutes');

/** 11 B2 (ux §2c row 5): "Waiting n min" / "Preparing n min" / "Ready n min" and the spoken form, or null. */
function ageLine(word: 'Waiting' | 'Preparing' | 'Ready', minutes: number | null): { shown: string; spoken: string } | null {
  if (minutes === null) return null;
  const lower = word.toLowerCase();
  return minutes < 1
    ? { shown: `${word} under 1 min`, spoken: `${lower} under 1 minute` }
    : { shown: `${word} ${minutes} min`, spoken: `${lower} ${minutes} ${minutesWord(minutes)}` };
}

export function QueueOrderCard({
  row,
  kind,
  online,
  queueAction,
  onMore,
  onRefusal,
  onConfirmed,
  summaryRef,
  moreRef,
  endedLabel,
  startGate,
  takeOver,
  tookOver = false,
  takeoverBeat = false,
  primaryRef,
}: Props) {
  const tea = kind === 'tea';
  const orderId = tea ? row.tea_order_id : row.shake_order_id;
  const rowState = tea ? row.tea_state : row.shake_state;
  const card = useCardAction({
    cardKey: `${kind}:${orderId}`,
    orderId,
    rowState,
    rowMine: tea ? row.tea_is_mine : row.shake_is_mine,
    rowOwnerName: tea ? row.tea_owner_name : row.shake_owner_name,
    online,
    queueAction,
    stays: STAYS[kind],
    stateLabel: LABEL[kind],
    onRefusal,
    onConfirmed,
  });
  const labels = staffOrderStateLabel(kind, card.shown);
  const timed = card.shown === 'queued' || isOpenOrderState(card.shown);
  const now = useMinuteClock(labels !== null && timed);
  if (card.gone || !labels) return null;

  const token = formatToken(row.token_no);
  const digits = tokenDigits(row.token_no);
  const drinks = tea
    ? [row.tea_label, row.temperature_label, row.surprise ? 'surprise' : null].filter(Boolean).join(' · ')
    : shakeDrinks(row);
  const spokenDrinks = tea
    ? [row.tea_label, row.temperature_label.toLowerCase(), row.surprise ? 'surprise' : null].filter(Boolean).join(', ')
    : spokenShakeDrinks(row);

  // Row 4: the visit's check-in time (tea_queued_at, on shake cards too) and, on an open order, its owner.
  const checkedIn = row.tea_queued_at ? istTimeOfDay(row.tea_queued_at) : null;
  const open = isOpenOrderState(card.shown);
  const ownerName = tea ? row.tea_owner_name : row.shake_owner_name;
  const mine = card.mine || tookOver;
  // 11 B4 (ux §2e Success): a takeover keeps the start time; an owner since later than the start = taken over.
  const ownerSince = tea ? row.tea_owner_since : row.shake_owner_since;
  const startedAtTime = tea ? row.tea_preparing_at : row.shake_preparing_at;
  const tookItOver = tookOver || (ownerSince != null && startedAtTime != null && compareInstants(ownerSince, startedAtTime) > 0);
  const owner = !open
    ? null
    : mine
      ? tookItOver
        ? { shown: 'You took this over', spoken: 'taken over by you' }
        : { shown: 'You started this', spoken: 'started by you' }
      : ownerName
        ? { shown: `With ${ownerName}`, spoken: `with ${ownerName}` }
        : { shown: 'With another staff member', spoken: 'with another staff member' };

  // Row 5: time in the current state (only from the row itself; a state confirmed here before the read has none).
  let age: { shown: string; spoken: string } | null = null;
  if (card.shown === 'queued') {
    age = ageLine('Waiting', waitingMinutes(tea ? row.tea_queued_at : row.shake_queued_at, now));
  } else if (open && card.shown === rowState) {
    const since =
      card.shown === 'ready'
        ? ((tea ? row.tea_ready_at : row.shake_ready_at) ?? (tea ? row.tea_state_changed_at : row.shake_state_changed_at))
        : ((tea ? row.tea_preparing_at : row.shake_preparing_at) ?? (tea ? row.tea_state_changed_at : row.shake_state_changed_at));
    age = ageLine(card.shown === 'ready' ? 'Ready' : 'Preparing', waitingMinutes(since, now));
  }

  const gate = card.shown === 'queued' && !endedLabel ? startGate : undefined;
  const inLine = gate === 'inline';
  const finish = typeof gate === 'object' ? gate.finish : null;

  // 07-B (UX §B5.1): the visit kind decides, never a null name; a row without `visit_kind` (05) is a member.
  const isGuest = row.visit_kind === 'guest';
  const nameSlot = isGuest ? GUEST_SUMMARY_WORD : row.member_name;
  const summary = `${[
    `Token ${digits}`,
    nameSlot,
    spokenDrinks,
    labels.label.toLowerCase(),
    inLine ? 'in line' : null,
    owner?.spoken,
    checkedIn ? `checked in ${checkedIn}` : null,
    age?.spoken,
  ]
    .filter(Boolean)
    .join(', ')}.`;
  const infoLeaving = card.beat !== null && card.beat.label === null;
  // 11-A gating (C-3): Mark ready / Mark served only on this phone's own open order; others' show the pill only.
  const actionable = !open || mine;

  let primaryEl = null;
  if (endedLabel) {
    primaryEl = (
      <QueuePrimary
        testID={`queue-action-${kind}-${token}`}
        action={labels.action ?? ''}
        busyLabel={null}
        digits={digits}
        busy={false}
        beatLabel={endedLabel}
        disabled
        onPress={() => undefined}
      />
    );
  } else if (takeoverBeat && open && mine) {
    primaryEl = (
      <QueuePrimary
        testID={`queue-action-${kind}-${token}`}
        buttonRef={primaryRef}
        action={labels.action ?? ''}
        busyLabel={null}
        digits={digits}
        busy={false}
        beatLabel="✓ Yours"
        disabled
        onPress={() => undefined}
      />
    );
  } else if (finish !== null && !card.busy && !card.beat) {
    primaryEl = (
      <QueuePrimary
        testID={`queue-action-${kind}-${token}`}
        action={`Finish token ${finish} first`}
        busyLabel={null}
        digits={digits}
        busy={false}
        beatLabel={null}
        disabled
        onPress={() => undefined}
      />
    );
  } else if (labels.action && actionable && !infoLeaving && !(inLine && !card.busy && !card.beat)) {
    primaryEl = (
      <QueuePrimary
        testID={`queue-action-${kind}-${token}`}
        buttonRef={primaryRef}
        action={labels.action}
        busyLabel={labels.busy}
        digits={digits}
        busy={card.busy}
        beatLabel={card.beat?.label ?? null}
        disabled={card.disabled || (gate === 'arming' && !card.busy && !card.beat)}
        onPress={card.press}
      />
    );
  }

  // 11 B4 (ux §2d, §2l): "Take over" on a colleague's open card; disabled while this phone holds a token or offline.
  const showTakeOver = takeOver !== undefined && open && !mine && !endedLabel;
  const takeOverBlocked = showTakeOver && (!online || takeOver.blockedBy !== null);
  const takeOverName = ownerName ?? 'another staff member';
  const takeOverEl = showTakeOver ? (
    <>
      <Pressable
        ref={takeOver.buttonRef}
        testID={`queue-takeover-${kind}-${token}`}
        accessibilityRole="button"
        accessibilityLabel={`Take over token ${digits} from ${takeOverName}`}
        accessibilityState={{ disabled: takeOverBlocked }}
        disabled={takeOverBlocked}
        onPress={() => {
          if (!takeOverBlocked) takeOver.onPress();
        }}
        style={[s.secondary, takeOverBlocked ? s.secondaryDisabled : s.secondaryEnabled]}
      >
        <Text style={[s.secondaryText, takeOverBlocked ? s.inkText : s.greenText]}>Take over</Text>
      </Pressable>
      {!online ? (
        <Text style={s.reason}>{OFFLINE_REASON}</Text>
      ) : takeOver.blockedBy !== null ? (
        <Text style={s.muted}>{`Finish token ${takeOver.blockedBy} first.`}</Text>
      ) : null}
    </>
  ) : null;

  return (
    <View testID={`queue-card-${kind}-${token}`} style={s.card}>
      <View ref={summaryRef} accessible accessibilityLabel={summary} style={s.summary}>
        <View style={s.row1}>
          <Text style={s.token} maxFontSizeMultiplier={1.5}>
            {token}
          </Text>
          <StaffPill glyph={labels.glyph} label={labels.label} waiting={kind === 'shake' && card.shown === 'locked'} stale={!online} />
        </View>
        {isGuest ? <GuestTag /> : row.member_name ? <Text style={s.name}>{row.member_name}</Text> : null}
        <Text style={s.drinks}>{drinks}</Text>
        {checkedIn ? (
          owner ? (
            <View style={s.ownerRow}>
              <Text style={s.muted}>{`Checked in ${checkedIn} · `}</Text>
              <Text testID={`queue-owner-${kind}-${token}`} style={s.muted}>
                {owner.shown}
              </Text>
            </View>
          ) : (
            <Text style={s.muted}>{`Checked in ${checkedIn}`}</Text>
          )
        ) : owner ? (
          <Text testID={`queue-owner-${kind}-${token}`} style={s.muted}>
            {owner.shown}
          </Text>
        ) : null}
        {age ? <Text style={s.muted}>{age.shown}</Text> : null}
      </View>
      <View style={s.actions}>
        {primaryEl}
        {takeOverEl}
        {finish !== null && primaryEl && !endedLabel ? (
          <Text style={s.muted}>{`You can start the next token after you mark token ${finish} served.`}</Text>
        ) : null}
        {inLine && !primaryEl ? <Text style={s.muted}>{IN_LINE}</Text> : null}
        {isGuest && kind === 'tea' && card.shown === 'served' && !endedLabel ? (
          <Text style={s.muted}>{GUEST_TEA_HINT}</Text>
        ) : null}
        {!online && !endedLabel && primaryEl ? <Text style={s.reason}>{OFFLINE_REASON}</Text> : null}
        {card.line && !endedLabel ? (
          <CardLine line={card.line} lineRef={card.lineRef} onRetry={card.retry} testID={`queue-card-line-${kind}-${token}`} />
        ) : null}
      </View>
      <MoreButton
        testID={`queue-more-${kind}-${token}`}
        buttonRef={moreRef}
        digits={digits}
        disabled={card.disabled || Boolean(endedLabel)}
        onPress={() => onMore(row, kind)}
      />
    </View>
  );
}

/** Staff pill (§0 2): ink on mint, ink on line for "Waiting for tea"; offline: no fill, muted text, glyph kept. */
export function StaffPill({ glyph, label, waiting = false, stale = false }: { glyph: string; label: string; waiting?: boolean; stale?: boolean }) {
  const fill = stale ? null : waiting ? s.lineFill : s.mintFill;
  const ink = stale ? s.mutedText : s.inkText;
  return (
    <View style={[s.pill, fill]}>
      <Text style={[s.pillGlyph, ink]} importantForAccessibility="no" {...webHiddenProps()}>
        {glyph}
      </Text>
      <Text style={[s.pillText, ink]}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 12 },
  summary: { gap: 4, paddingRight: 48 },
  row1: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 },
  token: { fontSize: 36, fontWeight: '700', color: colors.ink, fontVariant: ['tabular-nums'] },
  name: { fontSize: 18, fontWeight: '600', color: colors.ink },
  drinks: { fontSize: 16, color: colors.ink },
  muted: { fontSize: 14, color: colors.muted },
  ownerRow: { flexDirection: 'row', flexWrap: 'wrap' },
  actions: { gap: 8 },
  reason: { fontSize: 14, color: colors.muted },
  more: { position: 'absolute', top: 8, right: 8, minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  moreText: { fontSize: 24, fontWeight: '700', color: colors.ink },
  primary: { minHeight: 56, borderRadius: radius.input, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  enabled: { backgroundColor: colors.green },
  disabled: { backgroundColor: colors.line },
  beat: { backgroundColor: colors.mint },
  labelRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 6 },
  primaryText: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  secondary: { minHeight: 48, borderRadius: radius.input, borderWidth: 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  secondaryEnabled: { backgroundColor: colors.paper, borderColor: colors.green },
  secondaryDisabled: { backgroundColor: colors.line, borderColor: colors.line },
  secondaryText: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
  greenText: { color: colors.green },
  paperText: { color: colors.paper },
  inkText: { color: colors.ink },
  mutedText: { color: colors.muted },
  lineBlock: { gap: 8 },
  infoRow: { flexDirection: 'row', gap: 8 },
  errorGlyph: { color: colors.danger, fontWeight: '700' },
  errorText: { flex: 1, color: colors.danger, fontSize: 16, fontWeight: '600' },
  infoGlyph: { color: colors.ink, fontWeight: '700' },
  infoText: { flex: 1, color: colors.ink, fontSize: 16, fontWeight: '600' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  mintFill: { backgroundColor: colors.mint },
  lineFill: { backgroundColor: colors.line },
  pillGlyph: { fontSize: 14, fontWeight: '700' },
  pillText: { fontSize: 14, fontWeight: '600' },
});
