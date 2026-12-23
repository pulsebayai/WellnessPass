import type { ReactNode } from 'react';

// 14 (plan I-1 W-1): renders its children on native only. Web build: nothing.
export function NativeOnly(_props: { children?: ReactNode }) {
  return null;
}
