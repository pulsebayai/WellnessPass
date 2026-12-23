// Shared HTTP helpers for Edge Functions. CORS only via `cors.ts` for the web-app origin list (pin-login, pin-change,
// member-checkin, queue-action); json() itself never adds CORS headers.

/** JSON response with the given status. */
export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
