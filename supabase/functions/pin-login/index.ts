// pin-login (D-10): phone + 6-digit PIN → Supabase session. Auth users have no password; sessions are
// minted server-side from a magic-link token hash that is never emailed.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { clientIp } from '../_shared/client-ip.ts';
import { withCors } from '../_shared/cors.ts';
import { json } from '../_shared/http.ts';
import { normalizePhoneIN } from '../_shared/phone.ts';
import { BCRYPT_COST } from '../_shared/pin.ts';
import { confirmMinted, mintSession, revokeMinted } from '../_shared/session.ts';
import { singleFlight } from '../_shared/single-flight.ts';

// Attempt limit (5) and lock length (15 min) live in public.pin_attempt().
// Per-IP limit is a secondary control (per-phone lockout is primary). 60/min because center Wi-Fi and the
// web console (calls come from Vercel) share IPs. See plan.md Deviations.
const IP_LIMIT = Number(Deno.env.get('PIN_LOGIN_IP_LIMIT') ?? '60');
const IP_WINDOW_SECONDS = 60;
// bcrypt hash (cost BCRYPT_COST) of a random value; used so unknown phones take the same time as wrong PINs.
const DUMMY_HASH = '$2b$08$uepVCF4EFsKFIlhvth1CE.pqlI/o0YHSNv8x2K0bHMLn93SE5bS1q';

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve(withCors(async (req) => {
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
  // A-45 / D-33: hashes this call verified or wrote; the post-mint re-check accepts only these.
  let accepted: string[] = [];
  // D-26: at most one bcrypt at a time per user per worker. A queued attempt re-reads the hash and lock once it
  // holds the flight, so a burst for a locked user returns 423 without bcrypt.
  const denied = await singleFlight(userId, async (): Promise<Response | null> => {
    const cur = await admin.from('auth_pins').select('pin_hash, locked_until, must_change_pin').eq('user_id', userId).maybeSingle();
    if (cur.error || !cur.data) return json(500, { code: 'error' });
    const until = cur.data.locked_until ? Date.parse(cur.data.locked_until) : null;
    if (until && until > Date.now()) {
      return json(423, { code: 'locked', retryAfterMin: Math.ceil((until - Date.now()) / 60000) });
    }
    const ok = bcrypt.compareSync(pin, cur.data.pin_hash);
    const attempt = await admin.rpc('pin_attempt', { p_user_id: userId, p_ok: ok }).single();
    if (attempt.error || !attempt.data) return json(500, { code: 'error' });
    const { result, retry_after_min } = attempt.data as { result: string; retry_after_min: number | null };
    if (result === 'locked') return json(423, { code: 'locked', retryAfterMin: retry_after_min ?? 15 });
    if (result !== 'ok') return json(401, { code: 'invalid' });
    // D-21 / AC-13: a temporary PIN never gets a session. pin_attempt above already reset the counters; no rehash,
    // because pin-change writes the fresh hash.
    if (cur.data.must_change_pin) return json(403, { code: 'pin_change_required' });
    accepted = [cur.data.pin_hash];
    // D-26: move older hashes to the current cost after a successful login. A failure is logged, not fatal.
    if (bcrypt.getRounds(cur.data.pin_hash) !== BCRYPT_COST) {
      const fresh = bcrypt.hashSync(pin, BCRYPT_COST);
      accepted.push(fresh); // before the CAS, so our own rehash never refuses our own login
      const rehash = await admin.from('auth_pins')
        .update({ pin_hash: fresh })
        .eq('user_id', userId)
        .eq('pin_hash', cur.data.pin_hash); // compare-and-swap: 0 rows if the PIN changed meanwhile
      if (rehash.error) console.error('pin-login: rehash failed', rehash.error.code);
    }
    return null;
  });
  if (denied) return denied;

  const session = await mintSession(admin, url, anonKey, userId);
  if (!session) return json(500, { code: 'error' });
  // A-45 / D-33: the session leaves only if no reset replaced the verified hash meanwhile (row-locked re-read).
  const check = await confirmMinted(admin, userId, accepted);
  if (check !== 'ok') {
    await revokeMinted(admin, session, 'pin-login', userId);
    if (check === 'error') {
      console.error('pin-login: pin re-check failed', userId);
      return json(500, { code: 'error' });
    }
    return json(401, { code: 'invalid' });
  }
  return json(200, session);
}));
