import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { colors, radius } from '../lib/theme';
import { useWebTitle } from '../lib/useWebTitle';
import { webHeadingProps } from '../lib/webProps';

// Shown for an unknown route and for /_sitemap (#69, D-51). Fixed copy only: it never reads the link that opened it
// (no params, pathname, segments or Linking), reads no server data and writes nothing.
const TITLE = "This link doesn't open anything in Wellness Pass";

export function NotFoundScreen() {
  useWebTitle('Not found · Wellness Pass');
  return (
    <View testID="not-found-screen" style={s.screen}>
      <View style={s.center}>
        <Text style={s.title} {...webHeadingProps(1)}>{TITLE}</Text>
        <Pressable testID="not-found-home" onPress={() => router.replace('/')} style={s.primary}>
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
  primary: { minHeight: 52, minWidth: 160, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
});
