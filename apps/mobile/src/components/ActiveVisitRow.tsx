import { formatToken } from '@wp/domain';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useNavGuard } from '../lib/navGuard';
import type { MyVisit } from '../lib/supabase';
import { colors, radius } from '../lib/theme';
import { webHiddenProps } from '../lib/webProps';

// Wallet "View your order" row (04 UX §1, R-4: one row, not a card; no order states on the wallet). Pushes the status
// screen for the visit's center, so Back returns to the wallet.
export function ActiveVisitRow({ visit }: { visit: MyVisit }) {
  // One push per press until the wallet regains focus (B10b I-2; the home route's guard when provided).
  const nav = useNavGuard();
  // 05 (AC-32): an active visit of an earlier service day is treated as ended (the next check-in closes it).
  if (visit.is_current_day === false) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`View your order, token ${formatToken(visit.token_no).split('').join(' ')}`}
      onPress={() => nav.push({ pathname: '/visit', params: { centerId: visit.center_id } })}
      style={s.row}
    >
      <Text style={s.text}>{`View your order · Token ${formatToken(visit.token_no)}`}</Text>
      <Text style={s.chevron} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>›</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 48,
    backgroundColor: colors.paper, borderRadius: radius.input, borderWidth: 1, borderColor: colors.line,
    paddingHorizontal: 16, paddingVertical: 12, marginBottom: 12,
  },
  text: { flex: 1, color: colors.ink, fontSize: 16, fontWeight: '600' },
  chevron: { color: colors.ink, fontSize: 20, fontWeight: '700' },
});
