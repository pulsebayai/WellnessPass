import { StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';

// 14 (plan S11; ux §5, UX-AC-W13): web build: the browser has no in-app scanner, so the wallet shows this paper card
// (not a button, not focusable) instead of "Check in". The "i" chip is decorative (hidden from assistive tech).
const HINT = "To check in, scan the QR code at your center's counter with your phone camera.";

export function WebCheckinHint() {
  return (
    <View testID="web-checkin-hint" style={s.card}>
      <Text style={s.chip} {...webHiddenProps()}>
        i
      </Text>
      <Text style={s.text}>{HINT}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: colors.paper,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 16,
    marginBottom: 16,
  },
  chip: {
    width: 24,
    height: 24,
    lineHeight: 24,
    borderRadius: 12,
    backgroundColor: colors.mint,
    color: colors.ink,
    fontWeight: '700',
    textAlign: 'center',
  },
  text: { flex: 1, color: colors.ink, fontSize: 16 },
});
