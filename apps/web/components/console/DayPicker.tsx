import Link from 'next/link';

// Daily counts day picker (08-A, ux-08a.md §2b 4, §6, §13 3; spec §9 ruling 28): 7 links, today first. "Today" links to
// the bare path, every other day to `?day=<YYYY-MM-DD>` (one URL per day). Visible text is aria-hidden and the full name
// sr-only (no aria-label). Server-safe (no hooks). prefetch={false}: each target is a heavy per-request aggregation
// (plan P-A12 reasoning), so nothing is fetched until a day is chosen.

const PATH = '/console/queue/counts';
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const linkClass =
  'inline-flex min-h-12 items-center rounded-lg px-4 font-medium text-ink hover:bg-mint focus:outline-none focus-visible:ring-2 focus-visible:ring-green aria-[current=page]:bg-mint aria-[current=page]:text-green';

function parts(day: string): { y: number; m: number; d: number; wd: number } {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return { y, m, d, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

/** Visible label: "Today", "Yesterday", then "Mon 14 Dec". */
function label(day: string, index: number): string {
  if (index === 0) return 'Today';
  if (index === 1) return 'Yesterday';
  const { m, d, wd } = parts(day);
  return `${WEEKDAYS_SHORT[wd]} ${d} ${MONTHS_SHORT[m - 1]}`;
}

/** Accessible name: "Today, 16 December 2026", "Yesterday, 15 December 2026", "Monday, 14 December 2026". */
function fullName(day: string, index: number): string {
  const { y, m, d, wd } = parts(day);
  const first = index === 0 ? 'Today' : index === 1 ? 'Yesterday' : WEEKDAYS_LONG[wd];
  return `${first}, ${d} ${MONTHS_LONG[m - 1]} ${y}`;
}

export function DayPicker({ days, selected }: { days: string[]; selected: string }) {
  return (
    <nav aria-label="Service day" className="mt-4 flex flex-wrap gap-2">
      {days.map((day, i) => (
        <Link key={day} href={i === 0 ? PATH : `${PATH}?day=${day}`} prefetch={false} aria-current={day === selected ? 'page' : undefined} className={linkClass}>
          <span aria-hidden="true">{label(day, i)}</span>
          <span className="sr-only">{fullName(day, i)}</span>
        </Link>
      ))}
    </nav>
  );
}
