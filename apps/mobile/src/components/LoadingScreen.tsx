import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../lib/theme';

type Props = { online: boolean; state: 'loading' | 'error'; onRetry: () => void; onSignOut: () => void };

// Launch/profile-loading screen. Never a dead end: offline banner, retry and sign out are always reachable.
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
  error: { color: colors.danger, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  primary: { minHeight: 52, minWidth: 160, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { color: colors.green, fontWeight: '600' },
});
