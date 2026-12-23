import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { signOutLocal } from '../../lib/auth';
import { colors, radius } from '../../lib/theme';
import { noteUserSignOut, subscribeIdle, type IdleState } from '../../lib/webPlatform';
import { BottomSheet } from '../BottomSheet';

// 14 (plan S10; spec §6.3; ux §2 + designer S10 ruling): web build. The 28-min warning of the idle sign-out, as a
// BottomSheet dialog: title "Still there?" (`idle-warning`, takes focus on open), the countdown line (visual only, not
// re-announced), "Stay signed in" (first in Tab order) and "Sign out". Stay, Esc and the scrim close it; the press or
// key itself is input, so the watcher clears the warning at its next check. The dialog's Sign out is a chosen sign-out
// (local, Sign in with no info line). The automatic sign-out at 30 min is the watcher's (webPlatform.web).
const TITLE = 'Still there?';
const STAY = 'Stay signed in';
const SIGN_OUT = 'Sign out';
const body = (left: string) => `For safety on shared devices, you'll be signed out in ${left}.`;

function mss(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const sec = total % 60;
  return `${m}:${sec < 10 ? '0' : ''}${sec}`;
}

export function IdleSignOut() {
  const [idle, setIdle] = useState<IdleState>({ warning: false, deadline: null });
  // The deadline the user dismissed (Stay / Esc): hidden until the watcher reports a new warning.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => subscribeIdle(setIdle), []);

  const open = idle.warning && idle.deadline !== null && idle.deadline !== dismissed;

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open]);

  const stay = () => setDismissed(idle.deadline);
  const signOut = () => {
    setDismissed(idle.deadline);
    noteUserSignOut();
    void signOutLocal().catch(() => undefined);
  };

  return (
    <BottomSheet visible={open} title={TITLE} titleTestID="idle-warning" showClose={false} onClose={stay}>
      <Text style={s.body}>{body(mss((idle.deadline ?? now) - now))}</Text>
      <Pressable testID="idle-stay-button" accessibilityRole="button" onPress={stay} style={s.primary}>
        <Text style={s.primaryText}>{STAY}</Text>
      </Pressable>
      <Pressable testID="idle-signout-button" accessibilityRole="button" onPress={signOut} style={s.secondary}>
        <Text style={s.secondaryText}>{SIGN_OUT}</Text>
      </Pressable>
    </BottomSheet>
  );
}

const s = StyleSheet.create({
  body: { color: colors.ink, fontSize: 16, marginBottom: 16 },
  primary: {
    minHeight: 56,
    borderRadius: radius.input,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  primaryText: { color: colors.paper, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  secondaryText: { color: colors.green, fontSize: 16, fontWeight: '600' },
});
