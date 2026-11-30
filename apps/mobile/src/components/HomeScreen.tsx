import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Profile } from '../lib/supabase';
import { colors, radius } from '../lib/theme';

type Props = { profile: Profile; onSignOut: () => void; onTestError?: () => void };

export function HomeScreen({ profile, onSignOut, onTestError }: Props) {
  const staff = profile.app_role !== 'member';
  return (
    <View style={s.screen}>
      <View style={s.header}>
        <Text style={s.brand}>WELLNESS PASS</Text>
        <Pressable testID="signout-button" accessibilityRole="button" accessibilityLabel="Sign out" onPress={onSignOut} style={s.signOut}>
          <Text style={s.signOutText}>Sign out</Text>
        </Pressable>
      </View>
      <Text style={s.greeting} accessibilityRole="header">Hello, {profile.display_name}</Text>
      <View style={s.empty}>
        <Text style={s.emptyTitle}>{staff ? 'No center assigned' : 'No center yet'}</Text>
        <Text style={s.emptyBody}>
          {staff ? 'Ask the center admin to assign you to a center.' : 'Your center admin will add you to a center.'}
        </Text>
      </View>
      {onTestError && (
        <Pressable accessibilityRole="button" accessibilityLabel="Send test error to Sentry" onPress={onTestError} style={s.debug}>
          <Text style={s.debugText}>Send test error to Sentry (dev only)</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream, padding: 24, paddingTop: 56 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 },
  brand: { color: colors.green, fontWeight: '700', letterSpacing: 2, fontSize: 12 },
  signOut: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  signOutText: { color: colors.green, fontWeight: '600' },
  greeting: { color: colors.ink, fontSize: 28, fontWeight: '600', marginBottom: 16 },
  empty: { borderWidth: 1, borderStyle: 'dashed', borderColor: colors.line, borderRadius: radius.card, backgroundColor: colors.paper, padding: 24 },
  emptyTitle: { color: colors.ink, fontSize: 20, fontWeight: '600', marginBottom: 6 },
  emptyBody: { color: colors.muted, fontSize: 16 },
  debug: { marginTop: 32, minHeight: 48, justifyContent: 'center' },
  debugText: { color: colors.muted, textDecorationLine: 'underline' },
});
