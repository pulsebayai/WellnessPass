import type { ReactNode } from 'react';

// 14 (plan I-1 W-1): renders its children on native only. Native build: the children unchanged.
export function NativeOnly({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
