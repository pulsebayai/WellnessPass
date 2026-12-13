// 07-A step A12b (owner ruling 13 Dec 14:03 IST, reviewer #4; spec ec54e2d API "Audit read" review fixes; D-30):
// the client component `AuditFilters` receives only `scope.kind`, `category`, `from`, `to` and `error` (plus its
// display props), never a center id. The server page alone holds the active center. A client component's props and
// its element key are serialised into the RSC payload, so both are checked.
// Harness: the server page `app/console/audit/page.tsx` is called as an async function with `requireConsoleAccess`
// and `supabaseServer` mocked (no network); the returned element tree is walked through `props.children` to the
// `AuditFilters` element. Expected RED today: the page passes `query` with `scope.centerId` (and puts the center id
// into the element key).
// Fixture-style ids and names only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/console/audit',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

const CENTER_ID = '10000000-0000-4000-8000-0000000000a4';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

type Role = 'platform_admin' | 'center_admin';
const accessState: { role: Role; activeCenter: { id: string; name: string } | null } = {
  role: 'center_admin',
  activeCenter: { id: CENTER_ID, name: 'E2E Center' },
};

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireConsoleAccess: vi.fn(async () => ({ ...accessState, centers: [] })),
}));

/** Permissive fake: centers → timezone row; console_audit_events → no rows. Every builder method returns the builder. */
function fakeSupabase() {
  return {
    from(table: string) {
      const reply =
        table === 'centers' ? { data: { timezone: 'Asia/Kolkata' }, error: null } : { data: [], error: null };
      const settled = Promise.resolve(reply);
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') return settled.then.bind(settled);
            if (prop === 'maybeSingle' || prop === 'single') return () => settled;
            return () => builder;
          },
        },
      );
      return builder;
    },
  };
}
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: vi.fn(async () => fakeSupabase()) }));

import { AuditFilters } from '@/components/console/AuditFilters';

const PAGE_MODULE: string = '@/app/console/audit/page';
type PageFn = (p: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactElement>;
async function page(): Promise<PageFn> {
  return ((await import(/* @vite-ignore */ PAGE_MODULE)) as { default: PageFn }).default;
}

/** Finds every element of `type` in the tree (walks props.children of the returned elements). */
function findAll(node: ReactNode, type: unknown, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const n of node) findAll(n as ReactNode, type, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  if (node.type === type) out.push(node);
  findAll((node.props as { children?: ReactNode }).children, type, out);
  return out;
}

/** Every object key in a JSON-like value (recursive). */
function keysOf(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) for (const x of v) keysOf(x, out);
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      keysOf(x, out);
    }
  }
  return out;
}

const CASES: Array<{ role: Role; params: Record<string, string>; what: string }> = [
  { role: 'center_admin', params: {}, what: 'CA, first page' },
  { role: 'center_admin', params: { category: 'credit', from: '2026-12-01', to: '2026-12-12' }, what: 'CA, filters set' },
  { role: 'center_admin', params: { before: '2026-12-12T04:45:00.123456+00:00_4217' }, what: 'CA, older page' },
  { role: 'platform_admin', params: {}, what: 'PA, active center scope' },
  { role: 'platform_admin', params: { scope: 'platform', category: 'center' }, what: 'PA, Platform scope' },
];

describe('A12b #4: AuditFilters (client) props and key carry no center id', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  for (const c of CASES) {
    it(`${c.what}: the AuditFilters element holds no center UUID and no centerId key`, async () => {
      accessState.role = c.role;
      accessState.activeCenter = { id: CENTER_ID, name: 'E2E Center' };
      const AuditPage = await page();
      const tree = await AuditPage({ searchParams: Promise.resolve(c.params) });
      const found = findAll(tree, AuditFilters);
      expect(found, 'the page renders exactly one AuditFilters').toHaveLength(1);
      const el = found[0]!;
      const props = JSON.stringify(el.props);
      expect(props, 'props carry the active center UUID').not.toContain(CENTER_ID);
      expect(props.match(UUID), 'props carry no UUID at all').toBeNull();
      expect(keysOf(el.props), 'no centerId key in the props').not.toContain('centerId');
      expect(String(el.key ?? ''), 'the element key (serialised into the RSC payload) carries no center UUID').not.toContain(CENTER_ID);
      // A platform admin's Scope select still names the active center (its option text is the center name).
      if (c.role === 'platform_admin') expect(props, 'the center name is still passed for the Scope option').toContain('E2E Center');
    });
  }
});
