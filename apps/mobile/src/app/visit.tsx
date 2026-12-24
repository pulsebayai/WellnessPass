// Visit status route (04 UX §8): params `centerId` (+ `notice`, §7d, or `placed`, the accepted token, designer item 1).
// Params are untrusted (D-51, any app can open this route): `notice` is only a flag, `placed` only a number; the screen
// shows either only after its own first successful read confirms it (spec API → Mobile deep-link routes).
// `placed` is taken once at mount and cleared from the params, so a re-render or a reopen never repeats the notice. The flow reaches it with `replace` and the wallet
// with `push`, so Back to home (and hardware back) always lands on the wallet, never in the order flow.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { VisitStatusScreen } from '../components/VisitStatusScreen';
import { colors } from '../lib/theme';
import { useWebSessionGuard } from '../lib/useWebSessionGuard';
import { useWebTitle } from '../lib/useWebTitle';

/** A token number 1–9999 from the `placed` param, else undefined. */
function parsePlaced(raw: string | string[] | undefined): number | undefined {
  return typeof raw === 'string' && /^[1-9]\d{0,3}$/.test(raw) ? Number(raw) : undefined;
}

export default function VisitRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ centerId?: string | string[]; notice?: string | string[]; placed?: string | string[] }>();
  const centerId = typeof params.centerId === 'string' && params.centerId ? params.centerId : undefined;
  const notice = typeof params.notice === 'string' && params.notice ? params.notice : undefined;
  const [placed] = useState(() => parsePlaced(params.placed));
  const hadPlaced = useRef(params.placed !== undefined);
  const [gone, setGone] = useState(false);
  useWebTitle('Your visit · Wellness Pass');

  // Clear `placed` once after mount (only when it was there), so it is never taken again.
  useEffect(() => {
    if (!hadPlaced.current) return;
    hadPlaced.current = false;
    router.setParams({ placed: undefined });
  }, [router]);

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);
  // 14 S15a (R31): a sign-out or another user leaves the visit at once (spinner, then the existing close).
  useWebSessionGuard(
    useCallback(() => {
      setGone(true);
      close();
    }, [close]),
  );

  // No center: nothing to show; the home route decides.
  useEffect(() => {
    if (!centerId) router.replace('/');
  }, [centerId, router]);

  if (!centerId || gone) {
    return (
      <View style={s.loading}>
        <ActivityIndicator accessibilityLabel="Loading" color={colors.green} />
      </View>
    );
  }
  return <VisitStatusScreen centerId={centerId} notice={notice} placed={placed} onClose={close} />;
}

const s = StyleSheet.create({
  loading: { flex: 1, backgroundColor: colors.cream, alignItems: 'center', justifyContent: 'center' },
});
