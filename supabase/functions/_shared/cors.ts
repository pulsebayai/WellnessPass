// CORS for the web app (14, spec API §1, D-71): only pin-login, pin-change, member-checkin and queue-action are wrapped;
// console-admin stays CORS-free. The allow-list is the function secret WEB_APP_ORIGINS (exact, comma-separated), read
// once at module load. Unset or empty = no CORS at all (today's behaviour, fail closed). No credentials: tokens travel
// in Authorization, never in cookies. Logs carry only the fixed line below, never an origin value (D-32).

export const CORS_ALLOW_HEADERS = 'authorization, apikey, content-type, x-client-info, x-region';

const HTTPS_ORIGIN = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):[0-9]{2,5}$/;

/** Exact origins from a comma-separated list; invalid entries are dropped with one fixed log line each. */
export function parseOrigins(raw: string | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (entry === '') continue;
    if (HTTPS_ORIGIN.test(entry) || LOCAL_ORIGIN.test(entry)) out.add(entry);
    else console.error('cors: ignored invalid origin entry');
  }
  return out;
}

function allowedOrigin(req: Request, allowed: ReadonlySet<string>): string | null {
  const origin = req.headers.get('origin');
  return origin !== null && allowed.has(origin) ? origin : null;
}

/** {Access-Control-Allow-Origin, Vary: Origin} for an allowed origin (byte-exact match), else {}. */
export function corsHeaders(req: Request, allowed: ReadonlySet<string>): Record<string, string> {
  const origin = allowedOrigin(req, allowed);
  return origin === null ? {} : { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
}

/** 204 preflight answer for an OPTIONS from an allowed origin, else null. */
export function preflight(req: Request, allowed: ReadonlySet<string>): Response | null {
  if (req.method !== 'OPTIONS') return null;
  const origin = allowedOrigin(req, allowed);
  if (origin === null) return null;
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    },
  });
}

const ALLOWED = parseOrigins(Deno.env.get('WEB_APP_ORIGINS'));

/**
 * Wraps a function handler: an allowed OPTIONS is answered before the handler (no rate limit, body read, Auth or DB);
 * otherwise the handler runs and, for an allowed origin, its response gains ACAO + Vary: Origin. Handler exceptions
 * are not caught.
 */
export function withCors(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    const early = preflight(req, ALLOWED);
    if (early !== null) return early;
    const res = await handler(req);
    const origin = allowedOrigin(req, ALLOWED);
    if (origin !== null) {
      res.headers.set('Access-Control-Allow-Origin', origin);
      const vary = (res.headers.get('vary') ?? '').split(',').map((s) => s.trim().toLowerCase());
      if (!vary.includes('origin')) res.headers.append('Vary', 'Origin');
    }
    return res;
  };
}
