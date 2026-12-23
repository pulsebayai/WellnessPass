// Web build only (14 spec §3.4, ruling R3): online state from navigator.onLine plus window online/offline events.
// No NetInfo on web, so there is no reachability probe (its fetch to `/` is blocked by the CSP's connect-src).
import { useEffect, useState } from 'react';

type OnlineWindow = {
  navigator?: { onLine?: boolean };
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
};

const w = () => globalThis as unknown as OnlineWindow;
const current = () => w().navigator?.onLine !== false;

export function useOnline(): boolean {
  const [online, setOnline] = useState(current);
  useEffect(() => {
    const win = w();
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    win.addEventListener?.('online', on);
    win.addEventListener?.('offline', off);
    setOnline(current());
    return () => {
      win.removeEventListener?.('online', on);
      win.removeEventListener?.('offline', off);
    };
  }, []);
  return online;
}
