import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../lib/theme';
import { webHiddenProps } from '../lib/webProps';

// Shared "No connection" banner (UX §0): lime, text + icon, announced politely.
export function OfflineBanner() {
  return (
    <View style={s.banner} accessibilityLiveRegion="polite">
      <Text style={s.icon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>!</Text>
      <Text style={s.text}>No connection</Text>
    </View>
  );
}

const s = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.lime, paddingVertical: 10, paddingHorizontal: 16, borderRadius: 12, marginBottom: 16 },
  icon: { color: colors.ink, fontWeight: '700' },
  text: { color: colors.ink, fontWeight: '600' },
});
