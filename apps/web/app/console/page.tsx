import { CentersSection } from '@/components/console/CentersTable';
import { StaffSection } from '@/components/console/StaffTable';
import { requireConsoleAccess } from '@/lib/access';

// Console landing, rendered at /console itself (no redirect; approved test change #8): Staff for the active center,
// or Centers for a platform admin without one (UX-AC-5). A center admin always has an active center.
export default async function ConsolePage() {
  // Admission re-checked on every request (AC-24); lost → /console/access-changed (P-3/P-4).
  const access = await requireConsoleAccess();
  if (access.activeCenter) return <StaffSection center={access.activeCenter} viewerId={access.userId} viewerRole={access.role} retryHref="/console" />;
  return <CentersSection retryHref="/console" />;
}
