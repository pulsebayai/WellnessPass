// AC-1..AC-4 (server side) + D-10 spike: run against the local stack (`supabase start` + functions serve).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, MAILPIT_URL (default http://127.0.0.1:54324)
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { gatewayTest } from './test-utils/gateway.ts';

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
  const p1 = await admin.from('profiles').insert({ id, display_name: `E2E ${role}`, phone_e164: phone });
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

gatewayTest('correct PIN returns a session usable for reading own profile', async () => {
  const u = await makeUser();
  const r = await login(u.local, PIN);
  assertEquals(r.status, 200);
  assert(r.body.access_token && r.body.refresh_token, 'tokens returned');
  const client = createClient(URL_, ANON, { auth: { persistSession: false } });
  await client.auth.setSession({ access_token: r.body.access_token, refresh_token: r.body.refresh_token });
  const { data, error } = await client.from('profiles').select('id');
  assertEquals(error, null);
  assertEquals(data, [{ id: u.id }]);
  const roles = await client.from('my_role_assignments').select('id');
  assertEquals(roles.error, null);
  assertEquals(roles.data, []);
});

// Mail capture exists only on the local stack: hosted runs report this test as ignored, never as passed.
gatewayTest({ name: 'session minting sends no email (local stack only)', ignore: !MAILPIT, fn: async () => {
  const u = await makeUser();
  const before = await mailCount();
  assertEquals((await login(u.local, PIN)).status, 200);
  assertEquals(await mailCount(), before, 'no email sent during session minting');
} });

gatewayTest('phone formats are normalised (+91 prefix, spaces)', async () => {
  const u = await makeUser('staff');
  const r = await login(`+91 ${u.local.slice(0, 5)} ${u.local.slice(5)}`, PIN);
  assertEquals(r.status, 200);
});

gatewayTest('5 wrong PINs lock the account; correct PIN during lock is rejected', async () => {
  const u = await makeUser();
  for (let i = 0; i < 5; i++) assertEquals((await login(u.local, '907316')).status, 401);
  const sixth = await login(u.local, PIN);
  assertEquals(sixth.body.code, 'locked');
  assert(sixth.body.retryAfterMin >= 14 && sixth.body.retryAfterMin <= 15);
  assertEquals(sixth.status, 423);
});

gatewayTest('after the lock expires the correct PIN succeeds and resets the counter', async () => {
  const u = await makeUser();
  await admin.from('auth_pins').update({ failed_attempts: 5, locked_until: new Date(Date.now() - 1000).toISOString() }).eq('user_id', u.id);
  assertEquals((await login(u.local, PIN)).status, 200);
  const { data } = await admin.from('auth_pins').select('failed_attempts, locked_until').eq('user_id', u.id).single();
  assertEquals(data, { failed_attempts: 0, locked_until: null });
});

gatewayTest('a concurrent burst of wrong PINs cannot exceed the attempt limit', async () => {
  const u = await makeUser();
  const burst = await Promise.all(Array.from({ length: 20 }, () => login(u.local, '907316')));
  const invalid = burst.filter((r) => r.status === 401).length;
  const statuses = JSON.stringify(burst.map((r) => [r.status, r.body?.code]));
  assert(invalid <= 5, `at most 5 attempts may be evaluated before the lock (got ${invalid}); statuses ${statuses}`);
  assertEquals(burst.filter((r) => r.status !== 401 && r.status !== 423).length, 0, `only 401/423 expected; statuses ${statuses}`);
  const after = await login(u.local, PIN);
  assertEquals(after.status, 423, 'correct PIN is rejected once locked');
});

gatewayTest('spoofed X-Forwarded-For prefixes do not create fresh rate-limit buckets', async () => {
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

// ---- Issue #5 / D-19: per-IP bucket must key on the real client, whatever headers the client sends. ----
type Bucket = { key: string; count: number; window_start: string };

// Snapshot only recently active buckets, so the hosted PostgREST row cap (1000) cannot hide the touched row behind
// old, unpruned buckets. A bucket touched at time t >= since either gets window_start = t (new key or window reset)
// or keeps a window_start > t - 60 s (increment inside the 60 s window); both are >= since - 60 s, so a cutoff of
// since - 5 min (extra margin for runner/DB clock skew) contains every touched bucket in both snapshots. Call with
// the same `since` for the before and after snapshots.
const SNAPSHOT_CAP = 1000;
async function pinLoginBuckets(since: number): Promise<Map<string, Bucket>> {
  const cutoff = new Date(since - 5 * 60_000).toISOString();
  const { data, error } = await admin
    .from('auth_rate_limits')
    .select('key, count, window_start')
    .like('key', 'pin-login:%')
    .gte('window_start', cutoff)
    .order('window_start', { ascending: false })
    .limit(SNAPSHOT_CAP);
  if (error) throw error;
  const rows = data as Bucket[];
  assert(rows.length < SNAPSHOT_CAP, `bucket snapshot hit the ${SNAPSHOT_CAP}-row cap; it may be incomplete`);
  return new Map(rows.map((b) => [b.key, b]));
}

// Keys that were created or incremented/reset between two snapshots (pruned keys are ignored).
function touchedKeys(before: Map<string, Bucket>, after: Map<string, Bucket>): string[] {
  return [...after.values()]
    .filter((b) => {
      const p = before.get(b.key);
      return !p || p.count !== b.count || p.window_start !== b.window_start;
    })
    .map((b) => b.key);
}

// Same masking as the regression.yml diagnostics step: IPv4 → a.b.x.x, IPv6 → first two groups.
const maskKey = (k: string) =>
  k.replace(/([0-9a-f]+:[0-9a-f]+):[0-9a-f:]+/i, '$1:…').replace(/(\d+)\.(\d+)\.\d+\.\d+/, '$1.$2.x.x');

// Rate limit is hit before the body is parsed; pin '12' then returns 400 without touching any user.
async function rawPinLogin(extraHeaders: Record<string, string>) {
  const res = await fetch(`${URL_}/functions/v1/pin-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}`, ...extraHeaders },
    body: JSON.stringify({ phone: '9000000001', pin: '12' }),
  });
  await res.body?.cancel();
  return res.status;
}

// Same call, but keeps the status and the first 120 chars of the body (whitespace collapsed) for diagnostics, so a
// platform-edge rejection (non-function response) is visible in assertion messages.
async function rawPinLoginDetail(extraHeaders: Record<string, string>) {
  const res = await fetch(`${URL_}/functions/v1/pin-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}`, ...extraHeaders },
    body: JSON.stringify({ phone: '9000000001', pin: '12' }),
  });
  const text = (await res.text().catch((e) => `<body read failed: ${e}>`)).replace(/\s+/g, ' ').trim();
  return { status: res.status, body: maskKey(text.slice(0, 120)) };
}

// Issue #5 T1 was split (owner-approved 30 Nov 2026) after hosted run 46460898645: the platform edge answers a
// client-supplied cf-connecting-ip with a 403 HTML page before the function runs. T1a + T1b together send 6 calls,
// the same per-IP budget the original T1 used.
const SPOOF_RANGES = /^pin-login:(198\.51\.100|203\.0\.113|192\.0\.2)\./; // RFC 5737 values sent by T1a/T1b
const fmtResponses = (rs: { status: number; body: string }[]) =>
  `responses [status, body≤120]: ${JSON.stringify(rs.map((r) => [r.status, r.body]))}`;
// True when the body is the function's own JSON reply (e.g. {"code":"invalid_request"}).
const isFunctionJson = (body: string) => {
  try {
    const j = JSON.parse(body);
    return typeof j === 'object' && j !== null && typeof j.code === 'string';
  } catch {
    return false;
  }
};

gatewayTest('T1a: one client maps to one rate-limit bucket whatever x-forwarded-for / x-real-ip / x-wp-client-ip it sends', async () => {
  const since = Date.now();
  const before = await pinLoginBuckets(since);
  const responses: { status: number; body: string }[] = [];
  // Spoofed values use the RFC 5737 documentation ranges; no forward secret, no cf-connecting-ip.
  for (let i = 0; i < 3; i++) {
    responses.push(await rawPinLoginDetail({
      'x-forwarded-for': `198.51.100.${10 + i}`,
      'x-real-ip': `192.0.2.${30 + i}`,
      'x-wp-client-ip': `198.51.100.${40 + i}`,
    }));
  }
  const touched = touchedKeys(before, await pinLoginBuckets(since));
  // Bucket count is asserted first (the security property); responses are reported in both messages.
  assertEquals(
    touched.length,
    1,
    `3 calls from one client must create or increment exactly 1 pin-login bucket; touched: ${
      JSON.stringify(touched.map(maskKey))
    }; ${fmtResponses(responses)}`,
  );
  assert(!SPOOF_RANGES.test(touched[0]), `bucket must not be named by a spoofed value; ${fmtResponses(responses)}`);
  assert(
    responses.every((r) => r.status === 400),
    `expected 400 invalid_request for every call; ${fmtResponses(responses)}`,
  );
});

gatewayTest('T1b: a spoofed cf-connecting-ip is rejected by the platform or lands in the caller\'s own bucket, never a spoofed one', async () => {
  const since = Date.now();
  const before = await pinLoginBuckets(since);
  const responses: { status: number; body: string }[] = [];
  for (let i = 0; i < 3; i++) {
    responses.push(await rawPinLoginDetail({
      'x-forwarded-for': `198.51.100.${10 + i}`,
      'cf-connecting-ip': `203.0.113.${20 + i}`,
      'x-real-ip': `192.0.2.${30 + i}`,
      'x-wp-client-ip': `198.51.100.${40 + i}`,
    }));
  }
  const touched = touchedKeys(before, await pinLoginBuckets(since));
  const ctx = `touched: ${JSON.stringify(touched.map(maskKey))}; ${fmtResponses(responses)}`;
  // Security property first: no bucket named by any spoofed value, and at most the caller's one bucket.
  assertEquals(touched.filter((k) => SPOOF_RANGES.test(k)).length, 0, `a spoofed value named a bucket; ${ctx}`);
  assert(touched.length <= 1, `calls from one client touched more than 1 pin-login bucket; ${ctx}`);
  // Each call: either rejected before the function (not 400, not the function's JSON) or the function's 400.
  for (const r of responses) {
    const platformRejected = r.status !== 400 && !isFunctionJson(r.body);
    const reachedFunction = r.status === 400 && isFunctionJson(r.body);
    assert(platformRejected || reachedFunction, `unexpected response ${JSON.stringify([r.status, r.body])}; ${ctx}`);
  }
  // Bucket counts unchanged iff no call reached the function.
  const reached = responses.filter((r) => r.status === 400).length;
  assertEquals(touched.length, reached > 0 ? 1 : 0, `bucket changes must match calls that reached the function; ${ctx}`);
});

// Hosted only: the local stack sees no public client IP. MAILPIT_URL is set only for the local stack, so local
// runs report this test as ignored, never as passed.
gatewayTest({ name: 'hosted: the bucket key is the caller\'s public IP (D-19)', ignore: !!MAILPIT, fn: async () => {
  const ipRes = await fetch('https://checkip.amazonaws.com');
  const ip = (await ipRes.text()).trim();
  assert(/^\d{1,3}(\.\d{1,3}){3}$/.test(ip), `could not determine runner public IPv4 (got ${JSON.stringify(maskKey(ip))})`);
  const expected = `pin-login:${ip}`;
  const since = Date.now();
  const before = await pinLoginBuckets(since);
  assertEquals(await rawPinLogin({}), 400);
  const after = await pinLoginBuckets(since);
  const touched = touchedKeys(before, after);
  assert(
    after.has(expected) && touched.includes(expected),
    `expected bucket ${maskKey(expected)} to be created/incremented by this call; touched: ${
      JSON.stringify(touched.map(maskKey))
    }; latest pin-login keys: ${
      JSON.stringify([...after.values()].sort((x, y) => y.window_start.localeCompare(x.window_start)).slice(0, 10).map((b) => maskKey(b.key)))
    }`,
  );
} });

gatewayTest('unknown phone and wrong PIN give the same 401 body', async () => {
  const u = await makeUser();
  const wrong = await login(u.local, '907316');
  const unknown = await login('9000099999', PIN);
  assertEquals(wrong.status, 401);
  assertEquals(unknown.status, 401);
  assertEquals(unknown.body, wrong.body);
  assertEquals(unknown.body, { code: 'invalid' });
});

gatewayTest('malformed input returns 400 invalid_request', async () => {
  assertEquals((await login('12', PIN)).status, 400);
  assertEquals((await login('9000000001', '12')).status, 400);
});

gatewayTest('Supabase password grant cannot be used to bypass the lockout', async () => {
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

// Issue #11 / D-26: bcrypt cost 10 → 8; a successful login rehashes a non-cost-8 hash to cost 8.
// bcryptjs 3 writes `$2b$`; `$2a$` is accepted in case the builder's hasher writes the older prefix.
const COST_8 = /^\$2[ab]\$08\$/;
const pinHashOf = async (id: string) =>
  (await admin.from('auth_pins').select('pin_hash').eq('user_id', id).single()).data!.pin_hash as string;

gatewayTest('D-26: correct PIN rehashes a cost-10 hash to cost 8; the PIN still works', async () => {
  const u = await makeUser(); // makeUser stores a cost-10 hash
  assert(/^\$2[ab]\$10\$/.test(await pinHashOf(u.id)), 'precondition: cost-10 hash');
  assertEquals((await login(u.local, PIN)).status, 200);
  const h = await pinHashOf(u.id);
  assert(COST_8.test(h), `hash rehashed to cost 8 after a successful login (got prefix ${h.slice(0, 7)})`);
  assert(bcrypt.compareSync(PIN, h), 'new hash verifies the same PIN');
  assertEquals((await login(u.local, PIN)).status, 200, 'login still succeeds with the rehashed PIN');
});

gatewayTest('D-26: a wrong PIN never changes the stored hash', async () => {
  const u = await makeUser();
  const before = await pinHashOf(u.id);
  assertEquals((await login(u.local, '907316')).status, 401);
  assertEquals(await pinHashOf(u.id), before, 'hash untouched after a failed attempt');
});

gatewayTest('D-26: a correct PIN on a cost-8 hash leaves the hash as is (no needless rehash)', async () => {
  const u = await makeUser();
  const h8 = bcrypt.hashSync(PIN, 8);
  const up = await admin.from('auth_pins').update({ pin_hash: h8 }).eq('user_id', u.id);
  if (up.error) throw up.error;
  assertEquals((await login(u.local, PIN)).status, 200);
  assertEquals(await pinHashOf(u.id), h8);
});

// Issue #11: on hosted, a burst of concurrent bcrypts in one worker hit 546 WORKER_LIMIT (run 46422522802).
// Hosted only (local functions serve has no worker CPU limit, so it would pass vacuously).
// Per-IP budget (D-13, 60/min, fixed window that restarts on the first hit after 60 s): the tests above make
// about 42 pin-login calls, and after issue #5 the whole hosted suite shares one bucket (the runner's IP), so
// 30 more could pass the limit and turn into 429s. This test therefore stays last before cleanup and first
// waits 61 s with no pin-login calls, so any open window has expired and the burst starts a fresh one.
gatewayTest({
  name: 'D-26: a 30-request wrong-PIN burst gives only 401/423, at most 5 evaluated (hosted only)',
  ignore: !!MAILPIT,
  fn: async () => {
    const u = await makeUser();
    await new Promise((r) => setTimeout(r, 61_000));
    // Tolerates non-JSON bodies (a 546 WORKER_LIMIT is not JSON) so the failure message lists every status.
    const attempt = async () => {
      const res = await fetch(`${URL_}/functions/v1/pin-login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}` },
        body: JSON.stringify({ phone: u.local, pin: '907316' }),
      });
      const text = await res.text();
      let body: { code?: string } | null = null;
      try { body = JSON.parse(text); } catch { /* non-JSON error body */ }
      return { status: res.status, body };
    };
    const burst = await Promise.all(Array.from({ length: 30 }, attempt));
    const statuses = JSON.stringify(burst.map((r) => [r.status, r.body?.code]));
    assertEquals(burst.filter((r) => r.status !== 401 && r.status !== 423).length, 0, `only 401/423 expected; statuses ${statuses}`);
    const invalid = burst.filter((r) => r.status === 401).length;
    assert(invalid <= 5, `at most 5 attempts may be evaluated before the lock (got ${invalid}); statuses ${statuses}`);
  },
});

gatewayTest({
  name: 'cleanup: delete users created by this run',
  sanitizeResources: false,
  fn: async () => {
    for (const id of created) await admin.auth.admin.deleteUser(id);
  },
});
