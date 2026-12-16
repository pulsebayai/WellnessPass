import { redirect } from 'next/navigation';
import { CentersSection } from '@/components/console/CentersTable';
import { requireConsoleAccess } from '@/lib/access';
import { parseShowInactive } from '@/lib/centers-query';

// Platform admin only (AC-26); a center admin opening it by URL goes to /console. Active centers by default; `?show=inactive`
// lists all (08-A FR-7; any other value is the default and is never echoed).
export default async function CentersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const access = await requireConsoleAccess();
  if (access.role !== 'platform_admin') redirect('/console');
  const showInactive = parseShowInactive((await searchParams).show);
  return <CentersSection retryHref="/console/centers" showInactive={showInactive} />;
}
