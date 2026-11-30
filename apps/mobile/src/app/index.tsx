import type { Session } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { HomeScreen } from '../components/HomeScreen';
import { SignInScreen } from '../components/SignInScreen';
import { signInWithPin } from '../lib/auth';
import { supabase, type Profile } from '../lib/supabase';
import { colors } from '../lib/theme';
import { useOnline } from '../lib/useOnline';

export default function Index() {
  const online = useOnline();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [profile, setProfile] = useState<Profile | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) { setProfile(null); return; }
    supabase.from('profiles').select('display_name, app_role').maybeSingle().then(({ data }) => setProfile(data as Profile | null));
  }, [session]);

  if (session === undefined || (session && !profile)) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.cream }}>
        <ActivityIndicator accessibilityLabel="Loading" color={colors.green} />
      </View>
    );
  }
  if (!session || !profile) return <SignInScreen online={online} submit={signInWithPin} />;
  return <HomeScreen profile={profile} onSignOut={() => supabase.auth.signOut()} />;
}
