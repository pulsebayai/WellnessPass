import { errorCopy } from '@wp/domain';
import { useEffect, useRef, type ComponentRef } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';

export type CheckInBlockedReason =
  | 'membership_paused'
  | 'no_credits'
  | 'not_member'
  | 'not_your_center'
  | 'center_inactive'
  | 'center_not_found';

type Props = {
  reason: CheckInBlockedReason;
  /** Center named in the copy (membership row or server `centerName`); never shown for `not_your_center`. */
  centerName?: string;
  /** "Scan again" (c, c′, f): back to the scanner; absent → no Scan again (14: web has no scanner). */
  onScanAgain?: () => void;
  /** Header "Close" and "Back to home": back to the wallet. */
  onClose: () => void;
};

// Shared Blocked screen (UX §7 a, b, c, c′, e, f; AC-26, UX-AC-12/14/17). Info tone ("i", ink), never the error "!"
// and never a red screen: the member cannot fix these in the app. Pure presentation: no read, no request.
// §7d (active visit) is not a blocked screen (status screen + notice).

// react-native's exports are lazy getters: resolving ScrollView at module load keeps the first render light.
const Scroll = ScrollView;

const FOCUS_DELAY_MS = 300;
const FALLBACK_CENTER = 'this center';

function copyFor(reason: CheckInBlockedReason, centerName: string | undefined): { h1: string; body: string } {
  const center = centerName ?? FALLBACK_CENTER;
  switch (reason) {
    case 'membership_paused':
      return {
        h1: errorCopy('membership_paused', { surface: 'checkin', center }),
        body: `Your membership at ${center} is paused, so you can't order here right now. Your credits are kept. Please speak to the center admin.`,
      };
    case 'no_credits':
      return {
        h1: errorCopy('no_credits', { surface: 'checkin', center }),
        body: `You have 0 shakes left at ${center}. Ask the center admin to add your plan. Tea is served only with a shake order.`,
      };
    case 'not_member':
      return {
        h1: errorCopy('not_member', { surface: 'checkin', center }),
        body: `This QR code is for ${center}. Ask the center admin there to add you, or scan the code at your own center.`,
      };
    case 'not_your_center':
      return {
        h1: "You're not a member at this center",
        body: 'Ask the center admin here to add you, or scan the code at your own center.',
      };
    case 'center_inactive':
      return {
        h1: errorCopy('center_inactive', { surface: 'checkin', center }),
        body: 'Check-in is turned off at this center right now. Please ask at the counter.',
      };
    case 'center_not_found':
      return {
        h1: errorCopy('center_not_found', { surface: 'checkin' }),
        body: "This code doesn't match a Wellness Pass center. Scan the QR code shown at your center's counter.",
      };
  }
}

const SCAN_AGAIN: ReadonlySet<CheckInBlockedReason> = new Set(['not_member', 'not_your_center', 'center_not_found']);

export function CheckInBlocked({ reason, centerName, onScanAgain, onClose }: Props) {
  const h1Ref = useRef<ComponentRef<typeof Text> | null>(null);
  const { h1, body } = copyFor(reason, reason === 'not_your_center' ? undefined : centerName);
  const scanAgain = SCAN_AGAIN.has(reason);

  // Focus to the h1, once; nothing is announced (UX §0 item 9.4: focus or announce, never both).
  useEffect(() => {
    const t = setTimeout(() => {
      const node = h1Ref.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [reason]);

  return (
    <Scroll style={s.screen} contentContainerStyle={s.content}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={s.headerButton}>
          <Text style={s.headerText}>Close</Text>
        </Pressable>
      </View>
      <View style={s.card}>
        <View style={s.iconChip}>
          <Text style={s.icon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>i</Text>
        </View>
        <Text ref={h1Ref} style={s.h1} accessibilityRole="header">
          {h1}
        </Text>
        <Text style={s.body}>{body}</Text>
      </View>
      {scanAgain && onScanAgain ? (
        <>
          <Pressable accessibilityRole="button" accessibilityLabel="Scan again" onPress={onScanAgain} style={s.primary}>
            <Text style={s.primaryText}>Scan again</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Back to home" onPress={onClose} style={s.secondary}>
            <Text style={s.secondaryText}>Back to home</Text>
          </Pressable>
        </>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="Back to home" onPress={onClose} style={s.primary}>
          <Text style={s.primaryText}>Back to home</Text>
        </Pressable>
      )}
    </Scroll>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: 24, paddingTop: 48, gap: 16 },
  header: { flexDirection: 'row' },
  headerButton: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  headerText: { color: colors.green, fontWeight: '600', fontSize: 16 },
  card: { backgroundColor: colors.paper, borderRadius: radius.card, padding: 24, gap: 12 },
  iconChip: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.mint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  icon: { color: colors.ink, fontWeight: '700', fontSize: 16 },
  h1: { color: colors.ink, fontSize: 24, fontWeight: '600' },
  body: { color: colors.ink, fontSize: 16, lineHeight: 24 },
  primary: {
    minHeight: 52,
    borderRadius: radius.input,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 12,
  },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16, textAlign: 'center' },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  secondaryText: { color: colors.green, fontWeight: '600', fontSize: 16, textAlign: 'center' },
});
