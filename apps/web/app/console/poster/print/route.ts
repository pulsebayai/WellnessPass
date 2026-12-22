import { posterCenter, posterPrintResponse, posterRefusal } from '@/lib/center-poster';

// 13 `GET /console/poster/print?center=<uuid>`: the A5 check-in poster HTML, inline (spec API §3, FR-3).
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const r = await posterCenter(req);
  return r.ok ? posterPrintResponse(r) : posterRefusal('print', r.status);
}
