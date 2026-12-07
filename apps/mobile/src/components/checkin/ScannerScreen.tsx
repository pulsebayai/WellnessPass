import { parseCenterQr } from '@wp/domain';
import { CameraView, type BarcodeScanningResult } from 'expo-camera';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, Vibration, View } from 'react-native';
import { onScanned, registerScanner } from '../../lib/checkin';
import { colors, radius } from '../../lib/theme';

type Props = { onClose: () => void };

// Android scanner (UX §3; AC-23 part, UX-AC-4, UX-AC-21). The camera and the E2E-only route both hand their text to
// `onScanned` (lib/checkin), which delivers it here while this screen is open. The center is decided on the device
// with `parseCenterQr` only: no request (R-1). A foreign code's content is never shown, opened or logged.
const TITLE = 'Scan the center QR';
const INSTRUCTION = "Point your camera at the Wellness Pass QR code at your center's counter.";
const SCANNED = 'Code scanned.';
const INVALID = "This isn't a Wellness Pass center code. Scan the QR code shown at your center's counter.";
const SAME_CODE_IGNORE_MS = 3_000;
const VIBRATE_MS = 60;
const FOCUS_DELAY_MS = 300;

export function ScannerScreen({ onClose }: Props) {
  const router = useRouter();
  const [scanning, setScanning] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const stopped = useRef(false);
  const lastInvalid = useRef<{ text: string; at: number } | null>(null);
  const titleRef = useRef<ComponentRef<typeof Text> | null>(null);

  const decide = useRef<(text: string) => void>(() => undefined);
  decide.current = (text: string) => {
    if (stopped.current) return; // one decode per burst
    const slug = parseCenterQr(text);
    if (slug === null) {
      const now = Date.now();
      const last = lastInvalid.current;
      if (last && last.text === text && now - last.at < SAME_CODE_IGNORE_MS) return;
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

  // On open, focus goes to the title; the instruction follows in reading order.
  useEffect(() => {
    const t = setTimeout(() => {
      const node = titleRef.current;
      if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, []);

  return (
    <View style={s.screen}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={scanning ? (r: BarcodeScanningResult) => onScanned(r.data) : undefined}
        accessible={false}
        importantForAccessibility="no"
      />
      <View style={s.overlay} pointerEvents="box-none">
        <View style={s.topBar}>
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
        <View style={s.middle} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <View style={s.frame}>
            <View style={[s.corner, s.tl]} />
            <View style={[s.corner, s.tr]} />
            <View style={[s.corner, s.bl]} />
            <View style={[s.corner, s.br]} />
          </View>
        </View>
        <View style={s.bottomPanel}>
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

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'space-between' },
  topBar: {
    backgroundColor: colors.ink,
    paddingTop: 40,
    paddingHorizontal: 8,
    paddingBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  close: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 8 },
  closeText: { color: colors.paper, fontWeight: '600', fontSize: 16 },
  title: { color: colors.paper, fontWeight: '600', fontSize: 18, flexShrink: 1 },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.35)' },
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
    padding: 24,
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
