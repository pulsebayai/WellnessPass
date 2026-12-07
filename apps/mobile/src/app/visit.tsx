// Visit status route (04 UX §8): params `centerId` (+ `notice`, §7d). The flow reaches it with `replace` and the wallet
// with `push`, so Back to home (and hardware back) always lands on the wallet, never in the order flow.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { VisitStatusScreen } from '../components/VisitStatusScreen';
import { colors } from '../lib/theme';

export default function VisitRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ centerId?: string | string[]; notice?: string | string[] }>();
  const centerId = typeof params.centerId === 'string' && params.centerId ? params.centerId : undefined;
  const notice = typeof params.notice === 'string' && params.notice ? params.notice : undefined;

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  // No center: nothing to show; the home route decides.
  useEffect(() => {
    if (!centerId) router.replace('/');
  }, [centerId, router]);

  if (!centerId) {
    return (
      <View style={s.loading}>
        <ActivityIndicator accessibilityLabel="Loading" color={colors.green} />
      </View>
    );
  }
  return <VisitStatusScreen centerId={centerId} notice={notice} onClose={close} />;
}

const s = StyleSheet.create({
  loading: { flex: 1, backgroundColor: colors.cream, alignItems: 'center', justifyContent: 'center' },
});
