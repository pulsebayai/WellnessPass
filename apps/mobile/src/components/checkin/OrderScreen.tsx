import { errorCopy, formatToken, normalizeScanToSubmitMs, validateOrderSelection, type ErrorCode } from '@wp/domain';
import { useRouter } from 'expo-router';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, ActivityIndicator, BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { signOutLocal } from '../../lib/auth';
import { createCheckInAttempt, type CheckInPayload, type CheckInResult } from '../../lib/checkin';
import { fetchMenu } from '../../lib/menu';
import type { MenuItem, MyMembership } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';
import { useMemberCenter } from '../../lib/useMemberCenter';
import { useOnline } from '../../lib/useOnline';
import { ChoiceGroup, type ChoiceOption } from '../ChoiceGroup';
import { ErrorLine } from '../ErrorLine';
import { OfflineBanner } from '../OfflineBanner';
import { CheckInBlocked, type CheckInBlockedReason } from './CheckInBlocked';

type Props = {
  userId: string;
  /** The scanned center's `my_memberships` row (name, slug, balance) from Confirm. */
  membership: MyMembership;
  /** Every own membership Confirm read (the wallet's `useMemberCenter` works on all of them). */
  memberships: readonly MyMembership[];
  /** Confirm's prefetched active menu of that center. */
  menu: readonly MenuItem[];
  /** `Date.now()` when the center link was decoded (UX §0 timing); absent → no `scanToSubmitMs`. */
  scannedAt?: number;
  /** Header "Back" (and hardware back) → Confirm. */
  onBack: () => void;
  /** "Cancel" / "Back to home" → wallet. */
  onClose: () => void;
  /** §7 "Scan again"; absent → not shown (14: web has no scanner). */
  onScanAgain?: () => void;
};

// Order (04 UX §5) + Submitting, failure and recovery (§6). One `createCheckInAttempt()` per screen (D-48: key on the
// first submit, same key only after no answer, new key after any definite answer or "Change order"). Nothing claims an
// order before the server's answer; on acceptance the wallet's center is selected, then the status screen replaces
// the flow. Never reads a table itself except the menu re-read after `menu_item_unavailable` (lib/menu).

const SURPRISE = '__surprise__';
const FOCUS_DELAY_MS = 100;

const BLOCKED: ReadonlySet<string> = new Set<CheckInBlockedReason>([
  'membership_paused',
  'no_credits',
  'not_member',
  'center_inactive',
  'center_not_found',
]);

const NETWORK = errorCopy('error', { surface: 'checkin' });
const NEED_TEA = 'Choose a tea flavor.';
const NEED_SHAKE = errorCopy('shake_required', { surface: 'checkin' });
const NEED_TEMPERATURE = 'Choose a tea temperature.';
const NEED_BOTH_TOTAL = 'Choose a tea and a shake to see the total.';
const NEED_TEMPERATURE_TOTAL = 'Choose a tea temperature to see the total.';
const NEED_ICE = 'Choose ice for your shake.';
const NEED_ICE_TOTAL = 'Choose ice for your shake to see the total.';

/** §5/§6 copy for a definite refusal that keeps the member on Order. */
function inlineCopy(code: ErrorCode): string {
  switch (code) {
    case 'invalid_order':
    case 'menu_item_unavailable':
    case 'idempotency_conflict':
    case 'rate_limited':
      return errorCopy(code, { surface: 'checkin' });
    default:
      return NETWORK;
  }
}

// react-native's exports are lazy getters: resolving these at module load keeps the first render light.
const Scroll = ScrollView;
const CONTENT_PADDING = 24;
const Spinner = ActivityIndicator;

/** The id of the only item of `kind`, else null. */
function onlyId(menu: readonly MenuItem[], kind: MenuItem['kind']): string | null {
  const items = menu.filter((m) => m.kind === kind);
  return items.length === 1 ? items[0]!.id : null;
}

type Blocked = { reason: CheckInBlockedReason; centerName?: string };

export function OrderScreen({ userId, membership, memberships, menu: initialMenu, scannedAt, onBack, onClose, onScanAgain }: Props) {
  // Edge-to-edge: clear the Android nav bar by the dynamic bottom inset (0 with gesture navigation; owner B9(g), #68).
  // The provider is ExpoRoot's SafeAreaProvider; without one (bare component renders) the inset is 0.
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const router = useRouter();
  const online = useOnline();
  const { select } = useMemberCenter(userId, memberships);
  const attempt = useRef(createCheckInAttempt());
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const lastPayload = useRef<CheckInPayload | null>(null);

  const [menu, setMenu] = useState<readonly MenuItem[]>(initialMenu);
  const [flavor, setFlavor] = useState<string | null>(null); // menu id or SURPRISE
  // A 1-item group is preselected when the screen opens (not after a menu re-read: the member re-chooses).
  const [temperature, setTemperature] = useState<string | null>(() => onlyId(initialMenu, 'tea_temperature'));
  const [shake, setShake] = useState<string | null>(() => onlyId(initialMenu, 'shake'));
  const [ice, setIce] = useState<string | null>(() => onlyId(initialMenu, 'shake_ice'));
  const [busy, setBusy] = useState(false);
  /** No answer: the §6 alert with Try again / Change order; choices locked. */
  const [noAnswer, setNoAnswer] = useState(false);
  /** Definite refusal shown under the summary (§5/§6). */
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [teaError, setTeaError] = useState(false);
  const [temperatureError, setTemperatureError] = useState(false);
  const [shakeError, setShakeError] = useState(false);
  const [iceError, setIceError] = useState(false);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ group: 'tea' | 'temperature' | 'shake' | 'ice' | 'alert'; n: number } | null>(
    null,
  );

  const teaRef = useRef<ComponentRef<typeof View> | null>(null);
  const tempRef = useRef<ComponentRef<typeof View> | null>(null);
  const shakeRef = useRef<ComponentRef<typeof View> | null>(null);
  const iceRef = useRef<ComponentRef<typeof View> | null>(null);
  const alertRef = useRef<ComponentRef<typeof View> | null>(null);
  const h1Ref = useRef<ComponentRef<typeof Text> | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const flavors = useMemo(() => menu.filter((m) => m.kind === 'tea_flavor'), [menu]);
  const temperatures = useMemo(() => menu.filter((m) => m.kind === 'tea_temperature'), [menu]);
  const shakes = useMemo(() => menu.filter((m) => m.kind === 'shake'), [menu]);
  // 10 (D-68): ice is offered while the menu holds an ice item; then a choice is required.
  const ices = useMemo(() => menu.filter((m) => m.kind === 'shake_ice'), [menu]);
  const iceOffered = ices.length > 0;
  const menuReady = flavors.length > 0 && temperatures.length > 0 && shakes.length > 0;

  // Effective choices: a choice no longer on the menu drops out.
  const pickIn = (items: readonly MenuItem[], chosen: string | null) =>
    chosen !== null && items.some((i) => i.id === chosen) ? chosen : null;
  const surprise = flavor === SURPRISE;
  const flavorId = surprise ? null : flavor !== null && flavors.some((f) => f.id === flavor) ? flavor : null;
  const teaChoice = surprise ? SURPRISE : flavorId;
  const temperatureId = pickIn(temperatures, temperature);
  const shakeId = pickIn(shakes, shake);
  const iceId = pickIn(ices, ice);
  const iceMissing = iceOffered && iceId === null;
  const complete = teaChoice !== null && temperatureId !== null && shakeId !== null && !iceMissing;
  const locked = busy || noAnswer;

  const center = membership.center_name;

  // Focus moves (failed Place order → first incomplete group; no answer → the alert).
  useEffect(() => {
    if (!focusTarget) return;
    const t = setTimeout(() => {
      const ref = { tea: teaRef, temperature: tempRef, shake: shakeRef, ice: iceRef, alert: alertRef }[focusTarget.group];
      const node = ref.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [focusTarget]);

  // On open, focus goes to the h1, once (UX §0 item 9.5).
  useEffect(() => {
    const t = setTimeout(() => {
      const node = h1Ref.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, []);

  // Hardware back: ignored while submitting (the request cannot be cancelled), else back to Confirm.
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const showingOrder = blocked === null;
  useEffect(() => {
    if (!showingOrder) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busyRef.current) onBackRef.current();
      return true;
    });
    return () => sub.remove();
  }, [showingOrder]);

  // `placed` (acceptance, designer item 1) and `notice` (§7d) never go together; the status screen confirms the order.
  const goToVisit = useCallback(
    (centerId: string, extra?: { notice: string } | { placed: string }) => {
      // Selecting the wallet's center is a UI preference: its synchronous part runs first, the storage write is never
      // awaited (B10b M-3), so navigation never waits on (or fails with) the device store.
      select(centerId).catch(() => {});
      router.replace({ pathname: '/visit', params: { centerId, ...extra } });
    },
    [router, select],
  );

  const handle = useCallback(
    async (result: CheckInResult) => {
      if (!mounted.current) return;
      if (result.kind === 'accepted') {
        // Stays busy: the status screen replaces this one.
        goToVisit(result.body.centerId, { placed: String(result.body.tokenNo) });
        return;
      }
      if (result.kind === 'no_answer' || result.kind === 'idle') {
        setBusy(false);
        setNoAnswer(true);
        setFocusTarget((f) => ({ group: 'alert', n: (f?.n ?? 0) + 1 }));
        return;
      }
      const { body } = result;
      const code = body.code;
      if (code === 'unauthorized' || code === 'pin_change_required') {
        // 02 R9: local sign-out; the home route says "Your access changed. Please sign in again."
        try {
          await signOutLocal();
        } catch {
          // Signed out locally or not, the home route decides from the session.
        }
        router.replace('/');
        return;
      }
      if (code === 'active_visit_exists') {
        let notice: string | undefined;
        try {
          notice = errorCopy('active_visit_exists', {
            surface: 'checkin',
            center: body.centerName ?? center,
            token: formatToken(body.tokenNo as number),
          });
        } catch {
          notice = undefined;
        }
        goToVisit(membership.center_id, notice === undefined ? undefined : { notice });
        return;
      }
      setBusy(false);
      if (BLOCKED.has(code)) {
        setBlocked({ reason: code as CheckInBlockedReason, centerName: body.centerName ?? center });
        return;
      }
      if (code === 'shake_required') {
        setShakeError(true);
        setFocusTarget((f) => ({ group: 'shake', n: (f?.n ?? 0) + 1 }));
        return;
      }
      setSubmitError(inlineCopy(code));
      setFocusTarget((f) => ({ group: 'alert', n: (f?.n ?? 0) + 1 }));
      if (code === 'menu_item_unavailable') {
        try {
          const fresh = await fetchMenu(membership.center_id);
          if (mounted.current) setMenu(fresh);
        } catch {
          // Keep the menu on screen; the server re-checks every item on the next order.
        }
      }
    },
    [center, goToVisit, membership.center_id, router],
  );

  const placeOrder = useCallback(async () => {
    if (inFlight.current || busy || noAnswer || !online || !menuReady) return;
    const missingTea = teaChoice === null;
    const missingShake = shakeId === null;
    setTeaError(missingTea);
    // Shown whenever no temperature is chosen (F4): a 1-option group is preselected only at open, never after a re-read.
    setTemperatureError(temperatureId === null);
    setShakeError(missingShake);
    setIceError(iceMissing);
    setSubmitError(null);
    const selection = { teaFlavorId: flavorId, surprise, temperatureId, shakeId };
    if (missingTea || missingShake || temperatureId === null || iceMissing || validateOrderSelection(selection) !== null) {
      // Visual order: tea → temperature → shake → ice.
      const group = missingTea ? 'tea' : temperatureId === null ? 'temperature' : missingShake || !iceMissing ? 'shake' : 'ice';
      setFocusTarget((f) => ({ group, n: (f?.n ?? 0) + 1 }));
      return;
    }
    const payload: CheckInPayload = {
      centerSlug: membership.center_slug ?? '',
      teaFlavorId: flavorId,
      surprise,
      temperatureId,
      shakeId,
      iceId: iceOffered ? iceId : null,
    };
    const ms = typeof scannedAt === 'number' ? normalizeScanToSubmitMs(Date.now() - scannedAt) : null;
    if (ms !== null) payload.scanToSubmitMs = ms;
    lastPayload.current = payload;
    inFlight.current = true;
    setBusy(true);
    let result: CheckInResult;
    try {
      result = await attempt.current.submit(payload);
    } catch {
      // uuid.v4 can throw synchronously: nothing was sent.
      result = { kind: 'no_answer' };
    } finally {
      inFlight.current = false;
    }
    await handle(result);
  }, [
    busy,
    noAnswer,
    online,
    menuReady,
    teaChoice,
    shakeId,
    iceOffered,
    iceId,
    iceMissing,
    flavorId,
    surprise,
    temperatureId,
    membership.center_slug,
    scannedAt,
    handle,
  ]);

  const tryAgain = useCallback(async () => {
    if (inFlight.current || busy || !online) return;
    inFlight.current = true;
    setBusy(true);
    setNoAnswer(false);
    let result: CheckInResult;
    try {
      result = await attempt.current.retry();
      // Nothing frozen (the first submit never left the device): send the same, still-locked choices.
      if (result.kind === 'idle' && lastPayload.current) result = await attempt.current.submit(lastPayload.current);
    } catch {
      result = { kind: 'no_answer' };
    } finally {
      inFlight.current = false;
    }
    await handle(result);
  }, [busy, online, handle]);

  const changeOrder = useCallback(() => {
    if (inFlight.current || busy) return;
    attempt.current.reset();
    setNoAnswer(false);
  }, [busy]);

  if (blocked) {
    return <CheckInBlocked reason={blocked.reason} centerName={blocked.centerName} onScanAgain={onScanAgain} onClose={onClose} />;
  }

  const teaOptions: ChoiceOption[] = [
    ...flavors.map((f) => ({ id: f.id, label: f.label })),
    { id: SURPRISE, label: 'Surprise me', sub: 'We pick a flavor for you', accessibilityLabel: 'Surprise me, we pick a tea flavor for you' },
  ];
  const tempOptions: ChoiceOption[] = temperatures.map((t) => ({ id: t.id, label: t.label }));
  const shakeOptions: ChoiceOption[] = shakes.map((m) => ({ id: m.id, label: m.label }));
  const teaName = surprise ? 'Surprise me' : (flavors.find((f) => f.id === flavorId)?.label ?? '');
  const tempName = temperatures.find((t) => t.id === temperatureId)?.label ?? '';
  const shakeName = shakes.find((m) => m.id === shakeId)?.label ?? '';
  const iceOptions: ChoiceOption[] = ices.map((m) => ({ id: m.id, label: m.label }));
  const iceName = ices.find((m) => m.id === iceId)?.label ?? '';

  const pickTea = (id: string) => {
    if (locked) return;
    setFlavor(id);
    setTeaError(false);
  };
  const pickTemperature = (id: string) => {
    if (locked) return;
    setTemperature(id);
    setTemperatureError(false);
  };
  const pickShake = (id: string) => {
    if (locked) return;
    setShake(id);
    setShakeError(false);
  };
  const pickIce = (id: string) => {
    if (locked) return;
    setIce(id);
    setIceError(false);
  };

  let body;
  if (!menuReady) {
    body = (
      <View style={s.dashed}>
        <Text style={s.cardText}>{`${center} hasn't set up its drink menu yet. Please ask at the counter.`}</Text>
      </View>
    );
  } else {
    body = (
      <>
        <ChoiceGroup
          ref={teaRef}
          label="Tea flavor"
          options={teaOptions}
          selectedId={teaChoice}
          onSelect={pickTea}
          disabled={locked}
          error={teaError ? NEED_TEA : null}
        />
        <ChoiceGroup
          ref={tempRef}
          label="Tea temperature"
          options={tempOptions}
          selectedId={temperatureId}
          onSelect={pickTemperature}
          disabled={locked}
          layout="row"
          error={temperatureError ? NEED_TEMPERATURE : null}
        />
        <ChoiceGroup
          ref={shakeRef}
          label="Shake"
          heading="Shake"
          options={shakeOptions}
          selectedId={shakeId}
          onSelect={pickShake}
          disabled={locked}
          error={shakeError ? NEED_SHAKE : null}
        />
        {iceOffered ? (
          <ChoiceGroup
            ref={iceRef}
            label="Shake ice"
            options={iceOptions}
            selectedId={iceId}
            onSelect={pickIce}
            disabled={locked}
            layout="row"
            error={iceError ? NEED_ICE : null}
            testID="order-ice-group"
            errorTestID="order-ice-error"
          />
        ) : null}
        <View style={s.card}>
          {complete ? (
            <>
              <Text style={s.summaryLine} testID="order-summary-tea">{`${teaName} · ${tempName}`}</Text>
              <Text style={s.summaryLine} testID="order-summary-shake">
                {iceOffered ? `${shakeName} · ${iceName}` : shakeName}
              </Text>
              <Text style={s.priceLine} testID="order-price-line" accessibilityLabel="Tea and shake combo, 1 credit">
                Tea + Shake Combo - 1 Credit
              </Text>
            </>
          ) : (
            <Text style={s.summaryMuted}>
              {teaChoice === null || shakeId === null
                ? NEED_BOTH_TOTAL
                : temperatureId === null
                  ? NEED_TEMPERATURE_TOTAL
                  : NEED_ICE_TOTAL}
            </Text>
          )}
          <View style={s.divider} />
          <Text style={s.cardText}>{`1 credit will be used at ${center}.`}</Text>
          <Text style={s.cardText} accessibilityLiveRegion="polite">{`Shakes left after: ${Math.max(membership.balance - 1, 0)}`}</Text>
        </View>
        {noAnswer ? (
          <View ref={alertRef} style={s.alert}>
            {/* Focused when it appears, so not a live region too (§0 item 9.4). */}
            <ErrorLine text={NETWORK} live={false} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Try again"
              accessibilityState={{ disabled: !online }}
              disabled={!online}
              onPress={() => void tryAgain()}
              style={[s.primary, !online ? s.primaryDisabled : null]}
            >
              <Text style={[s.primaryText, !online ? s.primaryTextDisabled : null]}>Try again</Text>
            </Pressable>
            {!online ? <Text style={s.reason}>Connect to the internet to place your order.</Text> : null}
            <Pressable accessibilityRole="button" accessibilityLabel="Change order" onPress={changeOrder} style={s.secondary}>
              <Text style={s.secondaryText}>Change order</Text>
            </Pressable>
          </View>
        ) : (
          <>
            {submitError ? (
              <View ref={alertRef}>
                <ErrorLine text={submitError} live={false} />
              </View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={busy ? 'Placing order…' : 'Place order'}
              accessibilityState={{ disabled: busy || !online, busy }}
              disabled={busy || !online}
              onPress={() => void placeOrder()}
              style={[s.primary, busy || !online ? s.primaryDisabled : null]}
            >
              {busy ? (
                <View style={s.busyRow}>
                  <Spinner color={colors.ink} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()} />
                  <Text style={[s.primaryText, s.primaryTextDisabled]}>Placing order…</Text>
                </View>
              ) : (
                <Text style={[s.primaryText, !online ? s.primaryTextDisabled : null]}>Place order</Text>
              )}
            </Pressable>
            {!online && !busy ? <Text style={s.reason}>Connect to the internet to place your order.</Text> : null}
          </>
        )}
      </>
    );
  }

  return (
    <Scroll style={s.screen} contentContainerStyle={[s.content, { paddingBottom: CONTENT_PADDING + bottomInset }]}>
      {!online ? <OfflineBanner /> : null}
      <View style={s.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          onPress={() => {
            if (!busyRef.current) onBack();
          }}
          style={s.headerButton}
        >
          <Text style={[s.headerText, busy ? s.headerDisabled : null]}>Back</Text>
        </Pressable>
      </View>
      <Text style={s.eyebrow}>{`YOUR ORDER AT ${center.toUpperCase()}`}</Text>
      <Text ref={h1Ref} style={s.h1} accessibilityRole="header">
        Choose your tea and shake
      </Text>
      {body}
      {noAnswer ? null : (
        // Hidden during the §6 no-answer alert (designer item 8): Back → Confirm is the way out there.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          onPress={() => {
            if (!busyRef.current) onClose();
          }}
          style={s.secondary}
        >
          <Text style={s.secondaryText}>Cancel</Text>
        </Pressable>
      )}
    </Scroll>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: CONTENT_PADDING, paddingTop: 48, gap: 16 },
  header: { flexDirection: 'row' },
  headerButton: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  headerText: { color: colors.green, fontWeight: '600', fontSize: 16 },
  headerDisabled: { color: colors.muted },
  eyebrow: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  h1: { color: colors.ink, fontSize: 24, fontWeight: '600' },
  card: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 24, gap: 8 },
  dashed: {
    backgroundColor: colors.paper,
    borderRadius: radius.card,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: colors.line,
    padding: 24,
  },
  summaryLine: { color: colors.ink, fontSize: 16, fontWeight: '600' },
  priceLine: { color: colors.ink, fontSize: 16, fontWeight: '700' },
  summaryMuted: { color: colors.muted, fontSize: 16 },
  divider: { height: 1, backgroundColor: colors.line },
  cardText: { color: colors.ink, fontSize: 16 },
  alert: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 12 },
  reason: { color: colors.muted, fontSize: 14 },
  primary: {
    minHeight: 52,
    borderRadius: radius.input,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 12,
  },
  // Disabled (§0 item 9.6, ui-reference "Disabled"): line fill + ink text (9.87:1), never an opacity fade.
  primaryDisabled: { backgroundColor: colors.line },
  primaryTextDisabled: { color: colors.ink },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16, textAlign: 'center' },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, alignSelf: 'stretch' },
  secondaryText: { color: colors.green, fontWeight: '600', fontSize: 16, textAlign: 'center' },
});
