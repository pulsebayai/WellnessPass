import Link from 'next/link';

// The two Queue views (08-A, ux-08a.md §1a 1, §6): links with `aria-current`, not an ARIA tablist; each ≥ 48 px high.
// "Daily counts" carries prefetch={false} (plan P-A12): its page is a heavy per-request aggregation, so it is never
// prefetched from the monitor.

const tabClass =
  'inline-flex min-h-12 items-center rounded-lg px-4 font-medium text-ink hover:bg-mint focus:outline-none focus-visible:ring-2 focus-visible:ring-green aria-[current=page]:bg-mint aria-[current=page]:text-green';

export function QueueTabs({ current }: { current: 'live' | 'counts' }) {
  return (
    <nav aria-label="Queue views" className="mb-4 flex flex-wrap gap-2">
      <Link href="/console/queue" aria-current={current === 'live' ? 'page' : undefined} className={tabClass}>
        Live queue
      </Link>
      <Link href="/console/queue/counts" prefetch={false} aria-current={current === 'counts' ? 'page' : undefined} className={tabClass}>
        Daily counts
      </Link>
    </nav>
  );
}
