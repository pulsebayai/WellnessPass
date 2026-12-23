import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { colors } from '../../lib/theme';

// 14 (plan S6): web build: the app in one centred column, at most 600 px wide, on the cream fill.
export function WebShell({ children }: { children?: ReactNode }) {
  return <View style={s.column}>{children}</View>;
}

const s = StyleSheet.create({
  column: { flex: 1, width: '100%', maxWidth: 600, alignSelf: 'center', backgroundColor: colors.cream },
});
