import type { RefObject } from 'react';

// 14 (plan S10; ux §0, W3): every sheet is a dialog on web (title focus, Tab kept inside, Esc, focus restored).
// Native build: a no-op (calls no React hook); the sheet keeps its native focus and back-button behaviour.
export function useWebDialog(_opts: { open: boolean; titleRef: RefObject<unknown>; onEscape: () => void }): void {}
