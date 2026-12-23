// 14 (ruling R9, spec §3.11): moves focus back to a field after an error, on web only. Native build: empty (calls no
// React hook, does nothing), so the native output is unchanged.
import type { RefObject } from 'react';

export function useWebRefocus(_ref: RefObject<{ focus(): void } | null>, _signal: number): void {}
