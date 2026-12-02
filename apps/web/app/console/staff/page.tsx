import Link from 'next/link';
import { StaffSection } from '@/components/console/StaffTable';
import { requireConsoleAccess } from '@/lib/access';

// Staff at the server-side active center (spec UX §4b): "+ Add staff" and row actions (step 23).
export default async function StaffPage() {
  const access = await requireConsoleAccess();
  if (access.activeCenter) return <StaffSection center={access.activeCenter} viewerId={access.userId} viewerRole={access.role} retryHref="/console/staff" />;

  // Platform admin without an active center (UX-AC-5).
  return (
    <section aria-labelledby="staff-title">
      <h1 id="staff-title" className="mb-6 text-2xl font-semibold">
        Staff
      </h1>
      <div className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
        <p>Create a center first.</p>
        <Link href="/console/centers" className="mt-2 inline-block font-medium text-green underline">
          Go to Centers
        </Link>
      </div>
    </section>
  );
}
