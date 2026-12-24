// 14 step S4: CORS of pin-login, pin-change, member-checkin and queue-action through the gateway (spec API §1, AC-3,
// AC-4; Test strategy T3 "dn through the gateway"; plan "Architect rulings on spike A1" R1).
// Spike A1 recorded A1-dup (run 51276935746): the LOCAL CLI gateway (Kong) answers every OPTIONS itself and overwrites
// the function's Access-Control-Allow-Origin with `*`. So this file is written once, for that outcome:
//   - hosted targets (`!LOCAL`): cases (a)–(d) per function with provenance markers only the function can produce
//     (204, not 200; Allow-Methods exactly `POST`; Max-Age exactly `600`; Vary contains Origin; ACAO exactly the
//     origin, so `*` or a duplicate joined by Headers.get as `*, <origin>` fails); (b)/(d) carry no ACAO at all;
//   - local stack (`LOCAL`, PR `functions` job, `ci.env` WEB_APP_ORIGINS= empty): the exact fallback assertion —
//     Kong answers OPTIONS (200, ACAO `*`, no Max-Age, Vary without Origin) and the token-less POST carries ACAO `*`
//     with Vary without Origin (the function added nothing). A change of the CLI gateway fails this loudly →
//     architect; never edited to pass.
//   - preflight side-effect counts: local and hosted dev only (service key; never staging or prod);
//   - console-admin stays CORS-free: OPTIONS from the allowed origin never echoes it (hosted: no ACAO at all).
// Origin under test: WEB_APP_ORIGIN. Local default http://127.0.0.1:8081 (C-3). On a hosted target it is required
// and must be an https origin; unset → the hosted cases FAIL with a fixed message (never a silent skip).
// Preflights are sent the way a browser sends them: no apikey, no Authorization, Origin + Access-Control-Request-*.
// Writes nothing: POSTs are token-less or empty-body refusals (pin-login/pin-change 400 invalid_request before any
// lookup; member-checkin/queue-action 401 unauthorized at the bearer check). pin-login/pin-change calls go through
// the per-IP pacer (test-utils/ip-budget.ts): 2 calls per bucket per run (hosted (c)+(d), or local fallback POST
// + no-Origin POST). No phone, PIN, name or token is sent or logged.
// Expected RED before S4's code (PR job, local stack): none of the local cases — the fallback assertion is GREEN on
// arrival (unset and empty WEB_APP_ORIGINS behave the same: no CORS from the function). The hosted cases first run
// in the S21 dev dispatch (regression.yml step added in S13).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (local/dev), WEB_APP_ORIGIN (hosted).
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { gatewayTest } from './test-utils/gateway.ts';
import { IpBudget, type OpenWindow } from './test-utils/ip-budget.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
/** Hosted dev only (architecture.md → Environments: dev `ywubiirafqprhipoihak`); whole URL, anchored. */
const DEV_HOSTED = /^https:\/\/ywubiirafqprhipoihak\.supabase\.co\/?$/.test(URL_) && SERVICE !== '';
/** Side-effect counts read with the service key: local and hosted dev only. */
const COUNTS = LOCAL || DEV_HOSTED;

const LOCAL_ORIGIN = 'http://127.0.0.1:8081';
const ORIGIN_ENV = (Deno.env.get('WEB_APP_ORIGIN') ?? '').trim();
const HTTPS_ORIGIN_RE = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const MISSING_ORIGIN_MSG =
  'cors-functions: WEB_APP_ORIGIN must be set to the web-app https origin on a hosted target (vars.WEB_APP_ORIGIN)';
const FOREIGN = 'https://example.invalid';
const ALLOW_HEADERS = 'authorization, apikey, content-type, x-client-info, x-region';

/** The origin under test; on a hosted target a missing or non-https value fails the calling case. */
function origin(): string {
  if (LOCAL) return ORIGIN_ENV === '' ? LOCAL_ORIGIN : ORIGIN_ENV;
  if (!HTTPS_ORIGIN_RE.test(ORIGIN_ENV)) throw new Error(MISSING_ORIGIN_MSG);
  return ORIGIN_ENV;
}

type Fn = 'pin-login' | 'pin-change' | 'member-checkin' | 'queue-action';
const FNS: readonly Fn[] = ['pin-login', 'pin-change', 'member-checkin', 'queue-action'];

/** Today's token-less / empty-body answer of each function (body `{}`, no Authorization). */
const REFUSAL: Record<Fn, { status: number; body: unknown }> = {
  'pin-login': { status: 400, body: { code: 'invalid_request' } },
  'pin-change': { status: 400, body: { code: 'invalid_request' } },
  'member-checkin': { status: 401, body: { ok: false, code: 'unauthorized' } },
  'queue-action': { status: 401, body: { ok: false, code: 'unauthorized' } },
};
/** Today's answer to an OPTIONS that reaches the handler. */
const METHOD_NOT_ALLOWED: Record<Fn, unknown> = {
  'pin-login': { code: 'method_not_allowed' },
  'pin-change': { code: 'method_not_allowed' },
  'member-checkin': { ok: false, code: 'method_not_allowed' },
  'queue-action': { ok: false, code: 'method_not_allowed' },
};

const admin = COUNTS ? createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

// ---------------------------------------------------------------------------------------------------------------
// Per-IP pacers for the two PIN functions (same readers as pin-change.test.ts; without a service key the pacer counts
// only its own calls).

function windowReader(prefix: 'pin-login:' | 'pin-change:') {
  return async (): Promise<OpenWindow | null> => {
    if (!admin) return null;
    const { data, error } = await admin.from('auth_rate_limits')
      .select('key, count, window_start')
      .like('key', `${prefix}%`)
      .order('window_start', { ascending: false })
      .limit(20);
    if (error) throw new Error(`cors-functions: read auth_rate_limits failed: ${error.message}`);
    const openSince = Date.now() - 60_000;
    const open = (data ?? [])
      .map((r) => ({ count: Number(r.count), windowStart: new Date(String(r.window_start)) }))
      .filter((r) => r.windowStart.getTime() > openSince)
      .sort((a, b) => b.count - a.count);
    return open[0] ?? null;
  };
}

const budgets: Partial<Record<Fn, IpBudget>> = {
  'pin-login': new IpBudget({ bucket: 'pin-login:<runner IP> (function tests)', readWindow: admin ? windowReader('pin-login:') : undefined }),
  'pin-change': new IpBudget({ bucket: 'pin-change:<runner IP> (function tests)', readWindow: admin ? windowReader('pin-change:') : undefined }),
};
const prepared = new Set<Fn>();

// ---------------------------------------------------------------------------------------------------------------
// Transport

type Res = { status: number; text: string; body: unknown; headers: Headers };

async function send(fn: Fn | 'console-admin', init: RequestInit): Promise<Res> {
  const res = await fetch(`${URL_}/functions/v1/${fn}`, init);
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, text, body, headers: res.headers };
}

/** A browser preflight: no apikey, no Authorization. */
function preflight(fn: Fn | 'console-admin', o: string): Promise<Res> {
  return send(fn, {
    method: 'OPTIONS',
    headers: { origin: o, 'access-control-request-method': 'POST', 'access-control-request-headers': ALLOW_HEADERS },
  });
}

/** Token-less POST with body `{}` (the refusal path); `o` null = no Origin header (native app / server). */
async function refusalPost(fn: Fn, o: string | null): Promise<Res> {
  const b = budgets[fn];
  if (b) {
    if (!prepared.has(fn)) {
      await b.prepare(2);
      prepared.add(fn);
    }
    await b.take();
  }
  const headers: Record<string, string> = { apikey: ANON, 'content-type': 'application/json' };
  if (o !== null) headers.origin = o;
  const r = await send(fn, { method: 'POST', headers, body: '{}' });
  if (b && r.status === 429) throw b.rateLimited(`${fn} refusal POST`);
  return r;
}

function varyTokens(h: Headers): string[] {
  return (h.get('vary') ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function accessControlNames(h: Headers): string[] {
  return [...h.keys()].filter((k) => k.toLowerCase().startsWith('access-control-'));
}

function assertRefusal(fn: Fn, r: Res, label: string): void {
  assertEquals(r.status, REFUSAL[fn].status, `${label}: status (${r.text.slice(0, 120)})`);
  assertEquals(r.body, REFUSAL[fn].body, `${label}: body`);
}

// ---------------------------------------------------------------------------------------------------------------
// Origin configuration

Deno.test({
  name: 'S4 cors-functions (hosted): WEB_APP_ORIGIN is set to an https origin (fails, never skips, when missing)',
  ignore: LOCAL,
  fn: () => {
    assert(HTTPS_ORIGIN_RE.test(ORIGIN_ENV), MISSING_ORIGIN_MSG);
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Hosted (a)–(d) per function, provenance markers (R1)

for (const fn of FNS) {
  gatewayTest({
    name: `S4 cors-functions (hosted) ${fn} (a): OPTIONS from the web-app origin → the function's 204 preflight (ACAO exactly the origin, Methods POST, Headers list, Max-Age 600, Vary Origin, no credentials)`,
    ignore: LOCAL,
    fn: async () => {
      const o = origin();
      const r = await preflight(fn, o);
      assertEquals(r.status, 204, `${fn}: 204 from the function, not a gateway 200 (${r.text.slice(0, 120)})`);
      assertEquals(r.text, '', `${fn}: empty body`);
      assertEquals(r.headers.get('access-control-allow-origin'), o, `${fn}: ACAO exactly the origin (no *, no duplicate)`);
      assertEquals(r.headers.get('access-control-allow-methods'), 'POST', `${fn}: methods exactly POST`);
      assertEquals(r.headers.get('access-control-allow-headers'), ALLOW_HEADERS, `${fn}: allow-headers`);
      assertEquals(r.headers.get('access-control-max-age'), '600', `${fn}: max-age exactly 600`);
      assert(varyTokens(r.headers).includes('origin'), `${fn}: Vary contains Origin (got ${r.headers.get('vary')})`);
      assertEquals(r.headers.get('access-control-allow-credentials'), null, `${fn}: no credentials`);
    },
  });

  gatewayTest({
    name: `S4 cors-functions (hosted) ${fn} (b): OPTIONS from a foreign origin → today's 405 method_not_allowed and no Access-Control-* header`,
    ignore: LOCAL,
    fn: async () => {
      origin();
      const r = await preflight(fn, FOREIGN);
      assertEquals(r.status, 405, `${fn}: 405 (${r.text.slice(0, 120)})`);
      assertEquals(r.body, METHOD_NOT_ALLOWED[fn], `${fn}: body`);
      assertEquals(accessControlNames(r.headers), [], `${fn}: no Access-Control-* header`);
    },
  });

  gatewayTest({
    name: `S4 cors-functions (hosted) ${fn} (c): token-less/empty-body POST from the web-app origin → today's status and body + ACAO exactly the origin (errors carry CORS)`,
    ignore: LOCAL,
    fn: async () => {
      const o = origin();
      const r = await refusalPost(fn, o);
      assertRefusal(fn, r, fn);
      assertEquals(r.headers.get('access-control-allow-origin'), o, `${fn}: ACAO exactly the origin`);
      assert(varyTokens(r.headers).includes('origin'), `${fn}: Vary contains Origin`);
      assertEquals(r.headers.get('access-control-allow-credentials'), null, `${fn}: no credentials`);
    },
  });

  gatewayTest({
    name: `S4 cors-functions (hosted) ${fn} (d): the same POST with no Origin → today's status and body, no ACAO (AC-4 parity)`,
    ignore: LOCAL,
    fn: async () => {
      origin();
      const r = await refusalPost(fn, null);
      assertRefusal(fn, r, fn);
      assertEquals(r.headers.get('access-control-allow-origin'), null, `${fn}: no ACAO`);
      assertEquals(r.headers.get('access-control-allow-credentials'), null, `${fn}: no credentials`);
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Local fallback (A1-dup, exact; spec T3)

for (const fn of FNS) {
  Deno.test({
    name: `S4 cors-functions (local fallback) ${fn}: the CLI gateway answers OPTIONS (200, ACAO *, no Max-Age, Vary without Origin) and the token-less POST carries ACAO * with Vary without Origin (ci.env WEB_APP_ORIGINS empty)`,
    ignore: !LOCAL,
    fn: async () => {
      const o = origin();
      assertEquals(o, LOCAL_ORIGIN, 'local origin under test (C-3)');
      const opt = await preflight(fn, o);
      assertEquals(opt.status, 200, `${fn}: OPTIONS answered by the gateway (${opt.text.slice(0, 120)})`);
      assertEquals(opt.headers.get('access-control-allow-origin'), '*', `${fn}: OPTIONS ACAO exactly *`);
      assertEquals(opt.headers.get('access-control-max-age'), null, `${fn}: no Max-Age (withCors never ran)`);
      assert(!varyTokens(opt.headers).includes('origin'), `${fn}: OPTIONS Vary absent or without Origin (got ${opt.headers.get('vary')})`);
      const post = await refusalPost(fn, o);
      assertRefusal(fn, post, `${fn} POST`);
      assertEquals(post.headers.get('access-control-allow-origin'), '*', `${fn}: POST ACAO exactly *`);
      assert(!varyTokens(post.headers).includes('origin'), `${fn}: POST Vary without Origin (the function added nothing; got ${post.headers.get('vary')})`);
      const plain = await refusalPost(fn, null);
      assertRefusal(fn, plain, `${fn} POST without Origin`);
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Preflight has no side effect (local and hosted dev; service key)

async function rateLimitRows(): Promise<string[]> {
  const rows: string[] = [];
  for (const prefix of ['pin-login:', 'pin-change:']) {
    const { data, error } = await admin!.from('auth_rate_limits').select('key, count, window_start').like('key', `${prefix}%`);
    if (error) throw new Error(`cors-functions: read auth_rate_limits failed: ${error.message}`);
    for (const r of data ?? []) rows.push(`${r.key}|${r.count}|${r.window_start}`);
  }
  return rows.sort();
}

async function rowCount(table: 'idempotency_keys' | 'audit_events'): Promise<number> {
  const { count, error } = await admin!.from(table).select('*', { count: 'exact', head: true });
  if (error) throw new Error(`cors-functions: count ${table} failed: ${error.message}`);
  return count ?? -1;
}

async function fivePreflights(fn: Fn, o: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const r = await preflight(fn, o);
    // Hosted dev: the function's preflight; local: the CLI gateway's (A1-dup).
    assertEquals(r.status, LOCAL ? 200 : 204, `${fn} preflight ${i + 1} (${r.text.slice(0, 120)})`);
  }
}

gatewayTest({
  name: 'S4 cors-functions: 5 allowed preflights each to pin-login and pin-change leave auth_rate_limits unchanged (no rate-limit hit; local and dev only)',
  ignore: !COUNTS,
  fn: async () => {
    const o = origin();
    const before = await rateLimitRows();
    await fivePreflights('pin-login', o);
    await fivePreflights('pin-change', o);
    assertEquals(await rateLimitRows(), before, 'pin-login:/pin-change: rate-limit rows unchanged');
  },
});

gatewayTest({
  name: 'S4 cors-functions: 5 allowed preflights each to member-checkin and queue-action leave idempotency_keys, audit_events and rate-limit rows unchanged (local and dev only)',
  ignore: !COUNTS,
  fn: async () => {
    const o = origin();
    const idem = await rowCount('idempotency_keys');
    const audit = await rowCount('audit_events');
    const rl = await rateLimitRows();
    await fivePreflights('member-checkin', o);
    await fivePreflights('queue-action', o);
    assertEquals(await rowCount('idempotency_keys'), idem, 'idempotency_keys count unchanged');
    assertEquals(await rowCount('audit_events'), audit, 'audit_events count unchanged');
    assertEquals(await rateLimitRows(), rl, 'rate-limit rows unchanged');
  },
});

// ---------------------------------------------------------------------------------------------------------------
// console-admin stays CORS-free (not wrapped)

gatewayTest('S4 cors-functions: console-admin OPTIONS from the web-app origin never echoes it (hosted: no ACAO at all, no success)', async () => {
  const o = origin();
  const r = await preflight('console-admin', o);
  const acao = r.headers.get('access-control-allow-origin');
  assert(acao !== o, `console-admin must not echo the web-app origin (got ${acao})`);
  assertEquals(r.headers.get('access-control-allow-credentials'), null, 'no credentials');
  if (!LOCAL) {
    assertEquals(acao, null, 'hosted: no Access-Control-Allow-Origin');
    assertEquals(r.headers.get('access-control-max-age'), null, 'hosted: no Max-Age');
    assert(r.status < 200 || r.status >= 300, `hosted: console-admin OPTIONS must not succeed (got ${r.status})`);
  }
});
