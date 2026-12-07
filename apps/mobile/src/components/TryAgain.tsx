import { Pressable, StyleSheet, Text } from 'react-native';
import { colors, radius } from '../lib/theme';

// Primary "Try again" button (52 dp). Moved unchanged from MemberWallet.tsx (04 UX §13).
export function TryAgain({ onPress }: { onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={onPress} style={s.primary}>
      <Text style={s.primaryText}>Try again</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  primary: { minHeight: 52, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
});
