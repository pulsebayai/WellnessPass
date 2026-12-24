// 14 S15a (ruling R31, spec §5 "Session-user changes"): native build: one empty function (no import, no subscription).
// The web sibling `useWebSessionGuard.web.ts` follows every change of the session user.
export function useWebSessionGuard(_onUserChange: (userId: string | null) => void): void {}
