import type { ReactNode } from 'react';

// 14 (plan S6): root wrapper for the web column. Native build: the children unchanged.
export function WebShell({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
