// 14 pw-web S13 (spec API §1 "Prod smoke rows", T8, OD-6, C-4; plan S13): the CORS rows of the web-app smoke, run by
// regression.yml's web-app Playwright steps (prod `--grep @smoke --no-deps`; dev/staging `@hosted`). Read-only:
//   - OPTIONS preflights (an allowed preflight is answered by `withCors` before the handler: no rate limit, no DB);
//   - an OPTIONS from a foreign origin reaches the handler's method check (405 before any rate limit or DB call);
//   - token-less POSTs go only to `member-checkin`, refused at the bearer-shape check (401 before GoTrue or DB);
//     no POST to pin-login/pin-change here (their per-IP bucket is a write).
// POSTs carry the public anon/publishable key as the app does (SUPABASE_ANON_KEY); preflights carry none, as a browser.
// Hosted (dev/staging/prod): provenance markers only the function can produce (as cors-functions.test.ts, ruling R1):
// 204 (not a gateway 200), empty body, exactly one ACAO equal to the web-app origin (never `*`, never two values),
// Allow-Methods exactly `POST`, Allow-Headers exactly the §1 list, Max-Age `600`, Vary ∋ Origin, no credentials.
// The web-app origin comes from WEB_APP_ORIGIN (vars.WEB_APP_ORIGIN); a hosted run without a valid https origin FAILS
// (C-4: never skipped). Where the Supabase ref is known, the origin must be that environment's OD-1 origin, and the
// tested web-app URL (WP_WEB_APP_URL / baseURL) must be the same origin.
// Local/CI stack (`web-app e2e` job; ci.env WEB_APP_ORIGINS empty, A1-dup): the exact fallback — the CLI gateway
// answers OPTIONS (200, ACAO `*`, no Max-Age) and the token-less POST carries ACAO `*` with Vary without Origin.
// Nothing is skipped in either mode. No phone, PIN, name or token is sent or logged.
import { test, expect, type APIResponse } from '@playwright/test';

const SUPABASE_URL = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(SUPABASE_URL);
const LOCAL_ORIGIN = 'http://127.0.0.1:8081';
const HTTPS_ORIGIN_RE = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const MISSING_ORIGIN =
  'smoke-cors: WEB_APP_ORIGIN must be the web-app https origin on a hosted target (vars.WEB_APP_ORIGIN; C-4, never skipped)';
const FOREIGN = 'https://example.invalid';
const ALLOW_HEADERS = 'authorization, apikey, content-type, x-client-info, x-region';
const FNS = ['pin-login', 'pin-change', 'member-checkin', 'queue-action'] as const;
type Fn = (typeof FNS)[number];
/** OD-1 origins by Supabase project ref (architecture.md → Environments). */
const ORIGIN_BY_REF: Record<string, string> = {
  ywubiirafqprhipoihak: 'https://wellnesspass-app-dev.vercel.app',
  kecrjqoafhwtnucyjzdq: 'https://wellnesspass-app-staging.vercel.app',
  dlixurwqnqzbzonsxxhj: 'https://wellness-pass-app.vercel.app',
};
const METHOD_NOT_ALLOWED: Record<Fn, unknown> = {
  'pin-login': { code: 'method_not_allowed' },
  'pin-change': { code: 'method_not_allowed' },
  'member-checkin': { ok: false, code: 'method_not_allowed' },
  'queue-action': { ok: false, code: 'method_not_allowed' },
};

function anonKey(): string {
  const k = process.env.SUPABASE_ANON_KEY ?? '';
  if (k === '') throw new Error('smoke-cors: SUPABASE_ANON_KEY is not set');
  return k;
}

function supabaseUrl(): string {
  if (!/^https?:\/\//.test(SUPABASE_URL)) throw new Error('smoke-cors: SUPABASE_URL is not set');
  return SUPABASE_URL;
}

/** The origin under test: local default, or the required hosted https origin. */
function origin(): string {
  const env = (process.env.WEB_APP_ORIGIN ?? '').trim();
  if (LOCAL) return env === '' ? LOCAL_ORIGIN : env;
  if (!HTTPS_ORIGIN_RE.test(env)) throw new Error(MISSING_ORIGIN);
  return env;
}

function values(res: APIResponse, name: string): string[] {
  return res
    .headersArray()
    .filter((h) => h.name.toLowerCase() === name)
    .map((h) => h.value);
}
function accessControlNames(res: APIResponse): string[] {
  return res
    .headersArray()
    .map((h) => h.name.toLowerCase())
    .filter((n) => n.startsWith('access-control-'));
}
function varyTokens(res: APIResponse): string[] {
  return values(res, 'vary')
    .join(',')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

test.describe('web-app CORS smoke (OD-6 prod rows; spec API §1, T8) @smoke @hosted', () => {
  test('the origin under test is configured: hosted = an https origin, the environment\'s OD-1 origin, the same origin as the tested web app', async ({ baseURL }) => {
    const o = origin();
    if (LOCAL) {
      expect(o, 'local origin (C-3)').toBe(LOCAL_ORIGIN);
      return;
    }
    expect(o).toMatch(HTTPS_ORIGIN_RE);
    const ref = /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(supabaseUrl())?.[1];
    if (ref && ORIGIN_BY_REF[ref]) expect(o, `OD-1 origin for ${ref}`).toBe(ORIGIN_BY_REF[ref]);
    expect(new URL(baseURL ?? '').origin, 'WP_WEB_APP_URL is the web-app origin').toBe(o);
  });

  for (const fn of FNS) {
    test(`${fn}: OPTIONS from the web-app origin → ${LOCAL ? 'local gateway fallback (200, ACAO *)' : "the function's 204 preflight with exact ACAO"}`, async ({ request }) => {
      const o = origin();
      const res = await request.fetch(`${supabaseUrl()}/functions/v1/${fn}`, {
        method: 'OPTIONS',
        headers: { origin: o, 'access-control-request-method': 'POST', 'access-control-request-headers': ALLOW_HEADERS },
      });
      if (LOCAL) {
        expect(res.status(), `${fn}: answered by the CLI gateway (A1-dup)`).toBe(200);
        expect(values(res, 'access-control-allow-origin')).toEqual(['*']);
        expect(values(res, 'access-control-max-age'), `${fn}: no Max-Age (withCors never ran)`).toEqual([]);
        return;
      }
      expect(res.status(), `${fn}: 204 from the function, not a gateway 200`).toBe(204);
      expect(await res.text(), `${fn}: empty body`).toBe('');
      expect(values(res, 'access-control-allow-origin'), `${fn}: exactly one ACAO, exactly the origin`).toEqual([o]);
      expect(values(res, 'access-control-allow-methods'), `${fn}: methods exactly POST`).toEqual(['POST']);
      expect(values(res, 'access-control-allow-headers'), `${fn}: allow-headers`).toEqual([ALLOW_HEADERS]);
      expect(values(res, 'access-control-max-age'), `${fn}: max-age exactly 600`).toEqual(['600']);
      expect(varyTokens(res), `${fn}: Vary contains Origin`).toContain('origin');
      expect(values(res, 'access-control-allow-credentials'), `${fn}: no credentials`).toEqual([]);
    });

    test(`${fn}: OPTIONS from a foreign origin → ${LOCAL ? 'local gateway fallback (ACAO *, never the foreign origin)' : '405 method_not_allowed, no Access-Control-* header'}`, async ({ request }) => {
      origin();
      const res = await request.fetch(`${supabaseUrl()}/functions/v1/${fn}`, {
        method: 'OPTIONS',
        headers: { origin: FOREIGN, 'access-control-request-method': 'POST', 'access-control-request-headers': ALLOW_HEADERS },
      });
      if (LOCAL) {
        expect(values(res, 'access-control-allow-origin')).toEqual(['*']);
        return;
      }
      expect(res.status(), `${fn}: today's 405`).toBe(405);
      expect(await res.json(), `${fn}: body`).toEqual(METHOD_NOT_ALLOWED[fn]);
      expect(accessControlNames(res), `${fn}: no Access-Control-* header`).toEqual([]);
    });
  }

  test('member-checkin: token-less POST from the web-app origin → 401 unauthorized + ACAO (errors carry CORS)', async ({ request }) => {
    const o = origin();
    const res = await request.fetch(`${supabaseUrl()}/functions/v1/member-checkin`, {
      method: 'POST',
      headers: { origin: o, apikey: anonKey(), 'content-type': 'application/json' },
      data: '{}',
    });
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ ok: false, code: 'unauthorized' });
    if (LOCAL) {
      expect(values(res, 'access-control-allow-origin'), 'gateway overwrites to *').toEqual(['*']);
      expect(varyTokens(res), 'the function added nothing (WEB_APP_ORIGINS empty)').not.toContain('origin');
      return;
    }
    expect(values(res, 'access-control-allow-origin'), 'exactly one ACAO, exactly the origin').toEqual([o]);
    expect(varyTokens(res), 'Vary contains Origin').toContain('origin');
    expect(values(res, 'access-control-allow-credentials'), 'no credentials').toEqual([]);
  });

  test('member-checkin: the same POST with no Origin → 401 unauthorized, and on hosted no ACAO (AC-4 parity)', async ({ request }) => {
    origin();
    const res = await request.fetch(`${supabaseUrl()}/functions/v1/member-checkin`, {
      method: 'POST',
      headers: { apikey: anonKey(), 'content-type': 'application/json' },
      data: '{}',
    });
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ ok: false, code: 'unauthorized' });
    if (!LOCAL) expect(values(res, 'access-control-allow-origin'), 'no ACAO without an Origin').toEqual([]);
    expect(values(res, 'access-control-allow-credentials'), 'no credentials').toEqual([]);
  });
});
