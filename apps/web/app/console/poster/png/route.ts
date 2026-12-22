import { posterCenter, posterPngResponse, posterRefusal } from '@/lib/center-poster';

// 13 `GET /console/poster/png?center=<uuid>`: the center's check-in QR PNG as a download (spec API §3, FR-2).
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const r = await posterCenter(req);
  return r.ok ? posterPngResponse(r) : posterRefusal('png', r.status);
}
