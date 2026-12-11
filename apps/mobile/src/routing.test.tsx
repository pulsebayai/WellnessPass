// 02 step 1 — characterization of 01's launch routing in src/app/index.tsx (expected GREEN on 01 code).
// Lives outside src/app because Expo Router treats every file under app/ as a route.
// The Supabase fake is table-keyed and column-agnostic on purpose: step 14 changes the query shape
// (profiles + my_role_assignments in parallel) and these cases must stay green unchanged.
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import Index from './app/index';
// 02 step 14 additions (imports only added; the step-1 lines above are unchanged).
import { act } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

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

// ---------------------------------------------------------------------------------------------
// 02 step 14 — mobile mode + staff home (AC-28, AC-4c, AC-11 mobile, UX-AC-3, UX-AC-24 A, P-11).
// Additions only. These cases swap in a richer fake for `from` (records `.eq()` and applies it as a
// filter; `maybeSingle` on > 1 row errors like PostgREST) and make `signOut` emit SIGNED_OUT through
// `onAuthStateChange` like supabase-js. The original implementations are restored after each case.
// ---------------------------------------------------------------------------------------------
type Row = Record<string, unknown>;
const { useOnline } = jest.requireMock('./lib/useOnline') as { useOnline: jest.Mock };
const auth = (supabase as unknown as { auth: Record<string, jest.Mock> }).auth;
const originalFrom = supabase.from.getMockImplementation();
const originalOnAuth = auth.onAuthStateChange!.getMockImplementation();
const originalSignOut = auth.signOut!.getMockImplementation();

const USER_ID = SESSION.user.id;
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const assignment = (role: string, centerId: string | null, centerName: string | null, slug: string | null): Row => ({
  id: `ra-${role}-${slug ?? 'none'}`,
  role,
  center_id: centerId,
  center_name: centerName,
  center_slug: slug,
  center_location: null,
  center_timezone: centerId ? 'Asia/Kolkata' : null,
});
const STAFF_AT_A = assignment('staff', CENTER_A, 'E2E Center', 'e2e-center');
const ENDED = 'Your staff access has ended. Ask your center admin if this is wrong.';
const ACCESS_CHANGED = 'Your access changed. Please sign in again.';

let eqCalls: Array<[string, string, unknown]> = [];
let authCallback: ((event: string, session: unknown) => void) | null = null;
let appStateHandlers: Array<(s: AppStateStatus) => void> = [];

const richFrom = (table: string) => {
  mockDb.calls.push(table);
  const filters: Array<[string, unknown]> = [];
  const run = (single: boolean) => {
    const t = mockDb.tables[table] ?? { rows: [] };
    if (t.error) return { data: null, error: t.error };
    const rows = ((t.rows ?? []) as Row[]).filter((r) => filters.every(([c, v]) => !(c in r) || r[c] === v));
    if (!single) return { data: rows, error: null };
    if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
    return { data: rows[0] ?? null, error: null };
  };
  const chain: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(run(false)).then(resolve, reject);
        }
        if (prop === 'maybeSingle') return () => Promise.resolve(run(true));
        if (prop === 'single') {
          return () => {
            const r = run(true);
            return Promise.resolve(r.data === null && !r.error ? { data: null, error: { code: 'PGRST116', message: '0 rows' } } : r);
          };
        }
        if (prop === 'eq') {
          return (col: string, val: unknown) => {
            filters.push([col, val]);
            eqCalls.push([table, col, val]);
            return chain;
          };
        }
        return () => chain;
      },
    },
  );
  return chain;
};

const foreground = async () => {
  await act(async () => {
    appStateHandlers.forEach((h) => h('active'));
  });
};
const callsTo = (table: string) => mockDb.calls.filter((t) => t === table).length;
// 05 B5, owner-approved #17 (designer §2 translated by architect ruling F2 (a)): the staff branch of the home route
// renders the center chooser (two centers, nothing stored) or the Queue (one center) IN PLACE; "Your centers", the
// center cards and the Member view card are gone (Member view → the chooser row or More). Two-center fixture where
// the staff UI must render; the table-keyed fake answers `staff_queue` ([]) and `platform_settings` (no row → 2000).
const B5Q_CENTER_B_ROW = (): Row => assignment('staff', CENTER_B, 'E2E Center B', 'e2e-center-b');
const B5Q_CHOOSER = 'Choose your center';
const B5Q_INTRO = "Pick the center where you're working now. You can change it at any time.";
const b5qNothingStored = () => jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);

describe('mobile mode + staff home (02 step 14)', () => {
  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] },
      my_role_assignments: { rows: [STAFF_AT_A] },
    };
  });

  afterEach(() => {
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('staff assignment → Staff home listing E2E Center', async () => {
    // #17: two-center fixture → the chooser lists E2E Center.
    mockDb.tables.my_role_assignments = { rows: [STAFF_AT_A, B5Q_CENTER_B_ROW()] };
    b5qNothingStored();
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(screen.getByText(B5Q_INTRO)).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Staff')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center, Staff')).toBeOnTheScreen();
    expect(screen.queryByText(/Queues arrive soon/)).toBeNull();
    expect(screen.queryByText('No center yet')).toBeNull();
    expect(screen.queryByText('No center assigned')).toBeNull();
  });

  it('platform_admin-only → Member home', async () => {
    // app_role is a legacy 01 column (dropped in M4); kept here only so this guard is also green on 01 code.
    mockDb.tables.profiles = { rows: [{ id: USER_ID, display_name: 'E2E Platform Admin', app_role: 'member' }] };
    mockDb.tables.my_role_assignments = { rows: [assignment('platform_admin', null, null, null)] };
    await render(<Index />);
    expect(await screen.findByText('Hello, E2E Platform Admin')).toBeOnTheScreen();
    expect(screen.getByText('No center yet')).toBeOnTheScreen();
    // #17: neither the chooser nor the Queue.
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  it('AppState active re-reads profiles and my_role_assignments', async () => {
    await render(<Index />);
    await screen.findByTestId('queue-tab-tea'); // #17: one center → the Queue in place
    await waitFor(() => expect(callsTo('my_role_assignments')).toBeGreaterThan(0));
    const before = { p: callsTo('profiles'), r: callsTo('my_role_assignments') };
    await foreground();
    await waitFor(() => {
      expect(callsTo('profiles')).toBeGreaterThan(before.p);
      expect(callsTo('my_role_assignments')).toBeGreaterThan(before.r);
    });
  });

  it('assignments drop to none on foreground → Member home + "Your staff access has ended…" once', async () => {
    // #17: two-center fixture → the chooser first.
    mockDb.tables.my_role_assignments = { rows: [STAFF_AT_A, B5Q_CENTER_B_ROW()] };
    b5qNothingStored();
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();

    // Role removed (or the center deactivated: the view then returns no row, AC-4c) while signed in.
    mockDb.tables.my_role_assignments = { rows: [] };
    await foreground();
    expect(await screen.findByText(ENDED)).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Staff')).toBeOnTheScreen();
    expect(screen.getByText('No center yet')).toBeOnTheScreen();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();
    expect(screen.queryByLabelText('E2E Center, Staff')).toBeNull();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();

    // Another foreground does not duplicate it; once dismissed it does not come back in this run.
    await foreground();
    expect(screen.getAllByText(ENDED)).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(ENDED)).toBeNull();
    await foreground();
    await waitFor(() => expect(screen.getByText('No center yet')).toBeOnTheScreen());
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  it('own profile read returns 0 rows → signOut({scope:"local"}) and SignIn shows "Your access changed. Please sign in again."', async () => {
    mockDb.tables.profiles = { rows: [] }; // AC-16: temporary-PIN gate (or account gone) → every read is empty
    mockDb.tables.my_role_assignments = { rows: [] };
    await render(<Index />);
    expect(await screen.findByText(ACCESS_CHANGED)).toBeOnTheScreen();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(screen.getByLabelText('Phone number')).toBeOnTheScreen();
    expect(screen.queryByText("We couldn't load your account.")).toBeNull();
    expect(screen.queryByText(/^Hello,/)).toBeNull();
  });

  it('offline after load → last centers + "Offline: showing last known centers"', async () => {
    // #17: two-center fixture → the chooser rows.
    mockDb.tables.my_role_assignments = { rows: [STAFF_AT_A, B5Q_CENTER_B_ROW()] };
    b5qNothingStored();
    await render(<Index />);
    expect(await screen.findByLabelText('E2E Center, Staff')).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center B, Staff')).toBeOnTheScreen();

    // Connection lost: every read now fails; a foreground re-read must not drop the last loaded centers.
    mockDb.tables.profiles = { error: { message: 'Network request failed' } };
    mockDb.tables.my_role_assignments = { error: { message: 'Network request failed' } };
    useOnline.mockReturnValue(false);
    await screen.rerender(<Index />);
    await foreground();
    expect(await screen.findByText('Offline: showing last known centers')).toBeOnTheScreen();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center, Staff')).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center B, Staff')).toBeOnTheScreen();
    expect(screen.queryByText("We couldn't load your account.")).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('center admin whose RLS returns other profiles too → own profile read uses .eq("id", session.user.id) and Staff home renders', async () => {
    // P-11 guard: a CA can read their staff's profiles, so an unfiltered maybeSingle() gets 2 rows and errors.
    mockDb.tables.profiles = {
      rows: [
        { id: OTHER_ID, display_name: 'E2E Staff' },
        { id: USER_ID, display_name: 'E2E Admin' },
      ],
    };
    mockDb.tables.my_role_assignments = { rows: [assignment('center_admin', CENTER_A, 'E2E Center', 'e2e-center')] };
    await render(<Index />);
    // #17: one center (center admin) → the Queue in place; the console hint is in More (new copy, #9).
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(eqCalls).toContainEqual(['profiles', 'id', USER_ID]);
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByText('Manage staff and members on the web console.')).toBeOnTheScreen();
  });

  it('second center appears and disappears with the assignments (UX-AC-23, unit level)', async () => {
    mockDb.tables.my_role_assignments = { rows: [assignment('staff', CENTER_B, 'E2E Center B', 'e2e-center-b'), STAFF_AT_A] };
    b5qNothingStored(); // #17: two centers, nothing stored → the chooser rows
    await render(<Index />);
    expect(await screen.findByLabelText('E2E Center B, Staff')).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center, Staff')).toBeOnTheScreen();
    mockDb.tables.my_role_assignments = { rows: [STAFF_AT_A] };
    await foreground();
    await waitFor(() => expect(screen.queryByLabelText('E2E Center B, Staff')).toBeNull());
    // #17: one center left → the Queue for E2E Center in place.
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(screen.queryByText('E2E Center B')).toBeNull();
    expect(screen.queryByText(ENDED)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 02 step 30 follow-up (verifier step 14; UX-AC-24 / R9, AC-17): token refresh fails while signed in.
// Additions only. supabase-js clears the stored session and emits SIGNED_OUT itself when a refresh is
// rejected (refresh sessions revoked by a PIN reset); the app did not ask to sign out. Contract: an
// unsolicited SIGNED_OUT while a user was signed in → SignIn with the polite "Your access changed…" info;
// a sign-out the user asked for (Sign out button) → plain SignIn without it.
// ---------------------------------------------------------------------------------------------
describe('session no longer works: token refresh fails (02 step 30 follow-up, UX-AC-24 / R9)', () => {
  beforeEach(() => {
    authCallback = null;
    appStateHandlers = [];
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] },
      my_role_assignments: { rows: [STAFF_AT_A] },
    };
  });

  afterEach(() => {
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('foreground, refresh rejected → supabase emits SIGNED_OUT → SignIn with "Your access changed. Please sign in again.", no home', async () => {
    // #17: two-center fixture → the chooser.
    mockDb.tables.my_role_assignments = { rows: [STAFF_AT_A, B5Q_CENTER_B_ROW()] };
    b5qNothingStored();
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();

    // PIN reset revoked the refresh sessions: the expired access token makes reads fail, and supabase-js's
    // refresh on foreground is rejected, so it removes the stored session and emits SIGNED_OUT on its own.
    mockDb.tables.profiles = { error: { message: 'JWT expired' } };
    mockDb.tables.my_role_assignments = { error: { message: 'JWT expired' } };
    await foreground();
    await act(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
    });

    expect(await screen.findByText(ACCESS_CHANGED)).toBeOnTheScreen();
    expect(screen.getByLabelText('Phone number')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeOnTheScreen();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(screen.queryByText(/^Hello,/)).toBeNull();
    expect(screen.queryByText("We couldn't load your account.")).toBeNull();
  });

  it('guard: user taps Sign out → plain SignIn, no "Your access changed" info', async () => {
    // #17: two-center fixture → "Sign out" in the chooser header.
    mockDb.tables.my_role_assignments = { rows: [STAFF_AT_A, B5Q_CENTER_B_ROW()] };
    b5qNothingStored();
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByLabelText('Phone number')).toBeOnTheScreen();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(screen.queryByText(ACCESS_CHANGED)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 03 B5 — routing + Member view (AC-28, UX-AC-27, UX-AC-29; UX §9a, §9c, §9d). Additions only; every case above is
// unchanged (approved change #4: the table-keyed fakes already return [] for `my_memberships`, which no case above
// seeds). `index.tsx` reads `my_memberships` (through `lib/wallet.loadMemberships`, i.e. this fake) alongside the
// profile and the role assignments, with the same loadSeq / AppState / reconnect re-reads; member mode → wallet;
// staff mode stays the default on every launch, with a "Member view" card only when ≥ 1 membership is readable.
// The member-view flag lives in memory: nothing about it is written to the device.
// ---------------------------------------------------------------------------------------------
import { secureStorage } from './lib/secureStorage';

const B5_CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const membershipRow = (balance: number): Row => ({
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: B5_CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance,
});
const openingRow = (quantity: number): Row => ({
  id: 'eeeeeeee-0000-4000-8000-000000000001',
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: B5_CENTER_A,
  entry_type: 'opening_balance',
  quantity,
  order_ref: null,
  voids_entry_id: null,
  voided_by_entry_id: null,
  voided_at: null,
  created_at: '2026-12-03T04:45:00.000Z',
});
const B5_STAFF_AT_A = assignment('staff', B5_CENTER_A, 'E2E Center', 'e2e-center');
const MEMBER_VIEW_CARD = 'Member view, see your credits as a member';

describe('routing + Member view (03 B5)', () => {
  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(10)] },
      ledger_history: { rows: [openingRow(10)] },
    };
  });

  afterEach(() => {
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('member with memberships → wallet', async () => {
    await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    expect(screen.getByText('History at E2E Center')).toBeOnTheScreen();
    expect(screen.getByLabelText('Carried over from your old card, 3 December 2026, 10 credits added')).toBeOnTheScreen();
    expect(eqCalls).toContainEqual(['ledger_history', 'center_id', B5_CENTER_A]);
    expect(screen.queryByText('No center yet')).toBeNull();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull(); // #17: re-pointed from "Your centers"
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Staff view' })).toBeNull();
  });

  it('member with 0 → "No center yet"', async () => {
    mockDb.tables.my_memberships = { rows: [] };
    await render(<Index />);
    expect(await screen.findByText('No center yet')).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    // The 0 comes from a real read of my_memberships, not from never asking.
    expect(callsTo('my_memberships')).toBeGreaterThan(0);
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    expect(callsTo('ledger_history')).toBe(0);
  });

  it('staff with ≥ 1 membership → Staff home + Member view card; tap → wallet with pill + Staff view', async () => {
    mockDb.tables.profiles = { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] };
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, B5Q_CENTER_B_ROW()] }; // #17: two-center fixture
    mockDb.tables.my_memberships = { rows: [membershipRow(3)] };
    mockDb.tables.ledger_history = { rows: [openingRow(3)] };
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center, Staff')).toBeOnTheScreen();
    const card = await screen.findByRole('button', { name: MEMBER_VIEW_CARD });
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);

    await fireEvent.press(card);
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Member view')).toBeOnTheScreen(); // header pill
    expect(screen.getByText('E2E Center')).toBeOnTheScreen();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();
    expect(screen.queryByRole('button', { name: /Change center/ })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Staff view' }));
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: MEMBER_VIEW_CARD })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Staff view' })).toBeNull();
  });

  it('staff mode default on each launch', async () => {
    mockDb.tables.profiles = { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] };
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, B5Q_CENTER_B_ROW()] }; // #17: two-center fixture
    mockDb.tables.my_memberships = { rows: [membershipRow(3)] };
    mockDb.tables.ledger_history = { rows: [openingRow(3)] };

    // Launch 1: Staff home first; switch to member view.
    const first = await render(<Index />);
    await fireEvent.press(await screen.findByRole('button', { name: MEMBER_VIEW_CARD }));
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Staff view' })).toBeOnTheScreen();
    await first.unmount();

    // Launch 2 (app restart, same session): Staff home again, not the wallet.
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(await screen.findByRole('button', { name: MEMBER_VIEW_CARD })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Staff view' })).toBeNull();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    // Member view is not remembered across launches: nothing was written to the device for it.
    expect(secureStorage.setItem).not.toHaveBeenCalled();
  });

  it('staff with 0 memberships → no card', async () => {
    mockDb.tables.profiles = { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] };
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, B5Q_CENTER_B_ROW()] }; // #17: two-center fixture
    mockDb.tables.my_memberships = { rows: [] };
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    // Non-vacuous: the memberships were read and came back empty.
    await waitFor(() => expect(callsTo('my_memberships')).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: MEMBER_VIEW_CARD })).toBeNull();
    expect(screen.queryByText('Member view')).toBeNull();
  });

  it('AppState active re-reads my_memberships', async () => {
    await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    const before = callsTo('my_memberships');
    expect(before).toBeGreaterThan(0);

    // The center records a change while the app is in the background; foreground picks it up without a tap.
    mockDb.tables.my_memberships = { rows: [membershipRow(12)] };
    await foreground();
    await waitFor(() => expect(callsTo('my_memberships')).toBeGreaterThan(before));
    expect(await screen.findByLabelText('12 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByLabelText('10 shakes left at E2E Center')).toBeNull();
  });
});

// 03 B5 (coordinator, 5 Dec): spec §9c + 02 §6 — staff access ends for someone who is also a member. The 02 copy is
// unchanged ("Your staff access has ended. Ask your center admin if this is wrong."): one-time, dismissible, polite,
// only if staff mode was shown earlier in this run. With ≥ 1 membership the person now lands on the wallet (not
// "No center yet"), and the notice shows there, once.
describe('routing + Member view (03 B5) — access ended with a membership', () => {
  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] },
      my_role_assignments: { rows: [B5_STAFF_AT_A] },
      my_memberships: { rows: [membershipRow(3)] },
      ledger_history: { rows: [openingRow(3)] },
    };
  });

  afterEach(() => {
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('staff role removed, membership kept → wallet + "Your staff access has ended…" once, dismissible; not on the next launch', async () => {
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, B5Q_CENTER_B_ROW()] }; // #17: two-center fixture
    const first = await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();

    // Role removed while signed in; the membership at E2E Center stays.
    mockDb.tables.my_role_assignments = { rows: [] };
    await foreground();
    expect(await screen.findByText(ENDED)).toBeOnTheScreen();
    // §9c: the wallet, with the notice on it (polite live region), not the 0-membership card.
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getAllByText(ENDED)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeOnTheScreen();
    type Host = { props: Record<string, unknown>; parent: Host | null };
    let live: Host | null = screen.getByText(ENDED) as unknown as Host;
    while (live && live.props.accessibilityLiveRegion === undefined) live = live.parent;
    expect(live?.props.accessibilityLiveRegion).toBe('polite');
    expect(screen.queryByText('No center yet')).toBeNull();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    // No staff role left: no way back to a staff home.
    expect(screen.queryByRole('button', { name: 'Staff view' })).toBeNull();
    expect(screen.queryByRole('button', { name: MEMBER_VIEW_CARD })).toBeNull();

    // Once: another foreground does not duplicate it; dismissed, it does not come back in this run.
    await foreground();
    await waitFor(() => expect(screen.getByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen());
    expect(screen.getAllByText(ENDED)).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(screen.getByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    await foreground();
    await waitFor(() => expect(callsTo('my_role_assignments')).toBeGreaterThan(2));
    expect(screen.queryByText(ENDED)).toBeNull();
    await first.unmount();

    // Next launch: staff mode was never shown in this run, so no notice; the wallet shows directly.
    await render(<Index />);
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByText(ENDED)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 03 B5 fix 1 (verifier FAIL, 5 Dec). Additions only; every case above is unchanged.
// Finding 1 — spec §9a l.476: the wallet re-reads its first history page on foreground (not only the balance), so the
// history and the hero come from the same moment.
// Finding 2 — spec §9a l.477 "Error while online": a failed `my_memberships` read while online shows the wallet's
// card layout with "! We couldn't load your credits." + "Try again" and no numbers from an earlier read (§12
// `wallet.error`). On a first load this is the wallet's card, not the 02 "We couldn't load your account." screen.
// Staff (orchestrator default after the verifier's [Likely]; the owner may overrule): a failed memberships read never
// blocks staff mode; Staff home shows without the Member view card, and the card appears once a read succeeds.
// ---------------------------------------------------------------------------------------------
const CREDITS_ERROR = "We couldn't load your credits.";
const ACCOUNT_ERROR = "We couldn't load your account.";
const grantRow = (quantity: number): Row => ({
  id: 'eeeeeeee-0000-4000-8000-000000000002',
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: B5_CENTER_A,
  entry_type: 'grant',
  quantity,
  order_ref: 'E2E-ORDER-B5-0001',
  voids_entry_id: null,
  voided_by_entry_id: null,
  voided_at: null,
  created_at: '2026-12-04T05:00:00.000Z',
});
const OPENING_LABEL = 'Carried over from your old card, 3 December 2026, 10 credits added';
const GRANT_LABEL = 'Plan added, order E2E-ORDER-B5-0001, 4 December 2026, 2 credits added';
const MEMBERSHIPS_DOWN = { error: { message: 'Network request failed' } };

describe('routing + Member view (03 B5 fix 1) — foreground history, memberships read error', () => {
  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(10)] },
      ledger_history: { rows: [openingRow(10)] },
    };
  });

  afterEach(() => {
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('foreground re-reads the first history page: a new entry shows with the new balance (§9a l.476)', async () => {
    await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByLabelText(OPENING_LABEL)).toBeOnTheScreen();
    expect(screen.queryByLabelText(GRANT_LABEL)).toBeNull();
    const historyBefore = callsTo('ledger_history');

    // The center records a plan (+2) while the app is in the background: new balance and new history row.
    mockDb.tables.my_memberships = { rows: [membershipRow(12)] };
    mockDb.tables.ledger_history = { rows: [grantRow(2), openingRow(10)] };
    await foreground();
    expect(await screen.findByLabelText('12 shakes left at E2E Center')).toBeOnTheScreen();
    expect(await screen.findByLabelText(GRANT_LABEL)).toBeOnTheScreen();
    expect(screen.getByLabelText(OPENING_LABEL)).toBeOnTheScreen();
    expect(callsTo('ledger_history')).toBeGreaterThan(historyBefore);
    expect(screen.queryByLabelText('10 shakes left at E2E Center')).toBeNull();
  });

  it('wallet loaded, foreground memberships read fails while online → credits error card, no earlier numbers; Try again recovers (§9a l.477)', async () => {
    await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByLabelText(OPENING_LABEL)).toBeOnTheScreen();

    mockDb.tables.my_memberships = MEMBERSHIPS_DOWN;
    await foreground();
    expect(await screen.findByText(CREDITS_ERROR)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    // No numbers from the earlier read: no hero, no balance digits, no history row.
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    expect(screen.queryByText('10')).toBeNull();
    expect(screen.queryByText('+10')).toBeNull();
    expect(screen.queryByLabelText(OPENING_LABEL)).toBeNull();
    expect(screen.queryByText('No connection')).toBeNull();
    expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();

    mockDb.tables.my_memberships = { rows: [membershipRow(10)] };
    const before = callsTo('my_memberships');
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(callsTo('my_memberships')).toBeGreaterThan(before));
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(await screen.findByLabelText(OPENING_LABEL)).toBeOnTheScreen();
    expect(screen.queryByText(CREDITS_ERROR)).toBeNull();
  });

  it('first load: member whose memberships read fails (profile + roles fine) → credits error card, not the account error; Sign out reachable; Try again recovers', async () => {
    mockDb.tables.my_memberships = MEMBERSHIPS_DOWN;
    await render(<Index />);
    expect(await screen.findByText(CREDITS_ERROR)).toBeOnTheScreen();
    expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    // An error is not an empty wallet.
    expect(screen.queryByText('No center yet')).toBeNull();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);

    mockDb.tables.my_memberships = { rows: [membershipRow(10)] };
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByText(CREDITS_ERROR)).toBeNull();
  });

  it('first load: staff whose memberships read fails → Staff home without the Member view card, no error screen; the card appears after a good read', async () => {
    mockDb.tables.profiles = { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] };
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, B5Q_CENTER_B_ROW()] }; // #17: two-center fixture
    mockDb.tables.my_memberships = MEMBERSHIPS_DOWN;
    mockDb.tables.ledger_history = { rows: [openingRow(3)] };
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Staff')).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center, Staff')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: MEMBER_VIEW_CARD })).toBeNull();
    expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();
    expect(screen.queryByText(CREDITS_ERROR)).toBeNull();
    expect(callsTo('my_memberships')).toBeGreaterThan(0);

    mockDb.tables.my_memberships = { rows: [membershipRow(3)] };
    await foreground();
    expect(await screen.findByRole('button', { name: MEMBER_VIEW_CARD })).toBeOnTheScreen();
    expect(screen.getByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center, Staff')).toBeOnTheScreen();
  });

  // 03 B5 fix 2 (verifier FAIL on fix 1, 5 Dec). Additions only.
  // §9a l.477 "Error while online": also when the profile and role reads fail with the memberships read (one load):
  // the wallet must not keep the hero and history of the earlier read.
  it('fix 2: wallet loaded, all three reads fail while online → credits error card, no earlier numbers; Try again recovers (§9a l.477)', async () => {
    await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByLabelText(OPENING_LABEL)).toBeOnTheScreen();

    mockDb.tables.profiles = { error: { message: 'Network request failed' } };
    mockDb.tables.my_role_assignments = { error: { message: 'Network request failed' } };
    mockDb.tables.my_memberships = MEMBERSHIPS_DOWN;
    const before = callsTo('my_memberships');
    await foreground();
    await waitFor(() => expect(callsTo('my_memberships')).toBeGreaterThan(before));
    expect(await screen.findByText(CREDITS_ERROR)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    expect(screen.queryByText('10')).toBeNull();
    expect(screen.queryByText('+10')).toBeNull();
    expect(screen.queryByLabelText(OPENING_LABEL)).toBeNull();
    expect(screen.queryByText('No connection')).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();

    mockDb.tables.profiles = { rows: [{ id: USER_ID, display_name: 'E2E Member' }] };
    mockDb.tables.my_role_assignments = { rows: [] };
    mockDb.tables.my_memberships = { rows: [membershipRow(10)] };
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(await screen.findByLabelText(OPENING_LABEL)).toBeOnTheScreen();
    expect(screen.queryByText(CREDITS_ERROR)).toBeNull();
  });

  // §9a: "Offline (first load or after a load)" replaces the hero and history with the offline card; the credits error
  // card is the "Error while online" state. A memberships error followed by a lost connection → offline card. The
  // center name is not pinned here (the failed read leaves only screen state; §12 `wallet.offline` has `{center}`).
  it('fix 2: memberships read in error, then the device goes offline → offline card (not the credits error card), banner, Sign out', async () => {
    await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();

    mockDb.tables.my_memberships = MEMBERSHIPS_DOWN;
    await foreground();
    expect(await screen.findByText(CREDITS_ERROR)).toBeOnTheScreen();

    // Connection lost: every read now fails.
    mockDb.tables.profiles = { error: { message: 'Network request failed' } };
    mockDb.tables.my_role_assignments = { error: { message: 'Network request failed' } };
    useOnline.mockReturnValue(false);
    await screen.rerender(<Index />);
    await foreground();
    expect(await screen.findByText('No connection')).toBeOnTheScreen();
    expect(
      await screen.findByText(/^You're offline\. Your credits at .+ show again when you're back online\.$/),
    ).toBeOnTheScreen();
    expect(screen.queryByText(CREDITS_ERROR)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    expect(screen.queryByText('10')).toBeNull();
    expect(screen.queryByLabelText(OPENING_LABEL)).toBeNull();
    expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 03 B6 (UX-AC-28; owner ruling 5 Dec: "first load" = a cold start offline with a saved sign-in; owner option A;
// deviation B6 (c)). Additions only; every case above is unchanged (the 01 online first-load error case still pins
// "We couldn't load your account."). Cold start offline: saved session, every read fails, `useOnline` false → the
// offline card (banner, "your center" fallback, Try again, Sign out), not the 02 account error. Back online → the
// app re-reads and shows the wallet.
// ---------------------------------------------------------------------------------------------
const B6_OFFLINE_CARD = "You're offline. Your credits at your center show again when you're back online.";
const B6_DOWN = { error: { message: 'Network request failed' } };

describe('routing — 03 B6 cold start offline with a saved sign-in', () => {
  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockDb.session = SESSION;
    useOnline.mockReturnValue(false);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: B6_DOWN,
      my_role_assignments: B6_DOWN,
      my_memberships: B6_DOWN,
      ledger_history: B6_DOWN,
    };
  });

  afterEach(() => {
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('cold start offline → offline card (banner, Try again, Sign out), not the account error; back online → wallet "10 shakes left at E2E Center"', async () => {
    await render(<Index />);
    expect(await screen.findByText(B6_OFFLINE_CARD)).toBeOnTheScreen();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();
    expect(screen.queryByText(CREDITS_ERROR)).toBeNull();
    expect(screen.queryByText(/^Hello,/)).toBeNull();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    // The reads were really attempted (and failed); the saved sign-in is kept.
    expect(callsTo('profiles')).toBeGreaterThan(0);
    expect(auth.signOut).not.toHaveBeenCalled();

    // The connection returns: the reads now succeed and the app re-reads without a tap.
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(10)] },
      ledger_history: { rows: [openingRow(10)] },
    };
    const before = callsTo('profiles');
    useOnline.mockReturnValue(true);
    await screen.rerender(<Index />);
    await waitFor(() => expect(callsTo('profiles')).toBeGreaterThan(before));
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    expect(screen.queryByText(B6_OFFLINE_CARD)).toBeNull();
    expect(screen.queryByText('No connection')).toBeNull();
    expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 03 B7 — reviewer B7(d) I-1 (Important). Additions only; every case above is unchanged.
// A wallet is loaded; the center records a plan (+2). On pull-to-refresh the `profiles` (or `my_role_assignments`) read
// fails while `my_memberships` returns the new balance. The wallet still re-reads its first history page, so the new
// history row appears: the hero must show the fresh balance with it (§9a l.476: hero and history from the same
// moment), never the old number next to the new row. The refresh control is read from the host tree (RNTL has no
// swipe gesture; same approach as HomeScreen.test.tsx B6).
// ---------------------------------------------------------------------------------------------
type B7Host = { props: Record<string, unknown>; parent: B7Host | null };
type B7Refresh = { props: { accessibilityLabel?: string; onRefresh?: () => unknown } };
const b7RefreshControlAbove = (el: unknown): B7Refresh | undefined => {
  let node = el as B7Host | null;
  while (node && node.props.refreshControl === undefined) node = node.parent;
  return (node?.props.refreshControl ?? undefined) as B7Refresh | undefined;
};

describe('routing — 03 B7 I-1 partial read failure on pull-to-refresh keeps the hero in step with history', () => {
  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(10)] },
      ledger_history: { rows: [openingRow(10)] },
    };
  });

  afterEach(() => {
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it.each(['profiles', 'my_role_assignments'])(
    'wallet loaded; grant recorded; pull-to-refresh where the %s read fails but my_memberships returns the new balance → the hero shows the fresh balance consistent with the new history row, never the old number next to the new row',
    async (failing) => {
      await render(<Index />);
      const hero = await screen.findByLabelText('10 shakes left at E2E Center');
      expect(screen.getByLabelText(OPENING_LABEL)).toBeOnTheScreen();
      expect(screen.queryByLabelText(GRANT_LABEL)).toBeNull();

      // The center records a plan (+2): new balance and a new history row; this one account read fails.
      mockDb.tables.my_memberships = { rows: [membershipRow(12)] };
      mockDb.tables.ledger_history = { rows: [grantRow(2), openingRow(10)] };
      mockDb.tables[failing] = { error: { message: 'Network request failed' } };
      const before = { m: callsTo('my_memberships'), h: callsTo('ledger_history') };

      const rc = b7RefreshControlAbove(hero);
      expect(rc).toBeDefined();
      expect(rc!.props.accessibilityLabel).toBe('Refresh credits');
      await act(async () => {
        await rc!.props.onRefresh!();
      });
      // Non-vacuous: the account re-read and the history re-read both happened.
      await waitFor(() => expect(callsTo('my_memberships')).toBeGreaterThan(before.m));
      await waitFor(() => expect(callsTo('ledger_history')).toBeGreaterThan(before.h));
      expect(await screen.findByLabelText(GRANT_LABEL)).toBeOnTheScreen();

      // The new row is on screen: the hero must be the balance read with it.
      expect(screen.getByLabelText('12 shakes left at E2E Center')).toBeOnTheScreen();
      expect(screen.queryByLabelText('10 shakes left at E2E Center')).toBeNull();
      expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();
      expect(auth.signOut).not.toHaveBeenCalled();
    },
  );
});

// ---------------------------------------------------------------------------------------------
// 03 B6 — owner choice B change 1 (5 Dec, after Android run 47510667146): "show card at once". Additions only; every
// case above is unchanged. On the device the reads do not fail fast offline (postgrest-js retries each GET, and every
// load trigger restarts them), so a cold start offline with a saved sign-in must show the offline card while the
// reads are still pending, not a spinner. Online first load is unchanged: pending reads → spinner; a failed read →
// "We couldn't load your account." Pending reads are chains whose promises never settle.
// ---------------------------------------------------------------------------------------------
const B6P_OFFLINE_CARD = "You're offline. Your credits at your center show again when you're back online.";
const b6pPendingFrom = (table: string) => {
  mockDb.calls.push(table);
  const never = () => new Promise<never>(() => undefined);
  const chain: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => never().then(resolve, reject);
        if (prop === 'maybeSingle' || prop === 'single') return never;
        return () => chain;
      },
    },
  );
  return chain;
};

describe('routing — 03 B6 offline cold start shows the offline card while reads are pending', () => {
  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockDb.session = SESSION;
    useOnline.mockReturnValue(false);
    supabase.from.mockImplementation(b6pPendingFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(10)] },
      ledger_history: { rows: [openingRow(10)] },
    };
  });

  afterEach(() => {
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('cold start offline, reads still pending → offline card at once (banner, Try again, Sign out), no spinner; back online, reads resolve → wallet "10 shakes left at E2E Center"', async () => {
    await render(<Index />);
    // Non-vacuous: the reads were started and are still pending.
    await waitFor(() => expect(callsTo('profiles')).toBeGreaterThan(0));
    expect(await screen.findByText(B6P_OFFLINE_CARD)).toBeOnTheScreen();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(screen.queryByLabelText('Loading')).toBeNull();
    expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    expect(auth.signOut).not.toHaveBeenCalled();

    // The connection returns and the reads resolve: the app re-reads without a tap and shows the wallet.
    supabase.from.mockImplementation(richFrom);
    const before = callsTo('profiles');
    useOnline.mockReturnValue(true);
    await screen.rerender(<Index />);
    await waitFor(() => expect(callsTo('profiles')).toBeGreaterThan(before));
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    expect(screen.queryByText(B6P_OFFLINE_CARD)).toBeNull();
    expect(screen.queryByText('No connection')).toBeNull();
  });

  it('online first load with reads pending → spinner only (no offline card, no account error)', async () => {
    useOnline.mockReturnValue(true);
    await render(<Index />);
    await waitFor(() => expect(callsTo('profiles')).toBeGreaterThan(0));
    expect(await screen.findByLabelText('Loading')).toBeOnTheScreen();
    expect(screen.queryByText(B6P_OFFLINE_CARD)).toBeNull();
    expect(screen.queryByText('No connection')).toBeNull();
    expect(screen.queryByText(ACCOUNT_ERROR)).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
  });

  it('online first load with a failed read → "We couldn\'t load your account." (not the offline card)', async () => {
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    mockDb.tables.profiles = { error: { message: 'Network request failed' } };
    await render(<Index />);
    expect(await screen.findByText(ACCOUNT_ERROR)).toBeOnTheScreen();
    expect(screen.queryByText(B6P_OFFLINE_CARD)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B8 — routing with an active visit (UX §9, §6 "Lost response, app killed or reopened"; AC-25 part, UX-AC-11,
// UX-AC-18 guard; owner-approved #28: additions only, every case above is unchanged).
// Contract (tester, B8): with every account read (start, foreground, reconnect, pull-to-refresh, Try again)
// `index.tsx` also reads the member's active visits from `my_visits` (status = active; through lib/visits, i.e. this
// fake; a member may hold one active visit per center, so the read must not use a single-row read across centers)
// and hands them to `HomeScreen` as `activeVisits`. In MEMBER MODE only, when one of them is at the wallet's selected
// center, the app opens the status screen for it ONCE per start/foreground:
// `router.push({ pathname: '/visit', params: { centerId } })` (push or navigate; never replace, Back → wallet).
// Other re-reads in the same foreground (pull-to-refresh) do not reopen it; the next foreground does. Staff mode (and
// Member view): never. The status route then reads `my_visits` for that center and shows the same token.
// expo-router is mocked for the whole file (jest.mock is hoisted; the cases above never navigate).
// ---------------------------------------------------------------------------------------------
const mockB8Params: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => {
  const nav = {
    push: jest.fn(),
    replace: jest.fn(),
    navigate: jest.fn(),
    back: jest.fn(),
    dismiss: jest.fn(),
    dismissAll: jest.fn(),
    canGoBack: jest.fn(() => true),
  };
  return {
    useLocalSearchParams: jest.fn(() => mockB8Params.current),
    useRouter: jest.fn(() => nav),
    useIsFocused: jest.fn(() => true),
    useFocusEffect: jest.fn(),
    useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), setOptions: jest.fn() })),
    router: nav,
  };
});
import { router as b8Router } from 'expo-router';
import type { ComponentType } from 'react';

const b8Nav = b8Router as unknown as { push: jest.Mock; replace: jest.Mock; navigate: jest.Mock };
const B8_CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const b8MembershipB = (balance: number): Row => ({
  membership_id: 'bbbbbbbb-0000-4000-8000-0000000000b1',
  center_id: B8_CENTER_B,
  center_name: 'E2E Center B',
  center_location: null,
  status: 'active',
  balance,
});
const b8Visit = (centerId: string, centerName: string, token: number): Row => ({
  visit_id: `22222222-0000-4000-8000-${String(token).padStart(12, '0')}`,
  center_id: centerId,
  center_name: centerName,
  token_no: token,
  service_day: '2026-12-07',
  status: 'active',
  accepted_at: '2026-12-07T05:10:00.000+00:00',
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Hot',
  surprise: false,
  shake_state: 'locked',
  shake_label: 'Vanilla',
});
/** Status-screen openings on top of the wallet, as [centerId, …]. */
const b8Opened = (): string[] =>
  [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls]
    .map(([to]) => to as { pathname?: string; params?: { centerId?: string } })
    .filter((t) => t?.pathname === '/visit')
    .map((t) => String(t.params?.centerId));
const b8Settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

describe('routing — 04 B8 active visit → status screen', () => {
  let currentStateDesc: PropertyDescriptor | undefined;

  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockB8Params.current = {};
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    // The jest-expo AppState mock has no string `currentState`; the app starts in the foreground.
    currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(9)] },
      ledger_history: { rows: [openingRow(10)] },
      my_visits: { rows: [b8Visit(B5_CENTER_A, 'E2E Center', 12)] },
    };
  });

  afterEach(() => {
    if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('active visit at selected center → status once per foreground', async () => {
    await render(<Index />);
    const hero = await screen.findByLabelText('9 shakes left at E2E Center');
    await waitFor(() => expect(b8Opened()).toEqual([B5_CENTER_A]));
    expect(callsTo('my_visits')).toBeGreaterThan(0);
    expect(eqCalls).toContainEqual(['my_visits', 'status', 'active']);
    // The wallet under it shows the row for the same visit.
    expect(screen.getByRole('button', { name: 'View your order, token 0 1 2' })).toBeOnTheScreen();
    expect(b8Nav.replace).not.toHaveBeenCalled();

    // Another account read in the same foreground (pull-to-refresh) re-reads the visit but does not reopen it.
    const visitsBefore = callsTo('my_visits');
    const rc = b7RefreshControlAbove(hero);
    expect(rc).toBeDefined();
    await act(async () => {
      await rc!.props.onRefresh!();
    });
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(visitsBefore));
    await b8Settle();
    expect(b8Opened()).toEqual([B5_CENTER_A]);

    // T-2 (owner 8 Dec, B10b M-2): the member came back from /visit (blur → focus of the wallet) before the next
    // foreground; a second foreground with the wallet still focused is the M-2 double open (B10b block below).
    const t2Focused = jest.mocked(b9bUseIsFocused);
    try {
      t2Focused.mockImplementation(() => false);
      await act(async () => {
        await screen.rerender(<Index />);
      });
      await b8Settle();
      t2Focused.mockImplementation(() => true);
      await act(async () => {
        await screen.rerender(<Index />);
      });
      await b8Settle();

      // Next foreground: opened once more.
      await foreground();
      await waitFor(() => expect(b8Opened()).toEqual([B5_CENTER_A, B5_CENTER_A]));
      await b8Settle();
      expect(b8Opened()).toHaveLength(2);
    } finally {
      t2Focused.mockImplementation(() => true);
    }
  });

  it('active visits at both centers, E2E Center selected → status for E2E Center only (extra)', async () => {
    mockDb.tables.my_memberships = { rows: [membershipRow(9), b8MembershipB(5)] };
    mockDb.tables.my_visits = { rows: [b8Visit(B8_CENTER_B, 'E2E Center B', 7), b8Visit(B5_CENTER_A, 'E2E Center', 12)] };
    await render(<Index />);
    await screen.findByLabelText('9 shakes left at E2E Center');
    await waitFor(() => expect(b8Opened()).toEqual([B5_CENTER_A]));
    expect(screen.getByRole('button', { name: 'View your order, token 0 1 2' })).toBeOnTheScreen();
    expect(screen.queryByText('View your order · Token 007')).toBeNull();
  });

  it('only at other center → none', async () => {
    mockDb.tables.my_memberships = { rows: [membershipRow(9), b8MembershipB(5)] };
    mockDb.tables.my_visits = { rows: [b8Visit(B8_CENTER_B, 'E2E Center B', 7)] };
    await render(<Index />);
    await screen.findByLabelText('9 shakes left at E2E Center');
    // Non-vacuous: the visits were read.
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(0));
    await b8Settle();
    await foreground();
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(1));
    await b8Settle();
    expect(b8Opened()).toEqual([]);
    expect(screen.queryByText(/View your order/)).toBeNull();
    expect(screen.getByLabelText('9 shakes left at E2E Center')).toBeOnTheScreen();
  });

  it('staff mode: no auto-open (UX-AC-18 guard)', async () => {
    mockDb.tables.profiles = { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] };
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A] };
    await render(<Index />);
    // #17: one center → the Queue in place; the memberships were read (Member view now sits in More).
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    await waitFor(() => expect(callsTo('my_memberships')).toBeGreaterThan(0));
    await b8Settle();
    await foreground();
    await b8Settle();
    expect(b8Opened()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Check in, scan the QR code at your center' })).toBeNull();
  });

  it('UX-AC-11 fresh render + my_visits double → same token', async () => {
    // The accepted response never reached the app; the app restarts with no stored order. Nothing about the order
    // was kept on the device: the only source is the my_visits read.
    const first = await render(<Index />);
    await screen.findByLabelText('9 shakes left at E2E Center');
    await waitFor(() => expect(b8Opened()).toEqual([B5_CENTER_A]));
    const opened = [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls]
      .map(([to]) => to as { pathname?: string; params?: Record<string, string> })
      .find((t) => t?.pathname === '/visit')!;
    expect(jest.mocked(secureStorage.setItem).mock.calls.filter(([k]) => !String(k).startsWith('wp_member_center:'))).toEqual([]);
    await first.unmount();

    // The status route opened with those params shows the same token, read from my_visits for that center.
    mockB8Params.current = { ...opened.params };
    const visitsBefore = callsTo('my_visits');
    // Required here (not imported at the top) so the 01–03 cases above keep running while the route does not exist.
    const VisitRoute = jest.requireActual<{ default: ComponentType }>('./app/visit').default;
    await render(<VisitRoute />);
    expect(await screen.findByLabelText('Your token is 0 1 2 at E2E Center')).toBeOnTheScreen();
    expect(callsTo('my_visits')).toBeGreaterThan(visitsBefore);
    expect(eqCalls).toContainEqual(['my_visits', 'center_id', B5_CENTER_A]);
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B8b — failed visit read (W2 verifier Low 2; UX §9, AC-25, UX-AC-11; P-8; owner approval 7 Dec: additions only,
// every case above is unchanged). Same fake, router double and setup as the B8 block above.
// Contract (tester, B8b): when the `my_visits` read fails on an otherwise successful account read, `index.tsx` keeps
// the previous `visits` list (never `[]` over a good list) and does NOT consume the pending start/foreground open; the
// open is delivered by the next account read whose visit read succeeds (reconnect, Try again, pull-to-refresh), once.
// Successful reads behave as in B8.
// ---------------------------------------------------------------------------------------------
describe('routing — 04 B8b failed visit read (W2 verifier Low 2)', () => {
  let currentStateDesc: PropertyDescriptor | undefined;
  const VISITS_DOWN = { error: { message: 'Network request failed' } };
  const ROW = 'View your order, token 0 1 2';

  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockB8Params.current = {};
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(9)] },
      ledger_history: { rows: [openingRow(10)] },
      my_visits: { rows: [b8Visit(B5_CENTER_A, 'E2E Center', 12)] },
    };
  });

  afterEach(() => {
    if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('wallet with the active-visit row; foreground my_visits read fails → row "View your order, token 0 1 2" still shown, no second /visit open', async () => {
    await render(<Index />);
    await screen.findByLabelText('9 shakes left at E2E Center');
    await waitFor(() => expect(b8Opened()).toEqual([B5_CENTER_A]));
    expect(screen.getByRole('button', { name: ROW })).toBeOnTheScreen();

    // Foreground: profile, roles and memberships read fine; the visit read fails.
    mockDb.tables.my_visits = VISITS_DOWN;
    const visitsBefore = callsTo('my_visits');
    const membershipsBefore = callsTo('my_memberships');
    await foreground();
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(visitsBefore));
    await waitFor(() => expect(callsTo('my_memberships')).toBeGreaterThan(membershipsBefore));
    await b8Settle();
    await b8Settle();

    // The last good list is kept: the row stays; nothing opens a second time.
    expect(screen.getByLabelText('9 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(b8Opened()).toEqual([B5_CENTER_A]);
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });

  it('cold start my_visits read fails with an active visit at the selected center → no open; next successful read (reconnect) → /visit opened once; a further reconnect → no new open', async () => {
    mockDb.tables.my_visits = VISITS_DOWN;
    const view = await render(<Index />);
    await screen.findByLabelText('9 shakes left at E2E Center');
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(0));
    await b8Settle();
    await b8Settle();
    expect(b8Opened()).toEqual([]);
    expect(screen.queryByRole('button', { name: ROW })).toBeNull();

    // Connection drops (the read on the way down still fails), then comes back with the visit readable.
    useOnline.mockReturnValue(false);
    await view.rerender(<Index />);
    await b8Settle();
    await b8Settle();
    expect(b8Opened()).toEqual([]);
    mockDb.tables.my_visits = { rows: [b8Visit(B5_CENTER_A, 'E2E Center', 12)] };
    const visitsBefore = callsTo('my_visits');
    useOnline.mockReturnValue(true);
    await view.rerender(<Index />);
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(visitsBefore));
    // The start's open is delivered now, once.
    await waitFor(() => expect(b8Opened()).toEqual([B5_CENTER_A]));
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    await b8Settle();
    expect(b8Opened()).toEqual([B5_CENTER_A]);

    // A further reconnect (no foreground in between): the open was used; nothing new opens.
    useOnline.mockReturnValue(false);
    await view.rerender(<Index />);
    await b8Settle();
    const visitsAgain = callsTo('my_visits');
    useOnline.mockReturnValue(true);
    await view.rerender(<Index />);
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(visitsAgain));
    await b8Settle();
    await b8Settle();
    expect(b8Opened()).toEqual([B5_CENTER_A]);
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9b — wallet re-read on return from the check-in flow (UX-AC-8, AC-30; tester B10 handoff: `checkin.yaml` Back
// from status showed the old wallet; P-9). Owner approval 7 Dec: additions only, every case above is unchanged.
// Same fake, router double and setup as the B8 block above.
// Contract (tester, B9b): `index.tsx` does exactly ONE account read (profiles, my_role_assignments, my_memberships,
// my_visits; the wallet then re-reads its first ledger_history page) per blur → focus of the index route
// (`useIsFocused()` false → true: the member comes back from /scan, /checkin/[slug] or /visit). No read on mount
// beyond the start read, on a re-render while focused, or while blurred. The re-read never opens /visit and clears a
// pending start/foreground open. Mode and the staff Member view are unchanged by it.
// Focus is driven through the file's `useIsFocused` jest.fn.
// ---------------------------------------------------------------------------------------------
import { useIsFocused as b9bUseIsFocused } from 'expo-router';

describe('routing — 04 B9b wallet re-read on return from the check-in flow', () => {
  let currentStateDesc: PropertyDescriptor | undefined;
  const focus = { current: true };
  const ROW = 'View your order, token 0 1 2';
  const OPENING = 'Carried over from your old card, 3 December 2026, 10 credits added';
  const DEBIT = 'Shake, token 0 1 2, 7 December 2026, 1 credit removed';
  const TABLES = ['profiles', 'my_role_assignments', 'my_memberships', 'my_visits', 'ledger_history'] as const;
  const debitRow = (token: number): Row => ({
    id: 'eeeeeeee-0000-4000-8000-000000000009',
    membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
    center_id: B5_CENTER_A,
    entry_type: 'debit',
    quantity: -1,
    order_ref: null,
    voids_entry_id: null,
    voided_by_entry_id: null,
    voided_at: null,
    created_at: '2026-12-07T05:10:00.000Z',
    visit_token_no: token,
  });
  const counts = () => Object.fromEntries(TABLES.map((t) => [t, callsTo(t)])) as Record<(typeof TABLES)[number], number>;
  const settle = async () => {
    await b8Settle();
    await b8Settle();
    await b8Settle();
  };
  const setFocused = async (view: { rerender: (el: React.ReactElement) => unknown }, value: boolean) => {
    focus.current = value;
    await act(async () => {
      await view.rerender(<Index />);
    });
    await settle();
  };
  /** The check-in happened while the wallet was blurred: balance −1, the debit with token 012, the active visit. */
  const checkedInMeanwhile = () => {
    mockDb.tables.my_memberships = { rows: [membershipRow(9)] };
    mockDb.tables.ledger_history = { rows: [debitRow(12), openingRow(10)] };
    mockDb.tables.my_visits = { rows: [b8Visit(B5_CENTER_A, 'E2E Center', 12)] };
  };
  const expectOneMoreRead = async (before: ReturnType<typeof counts>) => {
    await waitFor(() => {
      for (const t of TABLES) expect(callsTo(t)).toBeGreaterThan(before[t]);
    });
    await settle();
    for (const t of TABLES) expect([t, callsTo(t)]).toEqual([t, before[t] + 1]);
  };

  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockB8Params.current = {};
    focus.current = true;
    jest.mocked(b9bUseIsFocused).mockImplementation(() => focus.current);
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(10)] },
      ledger_history: { rows: [openingRow(10)] },
      my_visits: { rows: [] },
    };
  });

  afterEach(() => {
    if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
    jest.mocked(b9bUseIsFocused).mockImplementation(() => true);
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('return to the wallet → exactly one more read of profiles, my_role_assignments, my_memberships, my_visits (and the first ledger_history page); "View your order, token 0 1 2" row shown, hero balance one lower than before the blur, history first line the new debit with token 012 (LedgerList copy as in `LedgerList.test.tsx`)', async () => {
    const view = await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(await screen.findByLabelText(OPENING)).toBeOnTheScreen();
    await settle();
    expect(screen.queryByRole('button', { name: ROW })).toBeNull();

    // The member opens the check-in flow (the wallet loses focus) and places an order.
    await setFocused(view, false);
    checkedInMeanwhile();
    const before = counts();

    // Back to the wallet.
    await setFocused(view, true);
    await expectOneMoreRead(before);
    expect(await screen.findByLabelText('9 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByLabelText('10 shakes left at E2E Center')).toBeNull();
    expect(screen.getByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(await screen.findByLabelText(DEBIT)).toBeOnTheScreen();
    expect(screen.getByText('Token 012')).toBeOnTheScreen();
    // History: the new debit is the first line, above the opening balance.
    const lines = screen.getAllByLabelText(new RegExp(`^(${DEBIT}|${OPENING})$`));
    expect(lines.map((l) => l.props.accessibilityLabel)).toEqual([DEBIT, OPENING]);
    // The re-read never opens /visit.
    expect(b8Opened()).toEqual([]);
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });

  it('return after an auto-opened /visit (foreground open) → one re-read, /visit pushed only once in total', async () => {
    // Start: no active visit, so the start open is used without opening anything.
    const view = await render(<Index />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    await settle();
    expect(b8Opened()).toEqual([]);
    // The visit exists by the next foreground, which opens the status screen on top of the wallet.
    checkedInMeanwhile();
    await foreground();
    await waitFor(() => expect(b8Opened()).toEqual([B5_CENTER_A]));
    await settle();
    // /visit is on top: the wallet is blurred.
    await setFocused(view, false);
    const before = counts();

    // Back from /visit.
    await setFocused(view, true);
    await expectOneMoreRead(before);
    await settle();
    expect(b8Opened()).toEqual([B5_CENTER_A]);
    expect(screen.getByLabelText('9 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });

  it('foreground while /visit is on top with a failed my_visits read, then return → one re-read, no /visit push', async () => {
    mockDb.tables.my_memberships = { rows: [membershipRow(9)] };
    mockDb.tables.my_visits = { rows: [b8Visit(B5_CENTER_A, 'E2E Center', 12)] };
    const view = await render(<Index />);
    await screen.findByLabelText('9 shakes left at E2E Center');
    // The start opens /visit once; it is now on top of the wallet.
    await waitFor(() => expect(b8Opened()).toEqual([B5_CENTER_A]));
    await setFocused(view, false);

    // The app goes to the background and back while /visit is on top; that visit read fails.
    mockDb.tables.my_visits = { error: { message: 'Network request failed' } };
    const fgBefore = callsTo('my_visits');
    await foreground();
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(fgBefore));
    await settle();
    expect(b8Opened()).toEqual([B5_CENTER_A]);

    // The visit is readable again; the member goes Back to the wallet.
    mockDb.tables.my_visits = { rows: [b8Visit(B5_CENTER_A, 'E2E Center', 12)] };
    const before = counts();
    await setFocused(view, true);
    await expectOneMoreRead(before);
    await settle();
    // The return read never re-opens /visit (the member was just there).
    expect(b8Opened()).toEqual([B5_CENTER_A]);
    expect(screen.getByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });

  it('staff in Member view: return → one re-read, still the Member view with the new row (no switch to Staff home)', async () => {
    mockDb.tables.profiles = { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] };
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, B5Q_CENTER_B_ROW()] }; // #17: two-center fixture
    const view = await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    await fireEvent.press(await screen.findByRole('button', { name: MEMBER_VIEW_CARD }));
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Member view')).toBeOnTheScreen();
    await settle();

    await setFocused(view, false);
    checkedInMeanwhile();
    const before = counts();
    await setFocused(view, true);
    await expectOneMoreRead(before);
    expect(await screen.findByLabelText('9 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(screen.getByText('Member view')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Staff view' })).toBeOnTheScreen();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();
    // Staff (and Member view) never auto-open /visit.
    expect(b8Opened()).toEqual([]);
  });

  it('guard: no extra read on mount, on a re-render while focused, or on blur alone', async () => {
    const view = await render(<Index />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    await screen.findByLabelText(OPENING);
    await settle();
    // Mount: the start read only.
    for (const t of ['profiles', 'my_role_assignments', 'my_memberships', 'my_visits'] as const) {
      expect([t, callsTo(t)]).toEqual([t, 1]);
    }
    const mounted = counts();

    // Re-render while focused: nothing read.
    await setFocused(view, true);
    await setFocused(view, true);
    expect(counts()).toEqual(mounted);

    // Blur alone (and a re-render while blurred): nothing read.
    await setFocused(view, false);
    await setFocused(view, false);
    expect(counts()).toEqual(mounted);
    expect(b8Opened()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B10b — single navigation guard (B11 reviewer I-2 double tap, M-2 double auto-open; plan B10b, P-10; owner T-2,
// 8 Dec). Additions only (apart from the T-2 blur → focus in the B8 case above). Same fake, router double and setup
// as the B9b block; focus is driven through the file's `useIsFocused` jest.fn.
// Contract (plan B10b): `index.tsx` owns one guard (`createNavGuard`, lib/navGuard) and provides it through
// `NavGuardContext`; the wallet's Check in (`/scan`), the "View your order" row (`/visit`) and the §9 auto-open
// (`/visit`) all push through it. From a press or an auto-open until the wallet regains focus (blur → focus, the B9b
// effect) or the user changes, none of them pushes anything more. No timer releases it.
// ---------------------------------------------------------------------------------------------
describe('routing — 04 B10b single navigation guard (I-2, M-2)', () => {
  let currentStateDesc: PropertyDescriptor | undefined;
  const focus = { current: true };
  const ROW = 'View your order, token 0 1 2';
  const CHECK_IN = 'Check in, scan the QR code at your center';
  const settle = async () => {
    await b8Settle();
    await b8Settle();
    await b8Settle();
  };
  const setFocused = async (view: { rerender: (el: React.ReactElement) => unknown }, value: boolean) => {
    focus.current = value;
    await act(async () => {
      await view.rerender(<Index />);
    });
    await settle();
  };
  /** The member checked in on another path meanwhile: balance −1 and an active visit at E2E Center. */
  const checkedInMeanwhile = () => {
    mockDb.tables.my_memberships = { rows: [membershipRow(9)] };
    mockDb.tables.my_visits = { rows: [b8Visit(B5_CENTER_A, 'E2E Center', 12)] };
  };
  /** Every push/navigate target, in order: '/scan' or '/visit:<centerId>'. */
  const pushes = (): string[] =>
    [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls]
      .map(([to]) => to as string | { pathname?: string; params?: { centerId?: string } })
      .map((t) =>
        typeof t === 'string'
          ? t
          : t?.pathname === '/visit'
            ? `/visit:${String(t.params?.centerId)}`
            : String(t?.pathname),
      );
  const pullToRefresh = async () => {
    const rc = b7RefreshControlAbove(screen.getByLabelText('9 shakes left at E2E Center'));
    expect(rc).toBeDefined();
    await act(async () => {
      await rc!.props.onRefresh!();
    });
    await settle();
  };

  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockB8Params.current = {};
    focus.current = true;
    jest.mocked(b9bUseIsFocused).mockImplementation(() => focus.current);
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(10)] },
      ledger_history: { rows: [openingRow(10)] },
      my_visits: { rows: [] },
    };
  });

  afterEach(() => {
    if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
    jest.mocked(b9bUseIsFocused).mockImplementation(() => true);
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('row tap + auto-open → one /visit', async () => {
    // Start without a visit: the start open is used, nothing opens.
    await render(<Index />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    await settle();
    expect(pushes()).toEqual([]);
    // Checked in meanwhile; pull-to-refresh (no open of its own) shows the row.
    checkedInMeanwhile();
    const rc = b7RefreshControlAbove(screen.getByLabelText('10 shakes left at E2E Center'));
    await act(async () => {
      await rc!.props.onRefresh!();
    });
    await settle();
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(pushes()).toEqual([]);

    // The member taps the row; before the wallet blurs, the app comes back to the foreground (auto-open).
    await fireEvent.press(screen.getByRole('button', { name: ROW }));
    const visitsBefore = callsTo('my_visits');
    await foreground();
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(visitsBefore));
    await settle();
    expect(pushes()).toEqual([`/visit:${B5_CENTER_A}`]);
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });

  it('foreground second read before blur → one /visit', async () => {
    await render(<Index />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    await settle();
    checkedInMeanwhile();
    // First foreground: the auto-open pushes /visit.
    await foreground();
    await waitFor(() => expect(pushes()).toEqual([`/visit:${B5_CENTER_A}`]));
    await settle();
    // A second foreground before the wallet ever blurred (the push has not landed yet): nothing more.
    const visitsBefore = callsTo('my_visits');
    await foreground();
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(visitsBefore));
    await settle();
    expect(pushes()).toEqual([`/visit:${B5_CENTER_A}`]);
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });

  it('Check in then auto-open before blur → only /scan', async () => {
    await render(<Index />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    await settle();
    checkedInMeanwhile();
    // The member taps Check in; before the wallet blurs, a foreground read finds an active visit.
    await fireEvent.press(screen.getByRole('button', { name: CHECK_IN }));
    expect(pushes()).toEqual(['/scan']);
    const visitsBefore = callsTo('my_visits');
    await foreground();
    await waitFor(() => expect(callsTo('my_visits')).toBeGreaterThan(visitsBefore));
    await settle();
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(pushes()).toEqual(['/scan']);
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });

  it('after blur → focus, Check in and the row push again', async () => {
    const view = await render(<Index />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    await settle();

    // Check in → /scan; the scanner covers the wallet (blur); the member checks in and comes back (focus).
    await fireEvent.press(screen.getByRole('button', { name: CHECK_IN }));
    expect(pushes()).toEqual(['/scan']);
    await setFocused(view, false);
    checkedInMeanwhile();
    await setFocused(view, true);
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    await screen.findByLabelText('9 shakes left at E2E Center');

    // Released: Check in pushes again.
    await fireEvent.press(screen.getByRole('button', { name: CHECK_IN }));
    expect(pushes()).toEqual(['/scan', '/scan']);
    await setFocused(view, false);
    await setFocused(view, true);

    // Released: the row pushes /visit; back from it, the row pushes again.
    await fireEvent.press(screen.getByRole('button', { name: ROW }));
    expect(pushes()).toEqual(['/scan', '/scan', `/visit:${B5_CENTER_A}`]);
    await setFocused(view, false);
    await setFocused(view, true);
    await pullToRefresh();
    await fireEvent.press(screen.getByRole('button', { name: ROW }));
    expect(pushes()).toEqual(['/scan', '/scan', `/visit:${B5_CENTER_A}`, `/visit:${B5_CENTER_A}`]);
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B10d (A-48, D-53; spec API → Mobile network timeouts, "Wallet re-read on connectivity"). Additions only; every
// case above is unchanged (the 03 B6 cold-start-offline cases still see their mount reads). Rule: the wallet loads on
// start, on a user change and on reconnect (`online` false → true); going offline (true → false) starts NO load, so
// a black-holed link does not queue more hung reads in front of a check-in. Foreground, focus, Try again and
// pull-to-refresh are unchanged (not exercised here: no AppState change, focus stays true).
// ---------------------------------------------------------------------------------------------
describe('routing — 04 B10d no wallet re-read on going offline (A-48)', () => {
  let currentStateDesc: PropertyDescriptor | undefined;
  const WALLET_READS = ['profiles', 'my_role_assignments', 'my_memberships', 'my_visits'] as const;
  const readCounts = () => Object.fromEntries(WALLET_READS.map((t) => [t, callsTo(t)]));
  /** Lets every pending read and effect run (timers flushed), with no foreground and no focus change. */
  const settle = async () => {
    for (let i = 0; i < 5; i++) await b8Settle();
  };
  const setOnline = async (view: { rerender: (el: React.ReactElement) => unknown }, value: boolean) => {
    useOnline.mockReturnValue(value);
    await act(async () => {
      await view.rerender(<Index />);
    });
    await settle();
  };

  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockB8Params.current = {};
    jest.mocked(b9bUseIsFocused).mockImplementation(() => true);
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Member' }] },
      my_role_assignments: { rows: [] },
      my_memberships: { rows: [membershipRow(10)] },
      ledger_history: { rows: [openingRow(10)] },
      my_visits: { rows: [] },
    };
  });

  afterEach(() => {
    if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
    jest.mocked(b9bUseIsFocused).mockImplementation(() => true);
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('R1 wallet loaded; online true → false (rerender, no foreground, timers flushed) → no new profiles / my_role_assignments / my_memberships / my_visits read; "No connection" shown', async () => {
    const view = await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    await settle();
    expect(callsTo('profiles')).toBeGreaterThan(0);
    expect(screen.queryByText('No connection')).toBeNull();
    const before = readCounts();

    await setOnline(view, false);

    expect(await screen.findByText('No connection')).toBeOnTheScreen();
    expect(readCounts()).toEqual(before);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('R2 guard then false → true → exactly one new profiles read', async () => {
    const view = await render(<Index />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    await settle();
    await setOnline(view, false);
    expect(await screen.findByText('No connection')).toBeOnTheScreen();
    const before = callsTo('profiles');

    await setOnline(view, true);

    await waitFor(() => expect(callsTo('profiles')).toBe(before + 1));
    await settle();
    expect(callsTo('profiles')).toBe(before + 1);
    expect(screen.queryByText('No connection')).toBeNull();
    expect(screen.getByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------------------------
// 05 B5 — staff entry in place (AC-27, UX-AC-1, UX-AC-17 Index part; UX §1, §2h; D-29; architect ruling F2 (a), plan
// Deviation D-8). Additions only. Same fake, router double and setup as the 04 B8 block. These cases render only
// `app/index` (no module new in 05-B is imported here; tester A-9 placement).
// Contract (plan B5): the staff branch of the home route renders, IN PLACE (no navigation, `app/index.tsx` unchanged):
// one center → the Queue for it (`queue-tab-tea`, header center name), nothing read from or written to the device;
// two or more → the stored `wp_staff_center:<userId>` center's Queue when it is still assigned, else the chooser
// ("Choose your center"; rows "{name}, {role}"), with "You no longer have access to {name}. Choose a center." when the
// stored center was seen earlier in this run. A row tap stores the key and shows that Queue. Member view is reachable
// from the chooser row or the Queue's More ("Member view"), in memory only; "Staff view" returns to the Queue or the
// chooser. Index keeps its 02/03 duties while the Queue is shown (role re-read → ENDED once; unsolicited SIGNED_OUT →
// sign-in with the access-changed info). No router call with a `/queue` path ever.
// ---------------------------------------------------------------------------------------------
describe('routing — 05 B5 staff entry in place', () => {
  let currentStateDesc: PropertyDescriptor | undefined;
  const CENTER_C = 'cccccccc-0000-4000-8000-00000000000c';
  const ROW_B = (): Row => assignment('staff', B8_CENTER_B, 'E2E Center B', 'e2e-center-b');
  const ROW_C = (): Row => assignment('staff', CENTER_C, 'E2E Center C', 'e2e-center-c');
  const KEY = `wp_staff_center:${USER_ID}`;
  const staffKeyWrites = () => jest.mocked(secureStorage.setItem).mock.calls.filter(([k]) => String(k).startsWith('wp_staff_center:'));
  const queueNavigations = () =>
    [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls, ...b8Nav.replace.mock.calls]
      .map(([to]) => (typeof to === 'string' ? to : String((to as { pathname?: string })?.pathname ?? '')))
      .filter((path) => path.startsWith('/queue'));

  beforeEach(() => {
    eqCalls = [];
    authCallback = null;
    appStateHandlers = [];
    mockB8Params.current = {};
    mockDb.session = SESSION;
    useOnline.mockReturnValue(true);
    supabase.from.mockImplementation(richFrom);
    auth.onAuthStateChange!.mockImplementation((cb: (event: string, session: unknown) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    auth.signOut!.mockImplementation(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
      return { error: null };
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
      if (type === 'change') appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      } as ReturnType<typeof AppState.addEventListener>;
    });
    currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
    jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    mockDb.tables = {
      profiles: { rows: [{ id: USER_ID, display_name: 'E2E Staff' }] },
      my_role_assignments: { rows: [B5_STAFF_AT_A] },
      my_memberships: { rows: [membershipRow(3)] },
      ledger_history: { rows: [openingRow(3)] },
      my_visits: { rows: [] },
      staff_queue: { rows: [] },
    };
  });

  afterEach(() => {
    if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
    supabase.from.mockImplementation(originalFrom);
    auth.onAuthStateChange!.mockImplementation(originalOnAuth);
    auth.signOut!.mockImplementation(originalSignOut);
    useOnline.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it('one center → Queue in place (`queue-tab-tea`, header "E2E Center"), no chooser, no `wp_staff_center:` setItem', async () => {
    await render(<Index />);
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();
    expect(screen.queryByText(/Queues arrive soon/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change center' })).toBeNull();
    await waitFor(() => expect(callsTo('staff_queue')).toBeGreaterThan(0));
    expect(eqCalls).toContainEqual(['staff_queue', 'center_id', B5_CENTER_A]);
    await b8Settle();
    expect(staffKeyWrites()).toEqual([]);
    expect(queueNavigations()).toEqual([]);
  });

  it('two centers → chooser; stored valid → Queue in place; stale → chooser + lost-center info line', async () => {
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, ROW_B()] };
    // Nothing stored → the chooser, no Queue read.
    const first = await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center, Staff')).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center B, Staff')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(screen.queryByText(/You no longer have access to/)).toBeNull();
    expect(callsTo('staff_queue')).toBe(0);
    expect(secureStorage.getItem).toHaveBeenCalledWith(KEY);
    await first.unmount();

    // Stored E2E Center B (still assigned) → its Queue directly (restart).
    jest.mocked(secureStorage.getItem).mockImplementation(async (k: string) => (k === KEY ? B8_CENTER_B : null));
    await render(<Index />);
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center B' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Change center' })).toBeOnTheScreen();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();

    // E2E Center B's assignment is removed (two centers remain): the chooser with the info line, no ENDED.
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, ROW_C()] };
    await foreground();
    expect(await screen.findByText('You no longer have access to E2E Center B. Choose a center.')).toBeOnTheScreen();
    expect(screen.getByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center C, Staff')).toBeOnTheScreen();
    expect(screen.queryByLabelText('E2E Center B, Staff')).toBeNull();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(staffKeyWrites()).toEqual([]);
    expect(queueNavigations()).toEqual([]);
  });

  it('choosing a chooser row stores the key, then `queue-tab-tea` and header "E2E Center B" in place', async () => {
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, ROW_B()] };
    await render(<Index />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'E2E Center B, Staff' }));
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center B' })).toBeOnTheScreen();
    expect(screen.queryByText(B5Q_CHOOSER)).toBeNull();
    expect(staffKeyWrites()).toEqual([[KEY, B8_CENTER_B]]);
    await waitFor(() => expect(eqCalls).toContainEqual(['staff_queue', 'center_id', B8_CENTER_B]));
    expect(eqCalls.filter(([t, c, v]) => t === 'staff_queue' && c === 'center_id' && v !== B8_CENTER_B)).toEqual([]);
    // Still the home route: Index stays mounted (the greeting-less Queue, no sign-in), nothing navigated.
    expect(screen.queryByLabelText('Phone number')).toBeNull();
    expect(queueNavigations()).toEqual([]);
    expect(b8Nav.push).not.toHaveBeenCalled();
    expect(b8Nav.replace).not.toHaveBeenCalled();
  });

  it('one center: Queue → More → Member view → wallet pill; "Staff view" → Queue in place; Member view in memory only', async () => {
    const first = await render(<Index />);
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Member view' }));
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Member view')).toBeOnTheScreen(); // header pill
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Staff view' }));
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);

    // Member view again, then a restart: the Queue, not the wallet; nothing about it was written.
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Member view' }));
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    await first.unmount();
    await render(<Index />);
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Staff view' })).toBeNull();
    expect(jest.mocked(secureStorage.setItem).mock.calls.filter(([k]) => !String(k).startsWith('wp_member_center:'))).toEqual([]);
    expect(queueNavigations()).toEqual([]);
  });

  it('two centers, nothing stored: "Staff view" from Member view → chooser', async () => {
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, ROW_B()] };
    await render(<Index />);
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    await fireEvent.press(await screen.findByRole('button', { name: MEMBER_VIEW_CARD }));
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Staff view' }));
    expect(await screen.findByText(B5Q_CHOOSER)).toBeOnTheScreen();
    expect(screen.getByLabelText('E2E Center, Staff')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(staffKeyWrites()).toEqual([]);
  });

  it('while the Queue is shown, a foreground re-read with no staff assignment → Member home + ENDED notice once (Index still mounted)', async () => {
    await render(<Index />);
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    mockDb.tables.my_role_assignments = { rows: [] };
    await foreground();
    expect(await screen.findByText(ENDED)).toBeOnTheScreen();
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Staff view' })).toBeNull();
    await foreground();
    await waitFor(() => expect(callsTo('my_role_assignments')).toBeGreaterThan(2));
    expect(screen.getAllByText(ENDED)).toHaveLength(1);
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(queueNavigations()).toEqual([]);
  });

  it('while the Queue is shown, an unsolicited SIGNED_OUT → sign-in with "Your access changed. Please sign in again."', async () => {
    await render(<Index />);
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    await act(async () => {
      mockDb.session = null;
      authCallback?.('SIGNED_OUT', null);
    });
    expect(await screen.findByText(ACCESS_CHANGED)).toBeOnTheScreen();
    expect(screen.getByLabelText('Phone number')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(queueNavigations()).toEqual([]);
  });

  it('no `router.replace`/`push`/`navigate` with a `/queue` path on any staff start', async () => {
    // One center.
    let view = await render(<Index />);
    await screen.findByTestId('queue-tab-tea');
    await b8Settle();
    await foreground();
    await b8Settle();
    await view.unmount();
    // Two centers, nothing stored.
    mockDb.tables.my_role_assignments = { rows: [B5_STAFF_AT_A, ROW_B()] };
    view = await render(<Index />);
    await screen.findByText(B5Q_CHOOSER);
    await b8Settle();
    await view.unmount();
    // Two centers, stored B.
    jest.mocked(secureStorage.getItem).mockImplementation(async (k: string) => (k === KEY ? B8_CENTER_B : null));
    await render(<Index />);
    await screen.findByTestId('queue-tab-tea');
    await b8Settle();
    expect(queueNavigations()).toEqual([]);
    expect(b8Opened()).toEqual([]);
  });
});
