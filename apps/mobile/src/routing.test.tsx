// 02 step 1 — characterization of 01's launch routing in src/app/index.tsx (expected GREEN on 01 code).
// Lives outside src/app because Expo Router treats every file under app/ as a route.
// The Supabase fake is table-keyed and column-agnostic on purpose: step 14 changes the query shape
// (profiles + my_role_assignments in parallel) and these cases must stay green unchanged.
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import Index from './app/index';

type TableResult = { rows?: unknown[]; error?: { message: string } | null };
type FakeDb = {
  session: unknown;
  tables: Record<string, TableResult>;
  calls: string[];
};

jest.mock('./lib/supabase', () => {
  const db: FakeDb = { session: null, tables: {}, calls: [] };
  const result = (table: string, single: boolean) => {
    const t = db.tables[table] ?? { rows: [] };
    if (t.error) return { data: null, error: t.error };
    const rows = t.rows ?? [];
    return { data: single ? (rows[0] ?? null) : rows, error: null };
  };
  // Any query-builder method returns the chain; awaiting it yields the rows, maybeSingle/single the first row.
  const chain = (table: string): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
              Promise.resolve(result(table, false)).then(resolve, reject);
          }
          if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(result(table, true));
          return () => chain(table);
        },
      },
    );
  const supabase = {
    from: jest.fn((table: string) => {
      db.calls.push(table);
      return chain(table);
    }),
    auth: {
      getSession: jest.fn(async () => ({ data: { session: db.session }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
      setSession: jest.fn(async () => ({ data: {}, error: null })),
    },
  };
  return { supabase, SUPABASE_URL: 'http://fake.test', SUPABASE_ANON_KEY: 'anon', mockDb: db };
});
jest.mock('./lib/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('./lib/useOnline', () => ({ useOnline: jest.fn(() => true) }));

const { mockDb, supabase } = jest.requireMock('./lib/supabase') as {
  mockDb: FakeDb;
  supabase: { from: jest.Mock; auth: { signOut: jest.Mock } };
};

const SESSION = { access_token: 'at', refresh_token: 'rt', user: { id: '00000000-0000-4000-8000-000000000001' } };
const MEMBER_PROFILE = { display_name: 'E2E Member', app_role: 'member' };
const profileCalls = () => mockDb.calls.filter((t) => t === 'profiles').length;

beforeEach(() => {
  jest.clearAllMocks();
  mockDb.session = null;
  mockDb.calls = [];
  mockDb.tables = { profiles: { rows: [MEMBER_PROFILE] }, my_role_assignments: { rows: [] } };
});

describe('launch routing (01 characterization)', () => {
  it('signed out → SignInScreen', async () => {
    await render(<Index />);
    expect(await screen.findByLabelText('Phone number')).toBeOnTheScreen();
    expect(screen.getByLabelText('PIN')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeOnTheScreen();
  });

  it('member profile → Member home with "E2E Member"', async () => {
    mockDb.session = SESSION;
    await render(<Index />);
    expect(await screen.findByText(/E2E Member/)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(screen.queryByLabelText('Phone number')).toBeNull();
    expect(screen.queryByText("We couldn't load your account.")).toBeNull();
  });

  it('profile load error → LoadingScreen error with "Try again" and "Sign out"; Try again re-queries', async () => {
    mockDb.session = SESSION;
    mockDb.tables.profiles = { error: { message: 'network down' } };
    await render(<Index />);
    expect(await screen.findByText("We couldn't load your account.")).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();

    // The next read succeeds: Try again must query profiles again and land on Member home.
    const before = profileCalls();
    mockDb.tables.profiles = { rows: [MEMBER_PROFILE] };
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(profileCalls()).toBeGreaterThan(before));
    expect(await screen.findByText(/E2E Member/)).toBeOnTheScreen();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });
});
