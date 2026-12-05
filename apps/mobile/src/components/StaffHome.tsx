import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../lib/theme';
import { StatusBadge } from './StatusBadge';

export type HomeCenter = { id: string; name: string; location: string | null; role: 'staff' | 'center_admin' };

const ROLE_LABEL: Record<HomeCenter['role'], string> = { staff: 'Staff', center_admin: 'Center admin' };

type Props = {
  centers: readonly HomeCenter[];
  offline?: boolean;
  /** Set only when the person has ≥ 1 readable membership (03 UX §9c): shows the "Member view" card. */
  onMemberView?: () => void;
};

// Staff home body (spec UX §6, owner R3): lists every active assignment's center, sorted by name.
// Cards are not tappable; the center chooser arrives with 04/05.
export function StaffHome({ centers, offline, onMemberView }: Props) {
  const sorted = [...centers].sort((a, b) => a.name.localeCompare(b.name));
  const isCenterAdmin = centers.some((c) => c.role === 'center_admin');
  return (
    <View>
      <Text style={s.section} accessibilityRole="header">Your centers</Text>
      {offline && <Text style={s.offline}>Offline: showing last known centers</Text>}
      {sorted.map((c) => {
        const role = ROLE_LABEL[c.role];
        return (
          <View key={c.id} style={s.card} accessible accessibilityLabel={`${c.name}, ${role}, Active`}>
            <Text style={s.name}>{c.name}</Text>
            {c.location ? <Text style={s.location}>{c.location}</Text> : null}
            <View style={s.row}>
              <Text style={s.role}>{role}</Text>
              <StatusBadge status="active" />
            </View>
          </View>
        );
      })}
      {onMemberView ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Member view, see your credits as a member"
          onPress={onMemberView}
          style={s.memberView}
        >
          <Text style={s.memberViewTitle}>Member view</Text>
          <Text style={s.memberViewBody}>See your credits as a member.</Text>
        </Pressable>
      ) : null}
      <View style={s.soon}>
        <Text style={s.soonText}>Queues arrive soon. You'll manage tea and shake orders here.</Text>
      </View>
      {isCenterAdmin && <Text style={s.hint}>Manage staff on the web console.</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  section: { color: colors.ink, fontSize: 18, fontWeight: '600', marginBottom: 12 },
  offline: { color: colors.muted, fontSize: 14, marginBottom: 12 },
  card: { backgroundColor: colors.paper, borderColor: colors.line, borderWidth: 1, borderRadius: radius.card, padding: 20, marginBottom: 12 },
  name: { color: colors.ink, fontSize: 20, fontWeight: '600' },
  location: { color: colors.muted, fontSize: 14, marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10 },
  role: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  memberView: { minHeight: 48, backgroundColor: colors.paper, borderColor: colors.green, borderWidth: 1, borderRadius: radius.card, padding: 20, marginBottom: 12 },
  memberViewTitle: { color: colors.green, fontSize: 18, fontWeight: '600' },
  memberViewBody: { color: colors.ink, fontSize: 14, marginTop: 2 },
  soon: { borderWidth: 1, borderStyle: 'dashed', borderColor: colors.line, borderRadius: radius.card, backgroundColor: colors.paper, padding: 20, marginTop: 4 },
  soonText: { color: colors.muted, fontSize: 16 },
  hint: { color: colors.ink, fontSize: 14, marginTop: 16 },
});
