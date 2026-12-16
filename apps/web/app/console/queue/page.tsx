import type { Metadata } from 'next';
import { QueueMonitor } from '@/components/console/QueueMonitor';
import { QueueTabs } from '@/components/console/QueueTabs';
import { requireConsoleAccess } from '@/lib/access';
import { loadQueueMonitor } from '@/lib/queue-monitor-query';

// Queue monitor, "Live queue" tab (08-A, spec API §1a last bullets; FR-3; ux-08a.md §1). Read-only. The center is the
// server-side active center only (URL params are ignored, D-30); the first snapshot is read here under the viewer's RLS,
// then QueueMonitor polls `/console/queue/live` naming that center. The client gets exactly the center id, its name and
// the snapshot (AC-A2): no member, visit or order id, no name or phone.

const PAGE_TITLE = 'Queue · Wellness Pass';
export const metadata: Metadata = { title: PAGE_TITLE };

const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

function Heading() {
  return (
    <h1 tabIndex={-1} className="text-2xl font-semibold focus:outline-none">
      Queue
    </h1>
  );
}

export default async function QueuePage() {
  const access = await requireConsoleAccess();
  const center = access.activeCenter;

  if (center === null) {
    return (
      <section>
        <title>{PAGE_TITLE}</title>
        <Heading />
        <div className="mt-6 rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          <p>No active centers yet. Create a center to see its queue.</p>
          <a href="/console/centers" className={`mt-2 inline-block ${linkClass}`}>
            Go to Centers
          </a>
        </div>
      </section>
    );
  }

  const snapshot = await loadQueueMonitor(center.id);
  if (snapshot === null) {
    return (
      <section>
        <title>{PAGE_TITLE}</title>
        <Heading />
        <div role="alert" className="mt-6 rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load the queue.
          </p>
          <a href="/console/queue" className={`mt-2 inline-block ${linkClass}`}>
            Try again
          </a>
        </div>
      </section>
    );
  }

  return (
    <section>
      <title>{PAGE_TITLE}</title>
      <QueueTabs current="live" />
      <Heading />
      <QueueMonitor key={center.id} centerId={center.id} centerName={center.name} snapshot={snapshot} />
    </section>
  );
}
