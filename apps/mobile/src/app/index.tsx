import type { Session } from '@supabase/supabase-js';
import { mobileMode, type RoleAssignmentRow } from '@wp/domain';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { HomeScreen, type HomeCenter } from '../components/HomeScreen';
import { LoadingScreen } from '../components/LoadingScreen';
import { SignInScreen } from '../components/SignInScreen';
import { changePinAndSignIn, signInWithPin, signOutLocal } from '../lib/auth';
import { supabase, type MyMembership, type MyVisit, type Profile } from '../lib/supabase';
import { createNavGuard, NavGuardContext } from '../lib/navGuard';
import { Sentry } from '../lib/sentry';
import { useMemberCenter } from '../lib/useMemberCenter';
import { useOnline } from '../lib/useOnline';
import { useWebTitle } from '../lib/useWebTitle';
import { IS_WEB } from '../lib/webCaps';
import { fetchActiveVisits } from '../lib/visits';
import { loadMemberships } from '../lib/wallet';
import { noteUserSignOut, takeSignOutReason } from '../lib/webPlatform';

const DEBUG_ENV = ['dev', 'staging'].includes(process.env.EXPO_PUBLIC_WP_ENV ?? '');
const sendTestError = () => Sentry.captureException(new Error('Wellness Pass Sentry test error (mobile)'));

const ASSIGNMENT_COLUMNS = 'id, role, center_id, center_name, center_slug, center_location, center_timezone';
const ACCESS_ENDED = 'Your staff access has ended. Ask your center admin if this is wrong.';
const ACCESS_CHANGED = 'Your access changed. Please sign in again.';
// 14 S10 (ux §2): web only, after the automatic idle sign-out (native: takeSignOutReason() is always null).
const IDLE_SIGNED_OUT = 'You were signed out after 30 minutes without activity.';

// memberships null = the `my_memberships` read failed (§9a "Error while online"); `loaded` counts successful reads,
// so the wallet re-reads its first history page with every account read (§9a l.476).
// 04: `visits` = the member's active visits (one per center at most; the last successful read); `openKey` changes
// once per start/foreground read, so the status screen opens at most once per start/foreground (UX §9).
type Account = {
  displayName: string;
  mode: 'member' | 'staff';
  centers: HomeCenter[];
  memberships: MyMembership[] | null;
  loaded: number;
  visits: readonly MyVisit[];
  openKey: number;
};

const NO_MEMBERSHIPS: readonly MyMembership[] = [];

function toAccount(
  profile: Profile,
  rows: readonly RoleAssignmentRow[],
  memberships: MyMembership[] | null,
  loaded: number,
  visits: readonly MyVisit[],
  openKey: number,
): Account {
  const centers: HomeCenter[] = [];
  for (const r of rows) {
    if ((r.role === 'staff' || r.role === 'center_admin') && r.center_id !== null) {
      centers.push({ id: r.center_id, name: r.center_name ?? '', location: r.center_location, role: r.role });
    }
  }
  return { displayName: profile.display_name, mode: mobileMode(rows), centers, memberships, loaded, visits, openKey };
}

export default function Index() {
  const online = useOnline();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [account, setAccount] = useState<Account | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [accessChanged, setAccessChanged] = useState(false);
  const [idleSignedOut, setIdleSignedOut] = useState(false);
  const [endedNotice, setEndedNotice] = useState(false);
  const [webHomeTitle, setWebHomeTitle] = useState('Wellness Pass');
  // Per signed-in user, for this app run: was staff mode shown, and was the "access ended" notice dismissed?
  const staffShown = useRef(false);
  const noticeDismissed = useRef(false);
  const loadSeq = useRef(0);
  const loadedCount = useRef(0);
  // Session no longer works (UX §6 R9, AC-17): a SIGNED_OUT the app did not ask for (e.g. supabase-js
  // dropped the session after a rejected token refresh) while a user was signed in → "Your access changed".
  const signedIn = useRef(false);
  const appSignOut = useRef(false);
  const userId = session?.user.id ?? null;
  useWebTitle(userId ? webHomeTitle : null);
  // 04 UX §9: a start or foreground asks the next successful account read to open the active visit (once).
  const wantOpen = useRef(false);
  const openSeq = useRef(0);
  const openConsumed = useRef(0);
  const focused = useIsFocused();
  // 04 B10b (I-2, M-2): one guard for Check in, the wallet row and the auto-open; released only when the wallet
  // regains focus (blur → focus) or the user changes.
  const navGuard = useRef(createNavGuard()).current;

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      signedIn.current = !!data.session;
      // 14 S15a (R31): an idle sign-out on another route (e.g. /visit → /) still shows the idle line here.
      if (!data.session && takeSignOutReason() === 'idle') setIdleSignedOut(true);
      setSession(data.session);
    });
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === 'SIGNED_OUT' && signedIn.current && !appSignOut.current) {
        // 14 S10: the web idle watcher's sign-outs are not "access changed": 'idle' → the idle line, 'user' (the idle
        // dialog's Sign out) → no line.
        const reason = takeSignOutReason();
        if (reason === 'idle') setIdleSignedOut(true);
        else if (reason !== 'user') setAccessChanged(true);
      }
      signedIn.current = !!s;
      setSession(s);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  /** Every sign-out the app starts (Sign out button, AC-16 path) goes through here, so it is not read as unsolicited. */
  const signOut = useCallback(async () => {
    appSignOut.current = true;
    try {
      // 14 S15a (R32): other tabs show no line after a user-chosen sign-out (native: a no-op).
      noteUserSignOut();
      await signOutLocal();
    } finally {
      appSignOut.current = false;
    }
  }, []);

  // A different (or no) user: forget the previous account and the run-scoped notice state.
  useEffect(() => {
    loadSeq.current++; // a read still in flight for the previous user must not set its account
    setAccount(null);
    setLoadError(false);
    setEndedNotice(false);
    staffShown.current = false;
    noticeDismissed.current = false;
    wantOpen.current = !!userId;
    navGuard.release();
    if (userId) {
      setAccessChanged(false);
      setIdleSignedOut(false);
    }
  }, [userId, navGuard]);

  // Re-read own profile + assignments + memberships (start, foreground, Try again, reconnect, pull-to-refresh; AC-11).
  // RLS decides what comes back.
  const load = useCallback(async () => {
    if (!userId) return;
    const seq = ++loadSeq.current;
    setLoadError(false);
    const [p, r, m, v] = await Promise.all([
      supabase.from('profiles').select('display_name').eq('id', userId).maybeSingle(),
      supabase.from('my_role_assignments').select(ASSIGNMENT_COLUMNS),
      loadMemberships().then(
        (rows) => rows,
        () => null,
      ),
      // Active visits (04 UX §1/§9): a failed read keeps the last list; it never blocks the account.
      fetchActiveVisits().then(
        (rows) => rows,
        () => null,
      ),
    ]);
    if (seq !== loadSeq.current) return; // a newer read is in flight
    if (p.error || r.error) {
      // Keep the last loaded name, mode and centers (offline: last known centers); only a first load shows the error
      // screen. Memberships follow their own read (§9a l.477): a failed read drops them into the error state, a
      // successful one replaces them and bumps `loaded`, so the hero and the history always come from the same read.
      // The counter is taken outside the updater (StrictMode may run it twice).
      const loaded = m ? ++loadedCount.current : null;
      setAccount((prev) =>
        prev ? { ...prev, memberships: m, loaded: loaded ?? prev.loaded, visits: v ?? prev.visits } : prev,
      );
      setLoadError(true);
      return;
    }
    if (!p.data) {
      // Own profile invisible (temporary-PIN gate or account gone, AC-16): the session no longer works (UX §6, R9).
      setAccessChanged(true);
      await signOut();
      return;
    }
    // A failed memberships read alone never blocks the account: member → credits error card, staff → Staff home
    // without the Member view card.
    // A failed visit read (`v === null`) keeps the previous list and leaves a pending start/foreground open for the
    // next read whose visit read succeeds (reconnect, Try again, pull-to-refresh), once.
    let openKey = openSeq.current;
    if (wantOpen.current && v !== null) {
      wantOpen.current = false;
      openKey = ++openSeq.current;
    }
    const next = toAccount(
      p.data as Profile,
      (r.data ?? []) as RoleAssignmentRow[],
      m,
      ++loadedCount.current,
      v ?? [],
      openKey,
    );
    if (next.mode === 'staff') staffShown.current = true;
    else if (staffShown.current && !noticeDismissed.current) setEndedNotice(true);
    setAccount((prev) => (v === null && prev ? { ...next, visits: prev.visits } : next));
  }, [userId, signOut]);

  // Load on start / sign-in / user change (also offline: 03 B6 cold start), and on reconnect (false → true) only (A-48).
  const lastOnline = useRef(online);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const was = lastOnline.current;
    lastOnline.current = online;
    if (online && !was) void load();
  }, [online, load]);

  // Re-read whenever the app returns to the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        wantOpen.current = true;
        void load();
      }
    });
    return () => sub.remove();
  }, [load]);

  // 04 UX-AC-8 (P-9): re-read once when the wallet regains focus after a blur, i.e. on return from the check-in flow
  // (`/scan`, `/checkin/[slug]`, `/visit`). Never on mount, on a re-render or on blur alone. The re-read clears a
  // pending start/foreground open, so it can never re-open `/visit`.
  const blurred = useRef(false);
  useEffect(() => {
    if (!focused) {
      blurred.current = true;
      return;
    }
    if (!blurred.current) return;
    blurred.current = false;
    navGuard.release();
    wantOpen.current = false;
    void load();
  }, [focused, load, navGuard]);

  // 04 UX §9: member mode only (never staff, never Member view), once per start/foreground, when an active visit is at
  // the wallet's selected center: open its status screen on top of the wallet (Back → wallet).
  const { selected } = useMemberCenter(userId ?? '', account?.memberships ?? NO_MEMBERSHIPS);
  useEffect(() => {
    if (!account || account.openKey === openConsumed.current) return;
    const ms = account.memberships;
    if (account.mode === 'member' && ms && ms.length > 0 && !selected) return; // stored center not read yet
    openConsumed.current = account.openKey;
    if (account.mode !== 'member' || !focused || !selected) return;
    const visit = account.visits.find((x) => x.center_id === selected.center_id);
    if (visit) navGuard.push({ pathname: '/visit', params: { centerId: visit.center_id } });
  }, [account, selected, focused, navGuard]);

  const dismissNotice = useCallback(() => {
    noticeDismissed.current = true;
    setEndedNotice(false);
  }, []);

  if (session === undefined) return <LoadingScreen online={online} state="loading" onRetry={load} onSignOut={signOut} />;
  if (!session) {
    return (
      <SignInScreen online={online} submit={signInWithPin} changePin={changePinAndSignIn}
        info={accessChanged ? ACCESS_CHANGED : idleSignedOut ? IDLE_SIGNED_OUT : null} />
    );
  }
  if (!account) {
    // Offline with no account yet: the offline card at once, not a spinner while the reads retry (owner choice, 5 Dec).
    return <LoadingScreen online={online} state={loadError || !online ? 'error' : 'loading'} onRetry={load} onSignOut={signOut} />;
  }
  return (
    <NavGuardContext.Provider value={navGuard}>
    <HomeScreen
      displayName={account.displayName}
      mode={account.mode}
      centers={account.centers}
      userId={userId ?? undefined}
      memberships={account.memberships ?? undefined}
      membershipsError={account.memberships === null}
      refreshKey={account.loaded}
      activeVisits={account.visits}
      onRefresh={load}
      online={online}
      notice={account.mode === 'member' && endedNotice ? ACCESS_ENDED : null}
      onDismissNotice={dismissNotice}
      onSignOut={signOut}
      onTestError={DEBUG_ENV ? sendTestError : undefined}
      onWebTitle={IS_WEB ? setWebHomeTitle : undefined}
    />
    </NavGuardContext.Provider>
  );
}

