import type { Session } from '@supabase/supabase-js';
import { mobileMode, type RoleAssignmentRow } from '@wp/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { HomeScreen, type HomeCenter } from '../components/HomeScreen';
import { LoadingScreen } from '../components/LoadingScreen';
import { SignInScreen } from '../components/SignInScreen';
import { signInWithPin, signOutLocal } from '../lib/auth';
import { supabase, type Profile } from '../lib/supabase';
import { Sentry } from '../lib/sentry';
import { colors } from '../lib/theme';
import { useOnline } from '../lib/useOnline';

const DEBUG_ENV = ['dev', 'staging'].includes(process.env.EXPO_PUBLIC_WP_ENV ?? '');
const sendTestError = () => Sentry.captureException(new Error('Wellness Pass Sentry test error (mobile)'));

const ASSIGNMENT_COLUMNS = 'id, role, center_id, center_name, center_slug, center_location, center_timezone';
const ACCESS_ENDED = 'Your staff access has ended. Ask your center admin if this is wrong.';
const ACCESS_CHANGED = 'Your access changed. Please sign in again.';

type Account = { displayName: string; mode: 'member' | 'staff'; centers: HomeCenter[] };

function toAccount(profile: Profile, rows: readonly RoleAssignmentRow[]): Account {
  const centers: HomeCenter[] = [];
  for (const r of rows) {
    if ((r.role === 'staff' || r.role === 'center_admin') && r.center_id !== null) {
      centers.push({ id: r.center_id, name: r.center_name ?? '', location: r.center_location, role: r.role });
    }
  }
  return { displayName: profile.display_name, mode: mobileMode(rows), centers };
}

export default function Index() {
  const online = useOnline();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [account, setAccount] = useState<Account | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [accessChanged, setAccessChanged] = useState(false);
  const [endedNotice, setEndedNotice] = useState(false);
  // Per signed-in user, for this app run: was staff mode shown, and was the "access ended" notice dismissed?
  const staffShown = useRef(false);
  const noticeDismissed = useRef(false);
  const loadSeq = useRef(0);
  const userId = session?.user.id ?? null;

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  // A different (or no) user: forget the previous account and the run-scoped notice state.
  useEffect(() => {
    setAccount(null);
    setLoadError(false);
    setEndedNotice(false);
    staffShown.current = false;
    noticeDismissed.current = false;
    if (userId) setAccessChanged(false);
  }, [userId]);

  // Re-read own profile + assignments (start, foreground, Try again, reconnect; AC-11). RLS decides what comes back.
  const load = useCallback(async () => {
    if (!userId) return;
    const seq = ++loadSeq.current;
    setLoadError(false);
    const [p, r] = await Promise.all([
      supabase.from('profiles').select('display_name').eq('id', userId).maybeSingle(),
      supabase.from('my_role_assignments').select(ASSIGNMENT_COLUMNS),
    ]);
    if (seq !== loadSeq.current) return; // a newer read is in flight
    if (p.error || r.error) {
      // Keep the last loaded account (offline: last known centers); only a first load shows the error screen.
      setLoadError(true);
      return;
    }
    if (!p.data) {
      // Own profile invisible (temporary-PIN gate or account gone, AC-16): the session no longer works (UX §6, R9).
      setAccessChanged(true);
      await signOutLocal();
      return;
    }
    const next = toAccount(p.data as Profile, (r.data ?? []) as RoleAssignmentRow[]);
    if (next.mode === 'staff') staffShown.current = true;
    else if (staffShown.current && !noticeDismissed.current) setEndedNotice(true);
    setAccount(next);
  }, [userId]);

  // Load on sign-in, and again when the connection comes back.
  useEffect(() => { void load(); }, [load, online]);

  // Re-read whenever the app returns to the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load();
    });
    return () => sub.remove();
  }, [load]);

  const dismissNotice = useCallback(() => {
    noticeDismissed.current = true;
    setEndedNotice(false);
  }, []);

  if (session === undefined) return <LoadingScreen online={online} state="loading" onRetry={load} onSignOut={signOutLocal} />;
  if (!session) {
    if (!accessChanged) return <SignInScreen online={online} submit={signInWithPin} />;
    return (
      <View style={s.fill}>
        <View style={s.info} accessibilityLiveRegion="polite">
          <Text style={s.infoIcon} importantForAccessibility="no" accessibilityElementsHidden>i</Text>
          <Text style={s.infoText}>{ACCESS_CHANGED}</Text>
        </View>
        <SignInScreen online={online} submit={signInWithPin} />
      </View>
    );
  }
  if (!account) {
    return <LoadingScreen online={online} state={loadError ? 'error' : 'loading'} onRetry={load} onSignOut={signOutLocal} />;
  }
  return (
    <HomeScreen
      displayName={account.displayName}
      mode={account.mode}
      centers={account.centers}
      online={online}
      notice={account.mode === 'member' && endedNotice ? ACCESS_ENDED : null}
      onDismissNotice={dismissNotice}
      onSignOut={signOutLocal}
      onTestError={DEBUG_ENV ? sendTestError : undefined}
    />
  );
}

const s = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.cream },
  info: { flexDirection: 'row', gap: 8, backgroundColor: colors.mint, marginHorizontal: 24, marginTop: 56, padding: 16, borderRadius: 12 },
  infoIcon: { color: colors.ink, fontWeight: '700' },
  infoText: { flex: 1, color: colors.ink, fontSize: 16 },
});
