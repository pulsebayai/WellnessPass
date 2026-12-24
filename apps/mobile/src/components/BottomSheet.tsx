import { useContext, useEffect, useRef, type ComponentRef, type ReactNode } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { colors, radius } from '../lib/theme';

/** Where focus goes when the sheet closes, resolved at close time: a ref, or a getter (e.g. trigger ?? fallback). */
type FocusTarget = { current: unknown } | (() => unknown);

type Props = {
  visible: boolean;
  title: string;
  onClose: () => void;
  /** A request is in flight: Close, hardware back and the scrim do nothing (UX §4 Busy). */
  busy?: boolean;
  returnFocusTo?: FocusTarget;
  /** Optional (11 B4): testID of the title Text (the take-over sheet's `takeover-title`). */
  titleTestID?: string;
  children?: ReactNode;
};

// Shared bottom sheet (05 UX §4 "Sheet component", §0 9): slide-up Modal, top radius 24, at most 90 % of the height,
// scrolls; title (header) + "Close" (48 dp); focus moves to the title on open and stays inside the sheet
// (accessibilityViewIsModal); on close it returns to `returnFocusTo`. Hardware back = Close.
const FOCUS_DELAY_MS = 150;
const CONTENT_PADDING_BOTTOM = 32;

const resolve = (target: FocusTarget | undefined): unknown => {
  if (!target) return null;
  return typeof target === 'function' ? target() : target.current;
};

const focus = (node: unknown) => {
  if (node) AccessibilityInfo.sendAccessibilityEvent(node as never, 'focus');
};

export function BottomSheet({ visible, title, onClose, busy = false, returnFocusTo, titleTestID, children }: Props) {
  const titleRef = useRef<ComponentRef<typeof Text>>(null);
  const wasVisible = useRef(false);
  const returnRef = useRef(returnFocusTo);
  returnRef.current = returnFocusTo;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (visible && !wasVisible.current) {
      timer = setTimeout(() => focus(titleRef.current), FOCUS_DELAY_MS);
    } else if (!visible && wasVisible.current) {
      timer = setTimeout(() => focus(resolve(returnRef.current)), FOCUS_DELAY_MS);
    }
    wasVisible.current = visible;
    return () => clearTimeout(timer);
  }, [visible]);

  // Edge-to-edge: the sheet reaches the window bottom, so its last rows clear the Android nav bar by the dynamic bottom
  // inset on top of the design padding (owner B9(g), #68; 0 with gesture navigation).
  // The provider is ExpoRoot's SafeAreaProvider; without one (bare component renders) the inset is 0.
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;

  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <View style={s.root}>
        <Pressable
          testID="bottom-sheet-scrim"
          style={s.scrim}
          onPress={close}
          importantForAccessibility="no"
          accessible={false}
        />
        {/* The wrapper keeps the scrim out of the modal view's siblings (it stays pressable, never focusable). */}
        <View style={s.wrap}>
          <View style={s.sheet} accessibilityViewIsModal>
            <View style={s.header}>
              <Text ref={titleRef} testID={titleTestID} style={s.title} accessibilityRole="header">
                {title}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close"
                accessibilityState={{ disabled: busy }}
                onPress={close}
                style={s.close}
              >
                <Text style={[s.closeText, busy && s.closeTextBusy]}>Close</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={[s.content, { paddingBottom: CONTENT_PADDING_BOTTOM + bottomInset }]}>{children}</ScrollView>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  wrap: { maxHeight: '90%' },
  scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(23, 59, 50, 0.4)' },
  sheet: {
    maxHeight: '100%', backgroundColor: colors.paper, borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card,
    paddingTop: 8,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24, paddingTop: 8 },
  title: { flex: 1, color: colors.ink, fontSize: 22, fontWeight: '600' },
  close: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  closeText: { color: colors.green, fontWeight: '600', fontSize: 16 },
  closeTextBusy: { color: colors.muted },
  content: { paddingHorizontal: 24, paddingTop: 8, paddingBottom: CONTENT_PADDING_BOTTOM },
});
