import { useCameraPermissions } from 'expo-camera';
import { useEffect, useRef, type ComponentRef } from 'react';
import { AccessibilityInfo, ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../../lib/theme';

type Props = {
  /** The camera is allowed (already, or after "Allow camera"): the flow opens the scanner. */
  onGranted: () => void;
  /** "Back", "Not now" or "Back to home": back to the wallet. */
  onClose: () => void;
};

// Android camera permission (UX §2; AC-27, UX-AC-2). Reads the permission itself (get only); the system dialog opens
// only from "Allow camera". Info states, never an error (no "!"). No center picker or typed center (O-7).
const COPY = {
  first: {
    h1: 'Scan to check in',
    body: "Wellness Pass uses your camera only to read the QR code at your center's counter. It doesn't take or save photos.",
  },
  denied: {
    h1: 'Camera access is off',
    body: 'To check in, Wellness Pass needs your camera to scan the QR code at the counter.',
  },
  blocked: {
    h1: 'Turn on camera access in Settings',
    body: 'Camera access is turned off for Wellness Pass. Open Settings, tap Permissions, then Camera, and choose Allow only while using the app.',
  },
} as const;

type SubState = keyof typeof COPY;

const FOCUS_DELAY_MS = 300;
const CHECKING = 'Checking camera access';

export function CameraPermissionScreen({ onGranted, onClose }: Props) {
  const [permission, requestPermission] = useCameraPermissions();
  const grantedSent = useRef(false);
  const h1Ref = useRef<ComponentRef<typeof Text> | null>(null);

  const sub: SubState | null =
    permission === null || permission.granted
      ? null
      : permission.status === 'undetermined'
        ? 'first'
        : permission.canAskAgain
          ? 'denied'
          : 'blocked';

  useEffect(() => {
    if (permission?.granted && !grantedSent.current) {
      grantedSent.current = true;
      onGranted();
    }
  }, [permission, onGranted]);

  // Focus starts on the h1 of each sub-state (the new h1 announces the change).
  useEffect(() => {
    if (sub === null) return;
    const t = setTimeout(() => {
      const node = h1Ref.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [sub]);

  if (sub === null) {
    return (
      // One accessible element read once; the spinner itself is hidden from TalkBack (UX §0 item 9.3).
      <View style={s.loading}>
        <View style={s.loadingGroup} accessible accessibilityLabel={CHECKING}>
          <ActivityIndicator
            color={colors.green}
            size="large"
            importantForAccessibility="no"
            accessibilityElementsHidden
          />
          <Text style={s.loadingText}>{CHECKING}</Text>
        </View>
      </View>
    );
  }

  const allow = () => {
    void requestPermission().catch(() => undefined);
  };
  const openSettings = () => {
    void Linking.openSettings().catch(() => undefined);
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content}>
      {sub === 'first' && (
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onClose} style={s.headerButton}>
            <Text style={s.headerText}>Back</Text>
          </Pressable>
        </View>
      )}
      <View style={s.card}>
        <Text ref={h1Ref} style={s.h1} accessibilityRole="header">
          {COPY[sub].h1}
        </Text>
        <Text style={s.body}>{COPY[sub].body}</Text>
      </View>
      {sub === 'blocked' ? (
        <>
          <Pressable accessibilityRole="button" accessibilityLabel="Open Settings" onPress={openSettings} style={s.primary}>
            <Text style={s.primaryText}>Open Settings</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Back to home" onPress={onClose} style={s.secondary}>
            <Text style={s.secondaryText}>Back to home</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Pressable accessibilityRole="button" accessibilityLabel="Allow camera" onPress={allow} style={s.primary}>
            <Text style={s.primaryText}>Allow camera</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Not now" onPress={onClose} style={s.secondary}>
            <Text style={s.secondaryText}>Not now</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  loading: { flex: 1, backgroundColor: colors.cream, alignItems: 'center', justifyContent: 'center' },
  loadingGroup: { alignItems: 'center', gap: 12 },
  loadingText: { color: colors.muted, fontSize: 16 },
  screen: { flex: 1, backgroundColor: colors.cream },
  content: { padding: 24, paddingTop: 48, gap: 16 },
  header: { flexDirection: 'row' },
  headerButton: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  headerText: { color: colors.green, fontWeight: '600', fontSize: 16 },
  card: { backgroundColor: colors.paper, borderRadius: radius.card, padding: 24, gap: 12 },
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
