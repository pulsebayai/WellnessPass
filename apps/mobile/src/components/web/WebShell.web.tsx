import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { colors } from '../../lib/theme';
import { BrowserGate } from './BrowserGate';
import { IdleSignOut } from './IdleSignOut';

// 14 (plan S6, S9): web build: the app in one centred column, at most 600 px wide, on the cream fill, behind the
// storage-blocked gate (ux §3), with the idle sign-out dialog (S10, ux §2) on every route.
export function WebShell({ children }: { children?: ReactNode }) {
  return (
    <View style={s.column}>
      <BrowserGate>
        {children}
        <IdleSignOut />
      </BrowserGate>
    </View>
  );
}

const s = StyleSheet.create({
  column: { flex: 1, width: '100%', maxWidth: 600, alignSelf: 'center', backgroundColor: colors.cream },
});
