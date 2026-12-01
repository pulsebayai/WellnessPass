import { redirect } from 'next/navigation';
import { CentersSection } from '@/components/console/CentersTable';
import { requireConsoleAccess } from '@/lib/access';

// Platform admin only (AC-26); a center admin opening it by URL goes to /console. Read-only in milestone A.
export default async function CentersPage() {
  const access = await requireConsoleAccess();
  if (access.role !== 'platform_admin') redirect('/console');
  return <CentersSection retryHref="/console/centers" />;
}
