// Confirm center → Order route (UX §0, §4, §5): the scanner replaces itself with `/checkin/<slug>`, so Back returns to
// the wallet. The signed-in user comes from the local session (no request); Confirm does every read itself (R-1) and
// "Continue" shows Order in place with what Confirm read; Order's Back shows Confirm again. The scan time (UX §0) is
// recorded when this route opens (the scanner replaced itself with it right after decoding).
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { ConfirmCenterScreen } from '../../components/checkin/ConfirmCenterScreen';
import { CheckinSignIn } from '../../components/web/CheckinSignIn';
import { OrderScreen } from '../../components/checkin/OrderScreen';
import { supabase, type MenuItem, type MyMembership, type MyVisit } from '../../lib/supabase';
import { colors } from '../../lib/theme';
import { IS_WEB } from '../../lib/webCaps';
import { useWebSessionGuard } from '../../lib/useWebSessionGuard';
import { useWebTitle } from '../../lib/useWebTitle';

export default function CheckInSlug() {
  const router = useRouter();
  const params = useLocalSearchParams<{ slug?: string | string[] }>();
  const slug = typeof params.slug === 'string' ? params.slug : undefined;
  const [userId, setUserId] = useState<string | null | undefined>(undefined);
  const [scannedAt] = useState(() => Date.now());
  const [order, setOrder] = useState<{ membership: MyMembership; menu: MenuItem[]; memberships: MyMembership[] } | null>(
    null,
  );

  useEffect(() => {
    let live = true;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (live) setUserId(data.session?.user.id ?? null);
      })
      .catch(() => {
        if (live) setUserId(null);
      });
    return () => {
      live = false;
    };
  }, []);

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  // Not signed in: the home route shows sign-in (web: Sign in in place, below).
  useEffect(() => {
    if (userId === null && !IS_WEB) router.replace('/');
  }, [userId, router]);

  const scanAgain = useCallback(() => router.replace('/scan'), [router]);
  // 14 S12 (R11): signed out, CheckinSignIn → SignInScreen owns the title.
  useWebTitle(userId ? 'Check in · Wellness Pass' : null);

  const toOrder = useCallback(
    (next: { membership: MyMembership; menu: MenuItem[]; memberships: MyMembership[] }) => setOrder(next),
    [],
  );
  const backToConfirm = useCallback(() => setOrder(null), []);
  // 14 S15a (R31): a sign-out → Sign in in place; another user → Confirm again for that user (key={userId}).
  useWebSessionGuard(
    useCallback((uid: string | null) => {
      setOrder(null);
      setUserId(uid);
    }, []),
  );
  // Own active visit at the scanned center (§7d): its status screen with the notice, replacing the flow (Back → wallet).
  const toVisit = useCallback(
    ({ visit, notice }: { visit: MyVisit; notice: string }) =>
      router.replace({ pathname: '/visit', params: { centerId: visit.center_id, notice } }),
    [router],
  );

  if (IS_WEB && userId === null) return <CheckinSignIn onSignedIn={setUserId} />;
  if (!userId) {
    return (
      <View style={s.loading}>
        <ActivityIndicator accessibilityLabel="Loading" color={colors.green} />
      </View>
    );
  }

  if (order) {
    return (
      <OrderScreen
        key={userId}
        userId={userId}
        membership={order.membership}
        memberships={order.memberships}
        menu={order.menu}
        scannedAt={IS_WEB ? undefined : scannedAt}
        onBack={backToConfirm}
        onClose={close}
        onScanAgain={IS_WEB ? undefined : scanAgain}
      />
    );
  }

  return (
    <ConfirmCenterScreen
      key={userId}
      slug={slug}
      userId={userId}
      onClose={close}
      onScanAgain={IS_WEB ? undefined : scanAgain}
      onContinue={toOrder}
      onActiveVisit={toVisit}
    />
  );
}

const s = StyleSheet.create({
  loading: { flex: 1, backgroundColor: colors.cream, alignItems: 'center', justifyContent: 'center' },
});
