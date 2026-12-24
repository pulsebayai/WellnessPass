import { useEffect } from 'react';
import { changePinAndSignIn, signInWithPin } from '../../lib/auth';
import { supabase } from '../../lib/supabase';
import { useOnline } from '../../lib/useOnline';
import { SignInScreen } from '../SignInScreen';

// 14 (plan S9; ux §1; spec §5, D-51): Sign in in place on the signed-out web `/checkin/<slug>` (rendered only by the
// route behind IS_WEB). No redirect and no `?next`: the current route is the return target. On SIGNED_IN (this tab,
// a PIN change, or another tab) the route continues with the signed-in user.
const INFO = 'Sign in to check in.';

export function CheckinSignIn({ onSignedIn }: { onSignedIn: (userId: string) => void }) {
  const online = useOnline();

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session) onSignedIn(session.user.id);
    });
    return () => data.subscription.unsubscribe();
  }, [onSignedIn]);

  return <SignInScreen online={online} submit={signInWithPin} changePin={changePinAndSignIn} info={INFO} />;
}
