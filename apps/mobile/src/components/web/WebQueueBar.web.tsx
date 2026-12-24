import { StyleSheet, View } from 'react-native';
import { WebRefreshButton } from './WebRefreshButton';

// 14-B B2 (ruling R21; ux §0.4, §4): web build: a second header row under the Queue header, right-aligned, holding
// "Refresh" (a mouse cannot pull to refresh). The header row itself is untouched (W-1). B4 adds Sign out here.
export function WebQueueBar({ onRefresh }: { onRefresh: () => void; onSignOut?: () => void }) {
  return (
    <View style={s.row}>
      <WebRefreshButton label="Refresh queue" onPress={onRefresh} />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' },
});
