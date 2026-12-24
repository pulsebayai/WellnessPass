// 14 S6 (batch W-SHIM; spec §3.7, §6.4, T6; A1-sentry-ok: `@sentry/react-native` works on web): `sentry.web.ts`
// exports `initSentry()` and `Sentry` (with `wrap`), like native `sentry.ts`. Init options (exact):
//   dsn = EXPO_PUBLIC_SENTRY_DSN, environment = EXPO_PUBLIC_WP_ENV, release = `wellnesspass@<expo version>`,
//   dist = 'web', sendDefaultPii = false, tracesSampleRate = 0, beforeSend(event, hint) = scrubEvent(event) (@wp/domain),
//   beforeBreadcrumb drops categories ui.click / ui.input / ui.keypress / console (returns null) and passes every
//   other breadcrumb through scrubEvent. No `expo-updates` import on web (no Session Replay, no tracing).
// jest-expo resolves native files, so the `.web` file is loaded by its explicit path.
import { scrubEvent } from '@wp/domain';

const mockInit = jest.fn();
const mockWrap = jest.fn((c: unknown) => c);
jest.mock('@sentry/react-native', () => ({
  __esModule: true,
  init: (...a: unknown[]) => mockInit(...a),
  wrap: (c: unknown) => mockWrap(c),
  captureException: jest.fn(),
}));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.1.0' } } }));
jest.mock('expo-updates', () => {
  throw new Error('expo-updates must not be imported on web (spec §3.7)');
});

declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');
const { join } = jest.requireActual<{ join: (...p: string[]) => string }>('path');
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

type Mod = { initSentry: () => void; Sentry: { wrap: (c: unknown) => unknown } };
type Options = Record<string, unknown> & {
  beforeSend: (e: unknown) => unknown;
  beforeBreadcrumb: (b: Record<string, unknown>) => unknown;
};

const DSN = 'https://publickey@o0.ingest.us.sentry.io/0';
const saved = { dsn: process.env.EXPO_PUBLIC_SENTRY_DSN, env: process.env.EXPO_PUBLIC_WP_ENV };

function loadWeb(): Mod {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require('./sentry.web');
  });
  return mod as unknown as Mod;
}
function initOptions(): Options {
  const m = loadWeb();
  m.initSentry();
  expect(mockInit).toHaveBeenCalledTimes(1);
  return mockInit.mock.calls[0]![0] as Options;
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_SENTRY_DSN = DSN;
  process.env.EXPO_PUBLIC_WP_ENV = 'ci';
});
afterEach(() => {
  if (saved.dsn === undefined) delete process.env.EXPO_PUBLIC_SENTRY_DSN;
  else process.env.EXPO_PUBLIC_SENTRY_DSN = saved.dsn;
  if (saved.env === undefined) delete process.env.EXPO_PUBLIC_WP_ENV;
  else process.env.EXPO_PUBLIC_WP_ENV = saved.env;
});

describe('14 S6 sentry.web (spec §3.7)', () => {
  it('exports initSentry and Sentry with wrap (same names as native)', () => {
    const m = loadWeb();
    expect(typeof m.initSentry).toBe('function');
    expect(typeof m.Sentry.wrap).toBe('function');
  });

  it('loading the module does not init Sentry by itself', () => {
    loadWeb();
    expect(mockInit).not.toHaveBeenCalled();
  });

  it('init options: dsn, environment, release, dist "web", no PII, no tracing', () => {
    const o = initOptions();
    expect(o.dsn).toBe(DSN);
    expect(o.environment).toBe('ci');
    expect(o.release).toBe('wellnesspass@1.1.0');
    expect(o.dist).toBe('web');
    expect(o.sendDefaultPii).toBe(false);
    expect(o.tracesSampleRate).toBe(0);
  });

  // Sentry calls beforeSend(event, hint) (@sentry/core client.js), so the option is checked by behaviour with a hint
  // as the second argument, not by identity: scrubEvent's own second parameter is its WeakSet, so passing scrubEvent
  // itself would throw on the hint and drop every event (same reason native sentry.ts wraps it).
  it('beforeSend(event, hint) returns exactly scrubEvent(event) (from @wp/domain): no throw, secrets removed', () => {
    const o = initOptions();
    const beforeSend = o.beforeSend as (e: unknown, hint: unknown) => unknown;
    const event = {
      event_id: 'e1',
      message: 'pin-login failed for +91 90000 01234 with pin: 482915',
      user: { phone: '+919000001234' },
      request: { headers: { authorization: 'Bearer test-access-token', cookie: 'sb=test-cookie' } },
      extra: { body: { phone: '9000001234', pin: '482915', refresh_token: 'test-refresh-token' } },
      breadcrumbs: [{ category: 'fetch', message: 'call for 90000 01234' }],
    };
    const expected = scrubEvent(JSON.parse(JSON.stringify(event)));
    let out: unknown;
    expect(() => {
      out = beforeSend(event, { event_id: 'x', originalException: new Error('x') });
    }).not.toThrow();
    expect(out).not.toBeNull();
    expect(out).toEqual(expected);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/90000\s?01234|9000001234/);
    expect(text).not.toMatch(/482915/);
    expect(text).not.toMatch(/test-access-token|test-cookie|test-refresh-token/);
    expect((out as { event_id: string }).event_id).toBe('e1');
  });

  it('no Session Replay or extra integrations are configured', () => {
    const o = initOptions();
    expect(o.replaysSessionSampleRate ?? 0).toBe(0);
    expect(o.replaysOnErrorSampleRate ?? 0).toBe(0);
    expect(o.profilesSampleRate ?? 0).toBe(0);
  });

  it.each(['ui.click', 'ui.input', 'ui.keypress', 'console'])('beforeBreadcrumb drops category %s', (category) => {
    const o = initOptions();
    const crumb = { category, message: 'Test Member +91 90000 01234', level: 'info' };
    expect(o.beforeBreadcrumb(crumb)).toBeNull();
  });

  it('beforeBreadcrumb scrubs other breadcrumbs (phone and PIN removed, crumb kept)', () => {
    const o = initOptions();
    const crumb = {
      category: 'fetch',
      message: 'pin-login for +91 90000 01234 with pin: 482915',
      data: { url: 'http://127.0.0.1:54321/functions/v1/pin-login', pin: '482915', phone: '+919000001234' },
    };
    const expected = scrubEvent(JSON.parse(JSON.stringify(crumb)));
    const out = o.beforeBreadcrumb(crumb) as Record<string, unknown> | null;
    expect(out).not.toBeNull();
    expect(out).toEqual(expected);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/90000\s?01234|9000001234/);
    expect(text).not.toMatch(/482915/);
    expect((out as { category: string }).category).toBe('fetch');
  });

  it('source has no expo-updates import (static)', () => {
    const src = readFileSync(join(__dirname, 'sentry.web.ts'), 'utf8');
    expect(src).not.toMatch(/expo-updates/);
    expect(src).toMatch(/scrubEvent/);
  });
});
