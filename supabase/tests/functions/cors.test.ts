// 14 step S4: pure tests of supabase/functions/_shared/cors.ts (spec API §1, AC-3; Test strategy T3 "dn pure").
// No stack needed: no network, no DB. Runs in the PR `functions` job (deno test supabase/functions/_shared
// supabase/tests/functions).
// The module is loaded with a computed specifier (`import(<url>?case=<n>)`), so:
//   - every case gets a fresh module instance that reads WEB_APP_ORIGINS once at load (spec: "Deno.env read once at
//     module load"), set by the case before the import and restored after it;
//   - before the builder creates cors.ts each case fails on its own with "Module not found" (the expected red), and
//     the rest of the functions suite still type-checks and runs.
// The interface below is copied from spec API §1 (signatures, not behaviour).
// Test data: origins are `.test`/`.invalid`/`example` hosts or the planned web-app origins (OD-1); no person data.
import { assert, assertEquals, assertRejects, assertStrictEquals } from 'jsr:@std/assert@1';
import { json } from '../../functions/_shared/http.ts';

type CorsModule = {
  CORS_ALLOW_HEADERS: string;
  parseOrigins(raw: string | undefined): ReadonlySet<string>;
  corsHeaders(req: Request, allowed: ReadonlySet<string>): Record<string, string>;
  preflight(req: Request, allowed: ReadonlySet<string>): Response | null;
  withCors(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response>;
};

const CORS_URL = new URL('../../functions/_shared/cors.ts', import.meta.url).href;
const ENV = 'WEB_APP_ORIGINS';
const LOG_LINE = 'cors: ignored invalid origin entry';
const ALLOW_HEADERS = 'authorization, apikey, content-type, x-client-info, x-region';
const APP = 'https://wellnesspass-app-dev.vercel.app';
const LOCAL_APP = 'http://127.0.0.1:8081';
const FN_URL = 'http://127.0.0.1:54321/functions/v1/member-checkin';

let loads = 0;

/** Imports a fresh cors.ts with WEB_APP_ORIGINS = `env` (undefined = unset) and restores the variable afterwards. */
async function load(env: string | undefined): Promise<CorsModule> {
  const before = Deno.env.get(ENV);
  if (env === undefined) Deno.env.delete(ENV);
  else Deno.env.set(ENV, env);
  try {
    return (await import(`${CORS_URL}?case=${++loads}`)) as CorsModule;
  } finally {
    if (before === undefined) Deno.env.delete(ENV);
    else Deno.env.set(ENV, before);
  }
}

function req(method: string, origin: string | null, extra: Record<string, string> = {}): Request {
  const headers: Record<string, string> = { ...extra };
  if (origin !== null) headers.origin = origin;
  return new Request(FN_URL, { method, headers, body: method === 'POST' ? '{}' : undefined });
}

function preflightReq(origin: string | null): Request {
  return req('OPTIONS', origin, { 'access-control-request-method': 'POST', 'access-control-request-headers': ALLOW_HEADERS });
}

/** Lower-cased, sorted header list. */
function headerList(h: Headers): [string, string][] {
  return [...h.entries()].map(([k, v]) => [k.toLowerCase(), v] as [string, string]).sort((a, b) => a[0] < b[0] ? -1 : 1);
}

function accessControlNames(h: Headers): string[] {
  return [...h.keys()].filter((k) => k.toLowerCase().startsWith('access-control-'));
}

function varyTokens(h: Headers): string[] {
  return (h.get('vary') ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

type Spy = { calls: unknown[][]; restore: () => void };

/** Captures console.error/warn/log/info (the fixed log line goes to console.error, spec T3). */
function spyConsole(): Record<'error' | 'warn' | 'log' | 'info', Spy> {
  const out = {} as Record<'error' | 'warn' | 'log' | 'info', Spy>;
  for (const m of ['error', 'warn', 'log', 'info'] as const) {
    const orig = console[m];
    const calls: unknown[][] = [];
    console[m] = (...args: unknown[]) => { calls.push(args); };
    out[m] = { calls, restore: () => { console[m] = orig; } };
  }
  return out;
}

function restoreAll(s: Record<string, Spy>): void {
  for (const k of Object.keys(s)) s[k].restore();
}

// ---------------------------------------------------------------------------------------------------------------
// CORS_ALLOW_HEADERS

Deno.test('S4 cors: CORS_ALLOW_HEADERS is exactly the spec list', async () => {
  const m = await load('');
  assertStrictEquals(m.CORS_ALLOW_HEADERS, ALLOW_HEADERS);
});

// ---------------------------------------------------------------------------------------------------------------
// parseOrigins

Deno.test('S4 cors: parseOrigins keeps exact https origins and http localhost/127.0.0.1 with a port, trimmed', async () => {
  const m = await load('');
  const s = m.parseOrigins(` https://a.b ,${APP},  http://localhost:8081,http://127.0.0.1:54321 `);
  assertEquals([...s].sort(), [APP, 'http://127.0.0.1:54321', 'http://localhost:8081', 'https://a.b'].sort());
});

Deno.test('S4 cors: parseOrigins drops trailing slash, path, wildcards, upper case, null, plain http, empty and whitespace entries', async () => {
  const m = await load('');
  const s = spyConsole();
  let out: ReadonlySet<string>;
  try {
    out = m.parseOrigins(
      [
        'https://a.b/', 'https://a.b/path', '*', 'https://*.x.app', 'HTTPS://A.B', 'https://A.b', 'null',
        'http://example.com', '', '   ', 'http://localhost', 'https://localhost', 'https://a.b:443', 'https://ok.test',
      ].join(','),
    );
  } finally {
    restoreAll(s);
  }
  assertEquals([...out], ['https://ok.test']);
});

Deno.test('S4 cors: parseOrigins of unset or empty is an empty set and logs nothing (today\'s behaviour)', async () => {
  const m = await load('');
  const s = spyConsole();
  try {
    assertEquals(m.parseOrigins(undefined).size, 0, 'unset');
    assertEquals(m.parseOrigins('').size, 0, 'empty');
  } finally {
    restoreAll(s);
  }
  for (const k of ['error', 'warn', 'log', 'info'] as const) assertEquals(s[k].calls, [], `console.${k}`);
});

Deno.test('S4 cors: an invalid entry logs exactly the fixed line once per entry; the value never appears in a log', async () => {
  const m = await load('');
  const bad = ['https://secret-value.test/', 'HTTPS://UPPER.TEST', 'http://plain.example'];
  const s = spyConsole();
  let out: ReadonlySet<string>;
  try {
    out = m.parseOrigins([bad[0], 'https://kept.test', bad[1], bad[2]].join(','));
  } finally {
    restoreAll(s);
  }
  assertEquals([...out], ['https://kept.test']);
  assertEquals(s.error.calls, [[LOG_LINE], [LOG_LINE], [LOG_LINE]], 'one console.error per invalid entry, fixed text only');
  const all = JSON.stringify([s.error.calls, s.warn.calls, s.log.calls, s.info.calls]);
  for (const v of [...bad, 'secret-value', 'UPPER', 'plain.example', 'kept.test']) {
    assert(!all.includes(v), `no origin value in any log line (found ${JSON.stringify(v)})`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// corsHeaders

Deno.test('S4 cors: corsHeaders for an allowed origin is exactly {Access-Control-Allow-Origin: <origin>, Vary: Origin}', async () => {
  const m = await load('');
  const allowed = m.parseOrigins(`${APP},${LOCAL_APP}`);
  for (const o of [APP, LOCAL_APP]) {
    const h = m.corsHeaders(req('POST', o), allowed);
    assertEquals(Object.keys(h).length, 2, `${o}: two headers`);
    assertEquals(headerList(new Headers(h)), [['access-control-allow-origin', o], ['vary', 'Origin']], o);
  }
});

Deno.test('S4 cors: corsHeaders is {} for foreign, null, missing, case-variant, suffix look-alike and trailing-slash origins', async () => {
  const m = await load('');
  const allowed = m.parseOrigins('https://a.b');
  const cases: [string, string | null][] = [
    ['foreign', 'https://evil.test'],
    ['null', 'null'],
    ['missing', null],
    ['case variant scheme', 'HTTPS://a.b'],
    ['case variant host', 'https://A.b'],
    ['suffix look-alike', 'https://a.b.evil.test'],
    ['prefix look-alike', 'https://xa.b'],
    ['trailing slash', 'https://a.b/'],
    ['with port', 'https://a.b:443'],
    ['empty', ''],
  ];
  for (const [label, o] of cases) assertEquals(m.corsHeaders(req('POST', o), allowed), {}, label);
  assertEquals(m.corsHeaders(req('POST', 'https://a.b'), new Set()), {}, 'empty allow-list');
});

// ---------------------------------------------------------------------------------------------------------------
// preflight

Deno.test('S4 cors: preflight for an allowed OPTIONS → 204, empty body, exactly ACAO/Methods/Headers/Max-Age/Vary, no credentials', async () => {
  const m = await load('');
  const allowed = m.parseOrigins(APP);
  const r = m.preflight(preflightReq(APP), allowed);
  assert(r !== null, 'a Response');
  assertEquals(r.status, 204);
  assertEquals(await r.text(), '');
  assertEquals(headerList(r.headers), [
    ['access-control-allow-headers', ALLOW_HEADERS],
    ['access-control-allow-methods', 'POST'],
    ['access-control-allow-origin', APP],
    ['access-control-max-age', '600'],
    ['vary', 'Origin'],
  ]);
  assertEquals(r.headers.get('access-control-allow-credentials'), null);
});

Deno.test('S4 cors: preflight is null for a foreign or missing origin and for any non-OPTIONS request', async () => {
  const m = await load('');
  const allowed = m.parseOrigins(APP);
  assertEquals(m.preflight(preflightReq('https://evil.test'), allowed), null, 'foreign');
  assertEquals(m.preflight(preflightReq('null'), allowed), null, 'null');
  assertEquals(m.preflight(preflightReq(null), allowed), null, 'missing');
  assertEquals(m.preflight(preflightReq(APP), new Set()), null, 'empty allow-list');
  for (const method of ['POST', 'GET', 'PUT', 'DELETE']) assertEquals(m.preflight(req(method, APP), allowed), null, method);
});

// ---------------------------------------------------------------------------------------------------------------
// withCors (module-level allow-list from WEB_APP_ORIGINS, read at load)

type HandlerSpy = { handler: (r: Request) => Promise<Response>; calls: Request[] };

function handlerReturning(make: () => Response): HandlerSpy {
  const calls: Request[] = [];
  return { calls, handler: (r: Request) => { calls.push(r); return Promise.resolve(make()); } };
}

const ERROR_STATUSES: [number, string][] = [
  [400, 'invalid_request'], [401, 'unauthorized'], [403, 'forbidden'], [405, 'method_not_allowed'], [409, 'conflict'],
  [413, 'payload_too_large'], [423, 'locked'], [429, 'rate_limited'], [500, 'error'],
];

Deno.test('S4 cors: withCors answers an allowed OPTIONS with the 204 preflight and never calls the handler (no rate limit, clientIp, body read, GoTrue or DB)', async () => {
  const m = await load(`${APP},${LOCAL_APP}`);
  for (const o of [APP, LOCAL_APP]) {
    const spy = handlerReturning(() => json(405, { code: 'method_not_allowed' }));
    const r = await m.withCors(spy.handler)(preflightReq(o));
    assertEquals(spy.calls.length, 0, `${o}: handler not called`);
    assertEquals(r.status, 204, o);
    assertEquals(await r.text(), '', o);
    assertEquals(r.headers.get('access-control-allow-origin'), o);
    assertEquals(r.headers.get('access-control-allow-methods'), 'POST');
    assertEquals(r.headers.get('access-control-allow-headers'), ALLOW_HEADERS);
    assertEquals(r.headers.get('access-control-max-age'), '600');
    assert(varyTokens(r.headers).includes('origin'), 'Vary: Origin');
    assertEquals(r.headers.get('access-control-allow-credentials'), null);
  }
});

Deno.test('S4 cors: withCors passes a foreign or missing-origin OPTIONS to the handler (today\'s 405) with no Access-Control-* header', async () => {
  const m = await load(APP);
  for (const o of ['https://evil.test', 'null', null]) {
    const spy = handlerReturning(() => json(405, { code: 'method_not_allowed' }));
    const r = await m.withCors(spy.handler)(preflightReq(o));
    assertEquals(spy.calls.length, 1, `${o}: handler called once`);
    assertEquals(r.status, 405);
    assertEquals(await r.text(), JSON.stringify({ code: 'method_not_allowed' }));
    assertEquals(accessControlNames(r.headers), [], `${o}: no Access-Control-*`);
  }
});

Deno.test('S4 cors: withCors keeps every handler status and byte-identical body and adds ACAO + Vary: Origin for an allowed origin (error responses carry CORS)', async () => {
  const m = await load(APP);
  for (const [status, code] of [[200, 'ok'] as [number, string], ...ERROR_STATUSES]) {
    const body = status === 200 ? { ok: true, tokenNo: 12 } : { ok: false, code };
    const spy = handlerReturning(() => json(status, body));
    const r = await m.withCors(spy.handler)(req('POST', APP));
    assertEquals(spy.calls.length, 1, `${status}: handler called once`);
    assertEquals(r.status, status);
    assertEquals(await r.text(), JSON.stringify(body), `${status}: body unchanged`);
    assertEquals(r.headers.get('content-type'), 'application/json', `${status}: content-type kept`);
    assertEquals(r.headers.get('access-control-allow-origin'), APP, `${status}: exact ACAO`);
    assert(varyTokens(r.headers).includes('origin'), `${status}: Vary contains Origin`);
    assertEquals(accessControlNames(r.headers).map((k) => k.toLowerCase()), ['access-control-allow-origin'], `${status}: only ACAO`);
    assertEquals(r.headers.get('access-control-allow-credentials'), null, `${status}: no credentials`);
  }
});

Deno.test('S4 cors: withCors leaves the handler\'s headers unchanged with no Origin, a foreign Origin or Origin null', async () => {
  const m = await load(APP);
  for (const o of [null, 'https://evil.test', 'null', 'https://wellnesspass-app-dev.vercel.app.evil.test']) {
    for (const [status, code] of ERROR_STATUSES) {
      const expected = json(status, { ok: false, code });
      const spy = handlerReturning(() => json(status, { ok: false, code }));
      const r = await m.withCors(spy.handler)(req('POST', o));
      assertEquals(r.status, status);
      assertEquals(await r.text(), JSON.stringify({ ok: false, code }));
      assertEquals(headerList(r.headers), headerList(expected.headers), `${o} ${status}: same header list as the handler's`);
    }
  }
});

Deno.test('S4 cors: withCors does not catch a handler exception (the promise rejects; no CORS response is made)', async () => {
  const m = await load(APP);
  for (const o of [APP, null]) {
    const wrapped = m.withCors(() => Promise.reject(new Error('boom')));
    await assertRejects(() => wrapped(req('POST', o)), Error, 'boom');
  }
});

Deno.test('S4 cors: with WEB_APP_ORIGINS empty, unset or only invalid entries an OPTIONS from any origin reaches the handler and nothing gets CORS (today\'s behaviour)', async () => {
  for (const env of ['', undefined, 'https://a.b/,*,HTTPS://X.TEST']) {
    const s = spyConsole();
    let m: CorsModule;
    try {
      m = await load(env);
    } finally {
      restoreAll(s);
    }
    for (const o of [LOCAL_APP, APP, 'https://evil.test', null]) {
      const spy = handlerReturning(() => json(405, { code: 'method_not_allowed' }));
      const r = await m.withCors(spy.handler)(preflightReq(o));
      assertEquals(spy.calls.length, 1, `${env} ${o}: OPTIONS reaches the handler`);
      assertEquals(r.status, 405);
      assertEquals(accessControlNames(r.headers), [], `${env} ${o}: no Access-Control-* on OPTIONS`);
      const post = await m.withCors(() => Promise.resolve(json(401, { ok: false, code: 'unauthorized' })))(req('POST', o));
      assertEquals(post.status, 401);
      assertEquals(headerList(post.headers), [['content-type', 'application/json']], `${env} ${o}: POST headers unchanged`);
    }
  }
});

Deno.test('S4 cors: withCors reads WEB_APP_ORIGINS once at module load (a later env change does not apply)', async () => {
  const m = await load(APP);
  const before = Deno.env.get(ENV);
  Deno.env.set(ENV, 'https://later.test');
  try {
    const ok = await m.withCors(() => Promise.resolve(json(401, { ok: false, code: 'unauthorized' })))(req('POST', APP));
    assertEquals(ok.headers.get('access-control-allow-origin'), APP, 'load-time origin still allowed');
    const later = await m.withCors(() => Promise.resolve(json(401, { ok: false, code: 'unauthorized' })))(req('POST', 'https://later.test'));
    assertEquals(later.headers.get('access-control-allow-origin'), null, 'origin added after load is not allowed');
  } finally {
    if (before === undefined) Deno.env.delete(ENV);
    else Deno.env.set(ENV, before);
  }
});
