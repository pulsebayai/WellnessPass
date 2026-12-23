import type { ReactNode } from 'react';

// 14 (plan S9; ux §3): storage-blocked gate of the web app. Native build: the children unchanged.
export function BrowserGate({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
