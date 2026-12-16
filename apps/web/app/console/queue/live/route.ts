import { NextResponse } from 'next/server';
import { getConsoleAccess, isAccessError } from '@/lib/access';
import { loadQueueMonitor } from '@/lib/queue-monitor-query';

// 08-A queue monitor refresh (spec API §1a, §9 rulings 23 and 26; FR-3, D-30). `GET /console/queue/live?center=<uuid>`.
// The rows of the API §1a table are checked in order and the first match answers; every refusal carries no rows.
// The named center is used unchanged: rows 4–5 compare it with the admission data only (no extra read), and the cookie's
// active center only says *that* it changed, never what is read. `center_unavailable` and `center_changed` are web-local
// codes. No CORS header; never cached.

/** The console's UUID check (`actions.ts` `isUuid`, case-insensitive; ruling 23). Declared here because `actions.ts` is
 *  a 'use server' module. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function answer(status: number, body: Record<string, unknown>): Response {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(req: Request): Promise<Response> {
  // Row 1: center missing or not a UUID.
  const center = new URL(req.url).searchParams.get('center');
  if (center === null || !UUID.test(center)) return answer(400, { ok: false, code: 'invalid_request' });

  // Rows 2–3: admission (null = signed out / not admitted; access error = transient, A-30).
  const access = await getConsoleAccess();
  if (access === null) return answer(401, { ok: false, code: 'unauthorized' });
  if (isAccessError(access)) return answer(503, { ok: false, code: 'error' });

  // Row 4: not an eligible center, or no active center at all (one answer, no oracle).
  const active = access.activeCenter;
  if (active === null || !access.centers.some((c) => c.id === center)) {
    return answer(403, { ok: false, code: 'center_unavailable' });
  }

  // Row 5: eligible, but another tab switched the active center.
  if (center !== active.id) return answer(409, { ok: false, code: 'center_changed', activeCenterName: active.name });

  // Row 6: read error, timeout or unreadable timezone.
  const snapshot = await loadQueueMonitor(center);
  if (snapshot === null) return answer(503, { ok: false, code: 'error' });

  // Row 7: the snapshot of the named (= active) center; exactly the API §1a keys.
  return answer(200, {
    ok: true,
    centerId: center,
    centerName: active.name,
    serviceDay: snapshot.serviceDay,
    serverNow: snapshot.serverNow,
    timezone: snapshot.timezone,
    tea: snapshot.tea,
    shake: snapshot.shake,
    open: snapshot.open,
    context: snapshot.context,
  });
}
