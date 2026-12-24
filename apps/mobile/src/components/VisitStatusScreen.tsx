import { errorCopy, formatToken, orderStateLabel, type ErrorCode } from '@wp/domain';
import { useCallback, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { AccessibilityInfo, Pressable, RefreshControl, ScrollView, StyleSheet, Text, Vibration, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useQueueAction, type QueueActionOutcome } from '../lib/useQueueAction';
import { istCheckInSpoken, istCheckInTime, istClockSeconds } from '../lib/istTime';
import type { MyVisit } from '../lib/supabase';
import { colors, radius } from '../lib/theme';
import { webHiddenProps } from '../lib/webProps';
import { useLiveClock } from '../lib/useLiveClock';
import { useVisitStatus, visitEnded } from '../lib/useVisitStatus';
import { ErrorLine } from './ErrorLine';
import { OfflineBanner } from './OfflineBanner';
import { OrderStatePill } from './OrderStatePill';
import { TryAgain } from './TryAgain';
import { WebRefreshButton } from './web/WebRefreshButton';

type Props = {
  /** Center of the member's active visit (route param). */
  centerId: string;
  /** §7d flag (D-51): only `Boolean(notice)` is used; the value is never rendered, parsed, logged or used as a label. */
  notice?: string;
  /** Token just accepted (designer item 1): "Order placed." only if the first successful read's token equals it (D-51). */
  placed?: number;
  /** "Back to home": the route takes the member to the wallet. */
  onClose: () => void;
};

// react-native's exports are lazy getters: resolving them at module load keeps the first render light (B5 lesson).
const Scroll = ScrollView;
const CONTENT_PADDING = 24;
const Refresh = RefreshControl;
const FOCUS_DELAY_MS = 100;

/** Token read digit by digit by TalkBack: 12 → "0 1 2" (UX §0 Words). */
const spokenToken = (tokenNo: number) => formatToken(tokenNo).split('').join(' ');

/**
 * What the route params may show (D-51), decided once at the first successful read: `undefined` = not decided yet.
 * Built from that read only (`center_name`, `token_no`), never from param text.
 */
type Decision =
  | { kind: 'none' }
  | { kind: 'placed'; tokenNo: number }
  | { kind: 'notice'; text: string; label: string };

function decide(visit: MyVisit | null, placed: number | undefined, hasNotice: boolean): Decision {
  if (visit === null) return { kind: 'none' };
  if (placed !== undefined && !hasNotice) {
    return placed === visit.token_no ? { kind: 'placed', tokenNo: visit.token_no } : { kind: 'none' };
  }
  if (hasNotice && placed === undefined) {
    try {
      const center = visit.center_name;
      return {
        kind: 'notice',
        text: errorCopy('active_visit_exists', { surface: 'checkin', center, token: formatToken(visit.token_no) }),
        label: errorCopy('active_visit_exists', { surface: 'checkin', center, token: spokenToken(visit.token_no) }),
      };
    } catch {
      return { kind: 'none' };
    }
  }
  return { kind: 'none' };
}

/** "10:42 am" (device clock). */
function clock(d: Date): string {
  const h = d.getHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

function teaItem(v: MyVisit, spoken: boolean): string {
  const temp = spoken ? v.temperature_label.toLowerCase() : v.temperature_label;
  const sep = spoken ? ', ' : ' · ';
  // Spoken (card label, §12 status.card): "surprise me: Mint, warm"; shown: "Surprise me: Mint · Warm".
  const surprise = v.surprise ? (spoken ? 'surprise me: ' : 'Surprise me: ') : '';
  return `${surprise}${v.tea_label}${sep}${temp}`;
}

type TimeRowProps = { acceptedAt: string; now: number; rowTestID: string; clockTestID: string };

/**
 * Check-in time + live clock (09 S7, ux §2): one accessible row with the fixed spoken label (N3); the ticking clock is
 * hidden from accessibility, so no label ever changes with the second. Not rendered if `accepted_at` does not parse.
 */
function TimeRow({ acceptedAt, now, rowTestID, clockTestID }: TimeRowProps) {
  const shown = istCheckInTime(acceptedAt);
  const spoken = istCheckInSpoken(acceptedAt);
  if (shown === null || spoken === null) return null;
  return (
    <View style={s.timeRow} accessible accessibilityLabel={`Checked in ${spoken}`} testID={rowTestID}>
      <Text style={s.timeText}>{`Checked in ${shown}`}</Text>
      <Text
        style={[s.timeText, s.clockText]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        {...webHiddenProps()}
        testID={clockTestID}
      >
        {`Now ${istClockSeconds(now)}`}
      </Text>
    </View>
  );
}

/** 10 (ux §4, I11/I12): the shake with its snapshotted ice label when the order has one, else unchanged. */
function shakeItem(v: MyVisit, spoken: boolean): string {
  if (typeof v.ice_label !== 'string' || v.ice_label === '') return v.shake_label;
  return spoken ? `${v.shake_label}, ${v.ice_label.toLowerCase()}` : `${v.shake_label} · ${v.ice_label}`;
}

type CardProps = { visit: MyVisit; kind: 'tea' | 'shake'; stale: boolean; lastUpdated: string | null; now: number };

function OrderCard({ visit, kind, stale, lastUpdated, now }: CardProps) {
  const state = kind === 'tea' ? visit.tea_state : visit.shake_state;
  const shown = orderStateLabel(kind, state, formatToken(visit.token_no));
  const spoken = orderStateLabel(kind, state, spokenToken(visit.token_no));
  const title = kind === 'tea' ? 'Tea' : 'Shake';
  const item = kind === 'tea' ? teaItem(visit, false) : shakeItem(visit, false);
  const spokenItem = kind === 'tea' ? teaItem(visit, true) : shakeItem(visit, true);
  const label =
    // 11-A (C-3): `ready` carries its own TalkBack wording ("ready, collect"; the "!!" is never read).
    `${title}, ${spokenItem}, ${(spoken.spoken ?? spoken.label).toLowerCase()}.` +
    (spoken.helper ? ` ${spoken.helper}` : '') +
    (stale && lastUpdated ? ` Last updated ${lastUpdated}.` : '');
  return (
    <View style={s.card}>
      <View style={s.cardBlock} accessible accessibilityLabel={label}>
        <View style={s.cardHead}>
          <Text style={s.cardTitle}>{title}</Text>
          <OrderStatePill kind={kind} state={state} stale={stale} />
        </View>
        <Text style={s.item}>{item}</Text>
        {shown.helper ? <Text style={s.helper}>{shown.helper}</Text> : null}
      </View>
      <TimeRow
        acceptedAt={visit.accepted_at}
        now={now}
        rowTestID={`visit-card-time-${kind}`}
        clockTestID={`visit-card-clock-${kind}`}
      />
    </View>
  );
}

const DONE_NO_ANSWER = "We couldn't confirm. Try again to check.";

type DoneTeaProps = {
  visit: MyVisit;
  online: boolean;
  /** One read now (success, noop, state_changed, visit_not_active). */
  reread: () => Promise<void>;
};

/**
 * "Done with tea" (05 UX §3): tea served and visit active only. One press = one `tea_done` call; the key is made per
 * press and kept only after no answer (D-48, `useQueueAction`). The no-answer line is a component string (P-5).
 */
// Done with tea refusals that keep their own copy (B9 (d)): rate_limited (02 copy) and the sign-in paths.
const DONE_OWN_COPY_CODES = new Set(['rate_limited', 'unauthorized', 'pin_change_required']);
const DONE_REFUSED = "We couldn't update your tea. Ask at the counter.";

function DoneWithTea({ visit, online, reread }: DoneTeaProps) {
  const actions = useQueueAction();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const [error, setError] = useState<{ text: string; retry: boolean; n: number } | null>(null);
  const errorRef = useRef<ComponentRef<typeof Text> | null>(null);
  const cardKey = visit.visit_id;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Focus moves to the error line once per failure, never announced (no live region, §0 item 9.4).
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => {
      if (errorRef.current) AccessibilityInfo.sendAccessibilityEvent(errorRef.current, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [error]);

  const handle = useCallback(
    async (outcome: QueueActionOutcome) => {
      if (outcome.kind === 'no_answer') {
        if (mounted.current) setError((e) => ({ text: DONE_NO_ANSWER, retry: true, n: (e?.n ?? 0) + 1 }));
        return;
      }
      if (outcome.kind === 'idle') return;
      if (outcome.kind === 'ok' || outcome.code === 'state_changed' || outcome.code === 'visit_not_active') {
        // Success (incl. noop) or the state moved on: show what the read says, no error (§3, §7 checkin rows).
        if (mounted.current) setError(null);
        await reread();
        return;
      }
      if (!DONE_OWN_COPY_CODES.has(outcome.code)) {
        // B9 (d): every other definite refusal → one fixed line, no Try again; focus goes to it (effect above), then
        // exactly one re-read shows what the server says now.
        if (mounted.current) setError((e) => ({ text: DONE_REFUSED, retry: false, n: (e?.n ?? 0) + 1 }));
        await reread();
        return;
      }
      let text = errorCopy('error', { surface: 'checkin' });
      try {
        text = errorCopy(outcome.code as ErrorCode, { surface: 'checkin', center: visit.center_name });
      } catch {
        // unknown code: the generic copy
      }
      if (mounted.current) setError((e) => ({ text, retry: false, n: (e?.n ?? 0) + 1 }));
    },
    [reread, visit.center_name],
  );

  const run = useCallback(
    async (call: () => Promise<QueueActionOutcome>) => {
      if (busyRef.current || !online) return;
      busyRef.current = true;
      setBusy(true);
      try {
        await handle(await call());
      } finally {
        busyRef.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [handle, online],
  );

  const press = () => void run(() => actions.send(cardKey, { action: 'tea_done', visitId: visit.visit_id }));
  const retry = () =>
    void run(async () => {
      const outcome = await actions.retry(cardKey);
      return outcome.kind === 'idle' ? actions.send(cardKey, { action: 'tea_done', visitId: visit.visit_id }) : outcome;
    });

  const disabled = busy || !online;
  return (
    <View style={s.block}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={busy ? 'Saving…' : 'Done with tea, your shake then joins the shake queue'}
        accessibilityState={{ disabled, busy }}
        disabled={disabled}
        onPress={press}
        style={[s.primary, disabled ? s.primaryDisabled : null]}
      >
        <Text style={[s.primaryText, disabled ? s.primaryTextDisabled : null]}>{busy ? 'Saving…' : 'Done with tea'}</Text>
      </Pressable>
      {online ? (
        <Text style={s.sub}>{"Tap when you've finished your tea. Your shake then joins the shake queue."}</Text>
      ) : (
        <Text style={s.reason}>Connect to the internet to tell the counter.</Text>
      )}
      {error ? (
        <>
          <ErrorLine text={error.text} live={false} textRef={errorRef} />
          {error.retry ? <TryAgain onPress={retry} /> : null}
        </>
      ) : null}
    </View>
  );
}

// Visit status (04 UX §8): the screen the member shows at the counter. Reads through `useVisitStatus` only; the last
// read stays in memory, never on the device. No balance here.
export function VisitStatusScreen({ centerId, notice, placed: placedProp, onClose }: Props) {
  // Edge-to-edge: clear the Android nav bar by the dynamic bottom inset (0 with gesture navigation; owner B9(g), #68).
  // The provider is ExpoRoot's SafeAreaProvider; without one (bare component renders) the inset is 0.
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const { visit, failed, updatedAt, online, refreshing, refresh, reread } = useVisitStatus(centerId);
  // Route params are pending from mount (D-51); later prop changes are ignored. Nothing from them shows before the first
  // successful read, which decides once (open, Try again, periodic refresh or reconnect); then they are discarded.
  const [pending] = useState(() => ({ placed: placedProp, hasNotice: Boolean(notice) }));
  const [decision, setDecision] = useState<Decision | undefined>(undefined);
  if (decision === undefined && visit !== undefined) {
    // Derived state, set during render: the decision lands in the same commit as the first read.
    setDecision(decide(visit, pending.placed, pending.hasNotice));
  }
  const shown = decision?.kind ?? null;
  const placedRef = useRef<ComponentRef<typeof View> | null>(null);
  const noticeRef = useRef<ComponentRef<typeof View> | null>(null);
  const vibrated = useRef(false);
  // Placed: one vibration when the notice appears. Placed or §7d: focus once on the notice, never announced
  // (focus or announce, never both; no live region, §0 item 9.4).
  useEffect(() => {
    if (shown !== 'placed' && shown !== 'notice') return;
    if (shown === 'placed' && !vibrated.current) {
      vibrated.current = true;
      Vibration.vibrate();
    }
    const t = setTimeout(() => {
      const node = (shown === 'placed' ? placedRef : noticeRef).current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [shown]);

  // Focus target without a notice (§0 item 9.5): the loading text, the first-load error, then the token block once
  // after the first successful read. Refreshes never move focus; a placed or §7d notice keeps it.
  const loadingRef = useRef<ComponentRef<typeof Text> | null>(null);
  const loadErrorRef = useRef<ComponentRef<typeof Text> | null>(null);
  const tokenRef = useRef<ComponentRef<typeof View> | null>(null);
  const tokenFocused = useRef(false);
  const target: 'loading' | 'error' | 'token' | null =
    visit === undefined
      ? failed && online
        ? 'error'
        : 'loading'
      : shown === 'placed' || shown === 'notice'
        ? null
        : visit !== null
          ? 'token'
          : null;
  useEffect(() => {
    if (target === null || (target === 'token' && tokenFocused.current)) return;
    const t = setTimeout(() => {
      const ref = { loading: loadingRef, error: loadErrorRef, token: tokenRef }[target];
      const node = ref.current;
      if (!node) return;
      if (target === 'token') tokenFocused.current = true;
      AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [target]);

  // One live clock per screen (09 S7, P-11): only while a visit is shown with a parsable check-in time.
  const showTimeRow = visit !== null && visit !== undefined && istCheckInTime(visit.accepted_at) !== null;
  const now = useLiveClock(showTimeRow);

  const time = updatedAt ? clock(updatedAt) : null;
  const stale = !online;

  let body: ReactNode;
  if (visit === undefined) {
    body = failed && online ? (
      <View style={s.block}>
        <ErrorLine text="We couldn't load your order." live={false} textRef={loadErrorRef} />
        <TryAgain onPress={() => void refresh()} />
      </View>
    ) : (
      <Text ref={loadingRef} style={s.loading}>
        Loading your order…
      </Text>
    );
  } else if (visit === null) {
    body = (
      <View style={s.block}>
        <Text style={s.bodyText}>{"This visit has ended. Ask at the counter if something's wrong."}</Text>
      </View>
    );
  } else {
    const center = visit.center_name;
    const token = formatToken(visit.token_no);
    const ended = visitEnded(visit);
    const cancelled = visit.status === 'cancelled';
    body = (
      <>
        <Text style={s.eyebrow}>{`YOUR VISIT AT ${center.toUpperCase()}`}</Text>
        <View
          ref={tokenRef}
          style={[s.token, ended ? s.tokenEnded : null]}
          accessible
          accessibilityRole="header"
          accessibilityLabel={`Your token is ${spokenToken(visit.token_no)} at ${center}`}
        >
          <Text style={[s.tokenEyebrow, ended ? s.inkText : null]}>YOUR TOKEN</Text>
          <Text style={[s.tokenNo, ended ? s.inkText : null]} maxFontSizeMultiplier={1.5}>{token}</Text>
          <Text style={[s.tokenLine, ended ? s.inkText : null]}>Show this token at the counter.</Text>
        </View>
        {cancelled ? (
          // 05 UX §3: the reason (and end_reason) is never shown to the member (D-36 analogue).
          <View style={s.block}>
            <Text style={s.h1} accessibilityRole="header">Your visit was cancelled</Text>
            <Text style={s.bodyText}>{`Token ${token} at ${center} was cancelled at the counter.`}</Text>
            <Text style={s.bodyText}>
              {visit.refunded === true
                ? `1 credit was returned to your balance at ${center}.`
                : 'Ask at the counter if you have a question about your credit.'}
            </Text>
          </View>
        ) : ended ? (
          <View style={s.block}>
            <Text style={s.h1} accessibilityRole="header">Enjoy your shake!</Text>
            <Text style={s.bodyText}>{`Your visit at ${center} is complete.`}</Text>
          </View>
        ) : (
          <>
            <OrderCard visit={visit} kind="tea" stale={stale} lastUpdated={time} now={now} />
            <OrderCard visit={visit} kind="shake" stale={stale} lastUpdated={time} now={now} />
            {visit.status === 'active' && visit.tea_state === 'served' ? (
              <DoneWithTea key={visit.visit_id} visit={visit} online={online} reread={reread} />
            ) : null}
          </>
        )}
        {ended ? (
          // Q-1 (a), P-8: one time row under the completed / cancelled block, same shape as the card row.
          <TimeRow acceptedAt={visit.accepted_at} now={now} rowTestID="visit-ended-time" clockTestID="visit-ended-clock" />
        ) : null}
        {cancelled ? null : <Text style={s.bodyText}>{`1 credit used at ${center}.`}</Text>}
        {stale ? (
          time ? <Text style={s.updated}>{`Last updated ${time}`}</Text> : null
        ) : failed ? (
          <View style={s.block}>
            <ErrorLine text={`Couldn't update. Last updated ${time ?? ''}.`} />
            <TryAgain onPress={() => void refresh()} />
          </View>
        ) : time ? (
          <Text style={s.updated}>{`Updated ${time}`}</Text>
        ) : null}
      </>
    );
  }

  return (
    <Scroll
      style={s.screen}
      contentContainerStyle={[s.content, { paddingBottom: CONTENT_PADDING + bottomInset }]}
      refreshControl={
        <Refresh
          refreshing={refreshing}
          onRefresh={refresh}
          accessibilityLabel="Refresh order status"
          colors={[colors.green]}
          tintColor={colors.green}
        />
      }
    >
      {!online && <OfflineBanner />}
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to home" onPress={onClose} style={s.back}>
          <Text style={s.backText}>Back to home</Text>
        </Pressable>
        <WebRefreshButton label="Refresh order status" onPress={() => void refresh()} />
      </View>
      {decision?.kind === 'placed' ? (
        <View
          ref={placedRef}
          style={s.notice}
          accessible
          accessibilityLabel={`Order placed. Your token is ${spokenToken(decision.tokenNo)}.`}
        >
          <Text style={s.noticeIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>
            ✓
          </Text>
          <Text style={s.noticeText}>Order placed.</Text>
        </View>
      ) : null}
      {decision?.kind === 'notice' ? (
        <View ref={noticeRef} style={s.notice} accessible accessibilityLabel={decision.label}>
          <Text style={s.noticeIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>i</Text>
          <Text style={s.noticeText}>{decision.text}</Text>
        </View>
      ) : null}
      {body}
    </Scroll>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: CONTENT_PADDING, paddingTop: 56, gap: 16 },
  header: { flexDirection: 'row', alignItems: 'center' },
  back: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  backText: { color: colors.green, fontWeight: '600', fontSize: 16 },
  notice: { flexDirection: 'row', gap: 8, backgroundColor: colors.mint, borderRadius: radius.input, padding: 16 },
  noticeIcon: { color: colors.ink, fontWeight: '700' },
  noticeText: { flex: 1, color: colors.ink, fontSize: 16 },
  loading: { color: colors.ink, fontSize: 16 },
  block: { gap: 12 },
  eyebrow: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  token: { backgroundColor: colors.green, borderRadius: radius.card, padding: 24, alignItems: 'center' },
  tokenEnded: { backgroundColor: colors.mint },
  tokenEyebrow: { color: colors.paper, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  tokenNo: { color: colors.paper, fontSize: 64, fontWeight: '700', letterSpacing: 4, fontVariant: ['tabular-nums'] },
  tokenLine: { color: colors.paper, fontSize: 16 },
  inkText: { color: colors.ink },
  h1: { color: colors.ink, fontSize: 24, fontWeight: '700' },
  card: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 20, gap: 8 },
  cardBlock: { gap: 8 },
  timeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 4,
    columnGap: 12,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: 4,
  },
  timeText: { color: colors.ink, fontSize: 14 },
  clockText: { fontWeight: '600', fontVariant: ['tabular-nums'] },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  cardTitle: { color: colors.ink, fontSize: 18, fontWeight: '600' },
  item: { color: colors.ink, fontSize: 16 },
  helper: { color: colors.ink, fontSize: 14 },
  bodyText: { color: colors.ink, fontSize: 16 },
  updated: { color: colors.muted, fontSize: 14 },
  primary: { minHeight: 52, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  primaryDisabled: { backgroundColor: colors.line },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
  primaryTextDisabled: { color: colors.ink },
  sub: { color: colors.muted, fontSize: 14 },
  reason: { color: colors.muted, fontSize: 14, fontWeight: '600' },
});
