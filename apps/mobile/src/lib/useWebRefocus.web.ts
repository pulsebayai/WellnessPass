// 14 (ruling R9, spec §3.11): web build: when `signal` (> 0) changes, focus `ref.current` on the next frame, after the
// commit that shows the error (react-native-web blurs a single-line field on Enter).
import { type RefObject, useEffect } from 'react';

export function useWebRefocus(ref: RefObject<{ focus(): void } | null>, signal: number): void {
  useEffect(() => {
    if (signal <= 0) return;
    const id = requestAnimationFrame(() => ref.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [ref, signal]);
}
