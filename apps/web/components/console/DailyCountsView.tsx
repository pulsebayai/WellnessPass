import Link from 'next/link';
import { hourRows, type DailyCounts, type MadeCollected, type WaitStats } from '@/lib/daily-counts-query';
import { formatCount, formatHourBucket, formatPercent, formatTokensUsed, formatWaitStat } from '@/lib/ops-format';

// Daily counts sections (08-A, ux-08a.md §2b 5–10, §2c, §13; spec API §2.7, §2.8): day heading line, summary tiles,
// "Visits by outcome", "Guest drinks", "Waits and visits by hour" (+ busiest hour, footnote), "Made and collected" (11,
// ux §6: whole-day medians per kind, made = queued → Ready, collected = Ready → Served) and the footer; or the
// dashed card for a day with no visits. Counts, tokens and durations only: no names, phones or ids (UX rule 2). Every
// wait cell with a value carries `data-ms` (the exact ms, API §2.8); "—" cells carry none. Server-safe (no hooks).
// Both table wrappers are `relative`: the sr-only spans (position: absolute) in far-right cells must have the scroll
// container as their containing block, or they escape its clipping and widen the page (UX-AC-A21 at 800 px).

const PATH = '/console/queue/counts';
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';
const cell = 'px-3 py-2';
const headCell = 'px-3 py-2 font-medium';

function dateParts(day: string): { y: number; m: number; d: number; wd: number } {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return { y, m, d, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}
/** "Wednesday 16 December 2026" (day heading line). */
function headingDate(day: string): string {
  const { y, m, d, wd } = dateParts(day);
  return `${WEEKDAYS_LONG[wd]} ${d} ${MONTHS_LONG[m - 1]} ${y}`;
}
/** "16 Dec 2026" (UX §0.6 Date). */
function shortDate(day: string): string {
  const { y, m, d } = dateParts(day);
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

/** Clock text in `tz` (UX §0.6): "10:42 am"; '' if the zone is unusable. */
function clockText(ms: number, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? NaN);
    const h23 = get('hour') % 24;
    const h12 = h23 % 12 === 0 ? 12 : h23 % 12;
    return `${h12}:${String(get('minute')).padStart(2, '0')} ${h23 < 12 ? 'am' : 'pm'}`;
  } catch {
    return '';
  }
}

/** "{n} {noun}" with the singular for exactly 1 (UX §10 5, §13 5). */
function plural(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

function NoData() {
  return (
    <>
      <span aria-hidden="true">—</span><span className="sr-only">no data</span>
    </>
  );
}

/** Median and p90 cells of one wait statistic; `data-ms` only on cells with a value. */
function WaitCells({ stat }: { stat: WaitStats | null | undefined }) {
  if (!stat) {
    return (
      <>
        <td className={cell}>
          <NoData />
        </td>
        <td className={cell}>
          <NoData />
        </td>
      </>
    );
  }
  return (
    <>
      <td className={`${cell} tabular-nums`} data-ms={String(stat.medianMs)}>
        {formatWaitStat(stat.medianMs)}
      </td>
      <td className={`${cell} tabular-nums`} data-ms={String(stat.p90Ms)}>
        {formatWaitStat(stat.p90Ms)}
      </td>
    </>
  );
}

/** One median, or "—" (sr "no data") without samples. */
function Median({ stat }: { stat: WaitStats | null }) {
  return stat ? <>{formatWaitStat(stat.medianMs)}</> : <NoData />;
}

/** "Tea: made in {t} · collected {c} after ready" (ux §6); the colon stays in the dt text. */
function MadeCollectedRow({ label, mc }: { label: string; mc: MadeCollected }) {
  return (
    <div className="flex flex-wrap gap-x-1">
      <dt className="font-medium">{`${label}:`}</dt>
      <dd className="tabular-nums">
        {'made in '}
        <Median stat={mc.made} />
        {' · collected '}
        <Median stat={mc.collected} />
        {' after ready'}
      </dd>
    </div>
  );
}

function Tile({ label, value, valueId, sub, subId }: { label: string; value: string; valueId: string; sub: string; subId?: string }) {
  return (
    <dl className="rounded-3xl border border-line bg-paper p-5">
      <dt className="text-sm font-medium text-ink">{label}</dt>
      <dd data-testid={valueId} className="mt-1 text-[1.75rem] font-semibold tabular-nums">
        {value}
      </dd>
      <dd data-testid={subId} className="mt-1 text-sm text-muted">
        {sub}
      </dd>
    </dl>
  );
}

export function DailyCountsView({ counts, centerName, timezone, isToday }: { counts: DailyCounts; centerName: string; timezone: string; isToday: boolean }) {
  const day = counts.serviceDay;
  const refreshHref = isToday ? PATH : `${PATH}?day=${day}`;
  const countedAt = clockText(Date.now(), timezone);
  const { member, guest, creditBacks } = counts;
  const visitsTotal = member.total + guest.total;

  const dayHeading = (
    <div className="mt-6">
      <h2 className="text-xl font-semibold">{headingDate(day)}</h2>
      <p className="mt-1 text-sm text-muted">
        {isToday ? `So far today · counted at ${countedAt}` : `Counted at ${countedAt}`}
        {' · '}
        <Link href={refreshHref} prefetch={false} className={linkClass}>
          Refresh
        </Link>
      </p>
    </div>
  );

  if (visitsTotal === 0) {
    return (
      <>
        {dayHeading}
        <p data-testid="counts-empty" className="mt-6 rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          {isToday ? `No visits at ${centerName} yet today. Check-ins and guest visits appear here.` : `No visits at ${centerName} on ${shortDate(day)}.`}
        </p>
      </>
    );
  }

  const creditBacksSub =
    member.total === 0
      ? 'No member visits · 0 refunds · 0 adjustments'
      : `${formatPercent(creditBacks.total, member.total)} of member visits · ${plural(creditBacks.refund, 'refund', 'refunds')} · ${plural(creditBacks.adjustment, 'adjustment', 'adjustments')}`;

  const outcomeRow = (label: string, k: typeof member) => [label, k.total, k.served, k.staffCancelled, k.dayClosed, k.active] as const;
  const outcomeTotal = outcomeRow('Total', {
    total: member.total + guest.total,
    served: member.served + guest.served,
    staffCancelled: member.staffCancelled + guest.staffCancelled,
    dayClosed: member.dayClosed + guest.dayClosed,
    active: member.active + guest.active,
  });

  const hours = hourRows(counts);
  const peak = counts.peakHour;
  const peakVisits = peak === null ? 0 : (counts.visitsByHour[peak]?.member ?? 0) + (counts.visitsByHour[peak]?.guest ?? 0);
  const caption = shortDate(day);

  return (
    <>
      {dayHeading}

      <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Tile label="Visits" value={formatCount(visitsTotal)} valueId="counts-tile-visits" sub={`${plural(member.total, 'member', 'members')} · ${plural(guest.total, 'guest', 'guests')}`} />
        <Tile label="Credits used" value={formatCount(member.total)} valueId="counts-tile-credits-used" sub="1 per member visit" />
        <Tile label="Credits given back" value={formatCount(creditBacks.total)} valueId="counts-tile-credit-backs" sub={creditBacksSub} subId="counts-tile-credit-backs-sub" />
        <Tile label="Tokens used" value={formatTokensUsed(counts.tokensUsed)} valueId="counts-tile-tokens" sub="Shared by members and guests" />
      </div>

      <h2 className="mt-8 text-lg font-semibold">Visits by outcome</h2>
      <div className="relative mt-3 overflow-x-auto rounded-3xl border border-line bg-paper">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{`Visits by outcome, ${caption}`}</caption>
          <thead className="border-b border-line text-muted">
            <tr>
              <th scope="col" className={headCell}>
                <span className="sr-only">Visit kind</span>
              </th>
              {['All', 'Served', 'Cancelled by staff', 'Ended at day close', 'Still open'].map((h) => (
                <th key={h} scope="col" className={headCell}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[outcomeRow('Member visits', member), outcomeRow('Guest visits', guest)].map(([label, ...values]) => (
              <tr key={label} className="border-b border-line">
                <th scope="row" className={`${cell} font-medium`}>
                  {label}
                </th>
                {values.map((v, i) => (
                  <td key={i} className={`${cell} tabular-nums`}>
                    {formatCount(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot className="font-semibold">
            <tr>
              <th scope="row" className={cell}>
                {outcomeTotal[0]}
              </th>
              {outcomeTotal.slice(1).map((v, i) => (
                <td key={i} className={`${cell} tabular-nums`}>
                  {formatCount(v as number)}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="mt-2 text-xs text-muted">
        Served: the shake was served. Ended at day close: still open when the service day ended; for members the credit stays used unless someone gives it back. Still open: in a queue now (today) or not yet closed (the day-close job runs every 15 minutes).
      </p>

      <h2 className="mt-8 text-lg font-semibold">Guest drinks</h2>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
        <div className="flex gap-2">
          <dt>Teas served to guests</dt>
          <dd data-testid="counts-guest-tea" className="font-semibold tabular-nums">
            {formatCount(counts.guestServed.tea)}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt>Shakes served to guests</dt>
          <dd data-testid="counts-guest-shake" className="font-semibold tabular-nums">
            {formatCount(counts.guestServed.shake)}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-muted">Guests use no credit. These are drinks served without a credit.</p>

      <h2 className="mt-8 text-lg font-semibold">Waits and visits by hour</h2>
      {peak !== null && (
        <p data-testid="counts-busiest" className="mt-2 text-sm">
          {`Busiest hour: ${formatHourBucket(peak)} (${plural(peakVisits, 'visit', 'visits')}).`}
        </p>
      )}
      <div
        role="region"
        aria-label="Waits and visits by hour (scrolls sideways)"
        tabIndex={0}
        className="relative mt-3 overflow-x-auto rounded-3xl border border-line bg-paper focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
      >
        <table className="w-full min-w-[56rem] text-left text-sm">
          <caption className="sr-only">{`Waits and visits by hour, ${caption}`}</caption>
          <thead className="border-b border-line text-muted">
            <tr>
              {[
                'Hour',
                'Visits',
                'Guests',
                'Teas served',
                'Tea wait, median',
                'Tea wait, 90th percentile',
                'Shakes served',
                'Shake wait, median',
                'Shake wait, 90th percentile',
              ].map((h, i) => (
                <th key={h} scope="col" className={i === 0 ? `${headCell} sticky left-0 bg-paper` : headCell}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {hours.map((h) => {
              const v = counts.visitsByHour[h];
              const tea = counts.waits.tea.byHour[h];
              const shake = counts.waits.shake.byHour[h];
              return (
                <tr key={h} className="border-b border-line">
                  <th scope="row" className={`${cell} sticky left-0 whitespace-nowrap bg-paper font-medium`}>
                    {formatHourBucket(h)}
                  </th>
                  <td className={`${cell} tabular-nums`}>{formatCount((v?.member ?? 0) + (v?.guest ?? 0))}</td>
                  <td className={`${cell} tabular-nums`}>{formatCount(v?.guest ?? 0)}</td>
                  <td className={`${cell} tabular-nums`}>{formatCount(tea?.n ?? 0)}</td>
                  <WaitCells stat={tea} />
                  <td className={`${cell} tabular-nums`}>{formatCount(shake?.n ?? 0)}</td>
                  <WaitCells stat={shake} />
                </tr>
              );
            })}
          </tbody>
          <tfoot className="font-semibold">
            <tr>
              <th scope="row" className={`${cell} sticky left-0 whitespace-nowrap bg-paper`}>
                Whole day
              </th>
              <td className={`${cell} tabular-nums`}>{formatCount(visitsTotal)}</td>
              <td className={`${cell} tabular-nums`}>{formatCount(guest.total)}</td>
              <td className={`${cell} tabular-nums`}>{formatCount(counts.waits.tea.day?.n ?? 0)}</td>
              <WaitCells stat={counts.waits.tea.day} />
              <td className={`${cell} tabular-nums`}>{formatCount(counts.waits.shake.day?.n ?? 0)}</td>
              <WaitCells stat={counts.waits.shake.day} />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="mt-2 text-xs text-muted">
        Wait = time from joining the queue to served. Tea joins at check-in; the shake joins when the tea is done. 90th percentile: 9 in 10 orders were served within this time. Teas served and Shakes served are counted in the hour the order joined its queue, the same hour as its wait.
      </p>

      <h2 className="mt-8 text-lg font-semibold">Made and collected</h2>
      <dl className="mt-3 space-y-1 text-sm">
        <MadeCollectedRow label="Tea" mc={counts.madeAndCollected.tea} />
        <MadeCollectedRow label="Shake" mc={counts.madeAndCollected.shake} />
      </dl>
      <p className="mt-2 text-xs text-muted">Made: from joining the queue to Ready. Collected: from Ready to Served. Days before R1.1 have no Ready times.</p>

      <p className="mt-8 text-xs text-muted">
        {`Times in ${timezone}. Counts only: no names or phone numbers. Adjustments not linked to a visit are in the `}
        <Link href="/console/audit" prefetch={false} className={linkClass}>
          Audit log
        </Link>
        .
      </p>
    </>
  );
}
