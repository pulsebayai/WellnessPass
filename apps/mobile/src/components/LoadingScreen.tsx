import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../lib/theme';

type Props = { online: boolean; state: 'loading' | 'error'; onRetry: () => void; onSignOut: () => void };

// Launch/profile-loading screen. Never a dead end: offline banner, retry and sign out are always reachable.
// A first load that failed while offline (no account yet, so the role is unknown) shows the wallet's offline card to
// everyone (03 UX-AC-28, owner option A, 5 Dec); a failure while online keeps the 02 error.
const OFFLINE_CARD = "You're offline. Your credits at your center show again when you're back online.";

export function LoadingScreen({ online, state, onRetry, onSignOut }: Props) {
  return (
    <View style={s.screen}>
      {!online && (
        <View style={s.banner} accessibilityLiveRegion="polite">
          <Text style={s.bannerText}>No connection</Text>
        </View>
      )}
      <View style={s.center}>
        {state === 'loading' ? (
          <ActivityIndicator accessibilityLabel="Loading" color={colors.green} />
        ) : !online ? (
          <>
            <Text style={s.offline}>{OFFLINE_CARD}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={onRetry} style={s.primary}>
              <Text style={s.primaryText}>Try again</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {"We couldn't load your account."}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={onRetry} style={s.primary}>
              <Text style={s.primaryText}>Try again</Text>
            </Pressable>
          </>
        )}
      </View>
      <Pressable testID="signout-button" accessibilityRole="button" accessibilityLabel="Sign out" onPress={onSignOut} style={s.secondary}>
        <Text style={s.secondaryText}>Sign out</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream, padding: 24, paddingTop: 56 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  banner: { backgroundColor: colors.lime, paddingVertical: 10, paddingHorizontal: 16, borderRadius: 12 },
  bannerText: { color: colors.ink, fontWeight: '600' },
  offline: { color: colors.ink, fontSize: 16, textAlign: 'center' },
  error: { color: colors.danger, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  primary: { minHeight: 52, minWidth: 160, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { color: colors.green, fontWeight: '600' },
});
