// 02 step 20: console-admin core + center actions (AC-1, 2, 5, 12, 16 function side; A-5, A-31; spec API →
// console-admin, Error codes). Runs on the local stack (ci.yml functions) and, once wired (step 31), hosted dev
// nightly. 0 pin-login calls: sessions come from test-utils/session.ts (magic-link hash + verifyOtp; 6 token
// verifications, 7 with the local-only 429 case). Data: throwaway personas and e2e-tmp-<runId>-<n> centers from
// test-utils/personas.ts; the last test deactivates this run's centers and deletes this run's users.
// Step 21 (part 2, below the transport guards): account.create_or_attach, role.remove, account.reset_pin (AC-6..11,
// 16, 17, 33); 0 pin-login calls, +2 token verifications (removed staff, reset target). Accounts created through
// the API use fresh +91 90000 5xxxx phones and are deleted by the cleanup test.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import bcrypt from 'npm:bcryptjs@3.0.3';
import { BCRYPT_COST, suggestPin } from '../../functions/_shared/pin.ts';
import { Personas, type Persona, type TmpCenter } from './test-utils/personas.ts';
import { sessionFor, syntheticEmail, type TestSession, userClient } from './test-utils/session.ts';
import { gatewayTest, restartOnGateway, throwIfGateway } from './test-utils/gateway.ts';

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

gatewayTest('no Authorization header → 401 unauthorized, nothing written', async () => {
  const ids = personas.nextCenterIds();
  const r = await call(null, createBody(ids));
  assertUnauthorized(r, 'no Authorization');
  assertEquals(await count('centers', { slug: ids.slug }), 0, 'no center created');
});

gatewayTest('bad JWT (garbage, tampered signature, anon key without a user, non-Bearer scheme, oversized) → 401, nothing written', async () => {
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

gatewayTest('GET → 405 method_not_allowed', async () => {
  const c = await ctx();
  const r = await call(c.pa.s.accessToken, null, { method: 'GET' });
  assertEquals(r.status, 405, r.text.slice(0, 200));
  assertEquals(r.body, { ok: false, code: 'method_not_allowed' });
});

gatewayTest('malformed body, unknown action, missing or non-uuid idempotencyKey → 400 invalid_request, nothing written', async () => {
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

gatewayTest('AC-5: center admin, staff and member → 403 forbidden for center.create / deactivate / reactivate; nothing written', async () => {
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

gatewayTest('AC-16: pending-PIN actor (session issued before the flag) → 403 pin_change_required, nothing written', async () => {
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

gatewayTest('AC-1: center.create happy path → 200 {ok,centerId,slug}, active + listed, 1 center.created row, A-5 hash stored', async () => {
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

gatewayTest('AC-1: invalid_slug is rejected (reserved demo, uppercase/underscore, too short) → 400, nothing written', async () => {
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

gatewayTest('AC-1: slug_taken / name_taken → 409; invalid_name / invalid_timezone → 400; nothing written', async () => {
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

gatewayTest('AC-2: deactivate / reactivate happy, reason_required, no_change, not_found', async () => {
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

gatewayTest('AC-12: replay with the same key + body (any key order) → identical 200 body, still 1 center and 1 audit row', async () => {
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

gatewayTest('AC-12: same key, different body → 409 idempotency_conflict, nothing written', async () => {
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

gatewayTest('A-31: same key, same params, different action (deactivate then reactivate) → 409 idempotency_conflict, 0 extra audit rows', async () => {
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

gatewayTest('AC-12: two concurrent identical center.create calls → identical 200 bodies, 1 center, 1 audit row (3 iterations)', async () => {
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

gatewayTest('responses carry no permissive CORS (A-36)', async () => {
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

gatewayTest('/rest/v1/rpc/my_center_ids → 404 (schema private is not exposed by the Data API)', async () => {
  const c = await ctx();
  const res = await fetch(`${URL_}/rest/v1/rpc/my_center_ids`, {
    method: 'POST',
    headers: { apikey: ANON, authorization: `Bearer ${c.ca.s.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ roles: ['center_admin'] }),
  });
  const text = await res.text();
  assertEquals(res.status, 404, text.slice(0, 200));
});

// ===============================================================================================================
// Part 2 (step 21): account.create_or_attach, role.remove, account.reset_pin
// Spec API → console-admin (create_or_attach sequence + compensation), Error codes; M3 function rows; AC-6..11,
// AC-16, AC-17, AC-33. Every request of this part goes through post(), which records the response text and the
// idempotency key, so the AC-33 checks below cover all of them.

/** Valid temporary PINs used in this part (each must never appear in a response, table row or log). */
const secretPins = new Set<string>();
/** Response texts and idempotency keys of every part-2 request. */
const part2Texts: string[] = [];
const part2Keys: string[] = [];
/** Phones handed to console-admin for new accounts (all fresh +91 90000 5xxxx; their GoTrue users are deleted). */
const apiPhones: string[] = [];

function newPin(): string {
  const pin = suggestPin();
  secretPins.add(pin);
  return pin;
}

async function post(token: string, body: Record<string, unknown>): Promise<Res> {
  if (typeof body.idempotencyKey === 'string') part2Keys.push(body.idempotencyKey);
  const r = await call(token, body);
  part2Texts.push(r.text);
  return r;
}

/** Ids of GoTrue users whose phone is `e164` (GoTrue stores it without the leading +). */
async function authIdsByPhone(e164: string): Promise<string[]> {
  const want = e164.replace(/^\+/, '');
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`listUsers: ${error.message}`);
    for (const u of data.users) if ((u.phone ?? '').replace(/^\+/, '') === want) ids.push(u.id);
    if (data.users.length < 1000) return ids;
  }
}

/** A +91 90000 5xxxx phone with no profile and no GoTrue user yet (recorded for cleanup). */
async function freshPhone(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const phone = `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    if (apiPhones.includes(phone)) continue;
    const p = await admin.from('profiles').select('id', { count: 'exact', head: true }).eq('phone_e164', phone);
    if (p.error) throw new Error(`freshPhone: ${p.error.message}`);
    if ((p.count ?? 0) === 0 && (await authIdsByPhone(phone)).length === 0) {
      apiPhones.push(phone);
      return phone;
    }
  }
  throw new Error('freshPhone: no free +91 90000 5xxxx test number after 20 draws');
}

function attachBody(p: { centerId: string; role: string; displayName: string; phone: string; tempPin: string }) {
  return { action: 'account.create_or_attach', idempotencyKey: crypto.randomUUID(), ...p };
}

async function auditFor(key: string) {
  const { data, error } = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id')
    .eq('request_id', key);
  if (error) throw new Error(`audit read: ${error.message}`);
  return data;
}

async function pinRow(userId: string) {
  const { data, error } = await admin.from('auth_pins')
    .select('pin_hash, must_change_pin, failed_attempts, locked_until').eq('user_id', userId).single();
  if (error) throw new Error(`auth_pins read: ${error.message}`);
  return data as { pin_hash: string; must_change_pin: boolean; failed_attempts: number; locked_until: string | null };
}

async function activeRoles(userId: string): Promise<{ id: string; role: string; center_id: string | null }[]> {
  const { data, error } = await admin.from('role_assignments').select('id, role, center_id')
    .eq('user_id', userId).is('revoked_at', null);
  if (error) throw new Error(`role_assignments read: ${error.message}`);
  return data as { id: string; role: string; center_id: string | null }[];
}

async function profileCountByPhone(phone: string): Promise<number> {
  const { count: n, error } = await admin.from('profiles').select('id', { count: 'exact', head: true }).eq('phone_e164', phone);
  if (error) throw new Error(`profiles count: ${error.message}`);
  return n ?? -1;
}

/** Serialised row/body must hold no temporary PIN, phone (national digits), display name or bcrypt hash. */
function assertNoPersonalData(text: string, s: { pin?: string; phone?: string; name?: string }, label: string) {
  if (s.pin) assert(!text.includes(s.pin), `${label}: holds the temporary PIN`);
  if (s.phone) assert(!text.includes(s.phone.slice(3)), `${label}: holds the phone`);
  if (s.name) assert(!text.includes(s.name), `${label}: holds the display name`);
  assert(!/\$2[aby]\$/.test(text), `${label}: holds a bcrypt hash`);
}

// ---------------------------------------------------------------------------------------------------------------
// AC-6 / AC-7 / AC-12: account.create_or_attach happy paths

gatewayTest('AC-6: center admin adds staff with a new phone → 200; GoTrue user, bcrypt hash at BCRYPT_COST, must_change_pin, staff row, 1 account.created row without PIN / phone / name', async () => {
  const c = await ctx();
  const phone = await freshPhone();
  const displayName = personas.nextCenterIds().name;
  const tempPin = newPin();
  const body = attachBody({ centerId: c.x.id, role: 'staff', displayName, phone, tempPin });
  const r = await post(c.ca.s.accessToken, body);
  assertEquals(r.status, 200, r.text.slice(0, 200));
  assertMatch(String(r.body?.userId), UUID_RE);
  assertMatch(String(r.body?.assignmentId), UUID_RE);
  const userId = r.body.userId as string;
  const assignmentId = r.body.assignmentId as string;
  personas.track(userId);
  assertEquals(r.body, { ok: true, userId, assignmentId, existingAccount: false });

  // GoTrue: the 01 sequence (phone confirmed, synthetic .invalid email confirmed), exactly one user for the phone
  const u = await admin.auth.admin.getUserById(userId);
  assertEquals(u.error, null);
  assertEquals((u.data.user?.phone ?? '').replace(/^\+/, ''), phone.slice(1), 'GoTrue phone');
  assertEquals(u.data.user?.email, syntheticEmail(userId), 'synthetic email');
  assert(u.data.user?.phone_confirmed_at, 'phone confirmed');
  assert(u.data.user?.email_confirmed_at, 'email confirmed');
  assertEquals(await authIdsByPhone(phone), [userId], 'exactly one GoTrue user for the phone');

  const prof = await admin.from('profiles').select('display_name, phone_e164').eq('id', userId).single();
  assertEquals(prof.data, { display_name: displayName, phone_e164: phone });

  const pins = await pinRow(userId);
  assert(bcrypt.compareSync(tempPin, pins.pin_hash), 'stored hash verifies the temporary PIN');
  assertEquals(bcrypt.getRounds(pins.pin_hash), BCRYPT_COST, 'bcrypt cost = BCRYPT_COST (D-26)');
  assertEquals([pins.must_change_pin, pins.failed_attempts, pins.locked_until], [true, 0, null]);

  const ra = await admin.from('role_assignments').select('id, user_id, role, center_id, created_by, revoked_at').eq('user_id', userId);
  assertEquals(ra.data, [{ id: assignmentId, user_id: userId, role: 'staff', center_id: c.x.id, created_by: c.ca.id, revoked_at: null }]);

  const audit = await auditFor(body.idempotencyKey);
  assertEquals(audit, [{
    actor_id: c.ca.id, actor_role: 'center_admin', action: 'account.created', object_type: 'account', object_id: userId,
    center_id: c.x.id, reason: null, before: null,
    after: { user_id: userId, role: 'staff', center_id: c.x.id, must_change_pin: true }, request_id: body.idempotencyKey,
  }]);
  assertNoPersonalData(JSON.stringify(audit), { pin: tempPin, phone, name: displayName }, 'audit row');

  const idem = await admin.from('idempotency_keys').select('action, request_hash, response')
    .eq('actor_id', c.ca.id).eq('key', body.idempotencyKey);
  assertEquals(idem.error, null);
  assertEquals(idem.data?.length, 1, '1 idempotency row');
  assertEquals(idem.data![0].request_hash, await requestHash(body), 'A-5 hash (tempPin excluded)');
  assertEquals(idem.data![0].response, r.body, 'stored response = returned body');
  assertNoPersonalData(JSON.stringify(idem.data![0].response), { pin: tempPin }, 'stored response');
});

gatewayTest('AC-8 / AC-12: platform admin adds a center_admin (new phone); replay → identical body; same key with another tempPin → stored response (tempPin not hashed); same key, other name → 409 idempotency_conflict; 1 GoTrue user, 1 audit row', async () => {
  const c = await ctx();
  const phone = await freshPhone();
  const displayName = personas.nextCenterIds().name;
  const body = attachBody({ centerId: c.x.id, role: 'center_admin', displayName, phone, tempPin: newPin() });
  const first = await post(c.pa.s.accessToken, body);
  assertEquals(first.status, 200, first.text.slice(0, 200));
  const userId = first.body.userId as string;
  personas.track(userId);
  assertEquals(first.body, { ok: true, userId, assignmentId: first.body.assignmentId, existingAccount: false });
  assertEquals((await activeRoles(userId)).map((x) => [x.role, x.center_id]), [['center_admin', c.x.id]]);

  const again = await post(c.pa.s.accessToken, body);
  assertEquals([again.status, again.body], [200, first.body], 'replay → stored response');
  const otherPin = await post(c.pa.s.accessToken, { ...body, tempPin: newPin() });
  assertEquals([otherPin.status, otherPin.body], [200, first.body], 'A-5: tempPin is not part of the hash');
  const otherName = await post(c.pa.s.accessToken, { ...body, displayName: personas.nextCenterIds().name });
  assertEquals(otherName.status, 409, otherName.text.slice(0, 200));
  assertEquals(otherName.body, { ok: false, code: 'idempotency_conflict' });

  assertEquals(await authIdsByPhone(phone), [userId], 'replays create no second GoTrue user');
  const audit = await auditFor(body.idempotencyKey);
  assertEquals(audit.length, 1, '1 audit row for the key');
  assertEquals([audit[0].actor_id, audit[0].actor_role, audit[0].action], [c.pa.id, 'platform_admin', 'account.created']);
  const pins = await pinRow(userId);
  assert(bcrypt.compareSync(body.tempPin, pins.pin_hash), 'the first request\'s temporary PIN is the stored one');
});

gatewayTest('AC-7: existing phone → attach; PIN, name and must_change_pin unchanged (old PIN still verifies), existingAccount:true, 1 role.assigned row, no new GoTrue user', async () => {
  const c = await ctx();
  const OLD_PIN = newPin();
  const u = await personas.user({ pinHash: bcrypt.hashSync(OLD_PIN, BCRYPT_COST) });
  const before = await pinRow(u.id);
  const tempPin = newPin();
  const body = attachBody({ centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone: u.phone, tempPin });
  const r = await post(c.ca.s.accessToken, body);
  assertEquals(r.status, 200, r.text.slice(0, 200));
  assertMatch(String(r.body?.assignmentId), UUID_RE);
  assertEquals(r.body, { ok: true, userId: u.id, assignmentId: r.body.assignmentId, existingAccount: true });

  const after = await pinRow(u.id);
  assertEquals(after, before, 'auth_pins unchanged (hash, must_change_pin, counters)');
  assert(bcrypt.compareSync(OLD_PIN, after.pin_hash), 'old PIN still verifies');
  assert(!bcrypt.compareSync(tempPin, after.pin_hash), 'temporary PIN ignored');
  const prof = await admin.from('profiles').select('display_name').eq('id', u.id).single();
  assertEquals(prof.data, { display_name: u.displayName }, 'name unchanged');
  assertEquals(await authIdsByPhone(u.phone), [u.id], 'no new GoTrue user');
  assertEquals((await activeRoles(u.id)).map((x) => [x.id, x.role, x.center_id]), [[r.body.assignmentId, 'staff', c.x.id]]);

  const audit = await auditFor(body.idempotencyKey);
  assertEquals(audit, [{
    actor_id: c.ca.id, actor_role: 'center_admin', action: 'role.assigned', object_type: 'role_assignment',
    object_id: r.body.assignmentId, center_id: c.x.id, reason: null, before: null,
    after: { user_id: u.id, role: 'staff', center_id: c.x.id, existing_account: true }, request_id: body.idempotencyKey,
  }]);
  assertNoPersonalData(JSON.stringify(audit), { pin: tempPin, phone: u.phone, name: u.displayName }, 'audit row');
});

// ---------------------------------------------------------------------------------------------------------------
// create_or_attach refusals: nothing written, no GoTrue user

gatewayTest('weak_pin: tempPin 123456 / 111111 → 400 for a new phone and for an existing phone; no GoTrue user, no role, nothing written', async () => {
  const c = await ctx();
  for (const weak of ['123456', '111111']) {
    const phone = await freshPhone();
    const body = attachBody({ centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone, tempPin: weak });
    const r = await post(c.ca.s.accessToken, body);
    assertEquals(r.status, 400, `new phone ${weak}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code: 'weak_pin' }, `new phone ${weak}`);
    assertEquals(await authIdsByPhone(phone), [], `new phone ${weak}: no GoTrue user`);
    assertEquals(await profileCountByPhone(phone), 0, `new phone ${weak}: no profile`);
    assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `new phone ${weak}: no audit row`);
    assertEquals(await count('idempotency_keys', { actor_id: c.ca.id, key: body.idempotencyKey }), 0, `new phone ${weak}: no idempotency row`);

    // existing phone: same answer, so the response is no oracle for whether the phone has an account
    const ex = attachBody({ centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone: c.m.phone, tempPin: weak });
    const r2 = await post(c.ca.s.accessToken, ex);
    assertEquals(r2.status, 400, `existing phone ${weak}: status (body ${r2.text.slice(0, 200)})`);
    assertEquals(r2.body, { ok: false, code: 'weak_pin' }, `existing phone ${weak}`);
    assertEquals(await activeRoles(c.m.id), [], `existing phone ${weak}: member got no role`);
    assertEquals(await count('audit_events', { request_id: ex.idempotencyKey }), 0, `existing phone ${weak}: no audit row`);
  }
});

gatewayTest('invalid_role (unknown string, platform_admin), invalid_phone, non-uuid centerId → 400 before any account is created; nothing written', async () => {
  const c = await ctx();
  const cases: [string, string, Record<string, unknown>, string][] = [
    ['role "owner" (unknown string, rejected before the RPC)', c.pa.s.accessToken, { role: 'owner' }, 'invalid_role'],
    ['role "platform_admin" (never assigned)', c.pa.s.accessToken, { role: 'platform_admin' }, 'invalid_role'],
    ['center admin, role "owner"', c.ca.s.accessToken, { role: 'owner' }, 'invalid_role'],
    ['phone "12345"', c.ca.s.accessToken, { phone: '12345' }, 'invalid_phone'],
    ['centerId not a uuid', c.ca.s.accessToken, { centerId: 'not-a-uuid' }, 'invalid_request'],
  ];
  for (const [label, token, override, code] of cases) {
    const phone = await freshPhone();
    const body = { ...attachBody({ centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone, tempPin: newPin() }), ...override };
    const r = await post(token, body);
    assertEquals(r.status, 400, `${label}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code }, label);
    assertEquals(await authIdsByPhone(phone), [], `${label}: no GoTrue user`);
    assertEquals(await profileCountByPhone(phone), 0, `${label}: no profile`);
    assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${label}: no audit row`);
  }
});

gatewayTest('AC-8 / AC-4(d): forbidden, pin_change_required, center_inactive, not_found → no GoTrue user (count by phone), nothing written; platform admin → staff at another active center ok', async () => {
  const c = await ctx();
  const y = await personas.center(true);
  const cases: [string, string, string, string, number, string][] = [
    ['center admin → center_admin at own center', c.ca.s.accessToken, c.x.id, 'center_admin', 403, 'forbidden'],
    ['center admin → staff at another center', c.ca.s.accessToken, y.id, 'staff', 403, 'forbidden'],
    ['staff → staff', c.st.s.accessToken, c.x.id, 'staff', 403, 'forbidden'],
    ['member → staff', c.m.s.accessToken, c.x.id, 'staff', 403, 'forbidden'],
    ['pending-PIN center admin → staff', c.t.s.accessToken, c.x.id, 'staff', 403, 'pin_change_required'],
    ['platform admin → staff at an inactive center', c.pa.s.accessToken, c.off.id, 'staff', 409, 'center_inactive'],
    ['platform admin → staff at an unknown center', c.pa.s.accessToken, crypto.randomUUID(), 'staff', 404, 'not_found'],
  ];
  for (const [label, token, centerId, role, status, code] of cases) {
    const phone = await freshPhone();
    const body = attachBody({ centerId, role, displayName: personas.nextCenterIds().name, phone, tempPin: newPin() });
    const r = await post(token, body);
    assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code }, label);
    assertEquals(await authIdsByPhone(phone), [], `${label}: no GoTrue user`);
    assertEquals(await profileCountByPhone(phone), 0, `${label}: no profile`);
    assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${label}: no audit row`);
  }

  const phone = await freshPhone();
  const ok = await post(c.pa.s.accessToken, attachBody({ centerId: y.id, role: 'staff', displayName: personas.nextCenterIds().name, phone, tempPin: newPin() }));
  assertEquals(ok.status, 200, ok.text.slice(0, 200));
  personas.track(ok.body.userId);
  assertEquals((await activeRoles(ok.body.userId)).map((x) => [x.role, x.center_id]), [['staff', y.id]]);
});

gatewayTest('AC-9: second role at the same center → 409 already_assigned + currentRole, nothing written', async () => {
  const c = await ctx();
  const body = attachBody({ centerId: c.x.id, role: 'center_admin', displayName: personas.nextCenterIds().name, phone: c.st.phone, tempPin: newPin() });
  const r = await post(c.pa.s.accessToken, body);
  assertEquals(r.status, 409, r.text.slice(0, 200));
  assertEquals(r.body, { ok: false, code: 'already_assigned', currentRole: 'staff' });
  assertEquals((await activeRoles(c.st.id)).map((x) => [x.role, x.center_id]), [['staff', c.x.id]], 'still only staff at X');
  assertEquals(await authIdsByPhone(c.st.phone), [c.st.id], 'no new GoTrue user');
  assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, 'no audit row');
});

// ---------------------------------------------------------------------------------------------------------------
// GoTrue compensation and orphans (spec API → console-admin "Compensation")

gatewayTest('compensation: SQL not-ok after GoTrue create → the GoTrue user is deleted (new phone + invalid_name)', async () => {
  const c = await ctx();
  for (const [label, displayName] of [['1-char name', 'x'], ['81-char name', 'n'.repeat(81)], ['blank name', '   ']] as const) {
    const phone = await freshPhone();
    const body = attachBody({ centerId: c.x.id, role: 'staff', displayName, phone, tempPin: newPin() });
    const r = await post(c.ca.s.accessToken, body);
    assertEquals(r.status, 400, `${label}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code: 'invalid_name' }, label);
    assertEquals(await authIdsByPhone(phone), [], `${label}: GoTrue user created for this request is deleted`);
    assertEquals(await profileCountByPhone(phone), 0, `${label}: no profile`);
    assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, `${label}: no audit row`);
  }
});

gatewayTest('compensation: SQL answers existingAccount:true or already_assigned for a phone GoTrue did not know → no GoTrue user is left for it; the existing account is untouched', async () => {
  const c = await ctx();
  // A profile whose phone differs from its GoTrue user's phone: GoTrue has no user with the profile phone, so a
  // GoTrue-first implementation creates one, and SQL then attaches to the existing profile instead.
  const u1 = await personas.user();
  const pb = await freshPhone();
  const up1 = await admin.from('profiles').update({ phone_e164: pb }).eq('id', u1.id);
  assertEquals(up1.error, null);
  const b1 = attachBody({ centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone: pb, tempPin: newPin() });
  const r1 = await post(c.ca.s.accessToken, b1);
  assertEquals(r1.status, 200, r1.text.slice(0, 200));
  assertEquals(r1.body, { ok: true, userId: u1.id, assignmentId: r1.body.assignmentId, existingAccount: true });
  assertEquals(await authIdsByPhone(pb), [], 'existingAccount: no GoTrue user left for the profile phone');
  assertEquals((await admin.auth.admin.getUserById(u1.id)).error, null, 'the existing GoTrue user is kept');

  const u2 = await personas.user({ role: 'staff', centerId: c.x.id });
  const pc = await freshPhone();
  const up2 = await admin.from('profiles').update({ phone_e164: pc }).eq('id', u2.id);
  assertEquals(up2.error, null);
  const b2 = attachBody({ centerId: c.x.id, role: 'center_admin', displayName: personas.nextCenterIds().name, phone: pc, tempPin: newPin() });
  const r2 = await post(c.pa.s.accessToken, b2);
  assertEquals(r2.status, 409, r2.text.slice(0, 200));
  assertEquals(r2.body, { ok: false, code: 'already_assigned', currentRole: 'staff' });
  assertEquals(await authIdsByPhone(pc), [], 'already_assigned: no GoTrue user left for the profile phone');
  assertEquals((await admin.auth.admin.getUserById(u2.id)).error, null, 'the existing GoTrue user is kept');
  assertEquals(await count('audit_events', { request_id: b2.idempotencyKey }), 0, 'no audit row');
});

gatewayTest('orphan GoTrue user with the phone but no profile → 409 account_conflict; the orphan is kept (not ours to delete), nothing written', async () => {
  const c = await ctx();
  const po = await freshPhone();
  const orphan = await admin.auth.admin.createUser({ phone: po, phone_confirm: true });
  assertEquals(orphan.error, null);
  const orphanId = orphan.data.user!.id;
  personas.track(orphanId);
  const body = attachBody({ centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone: po, tempPin: newPin() });
  const r = await post(c.ca.s.accessToken, body);
  assertEquals(r.status, 409, r.text.slice(0, 200));
  assertEquals(r.body, { ok: false, code: 'account_conflict' });
  assertEquals(await authIdsByPhone(po), [orphanId], 'orphan kept, no second user');
  assertEquals(await profileCountByPhone(po), 0, 'no profile');
  assertEquals(await activeRoles(orphanId), [], 'no role');
  assertEquals(await count('audit_events', { request_id: body.idempotencyKey }), 0, 'no audit row');
});

// A-40 (step 21b): concurrent creates of one new phone. The loser's GoTrue createUser answers phone_exists before the
// winner's SQL has committed the profile; the bounded profile re-read must route it to the existing-phone path.
// The race is not hit on every run, so these may pass before the fix; they are kept as guards (3 iterations each).

gatewayTest('A-40: two concurrent identical create_or_attach (new phone, same idempotencyKey) → both 200 with identical body; 1 GoTrue user, 1 profile, 1 audit row (3 iterations)', async () => {
  const c = await ctx();
  for (let i = 0; i < 3; i++) {
    const phone = await freshPhone();
    const body = attachBody({ centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone, tempPin: newPin() });
    const [a, b] = await Promise.all([post(c.ca.s.accessToken, body), post(c.ca.s.accessToken, body)]);
    if (a.body?.userId) personas.track(a.body.userId);
    if (b.body?.userId) personas.track(b.body.userId);
    assertEquals([a.status, b.status], [200, 200], `iteration ${i}: statuses (${a.text.slice(0, 120)} | ${b.text.slice(0, 120)})`);
    assertEquals(b.body, a.body, `iteration ${i}: identical bodies`);
    assertEquals(a.body.existingAccount, false, `iteration ${i}: the stored response is the creating one`);
    assertEquals(await authIdsByPhone(phone), [a.body.userId], `iteration ${i}: exactly 1 GoTrue user for the phone`);
    assertEquals(await profileCountByPhone(phone), 1, `iteration ${i}: 1 profile`);
    assertEquals((await auditFor(body.idempotencyKey)).length, 1, `iteration ${i}: 1 audit row`);
    assertEquals((await activeRoles(a.body.userId)).map((x) => [x.role, x.center_id]), [['staff', c.x.id]], `iteration ${i}: 1 staff role`);
  }
});

gatewayTest('A-40: two concurrent creates of one new phone, different keys, same center + role → one 200, the other 409 already_assigned (never account_conflict); 1 GoTrue user, 1 audit row (3 iterations)', async () => {
  const c = await ctx();
  for (let i = 0; i < 3; i++) {
    const phone = await freshPhone();
    const p = { centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone };
    const b1 = attachBody({ ...p, tempPin: newPin() });
    const b2 = attachBody({ ...p, tempPin: newPin() });
    const rs = await Promise.all([post(c.ca.s.accessToken, b1), post(c.ca.s.accessToken, b2)]);
    for (const r of rs) if (r.body?.userId) personas.track(r.body.userId);
    const label = `iteration ${i} (${rs[0].text.slice(0, 120)} | ${rs[1].text.slice(0, 120)})`;
    assert(rs.every((r) => r.body?.code !== 'account_conflict'), `${label}: account_conflict for a healthy concurrent create`);
    assertEquals(rs.map((r) => r.status).sort(), [200, 409], `${label}: statuses`);
    const w = rs.findIndex((r) => r.status === 200);
    const win = rs[w];
    const lose = rs[1 - w];
    assertEquals(win.body, { ok: true, userId: win.body.userId, assignmentId: win.body.assignmentId, existingAccount: false }, `${label}: winner`);
    assertEquals(lose.body, { ok: false, code: 'already_assigned', currentRole: 'staff' }, `${label}: loser`);
    assertEquals(await authIdsByPhone(phone), [win.body.userId], `${label}: exactly 1 GoTrue user for the phone`);
    assertEquals(await profileCountByPhone(phone), 1, `${label}: 1 profile`);
    assertEquals((await auditFor([b1, b2][w].idempotencyKey)).length, 1, `${label}: 1 audit row for the winner`);
    assertEquals((await auditFor([b1, b2][1 - w].idempotencyKey)).length, 0, `${label}: 0 audit rows for the loser`);
    assertEquals((await activeRoles(win.body.userId)).map((x) => [x.role, x.center_id]), [['staff', c.x.id]], `${label}: 1 staff role`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// AC-10 / AC-11: role.remove

gatewayTest('AC-10 / AC-11: role.remove → row kept with revoked_at/revoked_by, 1 role.removed row; the removed user\'s same access token reads no active role, no my_role_assignments row and not the center', async () => {
  const c = await ctx();
  const r = await personas.user({ role: 'staff', centerId: c.x.id });
  const s = await sessionFor(r.id, admin);
  const [asg] = await activeRoles(r.id);
  const uc = userClient(s);
  const activeAtX = () => uc.from('role_assignments').select('id').eq('center_id', c.x.id).is('revoked_at', null);
  assertEquals((await activeAtX()).data, [{ id: asg.id }], 'sanity: reads own active role before');
  assertEquals((await uc.from('my_role_assignments').select('id')).data?.length, 1, 'sanity: 1 my_role_assignments row');
  assertEquals((await uc.from('centers').select('id').eq('id', c.x.id)).data, [{ id: c.x.id }], 'sanity: reads X');

  const send = (reason: string, assignmentId = asg.id) =>
    post(c.ca.s.accessToken, { action: 'role.remove', idempotencyKey: crypto.randomUUID(), assignmentId, reason });
  for (const [label, reason] of [['2 chars', 'ab'], ['blank', '    '], ['201 chars', 'r'.repeat(201)]] as const) {
    const bad = await send(reason);
    assertEquals(bad.status, 400, `reason ${label}: status (body ${bad.text.slice(0, 200)})`);
    assertEquals(bad.body, { ok: false, code: 'reason_required' }, `reason ${label}`);
  }
  assertEquals((await activeRoles(r.id)).length, 1, 'still active after reason_required');

  const key = crypto.randomUUID();
  const ok = await post(c.ca.s.accessToken, { action: 'role.remove', idempotencyKey: key, assignmentId: asg.id, reason: REASON });
  assertEquals(ok.status, 200, ok.text.slice(0, 200));
  assertEquals(ok.body, { ok: true, assignmentId: asg.id });
  const row = await admin.from('role_assignments').select('revoked_at, revoked_by').eq('id', asg.id).single();
  assert(row.data?.revoked_at, 'revoked_at set, row kept');
  assertEquals(row.data?.revoked_by, c.ca.id);
  assertEquals(await auditFor(key), [{
    actor_id: c.ca.id, actor_role: 'center_admin', action: 'role.removed', object_type: 'role_assignment',
    object_id: asg.id, center_id: c.x.id, reason: REASON,
    before: { user_id: r.id, role: 'staff', center_id: c.x.id, revoked: false }, after: { revoked: true }, request_id: key,
  }]);

  // AC-11: same access token, next PostgREST reads
  const a = await activeAtX();
  assertEquals([a.error, a.data], [null, []], 'no active role at X');
  const m = await uc.from('my_role_assignments').select('id');
  assertEquals([m.error, m.data], [null, []], 'no my_role_assignments row');
  const x = await uc.from('centers').select('id').eq('id', c.x.id);
  assertEquals([x.error, x.data], [null, []], 'center X no longer readable');

  const again = await send(REASON);
  assertEquals(again.status, 409, again.text.slice(0, 200));
  assertEquals(again.body, { ok: false, code: 'already_removed' });
  const nf = await send(REASON, crypto.randomUUID());
  assertEquals(nf.status, 404, nf.text.slice(0, 200));
  assertEquals(nf.body, { ok: false, code: 'not_found' });
  assertEquals(await count('audit_events', { object_id: asg.id }), 1, 'exactly 1 role.removed row for the assignment');
});

gatewayTest('AC-10: remove matrix — own assignment → cannot_remove_self (center admin, platform admin); center admin removing a center_admin or acting as staff → forbidden; non-uuid id → invalid_request; platform admin removes a center_admin → ok', async () => {
  const c = await ctx();
  const [caOwn] = (await activeRoles(c.ca.id)).filter((x) => x.center_id === c.x.id);
  const [paOwn] = (await activeRoles(c.pa.id)).filter((x) => x.role === 'platform_admin');
  const ca2 = await personas.user({ role: 'center_admin', centerId: c.x.id });
  const [ca2Row] = await activeRoles(ca2.id);
  const rm = (token: string, assignmentId: string) =>
    post(token, { action: 'role.remove', idempotencyKey: crypto.randomUUID(), assignmentId, reason: REASON });
  const cases: [string, Res, number, string][] = [
    ['center admin, own assignment', await rm(c.ca.s.accessToken, caOwn.id), 403, 'cannot_remove_self'],
    ['platform admin, own platform_admin row', await rm(c.pa.s.accessToken, paOwn.id), 403, 'cannot_remove_self'],
    ['center admin removes a center_admin', await rm(c.ca.s.accessToken, ca2Row.id), 403, 'forbidden'],
    ['staff removes a center_admin', await rm(c.st.s.accessToken, ca2Row.id), 403, 'forbidden'],
    ['assignmentId not a uuid', await rm(c.ca.s.accessToken, 'not-a-uuid'), 400, 'invalid_request'],
  ];
  for (const [label, r, status, code] of cases) {
    assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code }, label);
  }
  assertEquals((await activeRoles(c.ca.id)).some((x) => x.id === caOwn.id), true, 'CA role kept');
  assertEquals((await activeRoles(c.pa.id)).some((x) => x.id === paOwn.id), true, 'PA role kept');
  assertEquals((await activeRoles(ca2.id)).length, 1, 'ca2 role kept after refusals');

  const ok = await rm(c.pa.s.accessToken, ca2Row.id);
  assertEquals(ok.status, 200, ok.text.slice(0, 200));
  assertEquals(ok.body, { ok: true, assignmentId: ca2Row.id });
  assertEquals(await activeRoles(ca2.id), [], 'platform admin removed the center_admin');
});

gatewayTest({
  name: 'D-25: platform admin attaches a center role to own account (existing phone, PIN unchanged); that role is then cannot_remove_self for them (local stack only: never touches the fixture platform admin)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const before = await pinRow(c.pa.id);
    const body = attachBody({ centerId: c.x.id, role: 'staff', displayName: personas.nextCenterIds().name, phone: c.pa.phone, tempPin: newPin() });
    const r = await post(c.pa.s.accessToken, body);
    let assignmentId: string | null = null;
    try {
      assertEquals(r.status, 200, r.text.slice(0, 200));
      assignmentId = r.body.assignmentId as string;
      assertEquals(r.body, { ok: true, userId: c.pa.id, assignmentId, existingAccount: true });
      assertEquals(await pinRow(c.pa.id), before, 'PA auth_pins unchanged');
      const a = await auditFor(body.idempotencyKey);
      assertEquals(a.map((x) => [x.actor_id, x.actor_role, x.action]), [[c.pa.id, 'platform_admin', 'role.assigned']]);
      const self = await post(c.pa.s.accessToken, { action: 'role.remove', idempotencyKey: crypto.randomUUID(), assignmentId, reason: REASON });
      assertEquals(self.status, 403, self.text.slice(0, 200));
      assertEquals(self.body, { ok: false, code: 'cannot_remove_self' });
    } finally {
      // keep the platform admin's roles as they were for the rest of the file
      const id = assignmentId ?? (await activeRoles(c.pa.id)).find((x) => x.center_id === c.x.id)?.id;
      if (id) await admin.from('role_assignments').update({ revoked_at: new Date().toISOString() }).eq('id', id);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// AC-16 / AC-17: account.reset_pin

type ResetRun = { target: Persona & { s: TestSession }; oldPin: string; tempPin: string; key: string; r: Res };
let resetP: Promise<ResetRun> | null = null;
/** One reset by the center admin of a locked staff member at X who holds a live session (shared by two tests). */
function resetOnce(): Promise<ResetRun> {
  resetP ??= (async () => {
    const c = await ctx();
    const oldPin = newPin();
    const t = await personas.user({ role: 'staff', centerId: c.x.id, pinHash: bcrypt.hashSync(oldPin, BCRYPT_COST) });
    const s = await sessionFor(t.id, admin);
    const lock = await admin.from('auth_pins')
      .update({ failed_attempts: 5, locked_until: new Date(Date.now() + 10 * 60_000).toISOString() }).eq('user_id', t.id);
    if (lock.error) throw new Error(`lock target: ${lock.error.message}`);
    const tempPin = newPin();
    const key = crypto.randomUUID();
    const r = await post(c.ca.s.accessToken, {
      action: 'account.reset_pin', idempotencyKey: key, centerId: c.x.id, userId: t.id, tempPin, reason: REASON,
    });
    return { target: { ...t, s }, oldPin, tempPin, key, r };
  })();
  return resetP;
}

gatewayTest('AC-17: account.reset_pin → 200 {ok,userId}; new temporary hash at BCRYPT_COST, must_change_pin, lockout cleared, 1 account.pin_reset row; AC-16: the old access token reads nothing', async () => {
  const c = await ctx();
  const { target, oldPin, tempPin, key, r } = await resetOnce();
  assertEquals(r.status, 200, r.text.slice(0, 200));
  assertEquals(r.body, { ok: true, userId: target.id });
  const pins = await pinRow(target.id);
  assert(bcrypt.compareSync(tempPin, pins.pin_hash), 'new temporary PIN verifies');
  assert(!bcrypt.compareSync(oldPin, pins.pin_hash), 'old PIN no longer verifies');
  assertEquals(bcrypt.getRounds(pins.pin_hash), BCRYPT_COST, 'bcrypt cost = BCRYPT_COST');
  assertEquals([pins.must_change_pin, pins.failed_attempts, pins.locked_until], [true, 0, null], 'pending + lockout cleared');
  const audit = await auditFor(key);
  assertEquals(audit, [{
    actor_id: c.ca.id, actor_role: 'center_admin', action: 'account.pin_reset', object_type: 'account',
    object_id: target.id, center_id: c.x.id, reason: REASON,
    before: { must_change_pin: false, locked: true }, after: { must_change_pin: true, locked: false }, request_id: key,
  }]);
  assertNoPersonalData(JSON.stringify(audit), { pin: tempPin, phone: target.phone, name: target.displayName }, 'audit row');
  const idem = await admin.from('idempotency_keys').select('request_hash').eq('actor_id', c.ca.id).eq('key', key);
  assertEquals(idem.data?.[0]?.request_hash, await requestHash({
    action: 'account.reset_pin', idempotencyKey: key, centerId: c.x.id, userId: target.id, tempPin, reason: REASON,
  }), 'A-5 hash (tempPin excluded)');

  const uc = userClient(target.s);
  const prof = await uc.from('profiles').select('id');
  assertEquals([prof.error, prof.data], [null, []], 'old token: own profile no longer readable');
  const my = await uc.from('my_role_assignments').select('id');
  assertEquals([my.error, my.data], [null, []], 'old token: no my_role_assignments row');
});

gatewayTest('AC-17 [Uncertain, spec Risks; step-9 fallback rule]: after account.reset_pin the target\'s old refresh token no longer works', async () => {
  const { target, r } = await resetOnce();
  assertEquals(r.status, 200, r.text.slice(0, 200));
  const res = await fetch(`${URL_}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: target.s.refreshToken }),
  });
  const text = await res.text();
  assert(res.status >= 400 && res.status < 500, `old refresh token must be refused with 4xx (got ${res.status}: ${text.slice(0, 200)})`);
  assert(!text.includes('access_token'), 'no new session issued');
});

gatewayTest('AC-17 matrix: own PIN → forbidden; center admin → center_admin target → forbidden; target without a role at the center → not_found; reason_required; weak_pin; non-uuid userId → invalid_request; nothing changes; platform admin → center_admin target ok', async () => {
  const c = await ctx();
  const ca2 = await personas.user({ role: 'center_admin', centerId: c.x.id });
  const stBefore = await pinRow(c.st.id);
  const caBefore = await pinRow(c.ca.id);
  const reset = (token: string, p: Record<string, unknown>) =>
    post(token, { action: 'account.reset_pin', idempotencyKey: crypto.randomUUID(), centerId: c.x.id, tempPin: newPin(), reason: REASON, ...p });
  const cases: [string, Res, number, string][] = [
    ['center admin resets own PIN', await reset(c.ca.s.accessToken, { userId: c.ca.id }), 403, 'forbidden'],
    ['center admin resets a center_admin', await reset(c.ca.s.accessToken, { userId: ca2.id }), 403, 'forbidden'],
    ['staff resets staff', await reset(c.st.s.accessToken, { userId: c.st.id }), 403, 'forbidden'],
    ['target without a role at X', await reset(c.ca.s.accessToken, { userId: c.m.id }), 404, 'not_found'],
    ['reason 2 chars', await reset(c.ca.s.accessToken, { userId: c.st.id, reason: 'ab' }), 400, 'reason_required'],
    ['reason missing', await reset(c.ca.s.accessToken, { userId: c.st.id, reason: undefined }), 400, 'reason_required'],
    ['tempPin 123456', await reset(c.ca.s.accessToken, { userId: c.st.id, tempPin: '123456' }), 400, 'weak_pin'],
    ['userId not a uuid', await reset(c.ca.s.accessToken, { userId: 'not-a-uuid' }), 400, 'invalid_request'],
  ];
  for (const [label, r, status, code] of cases) {
    assertEquals(r.status, status, `${label}: status (body ${r.text.slice(0, 200)})`);
    assertEquals(r.body, { ok: false, code }, label);
  }
  assertEquals(await pinRow(c.st.id), stBefore, 'staff auth_pins unchanged by refused resets');
  assertEquals(await pinRow(c.ca.id), caBefore, 'center admin auth_pins unchanged');
  assertEquals((await pinRow(ca2.id)).must_change_pin, false, 'ca2 not reset by the center admin');

  const tempPin = newPin();
  const ok = await reset(c.pa.s.accessToken, { userId: ca2.id, tempPin });
  assertEquals(ok.status, 200, ok.text.slice(0, 200));
  assertEquals(ok.body, { ok: true, userId: ca2.id });
  const after = await pinRow(ca2.id);
  assertEquals(after.must_change_pin, true);
  assert(bcrypt.compareSync(tempPin, after.pin_hash), 'platform admin reset stored the temporary PIN');
});

// ---------------------------------------------------------------------------------------------------------------
// AC-33: the temporary PIN is shown once and stored nowhere

gatewayTest('AC-33: no temporary PIN in any part-2 response body, idempotency_keys row or audit_events row', async () => {
  assert(secretPins.size >= 10, `expected the part-2 tests to have sent temporary PINs (got ${secretPins.size})`);
  assert(part2Texts.length >= 20, `expected part-2 responses (got ${part2Texts.length})`);
  for (const [i, text] of part2Texts.entries()) {
    for (const pin of secretPins) assert(!text.includes(pin), `response #${i} holds a temporary PIN`);
  }
  const idem = await admin.from('idempotency_keys').select('actor_id, key, action, response').in('key', part2Keys);
  assertEquals(idem.error, null);
  assert((idem.data?.length ?? 0) >= 10, `expected stored idempotency rows (got ${idem.data?.length})`);
  const audit = await admin.from('audit_events')
    .select('actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id')
    .in('request_id', part2Keys);
  assertEquals(audit.error, null);
  assert((audit.data?.length ?? 0) >= 5, `expected audit rows (got ${audit.data?.length})`);
  for (const [label, rows] of [['idempotency_keys', idem.data], ['audit_events', audit.data]] as const) {
    for (const row of rows ?? []) {
      const text = JSON.stringify(row);
      for (const pin of secretPins) assert(!text.includes(pin), `${label} row holds a temporary PIN`);
      assert(!/\$2[aby]\$/.test(text), `${label} row holds a bcrypt hash`);
    }
  }
});

gatewayTest({
  name: 'AC-33: temporary PINs and phones never reach the local functions log (/tmp/functions.log, written by ci.yml; local stack only, fails if the file is missing)',
  ignore: !LOCAL,
  fn: async () => {
    assert(secretPins.size >= 10, `expected temporary PINs from the part-2 tests (got ${secretPins.size})`);
    // Owner-approved (2026-12-02): drop each line's leading RFC3339 timestamp, then match whole digit runs only,
    // so a ns timestamp/UUID that happens to contain a PIN is not a leak, while `"pin":"482913"` still is.
    const strip = (text: string) =>
      text.split('\n').map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, '')).join('\n');
    const holds = (stripped: string, digits: string) => new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(stripped);
    assert(holds(strip('{"pin":"482913"}'), '482913'), 'self-check: matcher finds a PIN in a log line');
    assert(!holds(strip('2026-12-02T02:29:47.958482913Z serving…'), '482913'), 'self-check: matcher ignores the timestamp');
    const tsLine = '2026-12-02T02:29:47.482913Z serving…';
    assert(holds(tsLine, '482913') && !holds(strip(tsLine), '482913'), 'self-check: strip() is needed for the timestamp');
    assert(holds(strip('{"pin":"482913","x":"Z rest'), '482913'), 'self-check: strip() keeps a non-timestamp first token');
    // Phones: the national number with an optional +91/91/0091/0 in front, so E.164 and trunk forms still count.
    const phoneRe = (national: string) => `(?:\\+?91|0091|0)?${national}`;
    assert(holds(strip('{"phone":"+919000000001"}'), phoneRe('9000000001')), 'self-check: matcher finds an E.164 phone');
    assert(holds(strip('phone=9000000001 x'), phoneRe('9000000001')), 'self-check: matcher finds a national number');
    assert(holds(strip('phone=09000000001 x'), phoneRe('9000000001')), 'self-check: matcher finds a trunk 0 number');
    assert(holds(strip('phone=00919000000001 x'), phoneRe('9000000001')), 'self-check: matcher finds a 0091 number');
    assert(!holds(strip('n=290000000012 x'), phoneRe('9000000001')), 'self-check: matcher ignores a longer digit run');
    const log = strip(await Deno.readTextFile('/tmp/functions.log'));
    for (const pin of secretPins) assert(!holds(log, pin), 'functions log holds a temporary PIN');
    for (const phone of apiPhones) assert(!holds(log, phoneRe(phone.slice(3))), 'functions log holds a phone number');
  },
});

gatewayTest('part 2 teardown: register every GoTrue user holding a phone this part sent (deleted by the cleanup test)', async () => {
  for (const phone of apiPhones) for (const id of await authIdsByPhone(phone)) personas.track(id);
});

// ---------------------------------------------------------------------------------------------------------------
// 05 step A7 (owner-approved contract change #16, console-admin part; spec AC-19b, D-59; plan H-6): action
// `platform.settings` → admin_set_platform_settings. Body {action, idempotencyKey, staffPollIntervalMs,
// tvPollIntervalMs, tvServedLingerS}; each value must be an integer, else 400 invalid_value with nothing called;
// out of bounds → 400 invalid_value from SQL; non-platform-admin → 403 forbidden; response {ok, noop, the 3 values}.
// platform_settings is shared state (H-6): every case that could change it runs on the local stack only
// (`ignore: !LOCAL`) and restores 2000 / 2000 / 60 in `finally`; the hosted nightly runs only the identical-values
// case (noop: nothing changes). The existing cases above are unchanged.
// Red before A7: the unknown action → 400 invalid_request (index.ts), so 200 / 403 / invalid_value are not met.

type PsValues = { staffPollIntervalMs: number; tvPollIntervalMs: number; tvServedLingerS: number };
const PS_DEFAULTS: PsValues = { staffPollIntervalMs: 2000, tvPollIntervalMs: 2000, tvServedLingerS: 60 };

function psBody(values: Record<string, unknown>): Record<string, unknown> & { idempotencyKey: string } {
  return { action: 'platform.settings', idempotencyKey: crypto.randomUUID(), ...values };
}

/** The settings row as the service role reads it; an error is returned, not thrown, so a red run fails on the call. */
async function psRead(): Promise<{ values: PsValues; updatedBy: string | null } | { error: string }> {
  const { data, error } = await admin.from('platform_settings')
    .select('staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s, updated_by').single();
  if (error) return { error: `${error.code ?? ''} ${error.message}` };
  return {
    values: {
      staffPollIntervalMs: data.staff_poll_interval_ms as number,
      tvPollIntervalMs: data.tv_poll_interval_ms as number,
      tvServedLingerS: data.tv_served_linger_s as number,
    },
    updatedBy: (data.updated_by as string | null) ?? null,
  };
}

/** H-6: best effort, never asserts (a failing restore must not hide the case's own failure). */
async function psRestore(token: string): Promise<void> {
  const r = await call(token, psBody({ ...PS_DEFAULTS }));
  if (r.status !== 200) console.error(`platform.settings restore: status ${r.status} ${r.text.slice(0, 120)}`);
}

gatewayTest({
  name: 'AC-19b: platform.settings as platform admin → 200 {ok, noop:false, values}; row stored, updated_by = actor; 1 platform.settings_changed row; A-5 hash stored; replay → identical body, still 1 row (local only, H-6)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const v: PsValues = { staffPollIntervalMs: 3000, tvPollIntervalMs: 4000, tvServedLingerS: 120 };
    try {
      const body = psBody({ ...v });
      const r = await call(c.pa.s.accessToken, body);
      assertEquals(r.status, 200, r.text.slice(0, 200));
      assertEquals(r.body, { ok: true, noop: false, ...v });
      const row = await psRead();
      assert(!('error' in row), `platform_settings read: ${'error' in row ? row.error : ''}`);
      assertEquals(row.values, v, 'values stored');
      assertEquals(row.updatedBy, c.pa.id, 'updated_by = the platform admin');
      assertEquals(await count('audit_events', { action: 'platform.settings_changed', request_id: body.idempotencyKey }), 1,
        '1 platform.settings_changed audit row');
      const idem = await admin.from('idempotency_keys').select('action, request_hash')
        .eq('actor_id', c.pa.id).eq('key', body.idempotencyKey).single();
      assertEquals(idem.error, null);
      assertEquals(idem.data, { action: 'platform.settings', request_hash: await requestHash(body) }, 'A-5 hash stored');
      const replay = await call(c.pa.s.accessToken, body);
      assertEquals(replay.status, 200, replay.text.slice(0, 200));
      assertEquals(replay.body, r.body, 'replay → identical body');
      assertEquals(await count('audit_events', { action: 'platform.settings_changed', request_id: body.idempotencyKey }), 1,
        'replay: still 1 audit row');
    } finally {
      await psRestore(c.pa.s.accessToken);
    }
  },
});

gatewayTest({
  name: 'AC-19b: platform.settings as center admin or member → 403 forbidden; nothing written (local only, H-6)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const before = await psRead();
    try {
      for (const [label, who] of [['center admin', c.ca], ['member', c.m]] as const) {
        const body = psBody({ staffPollIntervalMs: 3000, tvPollIntervalMs: 3000, tvServedLingerS: 30 });
        const r = await call(who.s.accessToken, body);
        assertEquals(r.status, 403, `${label}: status (body ${r.text.slice(0, 200)})`);
        assertEquals(r.body, { ok: false, code: 'forbidden' }, `${label}: body`);
        assertEquals(await count('audit_events', { actor_id: who.id, action: 'platform.settings_changed' }), 0,
          `${label}: 0 audit rows`);
        assertEquals(await count('idempotency_keys', { actor_id: who.id, key: body.idempotencyKey }), 0,
          `${label}: not claimed`);
      }
      assertEquals(await psRead(), before, 'row unchanged');
    } finally {
      await psRestore(c.pa.s.accessToken);
    }
  },
});

gatewayTest({
  name: 'AC-19b: platform.settings out of bounds / non-integer → 400 invalid_value; no audit row, not claimed, row unchanged (local only, H-6)',
  ignore: !LOCAL,
  fn: async () => {
    const c = await ctx();
    const before = await psRead();
    const cases: [string, Record<string, unknown>][] = [
      ['staff 999', { staffPollIntervalMs: 999, tvPollIntervalMs: 2000, tvServedLingerS: 60 }],
      ['tv 30001', { staffPollIntervalMs: 2000, tvPollIntervalMs: 30001, tvServedLingerS: 60 }],
      ['linger -1', { staffPollIntervalMs: 2000, tvPollIntervalMs: 2000, tvServedLingerS: -1 }],
      ['linger 601', { staffPollIntervalMs: 2000, tvPollIntervalMs: 2000, tvServedLingerS: 601 }],
      ['staff 2^31 (beyond integer)', { staffPollIntervalMs: 2147483648, tvPollIntervalMs: 2000, tvServedLingerS: 60 }],
      ['staff 1500.5 (fraction)', { staffPollIntervalMs: 1500.5, tvPollIntervalMs: 2000, tvServedLingerS: 60 }],
      ['tv "2000" (string)', { staffPollIntervalMs: 2000, tvPollIntervalMs: '2000', tvServedLingerS: 60 }],
      ['linger null', { staffPollIntervalMs: 2000, tvPollIntervalMs: 2000, tvServedLingerS: null }],
    ];
    try {
      const auditBefore = await count('audit_events', { actor_id: c.pa.id, action: 'platform.settings_changed' });
      for (const [label, values] of cases) {
        const body = psBody(values);
        const r = await call(c.pa.s.accessToken, body);
        assertEquals(r.status, 400, `${label}: status (body ${r.text.slice(0, 200)})`);
        assertEquals(r.body, { ok: false, code: 'invalid_value' }, `${label}: body`);
        assertEquals(await count('idempotency_keys', { actor_id: c.pa.id, key: body.idempotencyKey }), 0,
          `${label}: not claimed`);
      }
      assertEquals(await count('audit_events', { actor_id: c.pa.id, action: 'platform.settings_changed' }), auditBefore,
        'no audit row');
      assertEquals(await psRead(), before, 'row unchanged');
    } finally {
      await psRestore(c.pa.s.accessToken);
    }
  },
});

// Runs hosted (nightly) too: identical values change nothing (H-6).
gatewayTest('AC-19b: platform.settings with the current (identical) values → 200 {ok, noop:true, values}; no audit row, row unchanged', async () => {
  const c = await ctx();
  const before = await psRead();
  // A failed read (e.g. the table is missing) falls back to the defaults so the case fails on the call's answer;
  // the read itself is asserted after the call.
  const current = 'error' in before ? PS_DEFAULTS : before.values;
  const body = psBody({ ...current });
  const r = await call(c.pa.s.accessToken, body);
  assertEquals(r.status, 200, r.text.slice(0, 200));
  assertEquals(r.body, { ok: true, noop: true, ...current });
  assert(!('error' in before), `platform_settings read: ${'error' in before ? before.error : ''}`);
  assertEquals(await count('audit_events', { action: 'platform.settings_changed', request_id: body.idempotencyKey }), 0,
    'noop: no audit row');
  assertEquals(await psRead(), before, 'row unchanged (values and updated_by)');
});

// ---------------------------------------------------------------------------------------------------------------
// Rate limit (local only, last before cleanup: same code path hosted; saves ~40 s nightly)

Deno.test({
  name: '121st call in a minute for one actor → 429 rate_limited (local stack only)',
  ignore: !LOCAL,
  // Issue #40 (owner 7 Dec): a runtime/gateway answer (500/502/503/504/546 with a non-function body, e.g. the local
  // runtime's WORKER_ERROR after "early termination") restarts the whole case with a fresh user (fresh rate-limit
  // key), max 2 restarts (test-utils/gateway.ts). A function-shaped answer is never retried.
  fn: async () => {
    await restartOnGateway('console-admin 121st call', async () => {
      const u = await personas.user();
      const s = await sessionFor(u.id, admin);
      const started = Date.now();
      const statuses: number[] = [];
      for (let batch = 0; batch < 12; batch++) {
        const rs = await Promise.all(Array.from({ length: 10 }, () => call(s.accessToken, createBody(personas.nextCenterIds()))));
        throwIfGateway(rs, batch * 10 + 1);
        statuses.push(...rs.map((r) => r.status));
      }
      const elapsed = Date.now() - started;
      assert(elapsed < 55_000, `120 calls took ${elapsed} ms; the 60 s window may have rolled, so the case is inconclusive`);
      assertEquals(statuses.filter((st) => st !== 403), [], 'calls 1–120: all 403 forbidden (member), none limited');
      const r121 = await call(s.accessToken, createBody(personas.nextCenterIds()));
      throwIfGateway([r121], 121);
      assertEquals(r121.status, 429, r121.text.slice(0, 200));
      assertEquals(r121.body, { ok: false, code: 'rate_limited' });
      assertEquals(await count('audit_events', { actor_id: u.id }), 0, '0 audit rows');
    });
  },
});

// ---------------------------------------------------------------------------------------------------------------

gatewayTest('cleanup: deactivate this run\'s e2e-tmp centers, delete this run\'s users', async () => {
  const problems = await personas.cleanup();
  assertEquals(problems, []);
  const active = await admin.from('centers').select('slug').like('slug', `e2e-tmp-${personas.runId}-%`).eq('is_active', true);
  assertEquals(active.error, null);
  assertEquals(active.data, [], 'no active center of this run is left');
});
