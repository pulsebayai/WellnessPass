import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { colors, radius } from '../lib/theme';
import { useWebTitle } from '../lib/useWebTitle';

// Web build only (14 spec §3.6, AC-11, C-1; ux §3 "/scan on web"): the browser has no camera, so /scan is a static
// screen with fixed copy and one "Back to home". It reads no param, path or link, calls no server and writes nothing.
const TITLE = 'No camera in the browser';
const BODY = "Scan the QR code at your center's counter with your phone's camera app.";

export default function ScanWeb() {
  useWebTitle('Check in · Wellness Pass');
  return (
    <View testID="scan-web" style={s.screen}>
      <View style={s.center}>
        <Text style={s.title} accessibilityRole="header">
          {TITLE}
        </Text>
        <Text style={s.body}>{BODY}</Text>
        <Pressable onPress={() => router.replace('/')} style={s.primary} accessibilityRole="button">
          <Text style={s.primaryText}>Back to home</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream, padding: 24, paddingTop: 56 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  title: { color: colors.ink, fontSize: 18, fontWeight: '600', textAlign: 'center' },
  body: { color: colors.muted, fontSize: 16, textAlign: 'center' },
  primary: { minHeight: 52, minWidth: 160, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
});
