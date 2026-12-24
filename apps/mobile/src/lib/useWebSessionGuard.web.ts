// 14 S15a (ruling R31, spec §5 "Session-user changes"): a route outside Index that shows account data follows every
// change of the session user. One `onAuthStateChange` subscription per mounted hook; the callback is kept in a ref.
// `known` starts undefined: INITIAL_SESSION sets it (a signed-out start calls with null); a sign-out calls with null
// once; a different user id calls with that id; TOKEN_REFRESHED / USER_UPDATED / a same-user SIGNED_IN never call.
// It never reads a token and never navigates: the route decides what to do.
import { useEffect, useRef } from 'react';
import { supabase } from './supabase';

export function useWebSessionGuard(onUserChange: (userId: string | null) => void): void {
  const cbRef = useRef(onUserChange);
  cbRef.current = onUserChange;

  useEffect(() => {
    let known: string | null | undefined = undefined;
    let live = true;
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (!live) return;
      const uid = session?.user?.id ?? null;
      if (event === 'INITIAL_SESSION') {
        known = uid;
        if (uid === null) cbRef.current(null);
        return;
      }
      if (event === 'SIGNED_OUT' || uid === null) {
        if (known !== null) {
          known = null;
          cbRef.current(null);
        }
        return;
      }
      if (known === undefined) {
        known = uid;
        return;
      }
      if (uid !== known) {
        known = uid;
        cbRef.current(uid);
      }
    });
    return () => {
      live = false;
      data.subscription.unsubscribe();
    };
  }, []);
}
