// AC-13: read-only smoke, safe for prod. Never writes data, never signs in.
import { expect, test } from '@playwright/test';
import { collectConsoleErrors } from './helpers';

test('@smoke app is up and /login renders without console errors', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  const res = await page.goto('/login');
  expect(res?.status()).toBeLessThan(400);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('@smoke signed-out /console redirects to /login', async ({ page }) => {
  await page.goto('/console');
  await expect(page).toHaveURL(/\/login/);
});

test('@smoke security headers are present', async ({ request }) => {
  const res = await request.get('/login');
  const h = res.headers();
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['strict-transport-security']).toMatch(/max-age=\d+/);
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBeTruthy();
});

test('@smoke auth service health responds', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.get(`${url}/auth/v1/health`, { headers: { apikey: key! } });
  expect(res.status()).toBe(200);
});

// 03 step A15 (spec Test strategy → Smoke): read-only, no sign-in, safe for prod (`--grep @smoke --no-deps`).
test('@smoke signed-out /console/members redirects to /login', async ({ page }) => {
  await page.goto('/console/members');
  await expect(page).toHaveURL(/\/login/);
});

test('@smoke anon REST on member_roster, my_memberships, ledger_history → 401 / 42501, no rows', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  for (const view of ['member_roster', 'my_memberships', 'ledger_history']) {
    const res = await request.get(`${url}/rest/v1/${view}?select=*&limit=1`, { headers: { apikey: key! } });
    const body = await res.text();
    expect(res.status(), `${view}: status`).toBe(401);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      // not JSON: checked below
    }
    expect(Array.isArray(parsed), `${view}: no rows returned`).toBe(false);
    expect((parsed as { code?: string } | null)?.code, `${view}: permission denied (42501)`).toBe('42501');
  }
});

// 04 step A14 (spec Test strategy §1 → Smoke; plan H-5): read-only, no sign-in, safe for prod (`--grep @smoke --no-deps`).
// Red at the test commit: /c/smoke-check → 404 (no landing yet). The /c/BAD_ 404 is paired with the 200 case (it holds
// before the page exists).
test('@smoke /c/smoke-check renders, /c/BAD_ 404', async ({ page, request }) => {
  const res = await page.goto('/c/smoke-check');
  expect(res?.status(), '/c/smoke-check status').toBe(200);
  expect(new URL(page.url()).pathname, 'no redirect to sign-in').toBe('/c/smoke-check');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Wellness Pass');
  await expect(page.getByText('To check in, open the Wellness Pass app and tap Check in.')).toBeVisible();
  const bad = await request.get('/c/BAD_');
  expect(bad.status(), '/c/BAD_ status').toBe(404);
});

// 04 W1b (after A9 + A11): red at its test commit only if the 04 relations or member-checkin are missing; expected
// GREEN on A5/A9 code (exact 401/42501, never PGRST205; 401 before any DB call, owner ruling (5), 6 Dec).
test('@smoke anon REST on my_visits, visits, orders, menu_items → 401 / 42501, no rows', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  for (const rel of ['my_visits', 'visits', 'orders', 'menu_items']) {
    const res = await request.get(`${url}/rest/v1/${rel}?select=*&limit=1`, { headers: { apikey: key! } });
    const body = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      // not JSON: checked below
    }
    const code = (parsed as { code?: string } | null)?.code;
    expect(code, `${rel}: relation exists (not PGRST205)`).not.toBe('PGRST205');
    expect(res.status(), `${rel}: status`).toBe(401);
    expect(Array.isArray(parsed), `${rel}: no rows returned`).toBe(false);
    expect(code, `${rel}: permission denied (42501)`).toBe('42501');
  }
});

// Owner plan-gate ruling (5), 6 Dec: refused at the Bearer shape check before any GoTrue or DB call, so prod-safe.
test('@smoke POST member-checkin without bearer → 401', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.post(`${url}/functions/v1/member-checkin`, {
    headers: { apikey: key!, 'content-type': 'application/json' },
    data: {},
  });
  expect(res.status(), 'member-checkin without Authorization: status').toBe(401);
  expect(await res.json(), 'unauthorized body').toEqual({ ok: false, code: 'unauthorized' });
});

// 05 step A6 (spec Test strategy §1 → Smoke; plan H-5, Owner decision 6): read-only, no sign-in, safe for prod
// (`--grep @smoke --no-deps`). Red at the test commit: PGRST205 (the views do not exist before 05 M1 part 3).
test('@smoke anon REST on staff_queue, staff_unserved_visits → 401 / 42501, no rows', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  for (const rel of ['staff_queue', 'staff_unserved_visits']) {
    const res = await request.get(`${url}/rest/v1/${rel}?select=*&limit=1`, { headers: { apikey: key! } });
    const body = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      // not JSON: checked below
    }
    const code = (parsed as { code?: string } | null)?.code;
    expect(code, `${rel}: relation exists (not PGRST205)`).not.toBe('PGRST205');
    expect(res.status(), `${rel}: status`).toBe(401);
    expect(Array.isArray(parsed), `${rel}: no rows returned`).toBe(false);
    expect(code, `${rel}: permission denied (42501)`).toBe('42501');
  }
});

// 05 step A7 (spec Test strategy §1 → Smoke; plan H-5, Owner decision 6, tester A-7): read-only, no sign-in, safe for
// prod (`--grep @smoke --no-deps`). Red at the test commit: PGRST205 (platform_settings does not exist before 05 A7).
test('@smoke anon REST on platform_settings → 401 / 42501, no rows', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const rel = 'platform_settings';
  const res = await request.get(
    `${url}/rest/v1/${rel}?select=staff_poll_interval_ms,tv_poll_interval_ms,tv_served_linger_s&limit=1`,
    { headers: { apikey: key! } },
  );
  const body = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(body);
  } catch {
    // not JSON: checked below
  }
  const code = (parsed as { code?: string } | null)?.code;
  expect(code, `${rel}: relation exists (not PGRST205)`).not.toBe('PGRST205');
  expect(res.status(), `${rel}: status`).toBe(401);
  expect(Array.isArray(parsed), `${rel}: no rows returned`).toBe(false);
  expect(code, `${rel}: permission denied (42501)`).toBe('42501');
});

// 05 step A15 (spec Test strategy §1 → Smoke; plan H-5, Owner decision 6, approved 9 Dec): refused at the Bearer shape
// check before any GoTrue or DB call, so prod-safe (`--grep @smoke --no-deps`). Red at the test commit: queue-action is
// not deployed/served yet, so the status is not 401.
test('@smoke POST queue-action without bearer → 401', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.post(`${url}/functions/v1/queue-action`, {
    headers: { apikey: key!, 'content-type': 'application/json' },
    data: {},
  });
  expect(res.status(), 'queue-action without Authorization: status').toBe(401);
  expect(await res.json(), 'unauthorized body').toEqual({ ok: false, code: 'unauthorized' });
  // The function sets no CORS header; the LOCAL stack's gateway adds `*` itself, so this check runs on hosted targets
  // only (dev/staging/prod), the same split as supabase/tests/functions/queue-action.test.ts (`if (!LOCAL)`).
  const localStack = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url!);
  if (!localStack) {
    expect(res.headers()['access-control-allow-origin'], 'no CORS header').toBeUndefined();
  }
});

// 05 step A15 (plan A15 pw smoke append; Owner decision 6): anon RPCs on the service-role-only functions are refused
// and return no rows; read-only and prod-safe (anon holds no EXECUTE, so nothing runs). Expected green on arrival
// (admin_set_platform_settings: A7): a guard, not the A15 red. Refused = an error status with a PostgREST error body
// (42501 permission denied, or PGRST202 if the schema cache hides a function anon cannot execute), never a 2xx and
// never an array of rows.
// 06 step 2 (existing-test change #4, owner O-11): split. tv_board left this test (06-M1 gives anon EXECUTE, D-60; its
// rows are the next test); the admin_set_platform_settings call and every assertion on it are unchanged.
test('@smoke anon rpc/admin_set_platform_settings → refused, nothing executed', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const calls: [string, Record<string, unknown>][] = [
    ['admin_set_platform_settings', {
      p_actor: '00000000-0000-4000-8000-000000000000', p_request_id: '00000000-0000-4000-8000-000000000001',
      p_request_hash: '0'.repeat(64), p_staff_poll_interval_ms: 2000, p_tv_poll_interval_ms: 2000, p_tv_served_linger_s: 60,
    }],
  ];
  for (const [fn, args] of calls) {
    const res = await request.post(`${url}/rest/v1/rpc/${fn}`, {
      headers: { apikey: key!, 'content-type': 'application/json' },
      data: args,
    });
    const body = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      // not JSON: checked below
    }
    expect(res.status(), `${fn}: refused (error status)`).toBeGreaterThanOrEqual(400);
    expect(res.status(), `${fn}: refused by the API, not a server error`).toBeLessThan(500);
    expect(Array.isArray(parsed), `${fn}: no rows returned`).toBe(false);
    expect(['42501', 'PGRST202'], `${fn}: permission denied`).toContain((parsed as { code?: string } | null)?.code);
  }
});

// 06 step 2 (existing-test change #4, owner O-11; AC-2, D-60; spec Test strategy §3 #4): the TV's anon read path.
// Read-only and prod-safe: no sign-in, no service key, an unknown slug (no data), and e2e-center (a fixture center on
// dev/PR, unknown on prod). Red before 06-M1: the first assertion (anon has no EXECUTE: 401 / 42501).
const TV_ROW_KEYS = ['kind', 'queued_at', 'state', 'state_changed_at', 'token_no'];
const NON_TV_COLUMNS = ['id', 'visit_id', 'center_id', 'membership_id', 'member_name', 'display_name', 'phone', 'balance', 'label'];

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

test('@smoke anon rpc/tv_board: 200 [] for an unknown slug with the TV columns; non-TV columns refused', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const headers = { apikey: key!, 'content-type': 'application/json' };

  // the TV's exact request: unknown slug, select=token_no,kind,state → 200 []
  const tv = await request.post(`${url}/rest/v1/rpc/tv_board?select=token_no,kind,state`, {
    headers,
    data: { p_center_slug: 'zz-smoke-06' },
  });
  const tvBody = await tv.text();
  expect(tv.status(), `06 anon tv_board read path not built (got ${tv.status()} ${tvBody.slice(0, 200)})`).toBe(200);
  expect(parseJson(tvBody), 'unknown slug: an empty array').toEqual([]);

  // no select, e2e-center → 200 and an array whose rows (if any) have exactly the tv_board columns.
  // Usually VACUOUS for the row keys: e2e-center rarely has orders today, and a smoke test never writes data to make
  // one (prod-safe, read-only; on prod e2e-center is unknown, so always 0 rows). What this part proves on its own: anon
  // gets 200 and a JSON array without a select. The row shape is proven elsewhere: pgTAP 0038 (tv_board result columns
  // exactly token_no, kind, state, queued_at, state_changed_at), pgTAP 0040 (anon tv_board = owner rows on a seeded
  // center) and tv-real.spec.ts "AC-13 privacy on the wire" (the TV's own responses carry rows, ≥ 2, keys checked).
  // The row count is recorded as an annotation, so a report shows whether the key loop checked anything.
  const all = await request.post(`${url}/rest/v1/rpc/tv_board`, { headers, data: { p_center_slug: 'e2e-center' } });
  const allParsed = parseJson(await all.text());
  expect(all.status(), 'e2e-center without select: status').toBe(200);
  expect(Array.isArray(allParsed), 'e2e-center without select: an array').toBe(true);
  const allRows = allParsed as Record<string, unknown>[];
  test.info().annotations.push({
    type: 'tv_board row keys',
    description:
      allRows.length === 0
        ? 'vacuous: e2e-center returned 0 rows, so no row keys were checked here (row shape: pgTAP 0038, 0040; tv-real.spec.ts AC-13)'
        : `checked ${allRows.length} row(s) of e2e-center`,
  });
  for (const row of allRows) {
    expect(Object.keys(row).sort(), 'row keys exactly token_no, kind, state, queued_at, state_changed_at').toEqual(TV_ROW_KEYS);
  }

  // a non-TV column in select → refused by the API (4xx), never rows
  for (const c of NON_TV_COLUMNS) {
    const res = await request.post(`${url}/rest/v1/rpc/tv_board?select=${c}`, {
      headers,
      data: { p_center_slug: 'zz-smoke-06' },
    });
    const parsed = parseJson(await res.text());
    expect(res.status(), `select=${c}: refused (error status)`).toBeGreaterThanOrEqual(400);
    expect(res.status(), `select=${c}: refused by the API, not a server error`).toBeLessThan(500);
    expect(Array.isArray(parsed), `select=${c}: no rows returned`).toBe(false);
  }
});

test('@smoke anon rpc/tv_settings → 200, one integer 1000–30000', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.post(`${url}/rest/v1/rpc/tv_settings`, {
    headers: { apikey: key!, 'content-type': 'application/json' },
    data: {},
  });
  const body = await res.text();
  expect(res.status(), `06 anon tv_settings read path not built (got ${res.status()} ${body.slice(0, 200)})`).toBe(200);
  const v = parseJson(body);
  expect(typeof v, 'one JSON number').toBe('number');
  expect(Number.isInteger(v), 'an integer').toBe(true);
  expect(v as number, 'at least 1000 ms').toBeGreaterThanOrEqual(1000);
  expect(v as number, 'at most 30000 ms').toBeLessThanOrEqual(30000);
});

// 07 step A5 (spec Test strategy §3a "Smoke"; architecture.md Release policy 3, prod smoke from 07; tester T-b, owner
// 12 Dec): read-only, no sign-in, safe for prod (`--grep @smoke --no-deps`). anon reads neither the audit table nor the
// console view. Red at the test commit: console_audit_events → PGRST205 (the view does not exist before 07-M3);
// audit_events is green on arrival (anon has held nothing on it since 02): a regression guard.
test('@smoke anon REST on audit_events, console_audit_events → 401 / 42501, no rows', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  for (const [rel, select] of [
    ['audit_events', 'id'],
    ['audit_events', '*'],
    ['console_audit_events', '*'],
  ] as const) {
    const res = await request.get(`${url}/rest/v1/${rel}?select=${select}&limit=1`, { headers: { apikey: key! } });
    const parsed = parseJson(await res.text());
    const code = (parsed as { code?: string } | null)?.code;
    expect(code, `${rel} select=${select}: relation exists (not PGRST205)`).not.toBe('PGRST205');
    expect(res.status(), `${rel} select=${select}: status`).toBe(401);
    expect(Array.isArray(parsed), `${rel} select=${select}: no rows returned`).toBe(false);
    expect(code, `${rel} select=${select}: permission denied (42501)`).toBe('42501');
  }
});

// 07 step A5 (same rows): anon RPC on the service-role-only adjustment writer is refused and executes nothing (anon
// holds no EXECUTE; the arguments are dummy UUIDs, so even a granted call would find no membership). Green on arrival
// (admin_adjust_credits: A3): a regression guard.
test('@smoke anon rpc/admin_adjust_credits → refused, nothing executed', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.post(`${url}/rest/v1/rpc/admin_adjust_credits`, {
    headers: { apikey: key!, 'content-type': 'application/json' },
    data: {
      p_actor: '00000000-0000-4000-8000-000000000000', p_request_id: '00000000-0000-4000-8000-000000000001',
      p_request_hash: '0'.repeat(64), p_center_id: '00000000-0000-4000-8000-000000000002',
      p_membership_id: '00000000-0000-4000-8000-000000000003', p_quantity: 1, p_reason: 'smoke check',
      p_visit_id: null,
    },
  });
  const parsed = parseJson(await res.text());
  expect(res.status(), 'admin_adjust_credits: refused (error status)').toBeGreaterThanOrEqual(400);
  expect(res.status(), 'admin_adjust_credits: refused by the API, not a server error').toBeLessThan(500);
  expect(Array.isArray(parsed), 'admin_adjust_credits: no rows returned').toBe(false);
  expect(['42501', 'PGRST202'], 'admin_adjust_credits: permission denied').toContain((parsed as { code?: string } | null)?.code);
});

// 07 step A5 (tester T-b, owner 12 Dec): a token-less console-admin `ledger.adjust` is refused at the Bearer shape check
// before any GoTrue or DB call (A-35), so prod-safe. Green on arrival (console-admin since 02, `ledger.adjust` since A3):
// a regression guard.
test('@smoke POST console-admin ledger.adjust without bearer → 401 unauthorized', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.post(`${url}/functions/v1/console-admin`, {
    headers: { apikey: key!, 'content-type': 'application/json' },
    data: { action: 'ledger.adjust' },
  });
  expect(res.status(), 'console-admin without Authorization: status').toBe(401);
  expect(await res.json(), 'unauthorized body').toEqual({ ok: false, code: 'unauthorized' });
});

// 07-B step B5 (T-B9, approved owner 15 Dec 14:56; spec-07b Test strategy §3a "Smoke"; architecture.md Release policy
// 3, prod smoke from 07-B): anon RPC on the service-role-only guest writer is refused and executes nothing. Read-only and
// prod-safe: no sign-in, no service key; anon holds no EXECUTE (revoked since B3), and the arguments are dummy UUIDs
// with null menu ids, so even a granted call would be refused before any write. Refused = 401/403/404 with a PostgREST
// error body (42501 permission denied, or PGRST202 if the schema cache hides a function anon cannot execute), never a
// 2xx and never rows. Green on arrival (queue_create_guest_visit: B3): a regression guard, not B5's red.
test('@smoke anon rpc/queue_create_guest_visit is refused, nothing executed', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.post(`${url}/rest/v1/rpc/queue_create_guest_visit`, {
    headers: { apikey: key!, 'content-type': 'application/json' },
    data: {
      p_actor: '00000000-0000-4000-8000-000000000000', p_request_id: '00000000-0000-4000-8000-000000000001',
      p_request_hash: '0'.repeat(64), p_center_id: '00000000-0000-4000-8000-000000000002',
      p_tea_flavor_id: null, p_surprise: false, p_temperature_id: null, p_shake_id: null,
    },
  });
  const parsed = parseJson(await res.text());
  expect([401, 403, 404], `queue_create_guest_visit: refused (401/403/404, got ${res.status()})`).toContain(res.status());
  expect(Array.isArray(parsed), 'queue_create_guest_visit: no rows returned').toBe(false);
  expect((parsed as { ok?: unknown } | null)?.ok, 'queue_create_guest_visit: no function body returned').toBeUndefined();
  expect(['42501', 'PGRST202'], 'queue_create_guest_visit: permission denied').toContain((parsed as { code?: string } | null)?.code);
});

// 08-A A10 (spec-08a.md Test strategy §7): read-only, no sign-in, safe for prod (`--grep @smoke --no-deps`).
// Pins, green on arrival: proxy.ts already sends every signed-out /console/* request to /login, so nothing runs past the
// proxy. Recorded as pins in the A10 red run, not as red tests.
test('@smoke signed-out GET /console/queue/live → redirect to /login (or 401), no rows', async ({ request }) => {
  const res = await request.get('/console/queue/live?center=00000000-0000-4000-8000-000000000000', { maxRedirects: 0 });
  const status = res.status();
  expect(status, 'never 200').not.toBe(200);
  if (status === 401) {
    expect(await res.json()).toEqual({ ok: false, code: 'unauthorized' });
  } else {
    expect([302, 303, 307, 308], `redirect (got ${status})`).toContain(status);
    expect(new URL(res.headers()['location'] ?? '', 'http://x').pathname, 'redirect target').toBe('/login');
  }
  const body = await res.text();
  expect(body, 'no tea key').not.toContain('"tea"');
  expect(body, 'no shake key').not.toContain('"shake"');
});

test('@smoke signed-out /console/queue, /console/queue/counts, /console/settings redirect to /login', async ({ page }) => {
  for (const path of ['/console/queue', '/console/queue/counts', '/console/settings']) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login(\?|$)/);
  }
});

// 08-B W2 (spec-08b Test strategy §7; architecture.md Release policy 3, prod smoke from 08-B): anon RPC on the four
// service-role-only menu writers is refused and executes nothing. Read-only and prod-safe: no sign-in, no service key;
// anon holds no EXECUTE (M 1701 revokes it), and the arguments are nil-style dummy UUIDs, so even a granted call would
// be refused before any write. Refused = 401/403/404 with a PostgREST error body (42501 permission denied, or PGRST202
// if the schema cache hides a function anon cannot execute), never a 2xx and never rows. Green on arrival (pins, B3 is
// built): recorded in the W2 red run as pins, not as red tests.
const NIL = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MENU_RPCS: ReadonlyArray<[string, Record<string, unknown>]> = [
  ['admin_add_menu_item', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_center_id: NIL(2), p_kind: 'tea_flavor', p_label: 'Smoke' }],
  ['admin_rename_menu_item', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_center_id: NIL(2), p_item_id: NIL(3), p_expected_label: 'Smoke', p_label: 'Smoke 2' }],
  ['admin_set_menu_item_active', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_center_id: NIL(2), p_item_id: NIL(3), p_active: false }],
  ['admin_reorder_menu_items', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_center_id: NIL(2), p_kind: 'tea_flavor', p_expected_ids: [NIL(3)], p_item_ids: [NIL(3)] }],
];
for (const [fn, args] of MENU_RPCS) {
  test(`@smoke anon rpc/${fn} is refused, nothing executed`, async ({ request }) => {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_ANON_KEY;
    test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
    const res = await request.post(`${url}/rest/v1/rpc/${fn}`, { headers: { apikey: key!, 'content-type': 'application/json' }, data: args });
    const parsed = parseJson(await res.text());
    expect([401, 403, 404], `${fn}: refused (401/403/404, got ${res.status()})`).toContain(res.status());
    expect(Array.isArray(parsed), `${fn}: no rows returned`).toBe(false);
    expect((parsed as { ok?: unknown } | null)?.ok, `${fn}: no function body returned`).toBeUndefined();
    expect(['42501', 'PGRST202'], `${fn}: permission denied`).toContain((parsed as { code?: string } | null)?.code);
  });
}

// 08-B W2 (spec-08b Test strategy §7): signed-out /console/menu → /login (proxy). Pin, green on arrival.
test('@smoke signed-out /console/menu redirects to /login', async ({ page }) => {
  await page.goto('/console/menu');
  await expect(page).toHaveURL(/\/login(\?|$)/);
});

// 09 W-TV (spec AC-6, Test strategy §1/§5; architecture.md Release policy 3, prod smoke from 09): the TV's center-name
// read. Read-only and prod-safe: no sign-in, no service key, an unknown slug (no data on any environment). After 09-M1
// (S2, already on the branch) these are green on arrival: listed in the W-TV red run as pins, not as red tests.
test('@smoke anon rpc/tv_center: 200 null for an unknown slug; an extra argument is refused', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const headers = { apikey: key!, 'content-type': 'application/json' };

  // the TV's exact request (apikey only, no Authorization): unknown slug → 200 and the body is JSON null
  const res = await request.post(`${url}/rest/v1/rpc/tv_center`, { headers, data: { p_center_slug: 'zz-smoke-09' } });
  const body = await res.text();
  expect(res.status(), `09 anon tv_center read path not built (got ${res.status()} ${body.slice(0, 200)})`).toBe(200);
  expect(body.trim(), 'unknown slug: the body is JSON null').toBe('null');

  // a second argument → no such function signature (PGRST202), refused by the API, never a name
  const extra = await request.post(`${url}/rest/v1/rpc/tv_center`, { headers, data: { p_center_slug: 'zz-smoke-09', p_other: 'x' } });
  const extraParsed = parseJson(await extra.text());
  expect(extra.status(), 'extra argument: refused (error status)').toBeGreaterThanOrEqual(400);
  expect(extra.status(), 'extra argument: refused by the API, not a server error').toBeLessThan(500);
  expect(typeof extraParsed, 'extra argument: no name returned').not.toBe('string');
  expect(extraParsed, 'extra argument: no null success body').not.toBeNull();
});

// 09 W-TV (spec AC-6 third row; plan P-7 [Uncertain]): `select=` on the scalar function. Kept as its own test so its
// result is visible on its own: if PostgREST answers 200 here, the tester reports it and the row is dropped only with
// the owner's OK (never edited to pass).
test('@smoke anon rpc/tv_center with select= on the scalar → refused', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const headers = { apikey: key!, 'content-type': 'application/json' };
  for (const c of ['name', 'slug', 'id', 'is_active']) {
    const res = await request.post(`${url}/rest/v1/rpc/tv_center?select=${c}`, { headers, data: { p_center_slug: 'zz-smoke-09' } });
    const text = await res.text();
    expect(res.status(), `select=${c}: refused (error status; got ${res.status()} ${text.slice(0, 120)})`).toBeGreaterThanOrEqual(400);
    expect(res.status(), `select=${c}: refused by the API, not a server error`).toBeLessThan(500);
  }
});

// 13 P2 (spec Test strategy §5; architecture flag 4, prod smoke from 13): signed-out requests to the check-in poster
// page and both poster routes are redirected to /login by the proxy, with no poster bytes. Read-only and prod-safe: no
// sign-in, no real center id (a nil-style UUID). Pins, green on arrival (the proxy already redirects every signed-out
// /console/* request); recorded in the P2 red run as pins, not as red tests.
const POSTER_SMOKE_ID = '00000000-0000-4000-8000-000000000000';
for (const path of ['/console/poster', `/console/poster/png?center=${POSTER_SMOKE_ID}`, `/console/poster/print?center=${POSTER_SMOKE_ID}`]) {
  test(`@smoke signed-out ${path.split('?')[0]} redirects to /login, no poster bytes`, async ({ request }) => {
    const res = await request.get(path, { maxRedirects: 0 });
    expect([302, 303, 307, 308], `${path}: redirect (got ${res.status()})`).toContain(res.status());
    expect(new URL(res.headers()['location'] ?? '', 'http://smoke.invalid').pathname, `${path}: Location → /login`).toBe('/login');
    const body = await res.body();
    expect(body.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), `${path}: no PNG signature`).toBe(false);
    const text = body.toString('utf8');
    expect(text.includes('WELLNESS PASS'), `${path}: no poster`).toBe(false);
    expect(text.includes('Check-in code for'), `${path}: no poster image`).toBe(false);
  });
}

// 12 S2 (spec Test strategy §8; owner decision 8 (a); architecture.md Release policy 3, prod smoke from 12): anon RPC on
// the four service-role-only platform-admin definers is refused and executes nothing. Read-only and prod-safe: no
// sign-in, no service key; anon holds no EXECUTE (12-M1 revokes it; before 12-M1 the functions do not exist, PGRST202),
// and the arguments are nil-style dummy UUIDs with a placeholder hash, so even a granted call would be refused before
// any write. Refused = 401/403/404 with a PostgREST error body (42501 or PGRST202), never a 2xx and never rows. Green on
// arrival by design (refused before and after 12-M1): listed in the S2 red run as pins, not as red tests.
const PLATFORM_ADMIN_RPCS: ReadonlyArray<[string, Record<string, unknown>]> = [
  ['admin_check_platform_admin_add', { p_actor: NIL(0) }],
  ['admin_add_platform_admin', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_reason: 'Smoke', p_display_name: 'Smoke', p_phone_e164: null, p_new_user_id: NIL(2), p_temp_pin_hash: null }],
  ['admin_remove_platform_admin', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_assignment_id: NIL(3), p_reason: 'Smoke' }],
  ['admin_reset_platform_admin_pin', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_user_id: NIL(2), p_temp_pin_hash: null, p_reason: 'Smoke' }],
];
for (const [fn, args] of PLATFORM_ADMIN_RPCS) {
  test(`@smoke anon rpc/${fn} is refused, nothing executed`, async ({ request }) => {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_ANON_KEY;
    test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
    const res = await request.post(`${url}/rest/v1/rpc/${fn}`, { headers: { apikey: key!, 'content-type': 'application/json' }, data: args });
    const parsed = parseJson(await res.text());
    expect([401, 403, 404], `${fn}: refused (401/403/404, got ${res.status()})`).toContain(res.status());
    expect(Array.isArray(parsed), `${fn}: no rows returned`).toBe(false);
    expect((parsed as { ok?: unknown } | null)?.ok, `${fn}: no function body returned`).toBeUndefined();
    expect(['42501', 'PGRST202'], `${fn}: permission denied`).toContain((parsed as { code?: string } | null)?.code);
  });
}

// 11 A6 (spec AC-29, Test strategy "Smoke"; architecture.md Release policy 3, prod smoke from 11): anon RPC on the two
// service-role-only queue writers 11 adds is refused and executes nothing. Read-only and prod-safe: no sign-in, no
// service key; anon holds no EXECUTE (11-M2 revokes it), and the arguments are nil-style dummy UUIDs, so even a granted
// call would answer not_found before any write. Refused = 401/403/404 with a PostgREST error body (42501 permission
// denied, or PGRST202 if the schema cache hides a function anon cannot execute or it does not exist yet), never a 2xx
// and never rows. Green on arrival (plan A6: a missing function is refused with PGRST202 just as a revoked one with
// 42501): listed in the A6 red run as pins, not as red tests.
const QUEUE_11_RPCS: ReadonlyArray<[string, Record<string, unknown>]> = [
  ['queue_start_order', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_order_id: NIL(2) }],
  ['queue_take_over_order', { p_actor: NIL(0), p_request_id: NIL(1), p_request_hash: '0'.repeat(64), p_order_id: NIL(2), p_expected_owner: NIL(3) }],
];
for (const [fn, args] of QUEUE_11_RPCS) {
  test(`@smoke anon rpc/${fn} is refused, nothing executed`, async ({ request }) => {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_ANON_KEY;
    test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
    const res = await request.post(`${url}/rest/v1/rpc/${fn}`, { headers: { apikey: key!, 'content-type': 'application/json' }, data: args });
    const parsed = parseJson(await res.text());
    expect([401, 403, 404], `${fn}: refused (401/403/404, got ${res.status()})`).toContain(res.status());
    expect(Array.isArray(parsed), `${fn}: no rows returned`).toBe(false);
    expect((parsed as { ok?: unknown } | null)?.ok, `${fn}: no function body returned`).toBeUndefined();
    expect(['42501', 'PGRST202'], `${fn}: permission denied`).toContain((parsed as { code?: string } | null)?.code);
  });
}

// 12 S2 (spec Test strategy §8, AC-18): a token-less console-admin `platform_admin.add` is refused at the Bearer shape
// check before any GoTrue or DB call (A-35), so prod-safe; no CORS header on hosted targets. Green on arrival (the
// Bearer check precedes the action lookup): a pin, not S2's red.
test('@smoke POST console-admin platform_admin.add without bearer → 401 unauthorized', async ({ request }) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  test.skip(!url || !key, 'SUPABASE_URL / SUPABASE_ANON_KEY not provided');
  const res = await request.post(`${url}/functions/v1/console-admin`, {
    headers: { apikey: key!, 'content-type': 'application/json' },
    data: { action: 'platform_admin.add' },
  });
  expect(res.status(), 'console-admin without Authorization: status').toBe(401);
  expect(await res.json(), 'unauthorized body').toEqual({ ok: false, code: 'unauthorized' });
  const localStack = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url!);
  if (!localStack) {
    expect(res.headers()['access-control-allow-origin'], 'no CORS header').toBeUndefined();
  }
});
