// pin-login (D-10): phone + 6-digit PIN → Supabase session. Auth users have no password; sessions are
// minted server-side from a magic-link token hash that is never emailed.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { normalizePhoneIN } from '../_shared/phone.ts';

// Attempt limit (5) and lock length (15 min) live in public.pin_attempt().
// Per-IP limit is a secondary control (per-phone lockout is primary). 60/min because center Wi-Fi and the
// web console (calls come from Vercel) share IPs. See plan.md Deviations.
const IP_LIMIT = Number(Deno.env.get('PIN_LOGIN_IP_LIMIT') ?? '60');
const IP_WINDOW_SECONDS = 60;
// bcrypt hash of a random value; used so unknown phones take the same time as wrong PINs.
const DUMMY_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8.lZ6F2Ti2P7C8M3H1rR6X5rHq9wGe';

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const FORWARD_SECRET = Deno.env.get('PIN_LOGIN_FORWARD_SECRET') ?? '';

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Client IP for rate limiting. The right-most X-Forwarded-For entry is added by the platform gateway;
// anything to its left is client-controlled. The web console forwards the browser IP with a shared secret.
function clientIp(req: Request): string {
  const fwdSecret = req.headers.get('x-wp-forward-secret') ?? '';
  const fwdIp = req.headers.get('x-wp-client-ip') ?? '';
  if (FORWARD_SECRET && fwdIp && safeEqual(fwdSecret, FORWARD_SECRET)) return `web:${fwdIp}`;
  const xff = (req.headers.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff.at(-1) ?? 'unknown';
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { code: 'method_not_allowed' });

  const ip = clientIp(req);
  const rl = await admin.rpc('hit_rate_limit', { p_key: `pin-login:${ip}`, p_window_seconds: IP_WINDOW_SECONDS });
  if (rl.error) return json(500, { code: 'error' });
  if ((rl.data as number) > IP_LIMIT) return json(429, { code: 'rate_limited' });

  let phoneIn = '', pin = '';
  try {
    const b = await req.json();
    phoneIn = String(b.phone ?? '');
    pin = String(b.pin ?? '');
  } catch {
    return json(400, { code: 'invalid_request' });
  }
  const phone = normalizePhoneIN(phoneIn);
  if (!phone.ok || !/^\d{6}$/.test(pin)) return json(400, { code: 'invalid_request' });

  const prof = await admin.from('profiles').select('id').eq('phone_e164', phone.e164).maybeSingle();
  if (prof.error) return json(500, { code: 'error' });
  const pins = prof.data
    ? await admin.from('auth_pins').select('pin_hash, failed_attempts, locked_until').eq('user_id', prof.data.id).maybeSingle()
    : { data: null, error: null };
  if (pins.error) return json(500, { code: 'error' });

  if (!prof.data || !pins.data) {
    try { bcrypt.compareSync(pin, DUMMY_HASH); } catch { /* timing only */ }
    return json(401, { code: 'invalid' });
  }

  // Cheap pre-check so locked accounts skip bcrypt; the authoritative check is atomic in pin_attempt().
  const lockedUntil = pins.data.locked_until ? Date.parse(pins.data.locked_until) : null;
  if (lockedUntil && lockedUntil > Date.now()) {
    return json(423, { code: 'locked', retryAfterMin: Math.ceil((lockedUntil - Date.now()) / 60000) });
  }

  const userId = prof.data.id;
  const ok = bcrypt.compareSync(pin, pins.data.pin_hash);
  const attempt = await admin.rpc('pin_attempt', { p_user_id: userId, p_ok: ok }).single();
  if (attempt.error || !attempt.data) return json(500, { code: 'error' });
  const { result, retry_after_min } = attempt.data as { result: string; retry_after_min: number | null };
  if (result === 'locked') return json(423, { code: 'locked', retryAfterMin: retry_after_min ?? 15 });
  if (result !== 'ok') return json(401, { code: 'invalid' });

  const user = await admin.auth.admin.getUserById(userId);
  const email = user.data.user?.email;
  if (user.error || !email) return json(500, { code: 'error' });
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  if (link.error) return json(500, { code: 'error' });

  const anon = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const verified = await anon.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: 'email' });
  if (verified.error || !verified.data.session) return json(500, { code: 'error' });
  const s = verified.data.session;
  return json(200, { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at });
});
