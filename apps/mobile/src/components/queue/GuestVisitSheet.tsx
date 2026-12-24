import { formatToken, validateOrderSelection } from '@wp/domain';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, ActivityIndicator, Pressable, StyleSheet, Text, Vibration, View } from 'react-native';
import { fetchMenu } from '../../lib/menu';
import type { MenuItem } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';
import { useQueueAction, type QueueActionOutcome, type QueueActionRequest } from '../../lib/useQueueAction';
import { BottomSheet } from '../BottomSheet';
import { ChoiceGroup, type ChoiceOption } from '../ChoiceGroup';
import { ErrorLine } from '../ErrorLine';
import { OfflineBanner } from '../OfflineBanner';

// "Add a guest" sheet (07-B B9; spec-07b UX §B2–§B4, API "Mobile client contract (staff app)"; D-29 amended, D-48,
// D-51, D-53, D-65). The Queue mounts it to open it and unmounts it to close it, so every opening starts with empty
// choices and no key.
// - `centerId` is the Queue's center (a prop, never a route param); SQL decides forbidden / center_inactive.
// - One `useQueueAction` instance, card key `guest`: the key is made on the press; no answer keeps key + body for
//   "Try again" while the sheet stays open; "Change drinks" drops it; any definite answer drops it (the hook).
// - The token and labels shown come from this sheet's own 200 only. `onCreated` fires once at the 200 (the Queue's
//   self-announcement suppression, §B2.5); `onAdded` fires when the result is left (Done, Close, back, scrim).
// Copy is local to this component (plan P-B4).

type AccessCode = 'forbidden' | 'center_inactive' | 'unauthorized' | 'pin_change_required';

type Props = {
  centerId: string;
  centerName: string;
  online: boolean;
  /** Once, at the 200, before the result shows: nothing visible (§B2.5). */
  onCreated?(r: { visitId: string; tokenNo: number }): void;
  /** Once, when the result is left. */
  onAdded(r: { visitId: string; tokenNo: number }): void;
  /** Closed without a result; `unconfirmed` = closed while the no-answer or answer-unreadable alert showed. */
  onClose(r: { unconfirmed: boolean }): void;
  onAccess(code: AccessCode): void;
};

const CARD_KEY = 'guest';
const SURPRISE = '__surprise__';
const FOCUS_DELAY_MS = 100;
const ACCESS_CODES: ReadonlySet<string> = new Set(['forbidden', 'center_inactive', 'unauthorized', 'pin_change_required']);

const TITLE = 'Add a guest';
const TITLE_DONE = 'Guest visit added';
const INTRO = 'For a walk-in without a membership. Collect cash first; no credit is used.';
const NEED_TEA = 'Choose a tea flavor.';
const NEED_TEMPERATURE = 'Choose a tea temperature.';
const NEED_SHAKE = 'Choose a shake.';
const NEED_BOTH_SUMMARY = 'Choose a tea and a shake to see the order.';
const NEED_TEMPERATURE_SUMMARY = 'Choose a tea temperature to see the order.';
const NEED_ICE = 'Choose ice for the shake.';
const NEED_ICE_SUMMARY = 'Choose ice for the shake to see the order.';
const PAYS = 'Guest pays in cash at the counter.';
const LOADING = 'Loading the menu…';
const MENU_FAILED = "We couldn't load the menu.";
const OFFLINE_LINE = 'Connect to the internet to add a guest.';
const NO_ANSWER = "We couldn't confirm the guest visit. Try again to check.";
const UNREADABLE = "We couldn't read the answer. The guest may already be in the queue. Check the Tea queue before adding them again.";
const UNAVAILABLE = "That choice isn't available now. Choose another.";
const INVALID_ORDER = 'Choose a tea and a shake.';
const RATE = 'Too many changes in a short time. Wait a minute and try again.';
const GENERIC = "We couldn't add the guest visit. Try again.";
const READ_OUT = 'Read this out to the guest. Their tea joins the tea queue now; the token shows on the TV.';

type MenuState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; n: number } | { kind: 'ready'; items: readonly MenuItem[] };
// `unreadable` (N-1, §B4 "Answer unreadable"): a 200 without a readable visitId/tokenNo. The key is already dropped
// (definite answer), so any resend would carry a new key: the sheet offers only the header Close.
type Phase = 'choose' | 'sending' | 'no_answer' | 'unreadable' | 'result';
type Result = { visitId: string; tokenNo: number; orderLine: string };
type FocusGroup = 'tea' | 'temperature' | 'shake' | 'ice' | 'alert';

/** The id of the only item of `kind`, else null. */
function onlyId(items: readonly MenuItem[], kind: MenuItem['kind']): string | null {
  const of = items.filter((m) => m.kind === kind);
  return of.length === 1 ? of[0]!.id : null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The 200 body (spec AC-B1): visit id, token and the server's labels; anything unreadable → null. */
function readResult(body: unknown): Result | null {
  if (!isObject(body) || typeof body.visitId !== 'string' || typeof body.tokenNo !== 'number') return null;
  const tea = isObject(body.tea) ? body.tea : {};
  const shake = isObject(body.shake) ? body.shake : {};
  const teaText = `${str(tea.label)}${tea.surprise === true ? ' (surprise)' : ''}`;
  // 10 (I8): the ice label comes from the 200 only; none → the line is unchanged.
  const orderLine = [teaText, str(tea.temperatureLabel), str(shake.label), str(shake.iceLabel)].filter((t) => t !== '').join(' · ');
  return { visitId: body.visitId, tokenNo: body.tokenNo, orderLine };
}

function refusalText(code: string): string {
  switch (code) {
    case 'menu_item_unavailable':
      return UNAVAILABLE;
    case 'invalid_order':
      return INVALID_ORDER;
    case 'rate_limited':
      return RATE;
    default:
      return GENERIC;
  }
}

export function GuestVisitSheet({ centerId, centerName, online, onCreated, onAdded, onClose, onAccess }: Props) {
  const actions = useQueueAction();
  const [menu, setMenu] = useState<MenuState>({ kind: 'idle' });
  const [flavor, setFlavor] = useState<string | null>(null); // menu id or SURPRISE
  const [temperature, setTemperature] = useState<string | null>(null);
  const [shake, setShake] = useState<string | null>(null);
  const [ice, setIce] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('choose');
  const [teaError, setTeaError] = useState(false);
  const [temperatureError, setTemperatureError] = useState(false);
  const [shakeError, setShakeError] = useState(false);
  const [iceError, setIceError] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ group: FocusGroup; n: number } | null>(null);

  const phaseRef = useRef<Phase>('choose');
  const mounted = useRef(true);
  const preselected = useRef(false);
  const menuRequested = useRef(false);
  const left = useRef(false);
  const lastRequest = useRef<QueueActionRequest | null>(null);
  /** A definite (2xx) answer arrived for the current press: never send again from this press (N-1). */
  const answered = useRef(false);
  const teaRef = useRef<ComponentRef<typeof View> | null>(null);
  const tempRef = useRef<ComponentRef<typeof View> | null>(null);
  const shakeRef = useRef<ComponentRef<typeof View> | null>(null);
  const iceRef = useRef<ComponentRef<typeof View> | null>(null);
  const alertRef = useRef<ComponentRef<typeof Text> | null>(null);
  const callbacks = useRef({ onCreated, onAdded, onClose, onAccess });
  callbacks.current = { onCreated, onAdded, onClose, onAccess };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  const loadMenu = useCallback(async () => {
    menuRequested.current = true;
    setMenu({ kind: 'loading' });
    try {
      const items = await fetchMenu(centerId);
      if (!mounted.current) return;
      // A 1-item group is preselected when the menu first loads, never after a re-read (04 rule).
      if (!preselected.current) {
        preselected.current = true;
        setTemperature(onlyId(items, 'tea_temperature'));
        setShake(onlyId(items, 'shake'));
        setIce(onlyId(items, 'shake_ice'));
      }
      setMenu({ kind: 'ready', items });
    } catch {
      if (mounted.current) setMenu((m) => ({ kind: 'failed', n: m.kind === 'failed' ? m.n + 1 : 1 }));
    }
  }, [centerId]);

  // One read on open; offline at open → the read runs when the connection returns.
  useEffect(() => {
    if (online && !menuRequested.current) void loadMenu();
  }, [online, loadMenu]);

  // Focus moves: a failed press → the first incomplete group; a refusal or no answer → the alert line.
  useEffect(() => {
    if (!focusTarget) return;
    const t = setTimeout(() => {
      const ref = { tea: teaRef, temperature: tempRef, shake: shakeRef, ice: iceRef, alert: alertRef }[focusTarget.group];
      if (ref.current) AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [focusTarget]);

  const focus = (group: FocusGroup) => setFocusTarget((f) => ({ group, n: (f?.n ?? 0) + 1 }));

  const items = menu.kind === 'ready' ? menu.items : [];
  const flavors = useMemo(() => items.filter((m) => m.kind === 'tea_flavor'), [items]);
  const temperatures = useMemo(() => items.filter((m) => m.kind === 'tea_temperature'), [items]);
  const shakes = useMemo(() => items.filter((m) => m.kind === 'shake'), [items]);
  // 10 (D-68): ice is offered while the menu holds an ice item; then a choice is required.
  const ices = useMemo(() => items.filter((m) => m.kind === 'shake_ice'), [items]);
  const iceOffered = ices.length > 0;
  const menuComplete = flavors.length > 0 && temperatures.length > 0 && shakes.length > 0;

  // Effective choices: a choice no longer on the menu drops out (04 `pickIn`).
  const pickIn = (list: readonly MenuItem[], chosen: string | null) => (chosen !== null && list.some((i) => i.id === chosen) ? chosen : null);
  const surprise = flavor === SURPRISE;
  const flavorId = surprise ? null : pickIn(flavors, flavor);
  const teaChoice = surprise ? SURPRISE : flavorId;
  const temperatureId = pickIn(temperatures, temperature);
  const shakeId = pickIn(shakes, shake);
  const iceId = pickIn(ices, ice);
  const iceMissing = iceOffered && iceId === null;
  const complete = teaChoice !== null && temperatureId !== null && shakeId !== null && !iceMissing;
  /** First incomplete group in visual order: tea → temperature → shake → ice. */
  const firstMissing = (): FocusGroup =>
    teaChoice === null ? 'tea' : temperatureId === null ? 'temperature' : shakeId === null || !iceMissing ? 'shake' : 'ice';
  const busy = phase === 'sending';
  const locked = phase !== 'choose';

  const handle = (outcome: QueueActionOutcome) => {
    if (!mounted.current) return;
    if (outcome.kind === 'ok') {
      answered.current = true;
      const r = readResult(outcome.body);
      if (!r) {
        // A 2xx the app cannot read: show nothing as created, offer no resend; the Queue notice covers it on close.
        setPhaseBoth('unreadable');
        setAlert(UNREADABLE);
        focus('alert');
        return;
      }
      callbacks.current.onCreated?.({ visitId: r.visitId, tokenNo: r.tokenNo });
      setResult(r);
      setPhaseBoth('result');
      Vibration.vibrate(40);
      return;
    }
    if (outcome.kind === 'no_answer' || outcome.kind === 'idle') {
      if (answered.current) {
        // Defence in depth: nothing may be resent after a definite answer.
        setPhaseBoth('unreadable');
        setAlert(UNREADABLE);
        focus('alert');
        return;
      }
      setPhaseBoth('no_answer');
      setAlert(NO_ANSWER);
      focus('alert');
      return;
    }
    const code = outcome.code;
    setPhaseBoth('choose');
    if (ACCESS_CODES.has(code)) {
      setAlert(null);
      callbacks.current.onAccess(code as AccessCode);
      return;
    }
    if (code === 'shake_required') {
      setAlert(null);
      setShakeError(true);
      focus('shake');
      return;
    }
    setAlert(refusalText(code));
    if (code === 'invalid_order' && !complete) {
      focus(firstMissing());
    } else {
      focus('alert');
    }
    if (code === 'menu_item_unavailable') {
      fetchMenu(centerId)
        .then((fresh) => {
          if (mounted.current) setMenu({ kind: 'ready', items: fresh });
        })
        .catch(() => {
          // Keep the menu on screen; the server re-checks every item on the next press.
        });
    }
  };

  const submit = async () => {
    if (phaseRef.current !== 'choose' || !online || menu.kind !== 'ready' || !menuComplete) return;
    const missingTea = teaChoice === null;
    setTeaError(missingTea);
    setTemperatureError(temperatureId === null);
    setShakeError(shakeId === null);
    setIceError(iceMissing);
    setAlert(null);
    const selection = { teaFlavorId: flavorId, surprise, temperatureId, shakeId };
    if (missingTea || temperatureId === null || shakeId === null || iceMissing || validateOrderSelection(selection) !== null) {
      focus(firstMissing());
      return;
    }
    // Every key is always sent (D-48 hash rule); `teaFlavorId` is null with "Surprise me".
    const request: QueueActionRequest = {
      action: 'guest',
      centerId,
      teaFlavorId: flavorId,
      surprise,
      temperatureId,
      shakeId,
      iceId: iceOffered ? iceId : null,
    };
    lastRequest.current = request;
    answered.current = false;
    setPhaseBoth('sending');
    let outcome: QueueActionOutcome;
    try {
      outcome = await actions.send(CARD_KEY, request);
    } catch {
      // uuid.v4 can throw synchronously: nothing was sent.
      outcome = { kind: 'no_answer' };
    }
    handle(outcome);
  };

  const tryAgain = async () => {
    if (phaseRef.current !== 'no_answer' || !online || answered.current) return;
    setPhaseBoth('sending');
    let outcome: QueueActionOutcome;
    try {
      outcome = await actions.retry(CARD_KEY);
      // Nothing frozen (the first press never left the device): send the same, still-locked choices. Never after a
      // definite answer (a new key could duplicate the guest, N-1); `handle` then shows the unreadable state.
      if (outcome.kind === 'idle' && lastRequest.current && !answered.current) outcome = await actions.send(CARD_KEY, lastRequest.current);
    } catch {
      outcome = { kind: 'no_answer' };
    }
    handle(outcome);
  };

  const changeDrinks = () => {
    if (phaseRef.current !== 'no_answer') return;
    actions.drop(CARD_KEY);
    setAlert(null);
    setPhaseBoth('choose');
  };

  // Close, hardware back, scrim (BottomSheet; ignored while busy), "Cancel" and "Done".
  const leave = () => {
    const p = phaseRef.current;
    if (p === 'sending' || left.current) return;
    left.current = true;
    if (p === 'result' && result) {
      callbacks.current.onAdded({ visitId: result.visitId, tokenNo: result.tokenNo });
      return;
    }
    actions.drop(CARD_KEY);
    callbacks.current.onClose({ unconfirmed: p === 'no_answer' || p === 'unreadable' });
  };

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

  let content;
  if (phase === 'result' && result) {
    content = <ResultView result={result} onDone={leave} />;
  } else {
    let body;
    if (menu.kind === 'ready' && !menuComplete) {
      body = (
        <View style={s.dashed}>
          <Text style={s.cardText}>{`${centerName} hasn't set up its drink menu yet. Ask your center admin.`}</Text>
        </View>
      );
    } else if (menu.kind === 'ready') {
      const teaOptions: ChoiceOption[] = [
        ...flavors.map((f) => ({ id: f.id, label: f.label })),
        { id: SURPRISE, label: 'Surprise me', sub: 'We pick a flavor for you', accessibilityLabel: 'Surprise me, we pick a tea flavor for you' },
      ];
      const teaName = surprise ? 'Surprise me' : (flavors.find((f) => f.id === flavorId)?.label ?? '');
      const tempName = temperatures.find((t) => t.id === temperatureId)?.label ?? '';
      const shakeName = shakes.find((m) => m.id === shakeId)?.label ?? '';
      const iceName = ices.find((m) => m.id === iceId)?.label ?? '';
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
            options={temperatures.map((t) => ({ id: t.id, label: t.label }))}
            selectedId={temperatureId}
            onSelect={pickTemperature}
            disabled={locked}
            layout="row"
            error={temperatureError ? NEED_TEMPERATURE : null}
          />
          <ChoiceGroup
            ref={shakeRef}
            label="Shake"
            options={shakes.map((m) => ({ id: m.id, label: m.label }))}
            selectedId={shakeId}
            onSelect={pickShake}
            disabled={locked}
            error={shakeError ? NEED_SHAKE : null}
          />
          {iceOffered ? (
            <ChoiceGroup
              ref={iceRef}
              label="Shake ice"
              options={ices.map((m) => ({ id: m.id, label: m.label }))}
              selectedId={iceId}
              onSelect={pickIce}
              disabled={locked}
              layout="row"
              error={iceError ? NEED_ICE : null}
              testID="guest-ice-group"
              errorTestID="guest-ice-error"
            />
          ) : null}
          <View style={s.card}>
            {complete ? (
              <>
                <Text style={s.summaryLine}>{`${teaName} · ${tempName} — tea`}</Text>
                <Text style={s.summaryLine}>{iceOffered ? `${shakeName} · ${iceName} — shake` : `${shakeName} — shake`}</Text>
                <View style={s.divider} />
                <Text style={s.cardText}>{PAYS}</Text>
              </>
            ) : (
              <Text style={s.summaryMuted}>
                {teaChoice === null || shakeId === null
                  ? NEED_BOTH_SUMMARY
                  : temperatureId === null
                    ? NEED_TEMPERATURE_SUMMARY
                    : NEED_ICE_SUMMARY}
              </Text>
            )}
          </View>
          {phase === 'unreadable' ? (
            <View style={s.alert}>
              {/* Focused once when it appears, not a live region. No footer control: only the header Close (§B4). */}
              <ErrorLine text={alert ?? UNREADABLE} live={false} textRef={alertRef} />
            </View>
          ) : phase === 'no_answer' ? (
            <View style={s.alert}>
              {/* Focused when it appears, so not a live region too (§B0 6). */}
              <ErrorLine text={alert ?? NO_ANSWER} live={false} textRef={alertRef} />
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
              {!online ? <Text style={s.reason}>{OFFLINE_LINE}</Text> : null}
              <Pressable
                testID="guest-change-drinks"
                accessibilityRole="button"
                accessibilityLabel="Change drinks"
                onPress={changeDrinks}
                style={s.secondary}
              >
                <Text style={s.secondaryText}>Change drinks</Text>
              </Pressable>
            </View>
          ) : (
            <>
              {alert ? <ErrorLine text={alert} live={false} textRef={alertRef} /> : null}
              <Pressable
                testID="guest-submit"
                accessibilityRole="button"
                accessibilityLabel={busy ? 'Adding…' : 'Add guest visit'}
                accessibilityState={{ disabled: busy || !online, busy }}
                disabled={busy || !online}
                onPress={() => void submit()}
                style={[s.primary, busy || !online ? s.primaryDisabled : null]}
              >
                {busy ? (
                  <View style={s.busyRow}>
                    <ActivityIndicator color={colors.ink} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()} />
                    <Text style={[s.primaryText, s.primaryTextDisabled]}>Adding…</Text>
                  </View>
                ) : (
                  <Text style={[s.primaryText, !online ? s.primaryTextDisabled : null]}>Add guest visit</Text>
                )}
              </Pressable>
              {!online && !busy ? <Text style={s.reason}>{OFFLINE_LINE}</Text> : null}
            </>
          )}
        </>
      );
    } else if (menu.kind === 'failed') {
      body = <MenuFailed key={menu.n} onRetry={() => void loadMenu()} />;
    } else if (menu.kind === 'loading') {
      body = <Text style={s.muted}>{LOADING}</Text>;
    } else {
      body = <Text style={s.muted}>{OFFLINE_LINE}</Text>;
    }
    content = (
      <>
        <Text style={s.cardText}>{INTRO}</Text>
        {body}
        {phase === 'unreadable' ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={leave}
            style={s.secondary}
          >
            <Text style={[s.secondaryText, busy ? s.secondaryTextBusy : null]}>Cancel</Text>
          </Pressable>
        )}
      </>
    );
  }

  return (
    <BottomSheet visible title={phase === 'result' ? TITLE_DONE : TITLE} onClose={leave} busy={busy}>
      <View testID="guest-sheet" style={s.root}>
        {!online && phase !== 'result' ? <OfflineBanner /> : null}
        {content}
      </View>
    </BottomSheet>
  );
}

function ResultView({ result, onDone }: { result: Result; onDone(): void }) {
  const tokenRef = useRef<ComponentRef<typeof View> | null>(null);
  // The token block gets focus once (no live region, §B2.5).
  useEffect(() => {
    const t = setTimeout(() => {
      if (tokenRef.current) AccessibilityInfo.sendAccessibilityEvent(tokenRef.current, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, []);
  const token = formatToken(result.tokenNo);
  return (
    <>
      <View ref={tokenRef} testID="guest-token" accessible accessibilityLabel={`Guest token ${token.split('').join(' ')}`} style={s.tokenBlock}>
        <Text style={s.tokenEyebrow}>GUEST TOKEN</Text>
        <Text style={s.tokenDigits} maxFontSizeMultiplier={1.5}>
          {token}
        </Text>
      </View>
      <Text style={s.cardText}>{READ_OUT}</Text>
      <Text style={s.reason}>{result.orderLine}</Text>
      <Pressable testID="guest-done" accessibilityRole="button" accessibilityLabel="Done" onPress={onDone} style={s.primary}>
        <Text style={s.primaryText}>Done</Text>
      </Pressable>
    </>
  );
}

function MenuFailed({ onRetry }: { onRetry(): void }) {
  const ref = useRef<ComponentRef<typeof Text> | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      if (ref.current) AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <View style={s.alert}>
      <ErrorLine text={MENU_FAILED} live={false} textRef={ref} />
      <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={onRetry} style={s.retry}>
        <Text style={s.secondaryText}>Try again</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  root: { gap: 16 },
  cardText: { color: colors.ink, fontSize: 16 },
  muted: { color: colors.muted, fontSize: 16 },
  reason: { color: colors.muted, fontSize: 14 },
  card: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 24, gap: 8 },
  dashed: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 2, borderStyle: 'dashed', borderColor: colors.line, padding: 24 },
  summaryLine: { color: colors.ink, fontSize: 16, fontWeight: '600' },
  summaryMuted: { color: colors.muted, fontSize: 16 },
  divider: { height: 1, backgroundColor: colors.line },
  alert: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 12 },
  primary: {
    minHeight: 56,
    borderRadius: radius.input,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 12,
  },
  // Disabled (ui-reference "Disabled"): line fill + ink text, never an opacity fade.
  primaryDisabled: { backgroundColor: colors.line },
  primaryTextDisabled: { color: colors.ink },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16, textAlign: 'center' },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, alignSelf: 'stretch' },
  secondaryText: { color: colors.green, fontWeight: '600', fontSize: 16, textAlign: 'center' },
  secondaryTextBusy: { color: colors.muted },
  retry: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  tokenBlock: { backgroundColor: colors.mint, borderRadius: radius.card, padding: 24, alignItems: 'center', gap: 4 },
  tokenEyebrow: { color: colors.ink, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  tokenDigits: { color: colors.ink, fontSize: 64, fontWeight: '700', fontVariant: ['tabular-nums'] },
});
