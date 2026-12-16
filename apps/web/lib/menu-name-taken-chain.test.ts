// 08-B reviewer N-1 (plan.md "reviewer · 08-B B11"; spec-08b AC-B6 + API §2 (`name_taken` 409 `{itemId}` of the
// clashing item), API §5 (`MenuActionResult`); ux-08b §3d (`name_taken` → the §3a duplicate copy for the clashing item)).
// The whole server path the Add / Rename dialog depends on: the real `addMenuItem` / `renameMenuItem` server actions
// (`app/console/actions.ts`) over the real `consoleAdmin` (`lib/supabase-server.ts`). Only admission
// (`requireConsoleAccess`), the cookie session (`@supabase/ssr`, `next/headers`) and `fetch` (the console-admin answer)
// are stubbed. The dialog reads `itemId` from the failure (`MenuItemDialog`, `'itemId' in r`), so the id must survive
// both layers; a non-UUID id is dropped.
// Red before the N-1 fix: `consoleAdmin` copies only currentRole / membershipId / orderId / balance onto the failure, so
// the actions return `{ok:false, code:'name_taken'}` without `itemId` (assertion diff).
// Test data: fixture-style UUIDs, "E2E …" names; no phone, no PIN, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-for-tests';
});

const CENTER = { id: '10000000-0000-4000-8000-0000000000c1', name: 'E2E Center', slug: 'e2e-center' };

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
}));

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

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./access')>()),
  requireConsoleAccess: vi.fn(),
}));

import * as access from '@/lib/access';
import { addMenuItem, renameMenuItem } from '../app/console/actions';

const KEY = '20000000-0000-4000-8000-0000000000d1';
const ITEM = '70000000-0000-4000-8000-0000000000d1';
const CLASH = '70000000-0000-4000-8000-0000000000d2';

let fetchMock: ReturnType<typeof vi.fn>;
function answer(status: number, body: unknown) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(access.requireConsoleAccess).mockResolvedValue({
    userId: '00000000-0000-4000-8000-000000000003',
    displayName: 'E2E Admin',
    role: 'center_admin',
    centers: [CENTER],
    activeCenter: CENTER,
    staleCenter: false,
  } as never);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const add = () => addMenuItem({ idempotencyKey: KEY, centerId: CENTER.id, kind: 'tea_flavor', label: 'E2E Mango' });
const rename = () =>
  renameMenuItem({ idempotencyKey: KEY, centerId: CENTER.id, itemId: ITEM, expectedLabel: 'E2E Lemon', label: 'E2E Mango' });

describe('name_taken {itemId} reaches the dialog through the server action (N-1)', () => {
  it('addMenuItem: console-admin 409 name_taken {itemId: <uuid>} → {ok:false, code:"name_taken", itemId}', async () => {
    answer(409, { ok: false, code: 'name_taken', itemId: CLASH });
    await expect(add()).resolves.toEqual({ ok: false, code: 'name_taken', itemId: CLASH });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renameMenuItem: console-admin 409 name_taken {itemId: <uuid>} → {ok:false, code:"name_taken", itemId}', async () => {
    answer(409, { ok: false, code: 'name_taken', itemId: CLASH });
    await expect(rename()).resolves.toEqual({ ok: false, code: 'name_taken', itemId: CLASH });
  });

  it('a non-UUID itemId is dropped → {ok:false, code:"name_taken"} (pin)', async () => {
    answer(409, { ok: false, code: 'name_taken', itemId: 'E2E not an id' });
    await expect(add()).resolves.toEqual({ ok: false, code: 'name_taken' });
  });
});
