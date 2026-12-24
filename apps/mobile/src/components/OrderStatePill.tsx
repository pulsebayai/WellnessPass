import { orderStateLabel, type OrderKind, type OrderState } from '@wp/domain';
import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../lib/theme';
import { webHiddenProps } from '../lib/webProps';

type Props = {
  kind: OrderKind;
  state: OrderState;
  /** Offline (UX §8 R-3): the last known state, greyed: no fill, muted text, glyph kept. */
  stale?: boolean;
};

// Order state pill (04 UX §0): text + glyph (glyph hidden from TalkBack), never colour alone. Ink on mint, or ink on
// line for "Waiting for tea" (shake `locked`) and "Cancelled" (05, designer P-12); never muted on line (4.35:1, R-8).
export function OrderStatePill({ kind, state, stale = false }: Props) {
  const { label, glyph } = orderStateLabel(kind, state);
  const fill = stale ? null : (kind === 'shake' && state === 'locked') || state === 'cancelled' ? s.line : s.mint;
  const ink = stale ? s.muted : s.ink;
  return (
    <View style={[s.pill, fill]}>
      <Text style={[s.glyph, ink]} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>{glyph}</Text>
      <Text style={[s.text, ink]}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  mint: { backgroundColor: colors.mint },
  line: { backgroundColor: colors.line },
  glyph: { fontSize: 14, fontWeight: '700' },
  text: { fontSize: 14, fontWeight: '600' },
  ink: { color: colors.ink },
  muted: { color: colors.muted },
});
