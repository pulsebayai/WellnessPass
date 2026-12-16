import type { Metadata } from 'next';
import { DailyCountsView } from '@/components/console/DailyCountsView';
import { DayPicker } from '@/components/console/DayPicker';
import { FocusHeadingOnChange } from '@/components/console/FocusHeadingOnChange';
import { QueueTabs } from '@/components/console/QueueTabs';
import { requireConsoleAccess } from '@/lib/access';
import { countsDays, loadCenterTimezone, loadDailyCounts, parseCountsDay } from '@/lib/daily-counts-query';
import { centerServiceDay } from '@/lib/service-day';

// Daily counts, "Daily counts" tab of the Queue page (08-A, spec API §2.7, §2.8, §9 ruling 28; FR-2, FR-5; ux-08a.md
// §2b, §2c, §13 1). Read-only, one read per page load (no auto-refresh). The center is the server-side active center only
// (URL params other than `?day=` are ignored, D-30); `?day=` is untrusted: parsed against the center's own window T…T-6
// and never echoed. T comes from the center's timezone with no fallback (FR-2): unreadable → the couldn't-load card with
// no day picker and no counts read. Links use one URL per day: today is the bare path, another day `?day=<date>`.

const PAGE_TITLE = 'Daily counts · Wellness Pass';
export const metadata: Metadata = { title: PAGE_TITLE };

const PATH = '/console/queue/counts';
const HEADING_ID = 'counts-title';
const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

function Heading() {
  return (
    <h1 id={HEADING_ID} tabIndex={-1} className="text-2xl font-semibold focus:outline-none">
      Daily counts
    </h1>
  );
}

function LoadError({ retryHref }: { retryHref: string }) {
  return (
    <div role="alert" className="mt-6 rounded-3xl border border-line bg-paper p-6">
      <p className="font-medium text-danger">
        <span aria-hidden="true">! </span>We couldn&apos;t load the counts.
      </p>
      <a href={retryHref} className={`mt-2 inline-block ${linkClass}`}>
        Try again
      </a>
    </div>
  );
}

export default async function DailyCountsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const access = await requireConsoleAccess();
  const center = access.activeCenter;

  if (center === null) {
    return (
      <section>
        <title>{PAGE_TITLE}</title>
        <Heading />
        <div className="mt-6 rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          <p>No active centers yet. Create a center to see its counts.</p>
          <a href="/console/centers" className={`mt-2 inline-block ${linkClass}`}>
            Go to Centers
          </a>
        </div>
      </section>
    );
  }

  const params = await searchParams;
  const timezone = await loadCenterTimezone(center.id);
  const today = timezone === null ? null : centerServiceDay(timezone, Date.now());

  if (timezone === null || today === null) {
    // UX §13 1: tabs, h1 and intro stay; no day picker (its dates cannot be computed); the retry carries no day.
    return (
      <section>
        <title>{PAGE_TITLE}</title>
        <QueueTabs current="counts" />
        <Heading />
        <p className="mt-2 text-sm text-muted">{`Visits, credits and waits at ${center.name} for one service day.`}</p>
        <LoadError retryHref={PATH} />
      </section>
    );
  }

  const day = parseCountsDay(params.day, today);
  const dayHref = day === today ? PATH : `${PATH}?day=${day}`;
  const counts = await loadDailyCounts(center.id, day);

  return (
    <section>
      <title>{PAGE_TITLE}</title>
      <QueueTabs current="counts" />
      <Heading />
      <FocusHeadingOnChange scope="counts-day" value={day} headingId={HEADING_ID} />
      <p className="mt-2 text-sm text-muted">
        {`Visits, credits and waits at ${center.name} for one service day. Service days follow ${center.name}'s local date (${timezone}).`}
      </p>
      <DayPicker days={countsDays(today)} selected={day} />
      {counts === null ? <LoadError retryHref={dayHref} /> : <DailyCountsView counts={counts} centerName={center.name} timezone={timezone} isToday={day === today} />}
    </section>
  );
}
