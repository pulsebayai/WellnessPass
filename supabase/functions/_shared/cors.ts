// SPIKE 14-A1 prototype (never merged): CORS for the web-app origin list (spec API §1).
export const CORS_ALLOW_HEADERS = 'authorization, apikey, content-type, x-client-info, x-region';
const ORIGIN_RE = [/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/, /^http:\/\/(localhost|127\.0\.0\.1):[0-9]{2,5}$/];

export function parseOrigins(raw: string | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  for (const e of (raw ?? '').split(',')) {
    const v = e.trim();
    if (v === '') continue;
    if (ORIGIN_RE.some((r) => r.test(v))) out.add(v);
    else console.error('cors: ignored invalid origin entry');
  }
  return out;
}

const ALLOWED = parseOrigins(Deno.env.get('WEB_APP_ORIGINS'));

export function corsHeaders(req: Request, allowed: ReadonlySet<string>): Record<string, string> {
  const o = req.headers.get('origin');
  return o !== null && allowed.has(o) ? { 'Access-Control-Allow-Origin': o, Vary: 'Origin' } : {};
}

export function preflight(req: Request, allowed: ReadonlySet<string>): Response | null {
  if (req.method !== 'OPTIONS') return null;
  const h = corsHeaders(req, allowed);
  if (!h['Access-Control-Allow-Origin']) return null;
  return new Response(null, {
    status: 204,
    headers: {
      ...h,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
      'Access-Control-Max-Age': '600',
    },
  });
}

export function withCors(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    const pre = preflight(req, ALLOWED);
    if (pre) return pre;
    const res = await handler(req);
    for (const [k, v] of Object.entries(corsHeaders(req, ALLOWED))) res.headers.set(k, v);
    return res;
  };
}
