// AC-1..AC-4 (server side) + D-10 spike: run against the local stack (`supabase start` + functions serve).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, MAILPIT_URL (default http://127.0.0.1:54324)
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import bcrypt from 'npm:bcryptjs@3.0.3';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
// Mail capture exists only on the local stack; hosted runs skip the no-email assertion (proved locally).
const MAILPIT = Deno.env.get('MAILPIT_URL');
const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
const PIN = '482915';
const created: string[] = [];
// Random test numbers in +91 90000 50000–99999 so hosted re-runs never collide; users are deleted afterwards.
const nextPhone = () => `+91900005${String(Math.floor(Math.random() * 50000)).padStart(4, '0').slice(-4)}`;

async function makeUser(role = 'member') {
  let phone = nextPhone();
  let res = await admin.auth.admin.createUser({ phone, phone_confirm: true });
  for (let i = 0; res.error && i < 3; i++) {
    phone = nextPhone();
    res = await admin.auth.admin.createUser({ phone, phone_confirm: true });
  }
  if (res.error) throw res.error;
  const id = res.data.user.id;
  created.push(id);
  const email = `u-${id}@users.wellnesspass.invalid`;
  await admin.auth.admin.updateUserById(id, { email, email_confirm: true });
  const p1 = await admin.from('profiles').insert({ id, display_name: `E2E ${role}`, phone_e164: phone, app_role: role });
  if (p1.error) throw p1.error;
  const p2 = await admin.from('auth_pins').insert({ user_id: id, pin_hash: bcrypt.hashSync(PIN, 10) });
  if (p2.error) throw p2.error;
  return { id, phone, local: phone.slice(3) };
}

async function login(phone: string, pin: string) {
  const res = await fetch(`${URL_}/functions/v1/pin-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}` },
    body: JSON.stringify({ phone, pin }),
  });
  return { status: res.status, body: await res.json() };
}

async function mailCount(): Promise<number> {
  const r = await fetch(`${MAILPIT}/api/v1/messages`);
  const j = await r.json();
  return j.total ?? j.messages_count ?? 0;
}

Deno.test('correct PIN returns a session usable for reading own profile', async () => {
  const u = await makeUser();
  const r = await login(u.local, PIN);
  assertEquals(r.status, 200);
  assert(r.body.access_token && r.body.refresh_token, 'tokens returned');
  const client = createClient(URL_, ANON, { auth: { persistSession: false } });
  await client.auth.setSession({ access_token: r.body.access_token, refresh_token: r.body.refresh_token });
  const { data, error } = await client.from('profiles').select('id, app_role');
  assertEquals(error, null);
  assertEquals(data, [{ id: u.id, app_role: 'member' }]);
});

// Mail capture exists only on the local stack: hosted runs report this test as ignored, never as passed.
Deno.test({ name: 'session minting sends no email (local stack only)', ignore: !MAILPIT, fn: async () => {
  const u = await makeUser();
  const before = await mailCount();
  assertEquals((await login(u.local, PIN)).status, 200);
  assertEquals(await mailCount(), before, 'no email sent during session minting');
} });

Deno.test('phone formats are normalised (+91 prefix, spaces)', async () => {
  const u = await makeUser('staff');
  const r = await login(`+91 ${u.local.slice(0, 5)} ${u.local.slice(5)}`, PIN);
  assertEquals(r.status, 200);
});

Deno.test('5 wrong PINs lock the account; correct PIN during lock is rejected', async () => {
  const u = await makeUser();
  for (let i = 0; i < 5; i++) assertEquals((await login(u.local, '907316')).status, 401);
  const sixth = await login(u.local, PIN);
  assertEquals(sixth.body.code, 'locked');
  assert(sixth.body.retryAfterMin >= 14 && sixth.body.retryAfterMin <= 15);
  assertEquals(sixth.status, 423);
});

Deno.test('after the lock expires the correct PIN succeeds and resets the counter', async () => {
  const u = await makeUser();
  await admin.from('auth_pins').update({ failed_attempts: 5, locked_until: new Date(Date.now() - 1000).toISOString() }).eq('user_id', u.id);
  assertEquals((await login(u.local, PIN)).status, 200);
  const { data } = await admin.from('auth_pins').select('failed_attempts, locked_until').eq('user_id', u.id).single();
  assertEquals(data, { failed_attempts: 0, locked_until: null });
});

Deno.test('a concurrent burst of wrong PINs cannot exceed the attempt limit', async () => {
  const u = await makeUser();
  const burst = await Promise.all(Array.from({ length: 20 }, () => login(u.local, '907316')));
  const invalid = burst.filter((r) => r.status === 401).length;
  const statuses = JSON.stringify(burst.map((r) => [r.status, r.body?.code]));
  assert(invalid <= 5, `at most 5 attempts may be evaluated before the lock (got ${invalid}); statuses ${statuses}`);
  assertEquals(burst.filter((r) => r.status !== 401 && r.status !== 423).length, 0, `only 401/423 expected; statuses ${statuses}`);
  const after = await login(u.local, PIN);
  assertEquals(after.status, 423, 'correct PIN is rejected once locked');
});

Deno.test('spoofed X-Forwarded-For prefixes do not create fresh rate-limit buckets', async () => {
  const { count: before } = await admin.from('auth_rate_limits').select('*', { count: 'exact', head: true });
  for (let i = 0; i < 5; i++) {
    const res = await fetch(`${URL_}/functions/v1/pin-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}`, 'x-forwarded-for': `203.0.113.${i}` },
      body: JSON.stringify({ phone: '9000099998', pin: '907316' }),
    });
    await res.body?.cancel();
  }
  const { count: after } = await admin.from('auth_rate_limits').select('*', { count: 'exact', head: true });
  assert((after ?? 0) - (before ?? 0) <= 1, `spoofed client IPs must not each get a bucket (+${(after ?? 0) - (before ?? 0)})`);
});

Deno.test('unknown phone and wrong PIN give the same 401 body', async () => {
  const u = await makeUser();
  const wrong = await login(u.local, '907316');
  const unknown = await login('9000099999', PIN);
  assertEquals(wrong.status, 401);
  assertEquals(unknown.status, 401);
  assertEquals(unknown.body, wrong.body);
  assertEquals(unknown.body, { code: 'invalid' });
});

Deno.test('malformed input returns 400 invalid_request', async () => {
  assertEquals((await login('12', PIN)).status, 400);
  assertEquals((await login('9000000001', '12')).status, 400);
});

Deno.test('Supabase password grant cannot be used to bypass the lockout', async () => {
  const u = await makeUser();
  for (const password of [PIN, '', 'anything']) {
    const res = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: ANON },
      body: JSON.stringify({ phone: u.phone, password }),
    });
    await res.body?.cancel();
    assert(res.status >= 400, `password grant must fail (got ${res.status})`);
  }
});

Deno.test({
  name: 'cleanup: delete users created by this run',
  sanitizeResources: false,
  fn: async () => {
    for (const id of created) await admin.auth.admin.deleteUser(id);
  },
});
