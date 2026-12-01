// 02 step 20: console-admin core + center actions (AC-1, 2, 5, 12, 16 function side; A-5, A-31; spec API →
// console-admin, Error codes). Runs on the local stack (ci.yml functions) and, once wired (step 31), hosted dev
// nightly. 0 pin-login calls: sessions come from test-utils/session.ts (magic-link hash + verifyOtp; 6 token
// verifications, 7 with the local-only 429 case). Data: throwaway personas and e2e-tmp-<runId>-<n> centers from
// test-utils/personas.ts; the last test deactivates this run's centers and deletes this run's users.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { Personas, type Persona, type TmpCenter } from './test-utils/personas.ts';
import { sessionFor, type TestSession, userClient } from './test-utils/session.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const FN = `${URL_}/functions/v1/console-admin`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REASON = 'E2E console-admin test';

const personas = new Personas();
const admin = personas.admin;

type Ctx = {
  x: TmpCenter; // active center where CA / S / T hold roles
  off: TmpCenter; // inactive center (reactivate attempts)
  pa: Persona & { s: TestSession };
  ca: Persona & { s: TestSession };
  st: Persona & { s: TestSession };
  m: Persona & { s: TestSession };
  t: Persona & { s: TestSession }; // center_admin@X with must_change_pin = true
};
let ctxP: Promise<Ctx> | null = null;
function ctx(): Promise<Ctx> {
  ctxP ??= (async () => {
    const x = await personas.center(true);
    const off = await personas.center(false);
    const with$ = async (p: Persona) => ({ ...p, s: await sessionFor(p.id, admin) });
    return {
      x,
      off,
      pa: await with$(await personas.platformAdmin()),
      ca: await with$(await personas.user({ role: 'center_admin', centerId: x.id })),
      st: await with$(await personas.user({ role: 'staff', centerId: x.id })),
      m: await with$(await personas.user()),
      t: await with$(await personas.user({ role: 'center_admin', centerId: x.id, mustChangePin: true })),
    };
  })();
  return ctxP;
}

type Res = { status: number; body: any; text: string; headers: Headers };

/** POSTs to console-admin. `token` null → no Authorization header. `raw` sends the string as the body.
 * `authorization` replaces the whole header value; `headers` adds request headers (e.g. Origin). */
async function call(
  token: string | null,
  body: unknown,
  opts: { method?: string; raw?: string; authorization?: string; headers?: Record<string, string> } = {},
): Promise<Res> {
  const headers: Record<string, string> = { apikey: ANON, 'content-type': 'application/json', ...opts.headers };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (opts.authorization !== undefined) headers.authorization = opts.authorization;
  const method = opts.method ?? 'POST';
  const res = await fetch(FN, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : opts.raw ?? JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

type CreateBody = { action: string; idempotencyKey: string; name: string; slug: string; [k: string]: unknown };
function createBody(ids: { slug: string; name: string }, extra: Record<string, unknown> = {}): CreateBody {
  return { action: 'center.create', idempotencyKey: crypto.randomUUID(), name: ids.name, slug: ids.slug, ...extra };
}

/** A-5: lowercase hex SHA-256 of JSON with keys sorted recursively, no whitespace, idempotencyKey/tempPin removed. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
async function requestHash(body: Record<string, unknown>): Promise<string> {
  const { idempotencyKey: _k, tempPin: _p, ...rest } = body;
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(rest)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function count(table: 'audit_events' | 'idempotency_keys' | 'centers', eq: Record<string, string>): Promise<number> {
  let q = admin.from(table).select('*', { count: 'exact', head: true });
  for (const [k, v] of Object.entries(eq)) q = q.eq(k, v);
  const { count: n, error } = await q;
  if (error) throw new Error(`count ${table}: ${error.message}`);
  return n ?? -1;
}

async function center(id: string) {
  const { data, error } = await admin.from('centers')
    .select('id, slug, name, location, timezone, is_active, deactivated_at').eq('id', id).single();
  if (error) throw new Error(`center read: ${error.message}`);
  return data;
}

/** A-35: every 401 comes from the function itself, exactly {ok:false, code:'unauthorized'} (no platform body). */
function assertUnauthorized(r: Res, label: string) {
  assertEquals(r.status, 401, `${label}: status (body ${r.text.slice(0, 200)})`);
  assertEquals(r.body, { ok: false, code: 'unauthorized' }, `${label}: body`);
}

function tamper(jwt: string): string {
  const [h, p, s] = jwt.split('.');
  return `${h}.${p}.${s[0] === 'A' ? 'B' : 'A'}${s.slice(1)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Authentication and transport

Deno.test('no Authorization header → 401 unauthorized, nothing written', async () => {
  const ids = personas.nextCenterIds();
  const r = await call(null, createBody(ids));
  assertUnauthorized(r, 'no Authorization');
  assertEquals(await count('centers', { slug: ids.slug }), 0, 'no center created');
});

Deno.test('bad JWT (garbage, tampered signature, anon key without a user, non-Bearer scheme, oversized) → 401, nothing written', async () => {
  const c = await ctx();
  const seg = (n: number) => 'A'.repeat(n);
  const oversized = `${seg(1365)}.${seg(1365)}.${seg(1365)}`; // three base64url segments, 4097 chars (A-35: ≤ 4096)
  assertEquals(oversized.length, 4097);
  for (const [label, authorization] of [
    ['garbage', 'Bearer not-a-jwt'],
    ['tampered signature', `Bearer ${tamper(c.pa.s.accessToken)}`],
    ['anon key', `Bearer ${ANON}`],
    ['Authorization without "Bearer "', `Token ${c.pa.s.accessToken}`],
    ['oversized token (4097 chars)', `Bearer ${oversized}`],
  ] as const) {
    const ids = personas.nextCenterIds();
    const r = await call(null, createBody(ids), { authorization });
    assertUnauthorized(r, label);
    assertEquals(await count('centers', { slug: ids.slug }), 0, `${label}: no center created`);
  }
});

Deno.test('GET → 405 method_not_allowed', async () => {
  const c = await ctx();
  const r = await call(c.pa.s.accessToken, null, { method: 'GET' });
  assertEquals(r.status, 405, r.text.slice(0, 200));
  assertEquals(r.body, { ok: false, code: 'method_not_allowed' });
});

Deno.test('malformed body, unknown action, missing or non-uuid idempotencyKey → 400 invalid_request, nothing written', async () => {
  const c = await ctx();
  const ids = personas.nextCenterIds();
  const good = createBody(ids);
  const cases: [string, Res][] = [
    ['not JSON', await call(c.pa.s.accessToken, null, { raw: '{"action":' })],
    ['unknown action', await call(c.pa.s.accessToken, { ...good, action: 'center.delete' })],
    ['no idempotencyKey', await call(c.pa.s.accessToken, { action: 'center.create', name: ids.name, slug: ids.slug })],
    ['non-uuid idempotencyKey', await call(c.pa.s.accessToken, { ...good, idempotencyKey: 'abc' })],
    ['centerId not a uuid', await call(c.pa.s.accessToken, {
      action: 'center.deactivate', idempotencyKey: crypto.randomUUID(), centerId: 'not-a-uuid', reason: REASON,
    })],
  ];
  for (const [label, r] of cases) {
    assertEquals(r.status, 400, `${label}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code: 'invalid_request' }, label);
  }
  assertEquals(await count('centers', { slug: ids.slug }), 0, 'no center created');
  assertEquals(await count('idempotency_keys', { actor_id: c.pa.id, key: good.idempotencyKey }), 0, 'no idempotency row');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-5 / AC-16: who may call center actions

Deno.test('AC-5: center admin, staff and member → 403 forbidden for center.create / deactivate / reactivate; nothing written', async () => {
  const c = await ctx();
  for (const [label, p] of [['center_admin', c.ca], ['staff', c.st], ['member', c.m]] as const) {
    const ids = personas.nextCenterIds();
    const create = await call(p.s.accessToken, createBody(ids));
    assertEquals(create.status, 403, `${label} create: status (body ${create.text.slice(0, 200)})`);
    assertEquals(create.body, { ok: false, code: 'forbidden' }, `${label} create`);
    assertEquals(await count('centers', { slug: ids.slug }), 0, `${label}: no center created`);

    const deact = await call(p.s.accessToken, {
      action: 'center.deactivate', idempotencyKey: crypto.randomUUID(), centerId: c.x.id, reason: REASON,
    });
    assertEquals(deact.status, 403, `${label} deactivate: status`);
    assertEquals(deact.body, { ok: false, code: 'forbidden' }, `${label} deactivate`);
    assertEquals((await center(c.x.id)).is_active, true, `${label}: X still active`);

    const react = await call(p.s.accessToken, {
      action: 'center.reactivate', idempotencyKey: crypto.randomUUID(), centerId: c.off.id, reason: REASON,
    });
    assertEquals(react.status, 403, `${label} reactivate: status`);
    assertEquals(react.body, { ok: false, code: 'forbidden' }, `${label} reactivate`);
    assertEquals((await center(c.off.id)).is_active, false, `${label}: inactive center still inactive`);

    assertEquals(await count('audit_events', { actor_id: p.id }), 0, `${label}: 0 audit rows`);
    assertEquals(await count('idempotency_keys', { actor_id: p.id }), 0, `${label}: 0 idempotency rows`);
  }
});

Deno.test('AC-16: pending-PIN actor (session issued before the flag) → 403 pin_change_required, nothing written', async () => {
  const c = await ctx();
  const ids = personas.nextCenterIds();
  const create = await call(c.t.s.accessToken, createBody(ids));
  assertEquals(create.status, 403, create.text.slice(0, 200));
  assertEquals(create.body, { ok: false, code: 'pin_change_required' });
  const deact = await call(c.t.s.accessToken, {
    action: 'center.deactivate', idempotencyKey: crypto.randomUUID(), centerId: c.x.id, reason: REASON,
  });
  assertEquals(deact.status, 403);
  assertEquals(deact.body, { ok: false, code: 'pin_change_required' });
  assertEquals(await count('centers', { slug: ids.slug }), 0, 'no center created');
  assertEquals((await center(c.x.id)).is_active, true, 'X still active');
  assertEquals(await count('audit_events', { actor_id: c.t.id }), 0, '0 audit rows');
  assertEquals(await count('idempotency_keys', { actor_id: c.t.id }), 0, '0 idempotency rows');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-1: center.create

Deno.test('AC-1: center.create happy path → 200 {ok,centerId,slug}, active + listed, 1 center.created row, A-5 hash stored', async () => {
  const c = await ctx();
  const ids = personas.nextCenterIds();
  const body = createBody(ids, { location: 'E2E Lawspet' });
  const r = await call(c.pa.s.accessToken, body);
  assertEquals(r.status, 200, r.text.slice(0, 200));
  assertMatch(String(r.body?.centerId), UUID_RE);
  assertEquals(r.body, { ok: true, centerId: r.body.centerId, slug: ids.slug });
  const id = r.body.centerId as string;

  const row = await center(id);
  assertEquals(row, {
    id, slug: ids.slug, name: ids.name, location: 'E2E Lawspet', timezone: 'Asia/Kolkata', is_active: true,
    deactivated_at: null,
  }, 'timezone omitted → SQL default Asia/Kolkata (A-12(3))');
  const listed = await userClient(c.pa.s).from('centers').select('id, is_active').eq('id', id);
  assertEquals(listed.error, null);
  assertEquals(listed.data, [{ id, is_active: true }], 'listed for the platform admin through RLS');

  const audit = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, request_id').eq('object_id', id);
  assertEquals(audit.error, null);
  assertEquals(audit.data, [{
    actor_id: c.pa.id, actor_role: 'platform_admin', action: 'center.created', object_type: 'center',
    object_id: id, center_id: id, reason: null, request_id: body.idempotencyKey,
  }]);

  const idem = await admin.from('idempotency_keys').select('request_hash, response')
    .eq('actor_id', c.pa.id).eq('key', body.idempotencyKey);
  assertEquals(idem.error, null);
  assertEquals(idem.data?.length, 1, '1 idempotency row');
  assertEquals(idem.data![0].request_hash, await requestHash(body), 'A-5 canonical request_hash');
  assertEquals(idem.data![0].response, r.body, 'stored response = returned body');
});

Deno.test('AC-1: invalid_slug is rejected (reserved demo, uppercase/underscore, too short) → 400, nothing written', async () => {
  const c = await ctx();
  for (const slug of ['demo', 'Bad_Slug', 'ab']) {
    const body = createBody({ slug, name: personas.nextCenterIds().name });
    const r = await call(c.pa.s.accessToken, body);
    assertEquals(r.status, 400, `${slug}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code: 'invalid_slug' }, slug);
    assertEquals(await count('idempotency_keys', { actor_id: c.pa.id, key: body.idempotencyKey }), 0, `${slug}: no idempotency row`);
    assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${slug}: no audit row`);
  }
  assertEquals(await count('centers', { slug: 'demo' }), 0, 'demo never exists');
});

Deno.test('AC-1: slug_taken / name_taken → 409; invalid_name / invalid_timezone → 400; nothing written', async () => {
  const c = await ctx();
  const cases: [string, Record<string, unknown>, number, string][] = [
    ['slug_taken', { slug: c.x.slug, name: personas.nextCenterIds().name }, 409, 'slug_taken'],
    ['name_taken (case/trim)', { slug: personas.nextCenterIds().slug, name: ` ${c.x.name.toUpperCase()} ` }, 409, 'name_taken'],
    ['invalid_name', { slug: personas.nextCenterIds().slug, name: 'x' }, 400, 'invalid_name'],
    ['invalid_timezone', { ...personas.nextCenterIds(), timezone: 'Mars/Olympus' }, 400, 'invalid_timezone'],
  ];
  for (const [label, params, status, code] of cases) {
    const body = { action: 'center.create', idempotencyKey: crypto.randomUUID(), ...params };
    const r = await call(c.pa.s.accessToken, body);
    assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code }, label);
    assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${label}: no audit row`);
  }
  assertEquals(await count('centers', { slug: c.x.slug }), 1, 'X not duplicated');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-2: center.deactivate / center.reactivate

Deno.test('AC-2: deactivate / reactivate happy, reason_required, no_change, not_found', async () => {
  const c = await ctx();
  const ids = personas.nextCenterIds();
  const created = await call(c.pa.s.accessToken, createBody(ids));
  assertEquals(created.status, 200, created.text.slice(0, 200));
  const id = created.body.centerId as string;
  const send = (action: string, centerId: string, reason?: string) =>
    call(c.pa.s.accessToken, { action, idempotencyKey: crypto.randomUUID(), centerId, ...(reason === undefined ? {} : { reason }) });

  for (const [label, reason] of [['missing', undefined], ['2 chars', 'ab'], ['blank', '     '], ['201 chars', 'r'.repeat(201)]] as const) {
    const r = await send('center.deactivate', id, reason);
    assertEquals(r.status, 400, `reason ${label}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code: 'reason_required' }, `reason ${label}`);
  }
  assertEquals((await center(id)).is_active, true, 'still active after reason_required');

  const d = await send('center.deactivate', id, REASON);
  assertEquals(d.status, 200, d.text.slice(0, 200));
  assertEquals(d.body, { ok: true, centerId: id, isActive: false });
  const off = await center(id);
  assertEquals(off.is_active, false);
  assert(off.deactivated_at !== null, 'deactivated_at set');
  const da = await admin.from('audit_events').select('actor_id, action, reason, center_id').eq('object_id', id).eq('action', 'center.deactivated');
  assertEquals(da.data, [{ actor_id: c.pa.id, action: 'center.deactivated', reason: REASON, center_id: id }]);

  const d2 = await send('center.deactivate', id, REASON);
  assertEquals(d2.status, 409, d2.text.slice(0, 200));
  assertEquals(d2.body, { ok: false, code: 'no_change' });

  const re = await send('center.reactivate', id, REASON);
  assertEquals(re.status, 200, re.text.slice(0, 200));
  assertEquals(re.body, { ok: true, centerId: id, isActive: true });
  const on = await center(id);
  assertEquals([on.is_active, on.deactivated_at], [true, null]);
  assertEquals(await count('audit_events', { object_id: id, action: 'center.reactivated' }), 1, '1 center.reactivated row');

  const re2 = await send('center.reactivate', id, REASON);
  assertEquals(re2.status, 409, re2.text.slice(0, 200));
  assertEquals(re2.body, { ok: false, code: 'no_change' });

  const nf = await send('center.deactivate', crypto.randomUUID(), REASON);
  assertEquals(nf.status, 404, nf.text.slice(0, 200));
  assertEquals(nf.body, { ok: false, code: 'not_found' });

  assertEquals(await count('audit_events', { object_id: id }), 3, 'created + deactivated + reactivated, nothing else');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-12 / A-5 / A-31: idempotency

Deno.test('AC-12: replay with the same key + body (any key order) → identical 200 body, still 1 center and 1 audit row', async () => {
  const c = await ctx();
  const ids = personas.nextCenterIds();
  const body = createBody(ids, { location: 'E2E Replay' });
  const first = await call(c.pa.s.accessToken, body);
  assertEquals(first.status, 200, first.text.slice(0, 200));
  const again = await call(c.pa.s.accessToken, body);
  assertEquals([again.status, again.body], [200, first.body], 'same body → stored response');
  const reordered = await call(c.pa.s.accessToken, null, {
    raw: JSON.stringify({ slug: body.slug, location: body.location, idempotencyKey: body.idempotencyKey, name: body.name, action: body.action }),
  });
  assertEquals([reordered.status, reordered.body], [200, first.body], 'A-5: key order does not change the hash');
  assertEquals(await count('centers', { slug: ids.slug }), 1, '1 center');
  assertEquals(await count('audit_events', { object_id: first.body.centerId }), 1, '1 audit row');
});

Deno.test('AC-12: same key, different body → 409 idempotency_conflict, nothing written', async () => {
  const c = await ctx();
  const ids = personas.nextCenterIds();
  const body = createBody(ids);
  const first = await call(c.pa.s.accessToken, body);
  assertEquals(first.status, 200, first.text.slice(0, 200));
  const other = personas.nextCenterIds();
  const r = await call(c.pa.s.accessToken, { ...body, name: other.name, slug: other.slug });
  assertEquals(r.status, 409, r.text.slice(0, 200));
  assertEquals(r.body, { ok: false, code: 'idempotency_conflict' });
  assertEquals(await count('centers', { slug: other.slug }), 0, 'second center not created');
  assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 1, 'still 1 audit row for the key');
});

Deno.test('A-31: same key, same params, different action (deactivate then reactivate) → 409 idempotency_conflict, 0 extra audit rows', async () => {
  const c = await ctx();
  const created = await call(c.pa.s.accessToken, createBody(personas.nextCenterIds()));
  assertEquals(created.status, 200, created.text.slice(0, 200));
  const id = created.body.centerId as string;
  const key = crypto.randomUUID();
  const d = await call(c.pa.s.accessToken, { action: 'center.deactivate', idempotencyKey: key, centerId: id, reason: REASON });
  assertEquals([d.status, d.body], [200, { ok: true, centerId: id, isActive: false }]);
  const auditBefore = await count('audit_events', { object_id: id });
  const r = await call(c.pa.s.accessToken, { action: 'center.reactivate', idempotencyKey: key, centerId: id, reason: REASON });
  assertEquals(r.status, 409, r.text.slice(0, 200));
  assertEquals(r.body, { ok: false, code: 'idempotency_conflict' });
  assertEquals((await center(id)).is_active, false, 'center still inactive');
  assertEquals(await count('audit_events', { object_id: id }), auditBefore, '0 extra audit rows');
  assertEquals(auditBefore, 2, 'created + deactivated');
});

Deno.test('AC-12: two concurrent identical center.create calls → identical 200 bodies, 1 center, 1 audit row (3 iterations)', async () => {
  const c = await ctx();
  for (let i = 0; i < 3; i++) {
    const ids = personas.nextCenterIds();
    const body = createBody(ids);
    const [a, b] = await Promise.all([call(c.pa.s.accessToken, body), call(c.pa.s.accessToken, body)]);
    assertEquals([a.status, b.status], [200, 200], `iteration ${i}: statuses (${a.text.slice(0, 120)} | ${b.text.slice(0, 120)})`);
    assertEquals(b.body, a.body, `iteration ${i}: identical bodies`);
    assertEquals(await count('centers', { slug: ids.slug }), 1, `iteration ${i}: 1 center`);
    assertEquals(await count('audit_events', { object_id: a.body.centerId }), 1, `iteration ${i}: 1 audit row`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Transport guards

Deno.test('responses carry no permissive CORS (A-36)', async () => {
  const c = await ctx();
  const ORIGIN = 'https://evil.example';
  const headers = { origin: ORIGIN };
  const ok = await call(c.pa.s.accessToken, createBody(personas.nextCenterIds()), { headers });
  assertEquals(ok.status, 200, ok.text.slice(0, 200));
  const forbidden = await call(c.m.s.accessToken, createBody(personas.nextCenterIds()), { headers });
  assertEquals(forbidden.status, 403);
  const get = await call(c.pa.s.accessToken, null, { method: 'GET', headers });
  assertEquals(get.status, 405);
  assertEquals(get.body, { ok: false, code: 'method_not_allowed' });
  const opt = await call(c.pa.s.accessToken, null, {
    method: 'OPTIONS',
    raw: '',
    headers: { ...headers, 'access-control-request-method': 'POST' },
  });
  for (const [label, r] of [['200', ok], ['403', forbidden], ['405', get], ['OPTIONS', opt]] as const) {
    const acao = r.headers.get('access-control-allow-origin');
    // Every stack: never echo the Origin; a platform-added `*` is accepted (A-36).
    assert(acao === null || acao === '*', `${label}: Access-Control-Allow-Origin must be absent or '*' (got ${acao})`);
    assertEquals(r.headers.get('access-control-allow-credentials'), null, `${label}: no Access-Control-Allow-Credentials`);
    // Hosted only (local OPTIONS/CORS may come from the CLI gateway): no ACAO at all.
    if (!LOCAL) assertEquals(acao, null, `${label}: hosted sends no Access-Control-Allow-Origin`);
  }
  if (!LOCAL) assert(opt.status < 200 || opt.status >= 300, `hosted OPTIONS must not succeed (got ${opt.status})`);
});

Deno.test('/rest/v1/rpc/my_center_ids → 404 (schema private is not exposed by the Data API)', async () => {
  const c = await ctx();
  const res = await fetch(`${URL_}/rest/v1/rpc/my_center_ids`, {
    method: 'POST',
    headers: { apikey: ANON, authorization: `Bearer ${c.ca.s.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ roles: ['center_admin'] }),
  });
  const text = await res.text();
  assertEquals(res.status, 404, text.slice(0, 200));
});

// ---------------------------------------------------------------------------------------------------------------
// Rate limit (local only, last before cleanup: same code path hosted; saves ~40 s nightly)

Deno.test({
  name: '121st call in a minute for one actor → 429 rate_limited (local stack only)',
  ignore: !LOCAL,
  fn: async () => {
    const u = await personas.user();
    const s = await sessionFor(u.id, admin);
    const started = Date.now();
    const statuses: number[] = [];
    for (let batch = 0; batch < 12; batch++) {
      const rs = await Promise.all(Array.from({ length: 10 }, () => call(s.accessToken, createBody(personas.nextCenterIds()))));
      statuses.push(...rs.map((r) => r.status));
    }
    const elapsed = Date.now() - started;
    assert(elapsed < 55_000, `120 calls took ${elapsed} ms; the 60 s window may have rolled, so the case is inconclusive`);
    assertEquals(statuses.filter((st) => st !== 403), [], 'calls 1–120: all 403 forbidden (member), none limited');
    const r121 = await call(s.accessToken, createBody(personas.nextCenterIds()));
    assertEquals(r121.status, 429, r121.text.slice(0, 200));
    assertEquals(r121.body, { ok: false, code: 'rate_limited' });
    assertEquals(await count('audit_events', { actor_id: u.id }), 0, '0 audit rows');
  },
});

// ---------------------------------------------------------------------------------------------------------------

Deno.test('cleanup: deactivate this run\'s e2e-tmp centers, delete this run\'s users', async () => {
  const problems = await personas.cleanup();
  assertEquals(problems, []);
  const active = await admin.from('centers').select('slug').like('slug', `e2e-tmp-${personas.runId}-%`).eq('is_active', true);
  assertEquals(active.error, null);
  assertEquals(active.data, [], 'no active center of this run is left');
});
