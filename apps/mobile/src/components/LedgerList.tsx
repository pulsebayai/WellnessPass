import { formatCreditChange, formatToken, ledgerEntryLabel } from '@wp/domain';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { LedgerRow } from '../lib/supabase';
import { colors, radius } from '../lib/theme';

type Props = { rows: readonly LedgerRow[]; hasMore: boolean; onShowMore: () => void };

// Member history rows (UX §9a, §0 Android labels). Only the label, order ID, date and signed change are rendered:
// a member never sees a reason or who made an entry (D-36, O-5), even if a row carried such a field.

const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Asia/Kolkata is UTC+05:30 all year (no DST); computed directly so the result does not depend on the device's Intl data.
const IST_OFFSET_MS = 330 * 60 * 1000;

function istParts(iso: string) {
  const d = new Date(new Date(iso).getTime() + IST_OFFSET_MS);
  return { day: d.getUTCDate(), month: d.getUTCMonth(), year: d.getUTCFullYear(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

/** "3 December 2026" (spoken date). */
function spokenDate(iso: string): string {
  const p = istParts(iso);
  return `${p.day} ${MONTHS_LONG[p.month]} ${p.year}`;
}

/** "3 Dec 2026, 10:15 am" (UX §0 Dates). */
function shownDate(iso: string): string {
  const p = istParts(iso);
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  const ampm = p.hour < 12 ? 'am' : 'pm';
  return `${p.day} ${MONTHS_SHORT[p.month]} ${p.year}, ${h12}:${String(p.minute).padStart(2, '0')} ${ampm}`;
}

function spokenChange(n: number): string {
  const abs = Math.abs(n);
  const unit = abs === 1 ? 'credit' : 'credits';
  return `${abs} ${unit} ${n < 0 ? 'removed' : 'added'}`;
}

export function LedgerList({ rows, hasMore, onShowMore }: Props) {
  return (
    <View>
      {rows.map((row) => {
        const label = ledgerEntryLabel(row.entry_type, 'android');
        const order = row.order_ref ? `, order ${row.order_ref}` : '';
        // 04: a debit names its visit token (UX §1 History, §12 `ledger.debit.secondary`); 05: a refund too
        // (UX §3 History, `ledger.refund.secondary`); 07-B: a visit-linked adjustment ("Correction") too (UX §B7).
        const token =
          (row.entry_type === 'debit' || row.entry_type === 'refund' || row.entry_type === 'adjustment') &&
          row.visit_token_no != null
            ? row.visit_token_no
            : null;
        const tokenSpoken = token !== null ? `, token ${formatToken(token).split('').join(' ')}` : '';
        return (
          <View
            key={row.id}
            style={s.row}
            accessible
            accessibilityLabel={`${label}${order}${tokenSpoken}, ${spokenDate(row.created_at)}, ${spokenChange(row.quantity)}`}
          >
            <View style={s.main}>
              <Text style={s.label}>{label}</Text>
              {row.order_ref ? <Text style={s.secondary}>Order {row.order_ref}</Text> : null}
              {token !== null ? <Text style={s.secondary}>{`Token ${formatToken(token)}`}</Text> : null}
              <Text style={s.date}>{shownDate(row.created_at)}</Text>
            </View>
            <Text style={s.change}>{formatCreditChange(row.quantity)}</Text>
          </View>
        );
      })}
      {hasMore && (
        <Pressable accessibilityRole="button" accessibilityLabel="Show more" onPress={onShowMore} style={s.more}>
          <Text style={s.moreText}>Show more</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.paper, borderRadius: radius.input,
    borderWidth: 1, borderColor: colors.line, padding: 16, marginBottom: 8, minHeight: 48,
  },
  main: { flex: 1 },
  label: { color: colors.ink, fontSize: 16, fontWeight: '600' },
  secondary: { color: colors.ink, fontSize: 14, marginTop: 2 },
  date: { color: colors.muted, fontSize: 14, marginTop: 2 },
  change: { color: colors.ink, fontSize: 18, fontWeight: '700', textAlign: 'right' },
  more: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  moreText: { color: colors.green, fontWeight: '600', fontSize: 16 },
});
