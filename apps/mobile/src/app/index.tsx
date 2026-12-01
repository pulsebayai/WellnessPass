import type { Session } from '@supabase/supabase-js';
import { useCallback, useEffect, useState } from 'react';
import { HomeScreen } from '../components/HomeScreen';
import { LoadingScreen } from '../components/LoadingScreen';
import { SignInScreen } from '../components/SignInScreen';
import { signInWithPin, signOutLocal } from '../lib/auth';
import { supabase, type Profile } from '../lib/supabase';
import { Sentry } from '../lib/sentry';
import { useOnline } from '../lib/useOnline';

const DEBUG_ENV = ['dev', 'staging'].includes(process.env.EXPO_PUBLIC_WP_ENV ?? '');
const sendTestError = () => Sentry.captureException(new Error('Wellness Pass Sentry test error (mobile)'));

export default function Index() {
  const online = useOnline();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const loadProfile = useCallback(async () => {
    if (!session) { setProfile(null); return; }
    setProfileError(false);
    const { data, error } = await supabase.from('profiles').select('display_name, app_role').eq('id', session.user.id).maybeSingle();
    if (error || !data) setProfileError(true);
    else setProfile(data as Profile);
  }, [session]);

  // Load on sign-in, and retry automatically when the connection comes back.
  useEffect(() => { void loadProfile(); }, [loadProfile, online]);

  if (session === undefined) return <LoadingScreen online={online} state="loading" onRetry={loadProfile} onSignOut={signOutLocal} />;
  if (!session) return <SignInScreen online={online} submit={signInWithPin} />;
  if (!profile) {
    return <LoadingScreen online={online} state={profileError ? 'error' : 'loading'} onRetry={loadProfile} onSignOut={signOutLocal} />;
  }
  return <HomeScreen profile={profile} onSignOut={signOutLocal} onTestError={DEBUG_ENV ? sendTestError : undefined} />;
}
