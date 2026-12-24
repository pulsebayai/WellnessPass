import { errorCopy, formatToken, shakesLeftText } from '@wp/domain';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { fetchMenu } from '../../lib/menu';
import type { MenuItem, MyMembership, MyVisit } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';
import { useMemberCenter } from '../../lib/useMemberCenter';
import { useOnline } from '../../lib/useOnline';
import { fetchActiveVisit } from '../../lib/visits';
import { loadMemberships } from '../../lib/wallet';
import { ErrorLine } from '../ErrorLine';
import { OfflineBanner } from '../OfflineBanner';
import { StatusBadge } from '../StatusBadge';
import { TryAgain } from '../TryAgain';
import { CheckInBlocked } from './CheckInBlocked';

type Props = {
  /** Slug from the scanned center link (route param). Absent never matches a membership. */
  slug: string | undefined;
  userId: string;
  /** Header "Back" / "Back to home": back to the wallet. */
  onClose: () => void;
  /** "Not this center? Scan again" / "Scan again": back to the scanner; absent → not shown (14: web has no scanner). */
  onScanAgain?: () => void;
  /** "Continue": Order with the matched membership, its prefetched menu and every own membership read. */
  onContinue: (next: { membership: MyMembership; menu: MenuItem[]; memberships: MyMembership[] }) => void;
  /** Own active visit at the scanned center (§7d): its status screen with the notice. */
  onActiveVisit: (next: { visit: MyVisit; notice: string }) => void;
};

// Confirm center (UX §4; R-1). Decides only from the member's own reads: `my_memberships` (slug ↔ `center_slug`),
// then for the matched center its active visit and active menu, both read before the screen shows. No server call
// decides the center and nothing here writes (the wallet's selected center changes only after an accepted order).

type State =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'not_yours' }
  | { kind: 'blocked'; reason: 'membership_paused' | 'no_credits'; membership: MyMembership }
  | { kind: 'visit' }
  | { kind: 'ready'; membership: MyMembership; menu: MenuItem[] };

// react-native's exports are lazy getters: resolving these at module load keeps the first render light.
const Scroll = ScrollView;
const Spinner = ActivityIndicator;

const FINDING = 'Finding your center…';
const FOCUS_DELAY_MS = 300;

/** Exact slug match; an absent or empty slug on either side never matches (undefined never equals undefined). */
function matchSlug(rows: readonly MyMembership[], slug: string | undefined): MyMembership | null {
  if (typeof slug !== 'string' || slug.length === 0) return null;
  return rows.find((m) => typeof m.center_slug === 'string' && m.center_slug.length > 0 && m.center_slug === slug) ?? null;
}

export function ConfirmCenterScreen({ slug, userId, onClose, onScanAgain, onContinue, onActiveVisit }: Props) {
  const online = useOnline();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [memberships, setMemberships] = useState<MyMembership[]>([]);
  const { selected } = useMemberCenter(userId, memberships);
  const stateRef = useRef(state);
  stateRef.current = state;
  const requestId = useRef(0);
  const mounted = useRef(true);
  const visitSent = useRef(false);
  const nameRef = useRef<ComponentRef<typeof Text> | null>(null);
  const loadingRef = useRef<ComponentRef<typeof View> | null>(null);
  const errorRef = useRef<ComponentRef<typeof Text> | null>(null);
  const offlineRef = useRef<ComponentRef<typeof Text> | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    const live = () => mounted.current && requestId.current === id;
    setState({ kind: 'loading' });
    try {
      const rows = await loadMemberships();
      if (!live()) return;
      setMemberships(rows);
      const membership = matchSlug(rows, slug);
      if (!membership) {
        setState({ kind: 'not_yours' });
        return;
      }
      const visit = await fetchActiveVisit(membership.center_id);
      if (!live()) return;
      if (visit) {
        setState({ kind: 'visit' });
        if (!visitSent.current) {
          visitSent.current = true;
          onActiveVisit({
            visit,
            notice: errorCopy('active_visit_exists', {
              surface: 'checkin',
              center: visit.center_name || membership.center_name,
              token: formatToken(visit.token_no),
            }),
          });
        }
        return;
      }
      if (membership.status === 'paused' || membership.balance <= 0) {
        setState({
          kind: 'blocked',
          reason: membership.status === 'paused' ? 'membership_paused' : 'no_credits',
          membership,
        });
        return;
      }
      const menu = await fetchMenu(membership.center_id);
      if (!live()) return;
      setState({ kind: 'ready', membership, menu });
    } catch {
      if (live()) setState({ kind: 'error' });
    }
  }, [slug, onActiveVisit]);

  // First read when online; on reconnect, read again by itself while nothing has been decided (no rescan).
  const loadRef = useRef(load);
  loadRef.current = load;
  const started = useRef(false);
  useEffect(() => {
    if (!online) return;
    const k = stateRef.current.kind;
    if (!started.current || k === 'error' || k === 'loading') {
      started.current = true;
      void loadRef.current();
    }
  }, [online]);

  // Focus target (UX §0 items 9.4, 9.5): the center name on success, else the loading, error or offline text that
  // replaced the content; once per change of what is shown, nothing announced.
  const shown: 'ready' | 'offline' | 'error' | 'loading' | null =
    state.kind === 'ready'
      ? 'ready'
      : state.kind === 'loading' || state.kind === 'error'
        ? !online
          ? 'offline'
          : state.kind
        : null;
  useEffect(() => {
    if (shown === null) return;
    const t = setTimeout(() => {
      const ref = { ready: nameRef, offline: offlineRef, error: errorRef, loading: loadingRef }[shown];
      const node = ref.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [shown]);

  if (state.kind === 'not_yours') {
    return <CheckInBlocked reason="not_your_center" onScanAgain={onScanAgain} onClose={onClose} />;
  }
  if (state.kind === 'blocked') {
    return (
      <CheckInBlocked
        reason={state.reason}
        centerName={state.membership.center_name}
        onScanAgain={onScanAgain}
        onClose={onClose}
      />
    );
  }

  const retry = () => {
    void load();
  };

  let body;
  if (state.kind === 'ready') {
    const { membership, menu } = state;
    const center = membership.center_name;
    const different = selected !== null && selected.center_id !== membership.center_id ? selected.center_name : null;
    body = (
      <>
        <Text style={s.eyebrow}>CHECK IN AT</Text>
        <Text ref={nameRef} style={s.centerName} accessibilityRole="header">
          {center}
        </Text>
        {different !== null ? (
          <View style={s.info} accessibilityLiveRegion="polite">
            <Text style={s.infoIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>i</Text>
            <Text style={s.infoText}>{`This is a different center from the one you were viewing (${different}).`}</Text>
          </View>
        ) : null}
        <View style={s.card}>
          <Text style={s.balance}>{`${shakesLeftText(membership.balance)} at ${center}`}</Text>
          <View style={s.badge}>
            <StatusBadge status="active" />
          </View>
        </View>
        <Text style={s.line} testID="confirm-price-line" accessibilityLabel="Tea and shake combo, 1 credit">
          Tea + Shake Combo - 1 Credit
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Continue"
          onPress={() => onContinue({ membership, menu, memberships })}
          style={s.primary}
        >
          <Text style={s.primaryText}>Continue</Text>
        </Pressable>
        {onScanAgain ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Not this center? Scan again"
            onPress={onScanAgain}
            style={s.secondary}
          >
            <Text style={s.secondaryText}>Not this center? Scan again</Text>
          </Pressable>
        ) : null}
      </>
    );
  } else if (!online) {
    body = (
      <View style={s.card}>
        <Text ref={offlineRef} style={s.cardText}>
          {"You're offline. Connect to the internet to check in at this center."}
        </Text>
        <TryAgain onPress={retry} />
      </View>
    );
  } else if (state.kind === 'error') {
    body = (
      <View style={s.card}>
        <ErrorLine text="We couldn't load this center." live={false} textRef={errorRef} />
        <TryAgain onPress={retry} />
        <Pressable accessibilityRole="button" accessibilityLabel="Back to home" onPress={onClose} style={s.secondary}>
          <Text style={s.secondaryText}>Back to home</Text>
        </Pressable>
      </View>
    );
  } else {
    body = (
      <View ref={loadingRef} style={s.loading} accessible accessibilityLabel={FINDING}>
        <Spinner color={colors.green} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()} />
        <Text style={s.loadingText}>{FINDING}</Text>
      </View>
    );
  }

  return (
    <Scroll style={s.screen} contentContainerStyle={s.content}>
      {!online ? <OfflineBanner /> : null}
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onClose} style={s.headerButton}>
          <Text style={s.headerText}>Back</Text>
        </Pressable>
      </View>
      {body}
    </Scroll>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: 24, paddingTop: 48, gap: 16 },
  header: { flexDirection: 'row' },
  headerButton: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  headerText: { color: colors.green, fontWeight: '600', fontSize: 16 },
  eyebrow: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  centerName: { color: colors.ink, fontSize: 28, fontWeight: '600' },
  info: { flexDirection: 'row', gap: 8, backgroundColor: colors.mint, borderRadius: radius.input, padding: 16 },
  infoIcon: { color: colors.ink, fontWeight: '700' },
  infoText: { flex: 1, color: colors.ink, fontSize: 16 },
  card: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 24, gap: 12 },
  badge: { alignSelf: 'flex-start' },
  balance: { color: colors.ink, fontSize: 20, fontWeight: '600' },
  cardText: { color: colors.ink, fontSize: 16 },
  line: { color: colors.ink, fontSize: 16 },
  loading: { minHeight: 160, alignItems: 'center', justifyContent: 'center', gap: 12 },
  loadingText: { color: colors.muted, fontSize: 16 },
  primary: {
    minHeight: 52,
    borderRadius: radius.input,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 12,
  },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16, textAlign: 'center' },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, alignSelf: 'stretch' },
  secondaryText: { color: colors.green, fontWeight: '600', fontSize: 16, textAlign: 'center' },
});
