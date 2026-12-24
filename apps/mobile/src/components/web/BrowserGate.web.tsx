import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../../lib/theme';

// 14 (plan S9; ux §3 "Storage blocked"; spec §3.1, T6): web build. One localStorage probe at mount; if it throws
// (blocked site data), the app is replaced by a static screen with fixed copy and a focused "Reload"; sign-in is not
// offered. Otherwise the children render unchanged.
const H1 = 'This browser is blocking site storage';
const BODY =
  'Wellness Pass needs site storage to keep you signed in. Allow site data for this site or leave private browsing, then reload.';

type StorageGlobal = {
  localStorage?: { setItem(k: string, v: string): void; removeItem(k: string): void };
  location?: { reload(): void };
};

function storageWorks(): boolean {
  try {
    const ls = (globalThis as unknown as StorageGlobal).localStorage;
    if (!ls) return false;
    ls.setItem('wp_probe', '1');
    ls.removeItem('wp_probe');
    return true;
  } catch {
    return false;
  }
}

export function BrowserGate({ children }: { children?: ReactNode }) {
  const [ok] = useState(storageWorks);
  if (ok) return <>{children}</>;
  return <StorageBlocked />;
}

function StorageBlocked() {
  const reloadRef = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    (reloadRef.current as unknown as { focus?: () => void } | null)?.focus?.();
  }, []);
  return (
    <View style={s.screen}>
      <View style={s.center}>
        <Text testID="storage-blocked" style={s.title} accessibilityRole="header">
          {H1}
        </Text>
        <Text style={s.body}>{BODY}</Text>
        <Pressable
          ref={reloadRef}
          testID="storage-reload-button"
          accessibilityRole="button"
          onPress={() => (globalThis as unknown as StorageGlobal).location?.reload()}
          style={s.primary}
        >
          <Text style={s.primaryText}>Reload</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream, padding: 24, paddingTop: 56 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  title: { color: colors.ink, fontSize: 18, fontWeight: '600', textAlign: 'center' },
  body: { color: colors.ink, fontSize: 16, textAlign: 'center' },
  primary: { minHeight: 52, minWidth: 160, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
});
