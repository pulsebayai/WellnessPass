import { shakesLeftText } from '@wp/domain';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { LedgerRow, MyMembership, MyVisit } from '../lib/supabase';
import { useNavGuard } from '../lib/navGuard';
import { colors, radius } from '../lib/theme';
import { webHeadingProps, webHiddenProps } from '../lib/webProps';
import { useMemberCenter } from '../lib/useMemberCenter';
import { loadHistory } from '../lib/wallet';
import { ActiveVisitRow } from './ActiveVisitRow';
import { CenterSwitcher } from './CenterSwitcher';
import { ErrorLine } from './ErrorLine';
import { LedgerList } from './LedgerList';
import { OfflineBanner } from './OfflineBanner';
import { StatusBadge } from './StatusBadge';
import { TryAgain } from './TryAgain';
import { NativeOnly } from './web/NativeOnly';
import { WebCheckinHint } from './web/WebCheckinHint';
import { WebRefreshButton } from './web/WebRefreshButton';

type Props = {
  userId: string;
  displayName: string;
  /** `my_memberships` rows read by the parent. */
  memberships: readonly MyMembership[];
  online: boolean;
  /** Ask the parent to re-read `my_memberships` (Try again, pull-to-refresh). */
  onRefresh: () => void | Promise<void>;
  onSignOut: () => void;
  /** Staff in member view (UX §9c): header pill "Member view" + a "Staff view" button that calls this. */
  onStaffView?: () => void;
  /** One-time notice from the parent (02 §6 "Your staff access has ended…", UX §9c). */
  notice?: string | null;
  onDismissNotice?: () => void;
  /** Dev/staging Sentry test button (01 AC-15), as on the member shell. */
  onTestError?: () => void;
  /** The parent's `my_memberships` read failed: credits error card, no numbers (§9a "Error while online"). */
  membershipsError?: boolean;
  /** Changes with every parent re-read (start, foreground, reconnect): re-read the first history page. */
  refreshKey?: number;
  /** 04: the member's active `my_visits` rows (any center), read by the parent; the selected center's shows as a row. */
  activeVisits?: readonly MyVisit[];
};

// Member wallet (UX §9a). One center at a time (`useMemberCenter`, a device UI preference, never sent to the
// server); history is read here through `lib/wallet`. Nothing is cached: offline or a failed read replaces the
// hero and history, so no number from an earlier read stays on screen (owner cut).

// Same page size as `loadHistory` (a full page means older entries may exist).
const PAGE_SIZE = 20;

const NO_VISITS: readonly MyVisit[] = [];

type History =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ok'; rows: LedgerRow[]; hasMore: boolean; page: 'idle' | 'loading' | 'error' };

export function MemberWallet({
  userId,
  displayName,
  memberships,
  online,
  onRefresh,
  onSignOut,
  onStaffView,
  notice: parentNotice,
  onDismissNotice,
  onTestError,
  membershipsError = false,
  refreshKey,
  activeVisits = NO_VISITS,
}: Props) {
  const { selected, select } = useMemberCenter(userId, memberships);
  // Check in pushes once until the wallet regains focus (B10b I-2; the home route's guard when provided).
  const nav = useNavGuard();
  const centerId = selected?.center_id ?? null;
  const centerName = selected?.center_name ?? '';
  // 04 UX §1: one row for the active visit at the selected center (a visit elsewhere shows when that center is selected).
  const activeVisit = centerId ? (activeVisits.find((v) => v.center_id === centerId && v.is_current_day !== false) ?? null) : null;

  const [history, setHistory] = useState<History>({ state: 'loading' });
  const [reload, setReload] = useState(0);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef(0);
  const centerNameRef = useRef<ComponentRef<typeof Text>>(null);
  // Last center shown on this screen: names the offline card after a failed memberships read (§12 `wallet.offline`).
  const lastCenterName = useRef('');
  if (selected) lastCenterName.current = selected.center_name;

  // First page: on center change, on (re)connect and on Try again / refresh.
  useEffect(() => {
    const id = ++request.current;
    if (!centerId) return;
    if (!online) {
      setHistory({ state: 'loading' });
      return;
    }
    setHistory({ state: 'loading' });
    loadHistory(centerId).then(
      (rows) => {
        if (request.current === id) setHistory({ state: 'ok', rows, hasMore: rows.length === PAGE_SIZE, page: 'idle' });
      },
      () => {
        if (request.current === id) setHistory({ state: 'error' });
      },
    );
  }, [centerId, online, reload, refreshKey]);

  // Stale center (D-40): the center shown before is no longer readable → notice naming both centers.
  const shown = useRef<{ id: string; name: string } | null>(null);
  useEffect(() => {
    const prev = shown.current;
    if (prev && selected && prev.id !== selected.center_id && !memberships.some((m) => m.center_id === prev.id)) {
      setNotice(`${prev.name} isn't available right now. Showing ${selected.center_name}.`);
    }
    shown.current = selected ? { id: selected.center_id, name: selected.center_name } : null;
  }, [selected, memberships]);

  const showMore = useCallback(() => {
    if (history.state !== 'ok' || history.page === 'loading' || !centerId) return;
    const last = history.rows[history.rows.length - 1];
    if (!last) return;
    const id = request.current;
    setHistory({ ...history, page: 'loading' });
    loadHistory(centerId, { createdAt: last.created_at, id: last.id }).then(
      (rows) => {
        if (request.current !== id) return;
        setHistory((h) =>
          h.state === 'ok'
            ? { state: 'ok', rows: [...h.rows, ...rows], hasMore: rows.length === PAGE_SIZE, page: 'idle' }
            : h,
        );
      },
      () => {
        if (request.current !== id) return;
        setHistory((h) => (h.state === 'ok' ? { ...h, page: 'error' } : h));
      },
    );
  }, [history, centerId]);

  const retry = useCallback(() => {
    void onRefresh();
    setReload((n) => n + 1);
  }, [onRefresh]);

  const pullToRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
      setReload((n) => n + 1);
    }
  }, [onRefresh]);

  const chooseCenter = useCallback(
    (id: string) => {
      setSwitcherOpen(false);
      void select(id);
    },
    [select],
  );

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={s.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={pullToRefresh}
          accessibilityLabel="Refresh credits"
          colors={[colors.green]}
          tintColor={colors.green}
        />
      }
    >
      {!online && <OfflineBanner />}
      <View style={s.header}>
        <View style={s.brandRow}>
          <Text style={s.brand}>WELLNESS PASS</Text>
          {onStaffView ? <Text style={s.pill}>Member view</Text> : null}
        </View>
        {onStaffView ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Staff view" onPress={onStaffView} style={s.signOut}>
            <Text style={s.signOutText}>Staff view</Text>
          </Pressable>
        ) : null}
        <Pressable testID="signout-button" accessibilityRole="button" accessibilityLabel="Sign out" onPress={onSignOut} style={s.signOut}>
          <Text style={s.signOutText}>Sign out</Text>
        </Pressable>
        <WebRefreshButton label="Refresh credits" onPress={() => void onRefresh()} />
      </View>
      <Text style={s.greeting} accessibilityRole="header">Hello, {displayName}</Text>

      {parentNotice ? (
        <View style={s.notice} accessibilityLiveRegion="polite">
          <View style={s.noticeRow}>
            <Text style={s.noticeIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>i</Text>
            <Text style={s.noticeText}>{parentNotice}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={onDismissNotice} style={s.dismiss}>
            <Text style={s.dismissText}>Dismiss</Text>
          </Pressable>
        </View>
      ) : null}

      {notice ? (
        <View style={s.notice} accessibilityLiveRegion="polite">
          <View style={s.noticeRow}>
            <Text style={s.noticeIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>i</Text>
            <Text style={s.noticeText}>{notice}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={() => setNotice(null)} style={s.dismiss}>
            <Text style={s.dismissText}>Dismiss</Text>
          </Pressable>
        </View>
      ) : null}

      {membershipsError && !online ? (
        <View style={s.card}>
          <Text style={s.cardText}>
            {`You're offline. Your credits at ${lastCenterName.current || 'your center'} show again when you're back online.`}
          </Text>
          <TryAgain onPress={retry} />
        </View>
      ) : membershipsError ? (
        <View style={s.card}>
          <ErrorLine text="We couldn't load your credits." />
          <TryAgain onPress={retry} />
        </View>
      ) : memberships.length === 0 ? (
        <View style={s.dashed}>
          <Text style={s.emptyTitle}>No center yet</Text>
          <Text style={s.emptyBody}>Your center admin will add you to a center.</Text>
        </View>
      ) : (
        <>
          <View style={s.centerRow}>
            <Text style={s.eyebrow}>YOUR CENTER</Text>
            {selected ? (
              <>
                <Text ref={centerNameRef} style={s.centerName}>{centerName}</Text>
                {selected.center_location ? <Text style={s.location}>{selected.center_location}</Text> : null}
                {memberships.length >= 2 && online ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Change center, current ${centerName}`}
                    onPress={() => setSwitcherOpen(true)}
                    style={s.change}
                  >
                    <Text style={s.changeText}>Change center</Text>
                  </Pressable>
                ) : null}
              </>
            ) : null}
            <Text style={s.separate}>Credits are kept separately at each center.</Text>
          </View>

          {activeVisit ? <ActiveVisitRow visit={activeVisit} /> : null}
          <NativeOnly>
            <View style={s.checkIn}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Check in, scan the QR code at your center"
                accessibilityState={{ disabled: !online }}
                disabled={!online}
                onPress={() => nav.push('/scan')}
                style={[s.checkInButton, !online ? s.checkInDisabled : null]}
              >
                <Text style={[s.checkInText, !online ? s.checkInTextDisabled : null]}>Check in</Text>
              </Pressable>
              <Text style={online ? s.checkInSub : s.checkInReason}>
                {online ? "Scan the QR code at your center's counter." : 'Connect to the internet to check in.'}
              </Text>
            </View>
          </NativeOnly>
          <WebCheckinHint />

          {!online ? (
            <View style={s.card}>
              <Text style={s.cardText}>{`You're offline. Your credits at ${centerName} show again when you're back online.`}</Text>
              <TryAgain onPress={retry} />
            </View>
          ) : !selected || history.state === 'loading' ? (
            <View style={s.loading}>
              <ActivityIndicator accessibilityLabel="Loading your credits" color={colors.green} />
            </View>
          ) : history.state === 'error' ? (
            <View style={s.card}>
              <ErrorLine text="We couldn't load your credits." />
              <TryAgain onPress={retry} />
            </View>
          ) : (
            <>
              <View
                style={s.hero}
                accessible
                accessibilityLabel={`${shakesLeftText(selected.balance)} at ${centerName}`}
              >
                <Text style={s.heroEyebrow}>{`SHAKES LEFT AT ${centerName.toUpperCase()}`}</Text>
                <Text style={s.heroNumber}>{String(selected.balance)}</Text>
                <Text style={s.heroUnit}>{selected.balance === 1 ? 'shake left' : 'shakes left'}</Text>
                <Text style={s.heroSmall} testID="wallet-price-line">Tea + Shake Combo - 1 Credit</Text>
              </View>
              {selected.balance === 0 ? (
                <Text style={s.zero}>{`Ask ${centerName} to add credits when you buy your next plan.`}</Text>
              ) : null}

              <View style={s.status}>
                {selected.status === 'paused' ? (
                  <>
                    <StatusBadge status="paused" label={`Paused at ${centerName}`} />
                    <Text style={s.statusText}>
                      {"You can't order here until your center resumes your membership. Your credits are kept."}
                    </Text>
                  </>
                ) : (
                  <StatusBadge status="active" />
                )}
              </View>

              <Text style={s.historyHeader} accessibilityRole="header" {...webHeadingProps(2)}>{`History at ${centerName}`}</Text>
              {history.rows.length === 0 ? (
                <View style={s.dashed}>
                  <Text style={s.emptyBody}>
                    {`No credit history at ${centerName} yet. It appears here when your center records your plan.`}
                  </Text>
                </View>
              ) : (
                <LedgerList
                  rows={history.rows}
                  hasMore={history.hasMore && history.page === 'idle'}
                  onShowMore={showMore}
                />
              )}
              {history.page === 'loading' ? (
                <ActivityIndicator accessibilityLabel="Loading more history" color={colors.green} />
              ) : null}
              {history.page === 'error' ? (
                <View style={s.pageError}>
                  <ErrorLine text="We couldn't load more history." />
                  <TryAgain onPress={showMore} />
                </View>
              ) : null}
            </>
          )}
        </>
      )}

      {switcherOpen ? (
        <CenterSwitcher
          visible
          memberships={memberships}
          selectedCenterId={centerId}
          onSelect={chooseCenter}
          onClose={() => setSwitcherOpen(false)}
          focusRef={centerNameRef}
        />
      ) : null}
      {onTestError ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Send test error to Sentry" onPress={onTestError} style={s.debug}>
          <Text style={s.debugText}>Send test error to Sentry (dev only)</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: 24, paddingTop: 56 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 },
  brandRow: { flex: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  brand: { color: colors.green, fontWeight: '700', letterSpacing: 2, fontSize: 12 },
  pill: { color: colors.ink, backgroundColor: colors.mint, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, fontSize: 12, fontWeight: '600', overflow: 'hidden' },
  signOut: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  signOutText: { color: colors.green, fontWeight: '600' },
  greeting: { color: colors.ink, fontSize: 28, fontWeight: '600', marginBottom: 16 },
  notice: { backgroundColor: colors.mint, borderRadius: radius.input, padding: 16, marginBottom: 16 },
  noticeRow: { flexDirection: 'row', gap: 8 },
  noticeIcon: { color: colors.ink, fontWeight: '700' },
  noticeText: { flex: 1, color: colors.ink, fontSize: 16 },
  dismiss: { alignSelf: 'flex-end', minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  dismissText: { color: colors.green, fontWeight: '600' },
  centerRow: { marginBottom: 16 },
  eyebrow: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1, marginBottom: 4 },
  centerName: { color: colors.ink, fontSize: 20, fontWeight: '600' },
  location: { color: colors.muted, fontSize: 14, marginTop: 2 },
  change: { alignSelf: 'flex-start', minHeight: 48, justifyContent: 'center', paddingHorizontal: 0 },
  changeText: { color: colors.green, fontWeight: '600', fontSize: 16 },
  separate: { color: colors.muted, fontSize: 14, marginTop: 4 },
  loading: { minHeight: 160, alignItems: 'center', justifyContent: 'center' },
  hero: { backgroundColor: colors.green, borderRadius: radius.card, padding: 24, marginBottom: 12 },
  heroEyebrow: { color: colors.paper, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  heroNumber: { color: colors.paper, fontSize: 40, fontWeight: '700', marginTop: 8 },
  heroUnit: { color: colors.paper, fontSize: 18, fontWeight: '600' },
  heroSmall: { color: colors.paper, fontSize: 14, marginTop: 8 },
  zero: { color: colors.ink, fontSize: 16, marginBottom: 12 },
  status: { alignItems: 'flex-start', gap: 6, marginBottom: 24 },
  statusText: { color: colors.ink, fontSize: 16 },
  historyHeader: { color: colors.ink, fontSize: 20, fontWeight: '600', marginBottom: 12 },
  dashed: { borderWidth: 1, borderStyle: 'dashed', borderColor: colors.line, borderRadius: radius.card, backgroundColor: colors.paper, padding: 24 },
  emptyTitle: { color: colors.ink, fontSize: 20, fontWeight: '600', marginBottom: 6 },
  emptyBody: { color: colors.muted, fontSize: 16 },
  card: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 24, gap: 16 },
  cardText: { color: colors.ink, fontSize: 16 },
  checkIn: { marginBottom: 16, gap: 6 },
  checkInButton: {
    minHeight: 52, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 24, paddingVertical: 12,
  },
  // Disabled (04 UX §0 item 9.6, ui-reference "Disabled"): line fill + ink text (9.87:1), no opacity fade.
  checkInDisabled: { backgroundColor: colors.line },
  checkInText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
  checkInTextDisabled: { color: colors.ink },
  checkInSub: { color: colors.muted, fontSize: 14 },
  checkInReason: { color: colors.muted, fontSize: 14, fontWeight: '600' },
  pageError: { gap: 12, marginTop: 8 },
  debug: { marginTop: 32, minHeight: 48, justifyContent: 'center' },
  debugText: { color: colors.muted, textDecorationLine: 'underline' },
});
