// 08-A A4 (spec API §3 first block, Test strategy §3 row A15). `settingsError` checks the three platform settings
// before any call: intervals `Number.isInteger` and POLL_INTERVAL_MIN_MS..POLL_INTERVAL_MAX_MS (@wp/domain,
// 1000..30000), linger LINGER_MIN_S..LINGER_MAX_S (0..600, the platform_settings CHECK). `loadPlatformSettings` reads
// the 3-column grant with `.maybeSingle()`; 0 rows or an error → null. `supabaseServer` is mocked; no network.
// Red at the test commit: `apps/web/lib/platform-settings.ts` does not exist ("Cannot find module" from load()).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(),
  supabaseWithToken: vi.fn(),
  consoleAdmin: vi.fn(),
}));

import { supabaseServer } from '@/lib/supabase-server';

type PlatformSettings = { staffPollIntervalMs: number; tvPollIntervalMs: number; tvServedLingerS: number };
type SettingsModule = {
  LINGER_MIN_S: number;
  LINGER_MAX_S: number;
  settingsError(s: PlatformSettings): null | { field: keyof PlatformSettings; code: 'invalid_value' };
  loadPlatformSettings(): Promise<PlatformSettings | null>;
};
const SETTINGS_MODULE: string = '@/lib/platform-settings';
const load = async () => (await import(/* @vite-ignore */ SETTINGS_MODULE)) as SettingsModule;

const VALID: PlatformSettings = { staffPollIntervalMs: 2000, tvPollIntervalMs: 2000, tvServedLingerS: 60 };

describe('platform-settings: linger bounds (= platform_settings CHECK 0..600)', () => {
  it('LINGER_MIN_S = 0, LINGER_MAX_S = 600', async () => {
    const m = await load();
    expect(m.LINGER_MIN_S).toBe(0);
    expect(m.LINGER_MAX_S).toBe(600);
  });
});

describe('platform-settings: settingsError (row A15)', () => {
  it('the defaults 2000/2000/60 are valid', async () => {
    expect((await load()).settingsError(VALID)).toBeNull();
  });

  for (const field of ['staffPollIntervalMs', 'tvPollIntervalMs'] as const) {
    it(`${field}: 1000 and 30000 valid`, async () => {
      const { settingsError } = await load();
      expect(settingsError({ ...VALID, [field]: 1000 })).toBeNull();
      expect(settingsError({ ...VALID, [field]: 30000 })).toBeNull();
    });

    // 1500.5 is not whole; '2000' is a string (typed number, so cast), refused by Number.isInteger.
    for (const [name, bad] of [
      ['999', 999],
      ['30001', 30001],
      ['1500.5', 1500.5],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ["'2000'", '2000' as unknown as number],
    ] as const) {
      it(`${field}: ${name} refused with the field name`, async () => {
        const { settingsError } = await load();
        expect(settingsError({ ...VALID, [field]: bad })).toEqual({ field, code: 'invalid_value' });
      });
    }
  }

  it('tvServedLingerS: 0 and 600 valid', async () => {
    const { settingsError } = await load();
    expect(settingsError({ ...VALID, tvServedLingerS: 0 })).toBeNull();
    expect(settingsError({ ...VALID, tvServedLingerS: 600 })).toBeNull();
  });

  for (const [name, bad] of [
    ['-1', -1],
    ['601', 601],
    ['0.5', 0.5],
  ] as const) {
    it(`tvServedLingerS: ${name} refused with the field name`, async () => {
      const { settingsError } = await load();
      expect(settingsError({ ...VALID, tvServedLingerS: bad })).toEqual({ field: 'tvServedLingerS', code: 'invalid_value' });
    });
  }
});

describe('platform-settings: settingsError with several invalid fields (API §9 #4: first in order staff, tv, linger)', () => {
  it('all three invalid → staffPollIntervalMs', async () => {
    const { settingsError } = await load();
    expect(settingsError({ staffPollIntervalMs: 999, tvPollIntervalMs: 30001, tvServedLingerS: 601 })).toEqual({
      field: 'staffPollIntervalMs',
      code: 'invalid_value',
    });
  });

  it('tv and linger invalid → tvPollIntervalMs', async () => {
    const { settingsError } = await load();
    expect(settingsError({ ...VALID, tvPollIntervalMs: Number.NaN, tvServedLingerS: -1 })).toEqual({
      field: 'tvPollIntervalMs',
      code: 'invalid_value',
    });
  });

  it('staff and linger invalid (tv valid) → staffPollIntervalMs', async () => {
    const { settingsError } = await load();
    expect(settingsError({ ...VALID, staffPollIntervalMs: 1500.5, tvServedLingerS: 0.5 })).toEqual({
      field: 'staffPollIntervalMs',
      code: 'invalid_value',
    });
  });
});

// ---- loadPlatformSettings: a fake client recording every builder call -------------------------------------------
type Call = { method: string; args: unknown[] };
type Reply = { data: unknown; error: { message: string } | null };
let requests: { table: string; calls: Call[] }[] = [];

function fakeClient(reply: Reply) {
  requests = [];
  return {
    from(table: string) {
      const req = { table, calls: [] as Call[] };
      requests.push(req);
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'order', 'limit', 'single', 'maybeSingle']) {
        builder[method] = (...args: unknown[]) => {
          req.calls.push({ method, args });
          return builder;
        };
      }
      builder.then = (resolve: (r: Reply) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(reply).then(resolve, reject);
      return builder;
    },
  };
}

function use(reply: Reply) {
  vi.mocked(supabaseServer).mockResolvedValue(fakeClient(reply) as never);
}

beforeEach(() => {
  vi.mocked(supabaseServer).mockReset();
});

describe('platform-settings: loadPlatformSettings (3-column grant, maybeSingle)', () => {
  it('one request: platform_settings, the exact select string, then maybeSingle(); maps to camelCase', async () => {
    use({ data: { staff_poll_interval_ms: 3000, tv_poll_interval_ms: 2000, tv_served_linger_s: 60 }, error: null });
    const result = await (await load()).loadPlatformSettings();
    expect(result).toEqual({ staffPollIntervalMs: 3000, tvPollIntervalMs: 2000, tvServedLingerS: 60 });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.table).toBe('platform_settings');
    expect(requests[0]!.calls).toEqual([
      { method: 'select', args: ['staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s'] },
      { method: 'maybeSingle', args: [] },
    ]);
  });

  it('0 rows (data null) → null', async () => {
    use({ data: null, error: null });
    expect(await (await load()).loadPlatformSettings()).toBeNull();
  });

  it('read error → null', async () => {
    use({ data: null, error: { message: 'permission denied' } });
    expect(await (await load()).loadPlatformSettings()).toBeNull();
  });
});
