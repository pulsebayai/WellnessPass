import Link from 'next/link';
import { auditAbout, auditActionLabel, auditSummary, auditWho, maskReasonPhones, type AuditRow } from '@/lib/audit-copy';

// Audit log entries (spec UX §2a 5, §2b, §2e "Narrow"): a table at ≥ 768 px (sr caption, `scope="col"`), one card per
// entry below (`<ol>` of `<dl>`). Server component: the rows never reach the client, so `before`/`after` and every id
// stay on the server; the only id rendered is the membership id inside a member link's href (UX-AC-15). The member
// link is shown only in center scope and only when the row names a membership (at the active center, by the read).

type Cells = {
  time: string;
  who: { name: string; role: string };
  action: string;
  about: string;
  /** Member link: href + the leading part of `about` that is the member's name. */
  member: { href: string; name: string } | null;
  reason: string;
  details: string;
};

const PLATFORM_TZ = 'Asia/Kolkata';
const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

/** "12 Dec 2026, 10:15 am" (UX §2b; en-IN, the row's center timezone; as member detail's formatDateTime). */
function formatDateTime(iso: string, timeZone: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone });
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone });
  return `${date}, ${time}`;
}

/** The row's center timezone; platform rows (no center) use Asia/Kolkata (UX §2a 3). */
function rowTimeZone(row: AuditRow): string {
  const tz = row.center_timezone;
  if (!tz) return PLATFORM_TZ;
  try {
    new Intl.DateTimeFormat('en-IN', { timeZone: tz });
    return tz;
  } catch {
    return PLATFORM_TZ;
  }
}

function cellsFor(row: AuditRow, scope: 'center' | 'platform', activeCenterId: string | null): Cells {
  const about = auditAbout(row);
  const name = row.subject_name;
  const member =
    scope === 'center' && activeCenterId !== null && row.subject_membership_id && name && about.startsWith(name)
      ? { href: `/console/members/${row.subject_membership_id}`, name }
      : null;
  return {
    time: formatDateTime(row.occurred_at, rowTimeZone(row)),
    who: auditWho(row),
    action: auditActionLabel(row.action, row.after),
    about,
    member,
    reason: maskReasonPhones(row.reason),
    details: auditSummary(row),
  };
}

function Who({ who }: { who: Cells['who'] }) {
  return (
    <>
      <span className="block">{who.name}</span>
      {who.role !== who.name && <span className="block text-xs text-muted">{who.role}</span>}
    </>
  );
}

function About({ c }: { c: Cells }) {
  if (!c.member) return <>{c.about}</>;
  return (
    <>
      <Link href={c.member.href} prefetch={false} className={linkClass}>
        {c.member.name}
      </Link>
      {c.about.slice(c.member.name.length)}
    </>
  );
}

export function AuditLogTable({
  rows,
  scope,
  activeCenterId,
  caption,
}: {
  rows: AuditRow[];
  scope: 'center' | 'platform';
  activeCenterId: string | null;
  caption: string;
}) {
  const cells = rows.map((r) => cellsFor(r, scope, activeCenterId));
  return (
    <>
      <div className="hidden rounded-3xl border border-line bg-paper md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" className="px-4 py-3 font-semibold">Time</th>
              <th scope="col" className="px-4 py-3 font-semibold">Who</th>
              <th scope="col" className="px-4 py-3 font-semibold">Action</th>
              <th scope="col" className="px-4 py-3 font-semibold">About</th>
              <th scope="col" className="px-4 py-3 font-semibold">Reason</th>
              <th scope="col" className="px-4 py-3 font-semibold">Details</th>
            </tr>
          </thead>
          <tbody>
            {cells.map((c, i) => (
              <tr key={i} data-testid="audit-entry" className="border-b border-line align-top last:border-b-0">
                <td id={`audit-row-${i}`} tabIndex={-1} className="px-4 py-3 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-green">
                  {c.time}
                </td>
                <td className="px-4 py-3">
                  <Who who={c.who} />
                </td>
                <td className="px-4 py-3 font-semibold">{c.action}</td>
                <td className="px-4 py-3">
                  <About c={c} />
                </td>
                <td className="px-4 py-3 [overflow-wrap:anywhere]">{c.reason}</td>
                <td className="px-4 py-3 [overflow-wrap:anywhere]">{c.details}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ol className="flex flex-col gap-3 md:hidden">
        {cells.map((c, i) => (
          <li key={i} data-testid="audit-entry" className="rounded-3xl border border-line bg-paper p-4 text-sm">
            <dl className="flex flex-col gap-2 [overflow-wrap:anywhere]">
              <div>
                <dt className="sr-only">Time</dt>
                <dd id={`audit-card-${i}`} tabIndex={-1} className="font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-green">
                  {c.time}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Who</dt>
                <dd>
                  <Who who={c.who} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Action</dt>
                <dd className="font-semibold">{c.action}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">About</dt>
                <dd>
                  <About c={c} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Reason</dt>
                <dd>{c.reason}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Details</dt>
                <dd>{c.details}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ol>
    </>
  );
}
