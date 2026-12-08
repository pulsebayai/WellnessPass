import { router, type Href } from 'expo-router';
import { createContext, useContext, useRef } from 'react';

// One navigation guard (04 B10b, reviewer I-2 double tap, M-2 double auto-open; plan P-10). From a guarded push until
// `release()` (the wallet regains focus, or the user changes), every further guarded push does nothing. No timer.

export type NavGuard = {
  /** `router.push(href)` and true when no guarded push is pending; else nothing and false. */
  push(href: Href): boolean;
  /** Clears the pending flag. */
  release(): void;
};

export function createNavGuard(): NavGuard {
  let pending = false;
  return {
    push(href) {
      if (pending) return false;
      pending = true;
      router.push(href);
      return true;
    },
    release() {
      pending = false;
    },
  };
}

/** Provided by the home route (`app/index.tsx`), so Check in, the wallet row and the auto-open share one guard. */
export const NavGuardContext = createContext<NavGuard | null>(null);

/** The provided guard, else one guard per component instance (components rendered alone keep one push per press). */
export function useNavGuard(): NavGuard {
  const provided = useContext(NavGuardContext);
  const own = useRef<NavGuard | null>(null);
  if (provided) return provided;
  if (!own.current) own.current = createNavGuard();
  return own.current;
}
