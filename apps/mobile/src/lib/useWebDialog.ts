import type { RefObject } from 'react';

// 14 (plan S10; ux §0, W3): every sheet is a dialog on web (title focus, Tab kept inside, Esc, focus restored).
// Native build: a no-op (calls no React hook); the sheet keeps its native focus and back-button behaviour.
// 14 maint dialog-focus (W-FOCUS): returns `false` (the hook does not own the title focus on native, so BottomSheet
// keeps its own title focus timer).
export function useWebDialog(_opts: { open: boolean; titleRef: RefObject<unknown>; onEscape: () => void }): boolean {
  return false;
}
