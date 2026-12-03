const FORWARD_SECRET = Deno.env.get('PIN_LOGIN_FORWARD_SECRET') ?? '';

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const CLIENT_IP_HEADER = (Deno.env.get('PIN_LOGIN_CLIENT_IP_HEADER') ?? '').trim().toLowerCase();

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
function isIp(v: string): boolean {
  if (v.length === 0 || v.length > 45) return false;
  if (IPV4.test(v)) return true;
  if (!v.includes(':') || !/^[0-9a-fA-F:.]+$/.test(v)) return false;
  try {
    new URL(`http://[${v}]/`); // WHATWG IPv6 parser: rejects malformed addresses
    return true;
  } catch {
    return false;
  }
}

// Client IP for rate limiting (D-19). Order: (1) the web console's browser IP, forwarded with a shared
// secret; (2) hosted: the platform-set header named in PIN_LOGIN_CLIENT_IP_HEADER (cf-connecting-ip), only
// if it is a valid IPv4/IPv6 address, else one shared `no-client-ip` bucket, never X-Forwarded-For (on hosted
// its right-most entry is a Supabase gateway address, issue #5); (3) local stack (header not configured): the
// right-most X-Forwarded-For entry, added by the gateway; anything to its left is client-controlled.
export function clientIp(req: Request): string {
  const fwdSecret = req.headers.get('x-wp-forward-secret') ?? '';
  const fwdIp = req.headers.get('x-wp-client-ip') ?? '';
  if (FORWARD_SECRET && fwdIp && safeEqual(fwdSecret, FORWARD_SECRET)) return `web:${fwdIp}`;
  if (CLIENT_IP_HEADER) {
    const v = req.headers.get(CLIENT_IP_HEADER) ?? '';
    return isIp(v) ? v : 'no-client-ip';
  }
  const xff = (req.headers.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff.at(-1) ?? 'unknown';
}
