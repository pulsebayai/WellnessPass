// pin-change (D-21): phone + temporary PIN + new PIN → new PIN stored and a Supabase session. Unauthenticated
// (verify_jwt false); shares pin-login's per-phone lockout through pin_attempt() and its per-IP limit knob (A-7).
// Order is spec API → "pin-change" steps 1–9 (9 = post-mint re-check, A-45 / D-33). Logs never hold a PIN, phone, request body or error message.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { clientIp } from '../_shared/client-ip.ts';
import { withCors } from '../_shared/cors.ts';
import { json } from '../_shared/http.ts';
import { normalizePhoneIN } from '../_shared/phone.ts';
import { BCRYPT_COST, isValidPin } from '../_shared/pin.ts';
import { confirmMinted, mintSession, revokeMinted } from '../_shared/session.ts';
import { singleFlight } from '../_shared/single-flight.ts';

// One knob for both functions (A-7); bucket `pin-change:<ip>`.
const IP_LIMIT = Number(Deno.env.get('PIN_LOGIN_IP_LIMIT') ?? '60');
const IP_WINDOW_SECONDS = 60;
// Verbatim copy of pin-login's DUMMY_HASH (A-7): bcrypt hash (cost BCRYPT_COST) of a random value, used so unknown
// phones take the same time as wrong PINs.
const DUMMY_HASH = '$2b$08$uepVCF4EFsKFIlhvth1CE.pqlI/o0YHSNv8x2K0bHMLn93SE5bS1q';

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const locked = (untilMs: number) =>
  json(423, { code: 'locked', retryAfterMin: Math.ceil((untilMs - Date.now()) / 60000) });

Deno.serve(withCors(async (req) => {
  if (req.method !== 'POST') return json(405, { code: 'method_not_allowed' });

  // 1. Per-IP limit.
  const ip = clientIp(req);
  const rl = await admin.rpc('hit_rate_limit', { p_key: `pin-change:${ip}`, p_window_seconds: IP_WINDOW_SECONDS });
  if (rl.error) {
    console.error('pin-change: rate limit failed', rl.error.code);
    return json(500, { code: 'error' });
  }
  if ((rl.data as number) > IP_LIMIT) return json(429, { code: 'rate_limited' });

  // 2. Validation; nothing is looked up or counted.
  let phoneIn = '', currentPin = '', newPin = '';
  try {
    const b = await req.json();
    phoneIn = String(b.phone ?? '');
    currentPin = String(b.currentPin ?? '');
    newPin = String(b.newPin ?? '');
  } catch {
    return json(400, { code: 'invalid_request' });
  }
  const phone = normalizePhoneIN(phoneIn);
  if (!phone.ok || !/^\d{6}$/.test(currentPin)) return json(400, { code: 'invalid_request' });
  if (!isValidPin(newPin)) return json(400, { code: 'weak_pin' });
  if (newPin === currentPin) return json(400, { code: 'same_as_temporary' });

  // 3. Unknown phone → dummy bcrypt, same 401 as a wrong PIN.
  const prof = await admin.from('profiles').select('id').eq('phone_e164', phone.e164).maybeSingle();
  if (prof.error) {
    console.error('pin-change: profile read failed', prof.error.code);
    return json(500, { code: 'error' });
  }
  const pins = prof.data
    ? await admin.from('auth_pins').select('locked_until').eq('user_id', prof.data.id).maybeSingle()
    : { data: null, error: null };
  if (pins.error) {
    console.error('pin-change: auth_pins read failed', pins.error.code);
    return json(500, { code: 'error' });
  }
  if (!prof.data || !pins.data) {
    try { bcrypt.compareSync(currentPin, DUMMY_HASH); } catch { /* timing only */ }
    return json(401, { code: 'invalid' });
  }

  // 4. Cheap lock pre-check; the authoritative check is atomic in pin_attempt().
  const lockedUntil = pins.data.locked_until ? Date.parse(pins.data.locked_until) : null;
  if (lockedUntil && lockedUntil > Date.now()) return locked(lockedUntil);

  const userId = prof.data.id as string;
  // A-45 / D-33: the hash this call writes; the post-mint re-check accepts only it.
  let newHash = '';
  // Steps 4–7 under the same per-user single-flight key as pin-login (D-26, A-7): a queued attempt re-reads the
  // row once it holds the flight.
  const denied = await singleFlight(userId, async (): Promise<Response | null> => {
    const cur = await admin.from('auth_pins').select('pin_hash, locked_until, must_change_pin').eq('user_id', userId).maybeSingle();
    if (cur.error || !cur.data) {
      console.error('pin-change: auth_pins re-read failed', userId);
      return json(500, { code: 'error' });
    }
    const until = cur.data.locked_until ? Date.parse(cur.data.locked_until) : null;
    if (until && until > Date.now()) return locked(until);

    // 5. Compare, then the shared counter.
    const ok = bcrypt.compareSync(currentPin, cur.data.pin_hash);
    const attempt = await admin.rpc('pin_attempt', { p_user_id: userId, p_ok: ok }).single();
    if (attempt.error || !attempt.data) {
      console.error('pin-change: pin_attempt failed', userId);
      return json(500, { code: 'error' });
    }
    const { result, retry_after_min } = attempt.data as { result: string; retry_after_min: number | null };
    if (result === 'locked') return json(423, { code: 'locked', retryAfterMin: retry_after_min ?? 15 });
    if (result !== 'ok') return json(401, { code: 'invalid' });

    // 6. No pending change.
    if (!cur.data.must_change_pin) return json(409, { code: 'not_required' });

    // 7. Compare-and-swap on the hash verified in step 5: 'stale' = a reset replaced it (not counted; the PIN typed
    // is no longer current), 'not_required' = a concurrent change won.
    newHash = bcrypt.hashSync(newPin, BCRYPT_COST);
    const done = await admin.rpc('complete_pin_change_checked', {
      p_user_id: userId,
      p_expected_hash: cur.data.pin_hash,
      p_new_pin_hash: newHash,
    });
    if (done.error) {
      console.error('pin-change: complete_pin_change_checked failed', userId, done.error.code);
      return json(500, { code: 'error' });
    }
    if (done.data === 'ok') return null;
    if (done.data === 'not_required') return json(409, { code: 'not_required' });
    if (done.data === 'stale') return json(401, { code: 'invalid' });
    console.error('pin-change: unexpected change result', userId);
    return json(500, { code: 'error' });
  });
  if (denied) return denied;

  // 8. Session.
  const session = await mintSession(admin, url, anonKey, userId);
  if (!session) {
    console.error('pin-change: mintSession failed', userId);
    return json(500, { code: 'error' });
  }
  // 9. The session leaves only if no reset replaced the new hash meanwhile (row-locked re-read).
  const check = await confirmMinted(admin, userId, [newHash]);
  if (check !== 'ok') {
    await revokeMinted(admin, session, 'pin-change', userId);
    if (check === 'error') {
      console.error('pin-change: pin re-check failed', userId);
      return json(500, { code: 'error' });
    }
    return json(401, { code: 'invalid' });
  }
  return json(200, session);
}));
