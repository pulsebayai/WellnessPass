import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../lib/theme';

// Error line: "!" glyph (hidden from TalkBack) + danger text, announced politely (02/03 UX §0). Moved unchanged from
// MemberWallet.tsx (04 UX §13).
export function ErrorLine({ text }: { text: string }) {
  return (
    <View style={s.errorRow} accessibilityLiveRegion="polite">
      <Text style={s.errorIcon} importantForAccessibility="no" accessibilityElementsHidden>!</Text>
      <Text style={s.errorText}>{text}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  errorRow: { flexDirection: 'row', gap: 8 },
  errorIcon: { color: colors.danger, fontWeight: '700' },
  errorText: { flex: 1, color: colors.danger, fontSize: 16, fontWeight: '600' },
});
