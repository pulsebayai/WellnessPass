// 02 step 27: pin-login pending check (AC-13, D-21; spec "pin-login" order with D-26, plan A-6).
// With auth_pins.must_change_pin = true, a correct PIN returns 403 pin_change_required with no tokens and resets
// the counters; a wrong PIN behaves as in 01 (401 invalid, counted); the D-26 rehash is skipped because pin-change
// writes a fresh hash.
// Runs on the local stack (ci.yml functions) and, once wired (step 31), hosted dev nightly after pin-login.test.ts.
// A separate file (not pin-login.test.ts) so its calls fall after that file's burst window (plan T-2).
// Budget: 3 pin-login calls, all through the pacer (test-utils/ip-budget.ts); a 429 fails naming the bucket.
// Data: throwaway users from test-utils/personas.ts (+91 90000 5xxxx, "E2E Tmp <runId> <n>", synthetic
// `.invalid` auth email needed to mint sessions), deleted by the cleanup test. No fixture user is touched.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { IpBudget, type OpenWindow } from './test-utils/ip-budget.ts';
import { Personas } from './test-utils/personas.ts';
import { gatewayTest } from './test-utils/gateway.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const PIN = '482915'; // test-only PIN (also used by pin-login.test.ts)
const WRONG_PIN = '907316';
const PLANNED_CALLS = 3;

const personas = new Personas();
const admin = personas.admin;

/** Busiest open pin-login window (same reader as apps/web/e2e/test-utils/admin-db.ts readPinLoginWindow). */
async function readPinLoginWindow(): Promise<OpenWindow | null> {
  const { data, error } = await admin
    .from('auth_rate_limits')
    .select('key, count, window_start')
    .like('key', 'pin-login:%')
    .order('window_start', { ascending: false })
    .limit(20);
  if (error) throw new Error(`pin-login-pending: read auth_rate_limits failed: ${error.message}`);
  const openSince = Date.now() - 60_000;
  const open = (data ?? [])
    .map((r) => ({ count: Number(r.count), windowStart: new Date(String(r.window_start)) }))
    .filter((r) => r.windowStart.getTime() > openSince)
    .sort((a, b) => b.count - a.count);
  return open[0] ?? null;
}

const budget = new IpBudget({ bucket: 'pin-login:<runner IP> (function tests)', readWindow: readPinLoginWindow });
let prepared = false;

type LoginRes = { status: number; body: Record<string, unknown> | null; text: string };

/** One paced pin-login call. Tolerates a non-JSON body so failure messages show what came back. */
async function login(phoneE164: string, pin: string): Promise<LoginRes> {
  if (!prepared) {
    await budget.prepare(PLANNED_CALLS);
    prepared = true;
  }
  await budget.take();
  const res = await fetch(`${URL_}/functions/v1/pin-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}` },
    body: JSON.stringify({ phone: phoneE164.slice(3), pin }),
  });
  const text = await res.text();
  if (res.status === 429) throw budget.rateLimited('pin-login-pending');
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(text); } catch { /* non-JSON body: reported via text */ }
  return { status: res.status, body, text };
}

/** Status line used in every assertion so a red run reads "expected 403, got 200". */
const got = (r: LoginRes, want: number) =>
  `expected ${want}, got ${r.status} (body keys: ${r.body ? JSON.stringify(Object.keys(r.body)) : r.text.slice(0, 120)})`;

async function pinRow(userId: string) {
  const { data, error } = await admin.from('auth_pins')
    .select('pin_hash, failed_attempts, locked_until, must_change_pin').eq('user_id', userId).single();
  if (error) throw new Error(`pin-login-pending: auth_pins read failed: ${error.message}`);
  return data as { pin_hash: string; failed_attempts: number; locked_until: string | null; must_change_pin: boolean };
}

gatewayTest('AC-13: correct temporary PIN → 403 pin_change_required, no tokens, failed_attempts reset to 0', async () => {
  const u = await personas.user({ mustChangePin: true, pinHash: bcrypt.hashSync(PIN, 8) });
  const pre = await admin.from('auth_pins').update({ failed_attempts: 3 }).eq('user_id', u.id);
  if (pre.error) throw pre.error;
  assertEquals((await pinRow(u.id)).failed_attempts, 3, 'precondition: 3 failed attempts');

  const r = await login(u.phone, PIN);
  assertEquals(r.status, 403, got(r, 403));
  assertEquals(r.body, { code: 'pin_change_required' }, 'body is exactly {code: pin_change_required}');
  assert(!/access_token|refresh_token/.test(r.text), 'no tokens in the response');

  const after = await pinRow(u.id);
  assertEquals(after.failed_attempts, 0, 'counter reset by the correct PIN');
  assertEquals(after.locked_until, null, 'no lock');
  assertEquals(after.must_change_pin, true, 'still pending: only pin-change clears the flag');
});

gatewayTest('AC-13: wrong PIN on a pending account → 401 invalid and counted (1)', async () => {
  const u = await personas.user({ mustChangePin: true, pinHash: bcrypt.hashSync(PIN, 8) });
  const before = await pinRow(u.id);
  assertEquals(before.failed_attempts, 0, 'precondition: no failed attempts');

  const r = await login(u.phone, WRONG_PIN);
  assertEquals(r.status, 401, got(r, 401));
  assertEquals(r.body, { code: 'invalid' }, 'same body as a wrong PIN on any account (01)');

  const after = await pinRow(u.id);
  assertEquals(after.failed_attempts, 1, 'wrong PIN counted');
  assertEquals(after.must_change_pin, true, 'still pending');
  assertEquals(after.pin_hash, before.pin_hash, 'hash untouched');
});

gatewayTest('AC-13 / D-26: a pending account\'s cost-10 hash is not rehashed on a correct PIN', async () => {
  const h10 = bcrypt.hashSync(PIN, 10);
  const u = await personas.user({ mustChangePin: true, pinHash: h10 });
  assert(/^\$2[ab]\$10\$/.test((await pinRow(u.id)).pin_hash), 'precondition: cost-10 hash');

  const r = await login(u.phone, PIN);
  assertEquals(r.status, 403, got(r, 403));
  assertEquals(r.body, { code: 'pin_change_required' });

  const after = await pinRow(u.id);
  assertEquals(
    after.pin_hash,
    h10,
    `hash unchanged: pin-change writes the fresh hash (got prefix ${after.pin_hash.slice(0, 7)})`,
  );
  assertEquals(after.must_change_pin, true, 'still pending');
});

gatewayTest('cleanup: delete this run\'s users', async () => {
  assertEquals(await personas.cleanup(), []);
});
