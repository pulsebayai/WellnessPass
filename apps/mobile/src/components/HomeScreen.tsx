import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MyMembership, MyVisit } from '../lib/supabase';
import { colors, radius } from '../lib/theme';
import { webHiddenProps } from '../lib/webProps';
import { memberViewAvailable } from '../lib/useMemberCenter';
import { MemberWallet } from './MemberWallet';
import { OfflineBanner } from './OfflineBanner';
import { StaffHome, type HomeCenter } from './StaffHome';
import { WebRefreshButton } from './web/WebRefreshButton';

export type { HomeCenter } from './StaffHome';

type Props = {
  displayName: string;
  mode: 'member' | 'staff';
  centers: readonly HomeCenter[];
  onSignOut: () => void;
  onTestError?: () => void;
  /** false → "No connection" banner (and, on Staff home, the last-known-centers line). Default: online. */
  online?: boolean;
  /** One-time info on Member home after staff access ended in this run (UX §6). */
  notice?: string | null;
  onDismissNotice?: () => void;
  /** Signed-in user (key of the stored center choice); the wallet needs it. */
  userId?: string;
  /** `my_memberships` rows read with the profile and roles (03 B5). Default: none. */
  memberships?: readonly MyMembership[];
  /** Re-read profile, roles and memberships (wallet Try again, pull-to-refresh). */
  onRefresh?: () => void | Promise<void>;
  /** The last `my_memberships` read failed: the wallet shows its credits error card, Staff home hides the card. */
  membershipsError?: boolean;
  /** Changes with every account read; the wallet then re-reads its first history page. */
  refreshKey?: number;
  /** 04: the member's active visits (any center), read with every account read; shown by the wallet (UX §1). */
  activeVisits?: readonly MyVisit[];
  /** 14-B (ruling R25): web page title reporter, passed to the staff branch only; undefined on native. */
  onWebTitle?: (t: string) => void;
};

const NO_MEMBERSHIPS: readonly MyMembership[] = [];
const NO_VISITS: readonly MyVisit[] = [];
const noRefresh = () => {};

export function HomeScreen({
  displayName,
  mode,
  centers,
  onSignOut,
  onTestError,
  online = true,
  notice,
  onDismissNotice,
  userId,
  memberships = NO_MEMBERSHIPS,
  onRefresh = noRefresh,
  membershipsError = false,
  refreshKey,
  activeVisits = NO_VISITS,
  onWebTitle,
}: Props) {
  const staff = mode === 'staff';
  const hasWallet = !!userId && memberViewAvailable(memberships.length);
  const cardAvailable = hasWallet && !membershipsError;
  // Staff "Member view" (UX §9c): in memory only, so every launch starts on Staff home; never written to the device.
  const [memberView, setMemberView] = useState(false);
  useEffect(() => {
    // A failed read keeps member view open (its wallet shows the error card); a good read with 0 memberships ends it.
    if (!staff || (!membershipsError && !hasWallet)) setMemberView(false);
  }, [staff, hasWallet, membershipsError]);
  // §9d: on "No center yet", pull-to-refresh re-reads the account, so a newly attached membership shows.
  const [refreshing, setRefreshing] = useState(false);
  const pullToRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh]);

  if (userId && (staff ? memberView : hasWallet || membershipsError)) {
    return (
      <MemberWallet
        userId={userId}
        displayName={displayName}
        memberships={membershipsError ? NO_MEMBERSHIPS : memberships}
        membershipsError={membershipsError}
        refreshKey={refreshKey}
        activeVisits={activeVisits}
        online={online}
        onRefresh={onRefresh}
        onSignOut={onSignOut}
        onStaffView={staff ? () => setMemberView(false) : undefined}
        notice={staff ? null : notice}
        onDismissNotice={onDismissNotice}
        onTestError={onTestError}
      />
    );
  }
  if (staff) {
    // 05 B5 (ruling F2 (a)): the chooser or the Queue, in place; the 02 staff home (header, greeting, center cards,
    // "Queues arrive soon") is gone. Member view stays the in-memory `memberView` above.
    return (
      <StaffHome
        userId={userId ?? ''}
        displayName={displayName}
        centers={centers}
        online={online}
        onSignOut={onSignOut}
        onMemberView={cardAvailable ? () => setMemberView(true) : undefined}
        onRefresh={onRefresh}
        onTestError={onTestError}
        onWebTitle={onWebTitle}
      />
    );
  }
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
        <Text style={s.brand}>WELLNESS PASS</Text>
        <Pressable testID="signout-button" accessibilityRole="button" accessibilityLabel="Sign out" onPress={onSignOut} style={s.signOut}>
          <Text style={s.signOutText}>Sign out</Text>
        </Pressable>
        <WebRefreshButton label="Refresh credits" onPress={() => void onRefresh()} />
      </View>
      <Text style={s.greeting} accessibilityRole="header">Hello, {displayName}</Text>
      {notice ? (
        <View style={s.notice} accessibilityLiveRegion="polite">
          <View style={s.noticeRow}>
            <Text style={s.noticeIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>i</Text>
            <Text style={s.noticeText}>{notice}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={onDismissNotice} style={s.dismiss}>
            <Text style={s.dismissText}>Dismiss</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={s.empty}>
        <Text style={s.emptyTitle}>No center yet</Text>
        <Text style={s.emptyBody}>Your center admin will add you to a center.</Text>
      </View>
      {onTestError && (
        <Pressable accessibilityRole="button" accessibilityLabel="Send test error to Sentry" onPress={onTestError} style={s.debug}>
          <Text style={s.debugText}>Send test error to Sentry (dev only)</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: 24, paddingTop: 56 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 },
  brand: { color: colors.green, fontWeight: '700', letterSpacing: 2, fontSize: 12 },
  signOut: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  signOutText: { color: colors.green, fontWeight: '600' },
  greeting: { color: colors.ink, fontSize: 28, fontWeight: '600', marginBottom: 16 },
  notice: { backgroundColor: colors.mint, borderRadius: radius.input, padding: 16, marginBottom: 16 },
  noticeRow: { flexDirection: 'row', gap: 8 },
  noticeIcon: { color: colors.ink, fontWeight: '700' },
  noticeText: { flex: 1, color: colors.ink, fontSize: 16 },
  dismiss: { alignSelf: 'flex-end', minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  dismissText: { color: colors.green, fontWeight: '600' },
  empty: { borderWidth: 1, borderStyle: 'dashed', borderColor: colors.line, borderRadius: radius.card, backgroundColor: colors.paper, padding: 24 },
  emptyTitle: { color: colors.ink, fontSize: 20, fontWeight: '600', marginBottom: 6 },
  emptyBody: { color: colors.muted, fontSize: 16 },
  debug: { marginTop: 32, minHeight: 48, justifyContent: 'center' },
  debugText: { color: colors.muted, textDecorationLine: 'underline' },
});
