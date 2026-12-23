// 14 (spec §3.5): web bootstrap hook called once from _layout.tsx. Native build: a no-op.
export function installWebPlatform(): void {}

// 14 S10 (spec §6.3): idle sign-out is web only. Native build: no reason, no watcher, no listener, no timer.
export type SignOutReason = 'idle' | 'user';
export type IdleState = { warning: boolean; deadline: number | null };

/** The reason of the last app-started web sign-out, returned once. Native: always null. */
export function takeSignOutReason(): SignOutReason | null {
  return null;
}

/** Idle warning state changes (web). Native: never calls `cb`; returns a no-op unsubscribe. */
export function subscribeIdle(_cb: (s: IdleState) => void): () => void {
  return () => undefined;
}

/** Marks the next sign-out as chosen by the user in the idle dialog (web). Native: a no-op. */
export function noteUserSignOut(): void {}
