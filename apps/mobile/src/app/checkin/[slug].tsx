// Confirm center route (UX §0, §4): the scanner replaces itself with `/checkin/<slug>`, so Back returns to the wallet.
// The signed-in user comes from the local session (no request); the screen does every read itself (R-1).
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { ConfirmCenterScreen } from '../../components/checkin/ConfirmCenterScreen';
import { supabase } from '../../lib/supabase';
import { colors } from '../../lib/theme';

export default function CheckInSlug() {
  const router = useRouter();
  const params = useLocalSearchParams<{ slug?: string | string[] }>();
  const slug = typeof params.slug === 'string' ? params.slug : undefined;
  const [userId, setUserId] = useState<string | null | undefined>(undefined);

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

  // Not signed in: the home route shows sign-in.
  useEffect(() => {
    if (userId === null) router.replace('/');
  }, [userId, router]);

  const scanAgain = useCallback(() => router.replace('/scan'), [router]);

  // Order (B6) and the visit status screen (B7/B8) take over these two outcomes when they land.
  const toOrder = useCallback(() => undefined, []);
  const toVisit = useCallback(() => undefined, []);

  if (!userId) {
    return (
      <View style={s.loading}>
        <ActivityIndicator accessibilityLabel="Loading" color={colors.green} />
      </View>
    );
  }

  return (
    <ConfirmCenterScreen
      slug={slug}
      userId={userId}
      onClose={close}
      onScanAgain={scanAgain}
      onContinue={toOrder}
      onActiveVisit={toVisit}
    />
  );
}

const s = StyleSheet.create({
  loading: { flex: 1, backgroundColor: colors.cream, alignItems: 'center', justifyContent: 'center' },
});
