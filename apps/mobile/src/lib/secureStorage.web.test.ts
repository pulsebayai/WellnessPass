// 14 S5 (spec §3.1, §3.2, AC-5, T6): the web session storage adapter `secureStorage.web.ts` keeps the Supabase
// session and the centre preferences in `window.localStorage`, with the native `safe()` key transform, no
// chunking, and never throws (a blocked or full storage behaves as signed out). Also pins that the native
// adapter and `supabase.ts` stay as they are and that no native module imports the `.web` file.
import { installWebGlobals, type WebGlobals } from '../test-utils/webGlobals';

declare const __dirname: string;
const { readFileSync, readdirSync, statSync } = jest.requireActual<{
  readFileSync: { (path: string, encoding: 'utf8'): string; (path: string): Uint8Array };
  readdirSync: (path: string) => string[];
  statSync: (path: string) => { isDirectory(): boolean };
}>('fs');
const { join, relative } = jest.requireActual<{ join: (...p: string[]) => string; relative: (a: string, b: string) => string }>('path');
const { createHash } = jest.requireActual<{
  createHash: (alg: string) => { update(b: Uint8Array): { digest(enc: 'hex'): string } };
}>('crypto');
const requireResolve = (require as unknown as { resolve: (id: string) => string }).resolve;
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

const mockNative = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (k: string) => mockNative.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockNative.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockNative.delete(k)),
}));

type Adapter = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

const LIB = __dirname;
const SRC = join(__dirname, '..');
const WEB_FILE = join(LIB, 'secureStorage.web.ts');

// Pinned from main ea18c9f (14 spec §3: Android source files stay byte-identical; §3.1: supabase.ts unchanged).
const NATIVE_SHA256 = '65f46a3771c9edd0653f8f2c3343b7b6f3c5ec62d3350de770217941b384e968';

const KEYS = [
  'sb-127.0.0.1-auth-token',
  'sb-ywubiirafqprhipoihak-auth-token',
  'sb-ywubiirafqprhipoihak-auth-token-code-verifier',
  'wp_staff_center:11111111-2222-4333-8444-555555555555',
  'wp_member_center:11111111-2222-4333-8444-555555555555',
  'a b/c?d=e&f#g',
  'plain_key.v1-x',
  'ключ:é',
];

function loadWeb(): Adapter {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require('./secureStorage.web');
  });
  return mod.secureStorage as Adapter;
}

function loadNative(): Adapter {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require('./secureStorage');
  });
  return mod.secureStorage as Adapter;
}

/** Native key transform observed through the native adapter: it writes `<safe(key)>.n` last. */
async function nativeSafe(key: string): Promise<string> {
  mockNative.clear();
  await loadNative().setItem(key, 'v');
  const countKey = [...mockNative.keys()].find((k) => k.endsWith('.n'));
  if (!countKey) throw new Error('native adapter wrote no count key');
  return countKey.slice(0, -2);
}

let web: WebGlobals;
let logSpies: jest.SpyInstance[];

beforeEach(() => {
  jest.clearAllMocks();
  mockNative.clear();
  web = installWebGlobals();
  logSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    jest.spyOn(console, m).mockImplementation(() => undefined),
  );
});

afterEach(() => {
  for (const s of logSpies) s.mockRestore();
  web.restore();
});

function expectNothingLogged(): void {
  for (const s of logSpies) expect(s).not.toHaveBeenCalled();
}

describe('secureStorage.web: exports (same as native, spec §3)', () => {
  it('exports exactly `secureStorage` with getItem, setItem and removeItem, like the native module', () => {
    let webMod: Record<string, unknown> = {};
    let nativeMod: Record<string, unknown> = {};
    jest.isolateModules(() => {
      webMod = require('./secureStorage.web');
    });
    jest.isolateModules(() => {
      nativeMod = require('./secureStorage');
    });
    expect(Object.keys(webMod).sort()).toEqual(Object.keys(nativeMod).sort());
    const a = webMod.secureStorage as Record<string, unknown>;
    expect(Object.keys(a).sort()).toEqual(['getItem', 'removeItem', 'setItem']);
    for (const k of ['getItem', 'setItem', 'removeItem']) expect(typeof a[k]).toBe('function');
  });

  it('does not import expo-secure-store and logs nothing (no token in a log line, AC-5)', () => {
    const src = readFileSync(WEB_FILE, 'utf8');
    expect(src).not.toMatch(/expo-secure-store/);
    expect(src).not.toMatch(/\bconsole\./);
  });
});

describe('secureStorage.web: localStorage with the native key transform', () => {
  it.each(KEYS)('stores %j under the same key the native adapter uses (safe())', async (key) => {
    const expected = await nativeSafe(key);
    const s = loadWeb();
    await s.setItem(key, 'value-1');
    expect([...web.storage.map.keys()]).toEqual([expected]);
    expect(web.storage.map.get(expected)).toBe('value-1');
    expect(expected).toMatch(/^[\w.-]+$/);
  });

  it('writes preference keys as wp_staff_center_<userId> / wp_member_center_<userId> (spec §3.2)', async () => {
    const s = loadWeb();
    const uid = '11111111-2222-4333-8444-555555555555';
    await s.setItem(`wp_staff_center:${uid}`, 'c1');
    await s.setItem(`wp_member_center:${uid}`, 'c2');
    expect(web.storage.map.get(`wp_staff_center_${uid}`)).toBe('c1');
    expect(web.storage.map.get(`wp_member_center_${uid}`)).toBe('c2');
  });

  it('round-trips values and reads null for a missing key', async () => {
    const s = loadWeb();
    expect(await s.getItem('sb-127.0.0.1-auth-token')).toBeNull();
    const session = JSON.stringify({ access_token: 'eyJ.test.token', refresh_token: 'r-test' });
    await s.setItem('sb-127.0.0.1-auth-token', session);
    expect(await s.getItem('sb-127.0.0.1-auth-token')).toBe(session);
    await s.setItem('sb-127.0.0.1-auth-token', 'short');
    expect(await s.getItem('sb-127.0.0.1-auth-token')).toBe('short');
    expectNothingLogged();
  });

  it('reads what the browser already holds under the transformed key (another tab or an earlier load)', async () => {
    web.storage.map.set('sb-127.0.0.1-auth-token', 'from-before');
    web.storage.map.set('wp_staff_center_u-1', 'c9');
    const s = loadWeb();
    expect(await s.getItem('sb-127.0.0.1-auth-token')).toBe('from-before');
    expect(await s.getItem('wp_staff_center:u-1')).toBe('c9');
  });

  it('does not chunk: a large value is one localStorage entry, no count or part keys', async () => {
    const s = loadWeb();
    const big = 'x'.repeat(20000) + 'END';
    await s.setItem('sb-127.0.0.1-auth-token', big);
    expect(web.storage.map.size).toBe(1);
    expect(web.storage.map.get('sb-127.0.0.1-auth-token')).toBe(big);
    expect([...web.storage.map.keys()].some((k) => /\.(n|\d+)$/.test(k))).toBe(false);
    expect(await s.getItem('sb-127.0.0.1-auth-token')).toBe(big);
    expect(web.storage.calls.filter((c) => c.op === 'setItem')).toHaveLength(1);
  });

  it('removeItem deletes the entry (sign-out clears the session) and leaves other keys', async () => {
    const s = loadWeb();
    await s.setItem('sb-127.0.0.1-auth-token', 'session');
    await s.setItem('wp_member_center:u-1', 'c1');
    await s.removeItem('sb-127.0.0.1-auth-token');
    expect(await s.getItem('sb-127.0.0.1-auth-token')).toBeNull();
    expect(web.storage.map.has('sb-127.0.0.1-auth-token')).toBe(false);
    expect(web.storage.map.get('wp_member_center_u-1')).toBe('c1');
    await expect(s.removeItem('never-set')).resolves.toBeUndefined();
  });

  it('every method returns a Promise and setItem/removeItem resolve to undefined', async () => {
    const s = loadWeb();
    const p1 = s.setItem('k', 'v');
    const p2 = s.getItem('k');
    const p3 = s.removeItem('k');
    for (const p of [p1, p2, p3]) expect(p).toBeInstanceOf(Promise);
    await expect(p1).resolves.toBeUndefined();
    await expect(p2).resolves.toBe('v');
    await expect(p3).resolves.toBeUndefined();
  });
});

describe('secureStorage.web: storage exceptions are swallowed (spec §3.1, Safari quota, blocked storage)', () => {
  const ops = async (s: Adapter) => {
    let get: unknown = 'unset';
    let set: unknown = 'unset';
    let rem: unknown = 'unset';
    expect(() => {
      void s.getItem('sb-127.0.0.1-auth-token').then((v) => (get = v));
      void s.setItem('sb-127.0.0.1-auth-token', 'v').then((v) => (set = v));
      void s.removeItem('sb-127.0.0.1-auth-token').then((v) => (rem = v));
    }).not.toThrow();
    await expect(s.getItem('sb-127.0.0.1-auth-token')).resolves.toBeNull();
    await expect(s.setItem('sb-127.0.0.1-auth-token', 'v')).resolves.toBeUndefined();
    await expect(s.removeItem('sb-127.0.0.1-auth-token')).resolves.toBeUndefined();
    await Promise.resolve();
    expect(get).toBeNull();
    expect(set).toBeUndefined();
    expect(rem).toBeUndefined();
  };

  it('getItem throwing → null; setItem/removeItem throwing → resolve', async () => {
    web.storage.setFailure('all');
    await ops(loadWeb());
    expectNothingLogged();
  });

  it('only setItem throwing (QuotaExceededError) → setItem resolves; reads still work', async () => {
    web.storage.map.set('sb-127.0.0.1-auth-token', 'kept');
    web.storage.setFailure('set');
    const s = loadWeb();
    await expect(s.setItem('sb-127.0.0.1-auth-token', 'x'.repeat(10))).resolves.toBeUndefined();
    await expect(s.getItem('sb-127.0.0.1-auth-token')).resolves.toBe('kept');
  });

  it('only removeItem throwing → resolves', async () => {
    web.storage.setFailure('remove');
    await expect(loadWeb().removeItem('k')).resolves.toBeUndefined();
  });

  it('only getItem throwing → null', async () => {
    web.storage.setFailure('get');
    await expect(loadWeb().getItem('k')).resolves.toBeNull();
  });

  it('reading window.localStorage itself throws (SecurityError) → null / resolve, also at import', async () => {
    web.restore();
    web = installWebGlobals({ storageFailure: 'access' });
    let s: Adapter | undefined;
    expect(() => {
      s = loadWeb();
    }).not.toThrow();
    await ops(s as Adapter);
    expectNothingLogged();
  });

  it('no localStorage at all → null / resolve', async () => {
    web.restore();
    await ops(loadWeb());
  });
});

describe('native adapter unchanged and never resolved to the .web file (spec §3, W rules)', () => {
  it('native secureStorage.ts is byte-identical to main', () => {
    const sha = createHash('sha256').update(readFileSync(join(LIB, 'secureStorage.ts'))).digest('hex');
    expect(sha).toBe(NATIVE_SHA256);
  });

  it('supabase.ts still imports ./secureStorage (no .web path) and keeps detectSessionInUrl: false', () => {
    const src = readFileSync(join(LIB, 'supabase.ts'), 'utf8');
    expect(src).toMatch(/import \{ secureStorage \} from '\.\/secureStorage';/);
    expect(src).toMatch(/storage: secureStorage\b/);
    expect(src).toMatch(/detectSessionInUrl: false/);
    expect(src).not.toMatch(/secureStorage\.web/);
  });

  it('the native resolver picks secureStorage.ts, not the .web sibling', () => {
    expect(requireResolve('./secureStorage')).toBe(join(LIB, 'secureStorage.ts'));
    expect(requireResolve('./secureStorage.web')).toBe(WEB_FILE);
  });

  it('no non-test source file names secureStorage.web in an import or require', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name === 'test-utils' || name === '__fixtures__' || name === 'node_modules') continue;
          walk(p);
        } else if (/\.(ts|tsx|js|jsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
          if (/secureStorage\.web['"]/.test(readFileSync(p, 'utf8'))) offenders.push(relative(SRC, p));
        }
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  });

  it('the web file exists beside the native one and imports no native-only module', () => {
    const src = readFileSync(WEB_FILE, 'utf8');
    expect(src).not.toMatch(/from 'react-native'|require\('react-native'\)/);
    expect(src).not.toMatch(/Platform\.OS/);
  });
});
