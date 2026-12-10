import { router } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';
import { colors } from '../../lib/theme';
import { BottomSheet } from '../BottomSheet';

// Queue "More" menu (05 spec UX §2h, §1; UX-AC-1, UX-AC-22; owner-approved #9): Member view and the console hint moved
// here from the 02 staff home. Rows in order: "Not served (refunds)" (B7: closes the sheet and pushes the no-params
// route `/queue/not-served`, D-51), "Member view" (only with ≥ 1 membership; in-memory switch owned by HomeScreen),
// "Sign out"; center admins see the console hint below.

type Props = {
  visible: boolean;
  onClose(): void;
  onSignOut(): void;
  onMemberView?: () => void;
  isCenterAdmin: boolean;
  /** Where focus returns when the sheet closes (the Queue header "More" button). */
  returnFocusTo?: { current: unknown } | (() => unknown);
};

export function QueueMoreSheet({ visible, onClose, onSignOut, onMemberView, isCenterAdmin, returnFocusTo }: Props) {
  // Always mounted, so BottomSheet sees the visible → hidden edge and returns focus.
  return (
    <BottomSheet visible={visible} title="More" onClose={onClose} returnFocusTo={returnFocusTo}>
      <Row
        text="Not served (refunds)"
        onPress={() => {
          onClose();
          router.push('/queue/not-served');
        }}
      />
      {onMemberView ? <Row text="Member view" onPress={onMemberView} /> : null}
      <Row text="Sign out" onPress={onSignOut} />
      {isCenterAdmin ? <Text style={s.hint}>Manage staff and members on the web console.</Text> : null}
    </BottomSheet>
  );
}

function Row({ text, onPress }: { text: string; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={text} onPress={onPress} style={s.row}>
      <Text style={s.rowText}>{text}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  row: { minHeight: 56, justifyContent: 'center', borderBottomWidth: 1, borderBottomColor: colors.line },
  rowText: { color: colors.ink, fontSize: 18, fontWeight: '600' },
  hint: { color: colors.muted, fontSize: 14, marginTop: 16 },
});
