import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../lib/theme';
import { webHiddenProps } from '../lib/webProps';

type Status = 'active' | 'inactive' | 'paused';

const LOOK: Record<Status, { icon: string; label: string; fg: string; bg: string }> = {
  active: { icon: '●', label: 'Active', fg: colors.green, bg: colors.mint },
  inactive: { icon: '○', label: 'Inactive', fg: colors.muted, bg: colors.line },
  paused: { icon: '‖', label: 'Paused', fg: colors.ink, bg: colors.line },
};

// Status is always text + icon, never colour alone (architecture: Accessibility).
// `label` replaces the default text (e.g. "Paused at E2E Center"); the icon stays.
export function StatusBadge({ status, label }: { status: Status; label?: string }) {
  const look = LOOK[status];
  return (
    <View style={[s.badge, { backgroundColor: look.bg }]}>
      <Text style={[s.icon, { color: look.fg }]} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>
        {look.icon}
      </Text>
      <Text style={[s.label, { color: look.fg }]}>{label ?? look.label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  icon: { fontSize: 10 },
  label: { fontSize: 14, fontWeight: '600' },
});
