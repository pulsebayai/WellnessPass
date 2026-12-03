// 02 step 33b (A-45 / D-33): unit tests for the post-mint re-check helpers in ./session.ts. Pure Deno, fake
// clients, no stack, no network.
// Contract (plan A-45 "Builder" step 2):
//   confirmMinted(admin: SupabaseClient, userId: string, hashes: string[]): Promise<'ok' | 'stale' | 'error'>
//     = admin.rpc('pin_still_current', { p_user_id: userId, p_hashes: hashes }), called once;
//       error → 'error'; data === true → 'ok'; anything else → 'stale'.
//   revokeMinted(admin: SupabaseClient, session: MintedSession, fn: 'pin-login' | 'pin-change', userId: string)
//     : Promise<void> = admin.auth.admin.signOut(session.access_token, 'local'), called once, inside try/catch;
//       on {error} or a throw: console.error(`${fn}: revoke failed`, userId, status) with status = error.status ?? 0
//       (D-32: no token, no message); never throws.
// The module is loaded dynamically and cast, so that until the builder adds the two exports these cases fail one
// by one ("… is not exported") instead of a type error aborting every other test in the functions job.
import { assert, assertEquals } from 'jsr:@std/assert@1';

type Status = 'ok' | 'stale' | 'error';
type Minted = { access_token: string; refresh_token: string; expires_at: number | undefined };
type Api = {
  confirmMinted: (admin: unknown, userId: string, hashes: string[]) => Promise<Status>;
  revokeMinted: (admin: unknown, session: Minted, fn: 'pin-login' | 'pin-change', userId: string) => Promise<void>;
};

const mod = (await import('./session.ts')) as unknown as Partial<Api>;

function api(): Api {
  assert(typeof mod.confirmMinted === 'function', 'session.ts must export confirmMinted(admin, userId, hashes)');
  assert(typeof mod.revokeMinted === 'function', 'session.ts must export revokeMinted(admin, session, fn, userId)');
  return mod as Api;
}

const USER = '00000000-0000-4000-8000-00000000c3b1';
const HASHES = ['$2b$08$E2EtestOnlyNotARealBcryptAxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', '$2b$08$E2EtestOnlyNotARealBcryptBxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'];
// Token-shaped test values (not real JWTs); the log assertions look for them and their distinctive parts.
const SESSION: Minted = {
  access_token: 'eyJE2Etest.access-E2EtokenA1b2C3.sig-E2E',
  refresh_token: 'E2Erefresh-Zz9Yy8',
  expires_at: 1_900_000_000,
};

/** Fake admin client that records rpc calls and answers with `result` (or throws it if it is an Error). */
function rpcClient(result: unknown) {
  const calls: { fn: string; args: unknown }[] = [];
  const client = {
    rpc(fn: string, args: unknown) {
      calls.push({ fn, args });
      if (result instanceof Error) return Promise.reject(result);
      return Promise.resolve(result);
    },
  };
  return { client, calls };
}

/** Fake admin client for signOut; `behaviour` = a resolved value or a function that throws / rejects. */
function signOutClient(behaviour: unknown | (() => unknown)) {
  const calls: unknown[][] = [];
  const client = {
    auth: {
      admin: {
        signOut(...args: unknown[]) {
          calls.push(args);
          return typeof behaviour === 'function' ? (behaviour as () => unknown)() : Promise.resolve(behaviour);
        },
      },
    },
  };
  return { client, calls };
}

/** Captures console.error for the duration of `fn`. */
async function captureErrors(fn: () => Promise<void>): Promise<unknown[][]> {
  const logged: unknown[][] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    await fn();
  } finally {
    console.error = orig;
  }
  return logged;
}

/** No logged argument may hold the access or refresh token, whole or in part. */
function assertNoTokens(logged: unknown[][]) {
  const text = JSON.stringify(logged, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v));
  for (const part of [SESSION.access_token, SESSION.refresh_token, 'E2EtokenA1b2C3', 'Zz9Yy8', 'eyJE2Etest']) {
    assert(!text.includes(part), `a log argument holds a token part (${part})`);
  }
}

// confirmMinted ------------------------------------------------------------------------------------------------

Deno.test('confirmMinted: calls rpc("pin_still_current", {p_user_id, p_hashes}) exactly once; true → "ok"', async () => {
  const { client, calls } = rpcClient({ data: true, error: null });
  const r = await api().confirmMinted(client, USER, HASHES);
  assertEquals(r, 'ok');
  assertEquals(calls, [{ fn: 'pin_still_current', args: { p_user_id: USER, p_hashes: HASHES } }]);
});

Deno.test('confirmMinted: data false → "stale"', async () => {
  const { client, calls } = rpcClient({ data: false, error: null });
  assertEquals(await api().confirmMinted(client, USER, HASHES), 'stale');
  assertEquals(calls.length, 1);
});

Deno.test('confirmMinted: data null → "stale" (only true confirms)', async () => {
  const { client } = rpcClient({ data: null, error: null });
  assertEquals(await api().confirmMinted(client, USER, HASHES), 'stale');
});

Deno.test('confirmMinted: {error} → "error" (caller fails closed)', async () => {
  const { client, calls } = rpcClient({ data: null, error: { code: '57014', message: 'E2E canceling statement' } });
  assertEquals(await api().confirmMinted(client, USER, HASHES), 'error');
  assertEquals(calls.length, 1, 'no retry');
});

// revokeMinted -------------------------------------------------------------------------------------------------

Deno.test('revokeMinted: calls auth.admin.signOut(access_token, "local") exactly once; success logs nothing', async () => {
  const { client, calls } = signOutClient({ data: null, error: null });
  let result: unknown = 'unset';
  const logged = await captureErrors(async () => { result = await api().revokeMinted(client, SESSION, 'pin-login', USER); });
  assertEquals(result, undefined, 'resolves to void');
  assertEquals(calls, [[SESSION.access_token, 'local']]);
  assertEquals(logged, []);
});

Deno.test('revokeMinted: {error:{status:403}} → logs exactly ["pin-login: revoke failed", userId, 403] and resolves', async () => {
  const { client, calls } = signOutClient({ data: null, error: { status: 403, message: `E2E bad jwt ${SESSION.access_token}` } });
  const logged = await captureErrors(() => api().revokeMinted(client, SESSION, 'pin-login', USER));
  assertEquals(calls.length, 1);
  assertEquals(logged, [['pin-login: revoke failed', USER, 403]]);
  assertNoTokens(logged);
});

Deno.test('revokeMinted: error without a status → logged status 0; the fn label is used ("pin-change")', async () => {
  const { client } = signOutClient({ data: null, error: { message: 'E2E no status' } });
  const logged = await captureErrors(() => api().revokeMinted(client, SESSION, 'pin-change', USER));
  assertEquals(logged, [['pin-change: revoke failed', USER, 0]]);
});

Deno.test('revokeMinted: signOut rejects → logs status 0 and resolves (never throws)', async () => {
  const { client, calls } = signOutClient(() => Promise.reject(new Error(`E2E network down ${SESSION.refresh_token}`)));
  const logged = await captureErrors(() => api().revokeMinted(client, SESSION, 'pin-change', USER));
  assertEquals(calls.length, 1);
  assertEquals(logged, [['pin-change: revoke failed', USER, 0]]);
  assertNoTokens(logged);
});

Deno.test('revokeMinted: signOut throws synchronously → logs status 0 and resolves (never throws)', async () => {
  const { client } = signOutClient(() => { throw new Error(`E2E sync throw ${SESSION.access_token}`); });
  const logged = await captureErrors(() => api().revokeMinted(client, SESSION, 'pin-login', USER));
  assertEquals(logged, [['pin-login: revoke failed', USER, 0]]);
  assertNoTokens(logged);
});
