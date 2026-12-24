import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../../lib/theme';
import { WebRefreshButton } from './WebRefreshButton';

// 14-B B2 (ruling R21; ux §0.4, §4): web build: a second header row under the Queue header, right-aligned, holding
// "Refresh" (a mouse cannot pull to refresh). The header row itself is untouched (W-1).
// 14-B B4 (R22, DC-4): with `onSignOut` the row also holds "Sign out", which only calls the caller's handler (index's
// solicited sign-out path through StaffHome); the bar never signs out itself.
export function WebQueueBar({ onRefresh, onSignOut }: { onRefresh: () => void; onSignOut?: () => void }) {
  return (
    <View style={s.row}>
      <WebRefreshButton label="Refresh queue" onPress={onRefresh} />
      {onSignOut ? (
        <Pressable testID="queue-signout-button" accessibilityRole="button" accessibilityLabel="Sign out" onPress={onSignOut} style={s.signOut}>
          <Text style={s.signOutText}>Sign out</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' },
  signOut: { minHeight: 48, minWidth: 48, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 12 },
  signOutText: { color: colors.green, fontWeight: '600' },
});
