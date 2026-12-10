import { router } from 'expo-router';
import { useEffect } from 'react';

// `/queue` guard route only (05 B5; architect ruling F2 (a), plan D-8; D-51 route params are untrusted). The Queue has
// no route: the staff branch of the home route renders it in place. A link to `wellnesspass://queue?…` reads no params,
// renders nothing and leaves once: back if there is history, else to the home route. No `<Redirect>` (it would leave a
// second Index instance polling), no read, no write.
export default function QueueGuard() {
  useEffect(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, []);
  return null;
}
