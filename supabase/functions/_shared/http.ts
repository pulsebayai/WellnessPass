// Shared HTTP helpers for Edge Functions. No CORS headers: functions are called server-to-server or by the
// mobile app, never from a browser origin.

/** JSON response with the given status. */
export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
