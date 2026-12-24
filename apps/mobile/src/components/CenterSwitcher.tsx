import type { ComponentRef, RefObject } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MyMembership } from '../lib/supabase';
import { colors, radius } from '../lib/theme';
import { webHeadingProps, webHiddenProps } from '../lib/webProps';
import { StatusBadge } from './StatusBadge';

type Props = {
  visible: boolean;
  memberships: readonly MyMembership[];
  selectedCenterId: string | null;
  onSelect: (centerId: string) => void;
  onClose: () => void;
  /** The wallet's center name; accessibility focus moves there after a choice (UX-AC-31). */
  focusRef: RefObject<ComponentRef<typeof Text> | null>;
};

// Full-screen "Choose a center" (UX §9b). Names, location and status only: never a balance (PRD §13.3/13.4).
// Hardware back = Close (Modal onRequestClose).
const FOCUS_DELAY_MS = 300;

export function CenterSwitcher({ visible, memberships, selectedCenterId, onSelect, onClose, focusRef }: Props) {
  const sorted = [...memberships].sort((a, b) => a.center_name.localeCompare(b.center_name));

  const choose = (m: MyMembership) => {
    onSelect(m.center_id);
    AccessibilityInfo.announceForAccessibility(`Showing ${m.center_name}.`);
    // After the modal has closed, move focus to the wallet's center name.
    setTimeout(() => {
      const node = focusRef.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
  };

  return (
    <Modal visible={visible} onRequestClose={onClose} animationType="slide">
      <ScrollView style={s.screen} contentContainerStyle={s.content}>
        <View style={s.header}>
          <Text style={s.title} accessibilityRole="header" {...webHeadingProps(2)}>Choose a center</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={s.close}>
            <Text style={s.closeText}>Close</Text>
          </Pressable>
        </View>
        <Text style={s.intro}>
          {"Each center keeps its own credits. Switching shows that center's balance and history. Nothing moves between centers."}
        </Text>
        <View accessibilityRole="radiogroup">
          {sorted.map((m) => {
            const checked = m.center_id === selectedCenterId;
            const status = m.status === 'paused' ? 'Paused' : 'Active';
            const label = [m.center_name, m.center_location, status].filter(Boolean).join(', ');
            return (
              <Pressable
                key={m.center_id}
                accessibilityRole="radio"
                accessibilityState={{ checked }}
                accessibilityLabel={label}
                onPress={() => choose(m)}
                style={[s.row, checked && s.rowChecked]}
              >
                <View style={s.radio} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>
                  {checked ? <View style={s.radioDot} /> : null}
                </View>
                <View style={s.main}>
                  <Text style={s.name}>{m.center_name}</Text>
                  {m.center_location ? <Text style={s.location}>{m.center_location}</Text> : null}
                </View>
                <StatusBadge status={m.status} />
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </Modal>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: 24, paddingTop: 56 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  title: { color: colors.ink, fontSize: 24, fontWeight: '600', flex: 1 },
  close: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  closeText: { color: colors.green, fontWeight: '600' },
  intro: { color: colors.muted, fontSize: 16, marginBottom: 16 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, backgroundColor: colors.paper,
    borderRadius: radius.input, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 16, paddingVertical: 12, marginBottom: 8,
  },
  rowChecked: { borderColor: colors.green, borderWidth: 2 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.green, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.green },
  main: { flex: 1 },
  name: { color: colors.ink, fontSize: 18, fontWeight: '600' },
  location: { color: colors.muted, fontSize: 14, marginTop: 2 },
});
