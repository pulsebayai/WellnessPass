import { useEffect, useId, useRef, type ComponentRef } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../lib/theme';
import { webHiddenProps, webRadioProps } from '../lib/webProps';
import { OfflineBanner } from './OfflineBanner';
import type { HomeCenter } from './StaffHome';

// "Choose your center" (05 spec UX §1; D-29 as updated 9 Dec; AC-27, UX-AC-1). Rendered in place by the staff branch
// of the home route when a staff member with two or more centers has no valid stored choice, and as the full-screen
// "Change" modal (`onClose` given: RN Modal, "Close", hardware back = Close, current center checked).
// The choice is a device UI preference only (`useStaffCenter`); nothing here reads or writes the server.

type Props = {
  centers: readonly HomeCenter[];
  displayName: string;
  /** The current center (Change variant); null on a first choice → no row checked. */
  selectedId: string | null;
  /** The stored center is no longer assigned: its name for the info line. */
  lostCenterName?: string | null;
  offline?: boolean;
  onChoose(id: string): void;
  onSignOut(): void;
  /** Only with ≥ 1 membership: the "Member view" row under the list. */
  onMemberView?: () => void;
  /** Given = the Change variant (Modal with "Close"). */
  onClose?: () => void;
  /** dev/staging only (AC-15), first-choice variant. */
  onTestError?: () => void;
};

const ROLE_LABEL: Record<HomeCenter['role'], string> = { staff: 'Staff', center_admin: 'Center admin' };
const FOCUS_DELAY_MS = 150;

export function StaffCenterChooser({
  centers,
  displayName,
  selectedId,
  lostCenterName,
  offline = false,
  onChoose,
  onSignOut,
  onMemberView,
  onClose,
  onTestError,
}: Props) {
  const h1 = useRef<ComponentRef<typeof Text> | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      if (h1.current) AccessibilityInfo.sendAccessibilityEvent(h1.current, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, []);

  const groupId = useId();
  const sorted = [...centers].sort((a, b) => a.name.localeCompare(b.name));
  const selectedIndex = sorted.findIndex((c) => c.id === selectedId);
  const body = (
    <ScrollView style={s.screen} contentContainerStyle={s.content}>
      {offline ? <OfflineBanner /> : null}
      <View style={s.header}>
        <Text style={s.greeting}>Hello, {displayName}</Text>
        {onClose ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={s.headerButton}>
            <Text style={s.headerButtonText}>Close</Text>
          </Pressable>
        ) : (
          <Pressable testID="signout-button" accessibilityRole="button" accessibilityLabel="Sign out" onPress={onSignOut} style={s.headerButton}>
            <Text style={s.headerButtonText}>Sign out</Text>
          </Pressable>
        )}
      </View>
      <Text ref={h1} accessibilityRole="header" style={s.h1}>
        Choose your center
      </Text>
      <Text style={s.intro}>Pick the center where you&apos;re working now. You can change it at any time.</Text>
      {lostCenterName ? (
        <View style={s.info}>
          <Text style={s.infoIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>
            i
          </Text>
          <Text style={s.infoText}>{`You no longer have access to ${lostCenterName}. Choose a center.`}</Text>
        </View>
      ) : null}
      {offline ? <Text style={s.offline}>Offline: showing last known centers</Text> : null}
      <View accessibilityRole="radiogroup">
        {sorted.map((c, i) => {
          const role = ROLE_LABEL[c.role];
          const label = [c.name, c.location, role].filter((x): x is string => !!x).join(', ');
          const isChecked = c.id === selectedId;
          return (
            <Pressable
              key={c.id}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked: isChecked }}
              onPress={() => onChoose(c.id)}
              style={[s.row, isChecked && s.rowChecked]}
              {...webRadioProps({ groupId, index: i, selectedIndex, count: sorted.length, onSelect: () => undefined })}
            >
              <View style={[s.radio, isChecked && s.radioChecked]} importantForAccessibility="no" {...webHiddenProps()}>
                {isChecked ? <View style={s.radioDot} /> : null}
              </View>
              <View style={s.rowText}>
                <Text style={s.name}>{c.name}</Text>
                {c.location ? <Text style={s.meta}>{c.location}</Text> : null}
                <Text style={s.meta}>{role}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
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
      {onTestError && !onClose ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Send test error to Sentry" onPress={onTestError} style={s.debug}>
          <Text style={s.debugText}>Send test error to Sentry (dev only)</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );

  if (!onClose) return body;
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      {body}
    </Modal>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: 24, paddingTop: 56 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12 },
  greeting: { flex: 1, color: colors.ink, fontSize: 16, fontWeight: '600' },
  headerButton: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  headerButtonText: { color: colors.green, fontWeight: '600', fontSize: 16 },
  h1: { color: colors.ink, fontSize: 28, fontWeight: '600', marginBottom: 8 },
  intro: { color: colors.ink, fontSize: 16, marginBottom: 16 },
  info: { flexDirection: 'row', gap: 8, backgroundColor: colors.mint, borderRadius: radius.input, padding: 16, marginBottom: 16 },
  infoIcon: { color: colors.ink, fontWeight: '700' },
  infoText: { flex: 1, color: colors.ink, fontSize: 16 },
  offline: { color: colors.muted, fontSize: 14, marginBottom: 12 },
  row: {
    minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16, backgroundColor: colors.paper, borderColor: colors.line,
    borderWidth: 1, borderRadius: radius.card, paddingVertical: 12, paddingHorizontal: 20, marginBottom: 12,
  },
  rowChecked: { borderColor: colors.green, borderWidth: 2 },
  radio: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  radioChecked: { borderColor: colors.green },
  radioDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.green },
  rowText: { flex: 1 },
  name: { color: colors.ink, fontSize: 18, fontWeight: '600' },
  meta: { color: colors.muted, fontSize: 14, marginTop: 2 },
  memberView: {
    minHeight: 48, backgroundColor: colors.paper, borderColor: colors.green, borderWidth: 1, borderRadius: radius.card, padding: 20,
    marginTop: 4, marginBottom: 12,
  },
  memberViewTitle: { color: colors.green, fontSize: 18, fontWeight: '600' },
  memberViewBody: { color: colors.ink, fontSize: 14, marginTop: 2 },
  debug: { marginTop: 32, minHeight: 48, justifyContent: 'center' },
  debugText: { color: colors.muted, textDecorationLine: 'underline' },
});
