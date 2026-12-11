import { parseCenterQr } from '@wp/domain';
import { CameraView, type BarcodeScanningResult } from 'expo-camera';
import { useRouter } from 'expo-router';
import { useContext, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { onScanned, registerScanner } from '../../lib/checkin';
import { useOnline } from '../../lib/useOnline';
import { OfflineBanner } from '../OfflineBanner';
import { colors, radius } from '../../lib/theme';

type Props = { onClose: () => void };

// Android scanner (UX §3; AC-23 part, UX-AC-4, UX-AC-21). The camera and the E2E-only route both hand their text to
// `onScanned` (lib/checkin), which delivers it here while this screen is open. The center is decided on the device
// with `parseCenterQr` only: no request (R-1). A foreign code's content is never shown, opened or logged.
const TITLE = 'Scan the center QR';
const INSTRUCTION = "Point your camera at the Wellness Pass QR code at your center's counter.";
const SCANNED = 'Code scanned.';
const INVALID = "This isn't a Wellness Pass center code. Scan the QR code shown at your center's counter.";
const STARTING = 'Starting camera';
const CAMERA_ERROR = "We couldn't start the camera.";
const TRY_AGAIN = 'Try again';
const BACK_HOME = 'Back to home';
const SAME_CODE_IGNORE_MS = 3_000;
const VIBRATE_MS = 60;
const FOCUS_DELAY_MS = 300;

export function ScannerScreen({ onClose }: Props) {
  // Edge-to-edge: clear the Android nav bar by the dynamic bottom inset (0 with gesture navigation; owner B9(g), #68).
  // The provider is ExpoRoot's SafeAreaProvider; without one (bare component renders) the inset is 0.
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const router = useRouter();
  const [scanning, setScanning] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const stopped = useRef(false);
  const lastInvalid = useRef<{ text: string; at: number } | null>(null);
  const titleRef = useRef<ComponentRef<typeof Text> | null>(null);
  const errorRef = useRef<ComponentRef<typeof Text> | null>(null);
  // Every bump moves accessibility focus to the title: on open, and after "Try again" removes the focused card
  // (UX §0 item 9.5: when the focused element disappears, focus returns to the screen's target).
  const [titleFocus, setTitleFocus] = useState(0);
  const online = useOnline();
  // UX §3 States (B4b): the camera starts, may fail to mount, and is released while the app is in the background.
  // `cameraKey` gives every (re)start a fresh CameraView. The app is assumed in the foreground at mount (the scanner
  // opens from a tap); only AppState change events move it.
  const [camera, setCamera] = useState<'starting' | 'ready' | 'error'>('starting');
  const [cameraKey, setCameraKey] = useState(0);
  const [foreground, setForeground] = useState(true);
  const cameraFailed = useRef(false);

  const restartCamera = () => {
    cameraFailed.current = false;
    setCamera('starting');
    setCameraKey((k) => k + 1);
  };

  const decide = useRef<(text: string) => void>(() => undefined);
  decide.current = (text: string) => {
    if (stopped.current) return; // one decode per burst
    if (cameraFailed.current) return; // no decode while the camera-error card shows
    const slug = parseCenterQr(text);
    if (slug === null) {
      const now = Date.now();
      const last = lastInvalid.current;
      if (last && last.text === text && now - last.at < SAME_CODE_IGNORE_MS) {
        // Held in view (designer item 7): every callback restarts the window, so it is announced again only after
        // 3 s without it (or after another code); the inline message stays.
        last.at = now;
        return;
      }
      lastInvalid.current = { text, at: now };
      setInvalid(true);
      AccessibilityInfo.announceForAccessibility(INVALID);
      return;
    }
    stopped.current = true;
    setScanning(false);
    setInvalid(false);
    Vibration.vibrate(VIBRATE_MS);
    AccessibilityInfo.announceForAccessibility(SCANNED);
    router.replace(`/checkin/${slug}`);
  };

  useEffect(() => registerScanner((text) => decide.current(text)), []);

  // Release the camera when the app leaves the foreground; restart it (Starting again) when it returns.
  useEffect(() => {
    let wasActive = true;
    const sub = AppState.addEventListener('change', (next) => {
      const active = next === 'active';
      if (active === wasActive) return;
      wasActive = active;
      setForeground(active);
      if (active) restartCamera();
    });
    return () => sub.remove();
  }, []);

  // On open (and after camera-card "Try again"), focus goes to the title; the instruction follows in reading order.
  useEffect(() => {
    const t = setTimeout(() => {
      const node = titleRef.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [titleFocus]);

  // The camera-error card replaces the preview: focus moves to its message once, nothing is announced (§0 item 9.4).
  const cameraError = camera === 'error';
  useEffect(() => {
    if (!cameraError) return;
    const t = setTimeout(() => {
      const node = errorRef.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [cameraError]);

  const tryAgain = () => {
    restartCamera();
    setTitleFocus((n) => n + 1);
  };

  const showCamera = foreground && camera !== 'error';

  return (
    <View style={s.screen}>
      {showCamera && (
        <CameraView
          key={cameraKey}
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={scanning ? (r: BarcodeScanningResult) => onScanned(r.data) : undefined}
          onCameraReady={() => setCamera((c) => (c === 'starting' ? 'ready' : c))}
          onMountError={() => {
            cameraFailed.current = true;
            setCamera('error');
          }}
          accessible={false}
          importantForAccessibility="no"
        />
      )}
      <View style={s.overlay} pointerEvents="box-none">
        <View style={s.topBar}>
          {!online && (
            <View style={s.banner}>
              <OfflineBanner />
            </View>
          )}
          <View style={s.topRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close scanner"
              onPress={onClose}
              style={s.close}
            >
              <Text style={s.closeText}>Close</Text>
            </Pressable>
            <Text ref={titleRef} style={s.title} accessibilityRole="header">
              {TITLE}
            </Text>
          </View>
        </View>
        <View style={[s.middle, camera !== 'ready' && s.middleBlack]} pointerEvents="box-none">
          {camera === 'error' ? (
            // The card scrolls under the top bar at large font sizes; the camera preview is never in a ScrollView.
            <ScrollView style={s.errorScroll} contentContainerStyle={s.errorScrollContent}>
              <View style={s.errorCard}>
                <View style={s.errorRow}>
                  <Text style={s.invalidIcon} importantForAccessibility="no">
                    !
                  </Text>
                  <Text ref={errorRef} style={s.errorText}>
                    {CAMERA_ERROR}
                  </Text>
                </View>
                <Pressable accessibilityRole="button" onPress={tryAgain} style={s.primary}>
                  <Text style={s.primaryText}>{TRY_AGAIN}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={onClose} style={s.secondary}>
                  <Text style={s.secondaryText}>{BACK_HOME}</Text>
                </Pressable>
              </View>
            </ScrollView>
          ) : camera === 'starting' || !foreground ? (
            // One accessible element read once; the spinner itself is hidden from TalkBack (§0 item 9.3).
            <View style={s.starting} pointerEvents="none" accessible accessibilityLabel={STARTING}>
              <ActivityIndicator color={colors.paper} importantForAccessibility="no" accessibilityElementsHidden />
              <Text style={s.startingText}>{STARTING}</Text>
            </View>
          ) : (
            <View style={s.frame} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
              <View style={[s.corner, s.tl]} />
              <View style={[s.corner, s.tr]} />
              <View style={[s.corner, s.bl]} />
              <View style={[s.corner, s.br]} />
            </View>
          )}
        </View>
        <View style={[s.bottomPanel, { paddingBottom: PANEL_PADDING + bottomInset }]}>
          <Text style={s.instruction}>{INSTRUCTION}</Text>
          {invalid && (
            <View style={s.invalid}>
              <Text style={s.invalidIcon} importantForAccessibility="no" accessibilityElementsHidden>
                !
              </Text>
              <Text style={s.invalidText}>{INVALID}</Text>
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

const CORNER = 28;
const PANEL_PADDING = 24;

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'space-between' },
  topBar: {
    backgroundColor: colors.ink,
    paddingTop: 40,
    paddingHorizontal: 8,
    paddingBottom: 8,
  },
  banner: { paddingHorizontal: 8, paddingTop: 4 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  close: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 8 },
  closeText: { color: colors.paper, fontWeight: '600', fontSize: 16 },
  title: { color: colors.paper, fontWeight: '600', fontSize: 18, flexShrink: 1 },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.35)' },
  middleBlack: { backgroundColor: '#000' },
  starting: { alignItems: 'center', gap: 12 },
  startingText: { color: colors.paper, fontSize: 16 },
  errorScroll: { flex: 1, alignSelf: 'stretch' },
  errorScrollContent: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 16 },
  errorCard: {
    width: '85%',
    maxWidth: 360,
    backgroundColor: colors.paper,
    borderRadius: radius.card,
    padding: 20,
    gap: 12,
  },
  errorRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  errorText: { color: colors.danger, fontSize: 16, lineHeight: 24, flexShrink: 1 },
  primary: {
    minHeight: 52,
    borderRadius: radius.input,
    backgroundColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  primaryText: { color: colors.paper, fontWeight: '600', fontSize: 16 },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  secondaryText: { color: colors.ink, fontWeight: '600', fontSize: 16 },
  frame: { width: '70%', maxWidth: 280, aspectRatio: 1 },
  corner: { position: 'absolute', width: CORNER, height: CORNER, borderColor: colors.paper },
  tl: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4 },
  tr: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4 },
  bl: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4 },
  br: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4 },
  bottomPanel: {
    backgroundColor: colors.ink,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    padding: PANEL_PADDING,
    gap: 12,
  },
  instruction: { color: colors.paper, fontSize: 16, lineHeight: 24 },
  invalid: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'flex-start',
    backgroundColor: colors.paper,
    borderRadius: radius.input,
    padding: 12,
  },
  invalidIcon: { color: colors.danger, fontWeight: '700', fontSize: 16 },
  invalidText: { color: colors.danger, fontSize: 15, lineHeight: 22, flexShrink: 1 },
});
