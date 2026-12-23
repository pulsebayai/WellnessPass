// 12 step S6 (plan.md S6 "tests first"; spec.md API §1 "Codes", API §2, Test strategy §6; FR-4; 08-B pattern
// `console-admin-menu-codes.test.ts`). `consoleAdmin()` in `apps/web/lib/supabase-server.ts` keeps an answer's `code`
// when it is in `ERROR_CODES` (@wp/domain), in `MENU_LOCAL_CODES` (08-B) **or** in `PLATFORM_ADMIN_LOCAL_CODES`
// (`apps/web/lib/platform-admins.ts`: `already_platform_admin`, `platform_admin_cap`, `last_platform_admin`,
// `cannot_reset_self`); every other unknown code (look-alikes included) still becomes `error`. Which actions may show
// these codes is `call()`'s rule in `app/console/actions.ts` (`console-actions-platform-admins.test.ts`).
// The real `consoleAdmin` runs: `@supabase/ssr` is mocked so the cookie session holds an access token, and `fetch` is
// stubbed with the console-admin answer (status and JSON body as API §1). No network.
// Red before S6's code: the four codes are mapped to `error` (assertion diff); look-alike, pass-through and body cases
// are pins that are green on arrival (listed in the handoff).
// Test data: fixture-style UUIDs, "E2E …" names, a +91 90000 5xxxx test phone; the PIN is a test value only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-for-tests';
});

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'e2e-access-token' } }, error: null })),
    },
  })),
}));

import { consoleAdmin } from '@/lib/supabase-server';

type Result = { ok: boolean; code?: string } & Record<string, unknown>;
// `platform_admin.*` is not in `ConsoleAction` before S6; the call goes through a local type so this file type-checks today.
const call = consoleAdmin as unknown as (action: string, body: Record<string, unknown>) => Promise<Result>;

const KEY = '20000000-0000-4000-8000-0000000012c6';
const USER = '00000000-0000-4000-8000-0000000012a1';
const ASSIGNMENT = '30000000-0000-4000-8000-0000000012a1';

const BODIES: Record<string, Record<string, unknown>> = {
  'platform_admin.add': { idempotencyKey: KEY, displayName: 'E2E Tmp Admin', phone: '+919000050121', tempPin: '482915', reason: 'E2E second admin' },
  'platform_admin.remove': { idempotencyKey: KEY, assignmentId: ASSIGNMENT, reason: 'E2E left the network' },
  'platform_admin.reset_pin': { idempotencyKey: KEY, userId: USER, tempPin: '482915', reason: 'E2E forgot PIN' },
};
const PLATFORM_ACTIONS = Object.keys(BODIES);

let fetchMock: ReturnType<typeof vi.fn>;
function answer(status: number, body: unknown) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('consoleAdmin keeps the four web-local platform admin codes (PLATFORM_ADMIN_LOCAL_CODES, API §1)', () => {
  for (const [code, status, action] of [
    ['already_platform_admin', 409, 'platform_admin.add'],
    ['platform_admin_cap', 409, 'platform_admin.add'],
    ['last_platform_admin', 409, 'platform_admin.remove'],
    ['cannot_reset_self', 403, 'platform_admin.reset_pin'],
  ] as const) {
    it(`${code} (${status}, ${action}) is kept, not mapped to error`, async () => {
      answer(status, { ok: false, code });
      const r = await call(action, BODIES[action]!);
      expect(r).toEqual({ ok: false, code });
    });
  }
  for (const action of PLATFORM_ACTIONS) {
    for (const code of ['already_platform_admin', 'platform_admin_cap', 'last_platform_admin', 'cannot_reset_self']) {
      it(`${action}: ${code} is kept whatever the action (consoleAdmin is action-agnostic; call() narrows)`, async () => {
        answer(409, { ok: false, code });
        await expect(call(action, BODIES[action]!)).resolves.toMatchObject({ ok: false, code });
      });
    }
  }
});

describe('consoleAdmin keeps the reused codes the platform actions answer (pins)', () => {
  for (const [code, status, action] of [
    ['invalid_request', 400, 'platform_admin.add'],
    ['reason_required', 400, 'platform_admin.add'],
    ['invalid_phone', 400, 'platform_admin.add'],
    ['invalid_name', 400, 'platform_admin.add'],
    ['weak_pin', 400, 'platform_admin.reset_pin'],
    ['forbidden', 403, 'platform_admin.remove'],
    ['cannot_remove_self', 403, 'platform_admin.remove'],
    ['not_found', 404, 'platform_admin.reset_pin'],
    ['already_removed', 409, 'platform_admin.remove'],
    ['idempotency_conflict', 409, 'platform_admin.add'],
    ['account_conflict', 409, 'platform_admin.add'],
    ['rate_limited', 429, 'platform_admin.reset_pin'],
  ] as const) {
    it(`${code} (${status}, ${action}) is kept`, async () => {
      answer(status, { ok: false, code });
      await expect(call(action, BODIES[action]!)).resolves.toMatchObject({ ok: false, code });
    });
  }
});

describe('look-alikes of the platform codes still become error', () => {
  for (const code of [
    'platform_admin_caps',
    'Last_platform_admin',
    'LAST_PLATFORM_ADMIN',
    ' cannot_reset_self',
    'cannot_reset_self ',
    'already_platform_admins',
    'platform_admin',
    'platform_admin.cap',
  ]) {
    it(`${JSON.stringify(code)} → error`, async () => {
      answer(409, { ok: false, code });
      await expect(call('platform_admin.add', BODIES['platform_admin.add']!)).resolves.toEqual({ ok: false, code: 'error' });
    });
  }
  it('a non-string code → error', async () => {
    answer(409, { ok: false, code: ['last_platform_admin'] });
    await expect(call('platform_admin.remove', BODIES['platform_admin.remove']!)).resolves.toEqual({ ok: false, code: 'error' });
  });
});

describe('platform_admin.* calls go to console-admin unchanged (no centerId added)', () => {
  for (const action of PLATFORM_ACTIONS) {
    it(`${action}: POST to /functions/v1/console-admin with the body plus the action name`, async () => {
      answer(200, { ok: true, userId: USER, assignmentId: ASSIGNMENT, existingAccount: false });
      const r = await call(action, BODIES[action]!);
      expect(r).toMatchObject({ ok: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
      expect(url).toMatch(/\/functions\/v1\/console-admin$/);
      expect(init.method).toBe('POST');
      const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(sent).toEqual({ ...BODIES[action], action });
      expect(sent).not.toHaveProperty('centerId');
    });
  }
});
