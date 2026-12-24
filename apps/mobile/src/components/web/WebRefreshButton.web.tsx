import { useIsFocused } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';
import { colors } from '../../lib/theme';

// 14 (plan S11; ux §0.4): web build: a mouse cannot pull to refresh, so the screen's header row ends with a "Refresh"
// text button (≥ 48 px) whose accessible name is that screen's refresh label; it calls the screen's existing refresh.
// Rendered only while its route screen is focused: the wallet stays mounted under a pushed /visit (Stack), and its
// hidden button must not sit beside the visit's own Refresh.
export function WebRefreshButton({ label, onPress }: { label: string; onPress: () => void }) {
  const focused = useIsFocused();
  if (!focused) return null;
  return (
    <Pressable testID="web-refresh-button" accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={s.button}>
      <Text style={s.text}>Refresh</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: { minHeight: 48, minWidth: 48, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 12, marginLeft: 'auto' },
  text: { color: colors.green, fontWeight: '600' },
});
