// 08-A A8 (spec API §1b, FR-4; AC-A1 `waitingMs`, AC-A3, AC-A4 incl. offline, AC-A5/AC-A6 client half; T-A2, T-A7;
// Test strategy §3 rows A1, A3, A4, A5, A6 and §3a A9). `apps/web/lib/queue-monitor-logic.ts`: the console Queue
// monitor's pure poller logic (no React, no Next, no Supabase import; type-only import of `MonitorSnapshot`).
// No network and no DOM: the poller gets an injected `MonitorEnv` (fake clock = Vitest fake timers; a fetch double that
// answers, fails or holds until aborted). Fixture center ids and names only; no personal data.
// Every behaviour line of API §1b is a case below. Stale is inclusive (T-A7): 59,999 ms not stale, 60,000 ms stale.
// Red at the test commit: `apps/web/lib/queue-monitor-logic.ts` does not exist ("Cannot find module" from load()).
// 11 E-13 (A9, 11-A part; spec Console "open lists accept state 'queued'|'preparing'|'ready'; counts {queued, preparing,
// ready} per kind", AC-33 [A compat]): rows may be `ready`; `open.<kind>` has exactly queued, preparing, ready and must
// agree with the rows; anything else (served, locked, completed, a missing or wrong ready count) still fails closed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---- local copy of the API §1b contract (never imported) ----
type MonitorRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: 'tea' | 'shake'; state: 'queued' | 'preparing' | 'ready'; queuedAt: string };
type MonitorSnapshot = {
  serviceDay: string;
  serverNow: string;
  timezone: string;
  tea: MonitorRow[];
  shake: MonitorRow[];
  open: { tea: { queued: number; preparing: number; ready: number }; shake: { queued: number; preparing: number; ready: number } };
  context: { teaServed: number; shakeLocked: number };
};
type LiveBody = MonitorSnapshot & { centerId: string; centerName: string };
type MonitorStopReason = 'center_changed' | 'center_unavailable' | 'access_changed';
type MonitorStatus = 'live' | 'failed' | 'stale' | 'stopped';
type MonitorAnnouncement = 'manual_ok' | 'failed' | 'stale' | 'recovered';
type MonitorState = {
  body: LiveBody;
  lastOkAt: number;
  inFlight: boolean;
  manualInFlight: boolean;
  adoptedInFlight: boolean; // spec API §1b, §9 27
  lastAttemptFailed: boolean;
  online: boolean;
  stopReason: MonitorStopReason | null;
  activeCenterName: string | null;
  announcement: { kind: MonitorAnnouncement; seq: number } | null;
};
type MonitorEnv = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  fetch(url: string, init: RequestInit): Promise<Response>;
  isHidden(): boolean;
  isOnline(): boolean;
  navigate(path: '/console/access-changed'): void;
};
type LiveOutcome =
  | { kind: 'ok'; body: LiveBody }
  | { kind: 'failed' }
  | { kind: 'stop'; reason: MonitorStopReason; activeCenterName?: string };
type MonitorPoller = {
  start(): void;
  stop(): void;
  refreshNow(): void;
  onVisible(): void;
  onHidden(): void;
  onOnline(): void;
  onOffline(): void;
  state(): MonitorState;
};
type LogicModule = {
  MONITOR_REFRESH_MS: number;
  MONITOR_TIMEOUT_MS: number;
  MONITOR_STALE_MS: number;
  monitorIsStale(lastOkAt: number, now: number): boolean;
  monitorStatus(s: MonitorState, now: number): MonitorStatus;
  nextDelayMs(s: MonitorState, hidden: boolean): number | null;
  waitingMs(row: { queuedAt: string }, serverNow: string): number;
  liveRequest(centerId: string, signal: AbortSignal): { url: string; init: RequestInit };
  parseLiveBody(json: unknown, centerId: string): LiveBody | null;
  classifyLiveResponse(r: { type: string; status: number; json: unknown } | 'timeout' | 'network', centerId: string): LiveOutcome;
  createMonitorPoller(cfg: { centerId: string; initial: LiveBody; initialAt: number }, env: MonitorEnv, onChange: (s: MonitorState) => void): MonitorPoller;
  // R2 I-2 (spec §9 36): the poller's initialAt for a server-rendered snapshot
  monitorInitialAt(serverNow: string, clientNow: number): number;
};
const LOGIC_MODULE: string = '@/lib/queue-monitor-logic';
const load = async () => (await import(/* @vite-ignore */ LOGIC_MODULE)) as LogicModule;

// ---- fixtures ----
const CENTER = '10000000-0000-4000-8000-0000000000a1';
const OTHER_CENTER = '10000000-0000-4000-8000-0000000000b2';
const LIVE_URL = `/console/queue/live?center=${CENTER}`;
const T0 = Date.parse('2026-12-16T05:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function row(tokenNo: number, kind: 'tea' | 'shake', state: MonitorRow['state'], queuedAt: string, visitKind: 'member' | 'guest' = 'member'): MonitorRow {
  return { tokenNo, visitKind, kind, state, queuedAt };
}
function body(serverNow: string, tea: MonitorRow[] = [], shake: MonitorRow[] = []): LiveBody {
  const count = (rs: MonitorRow[], s: string) => rs.filter((r) => r.state === s).length;
  return {
    centerId: CENTER,
    centerName: 'E2E Center',
    serviceDay: '2026-12-16',
    serverNow,
    timezone: 'Asia/Kolkata',
    tea,
    shake,
    open: {
      tea: { queued: count(tea, 'queued'), preparing: count(tea, 'preparing'), ready: count(tea, 'ready') },
      shake: { queued: count(shake, 'queued'), preparing: count(shake, 'preparing'), ready: count(shake, 'ready') },
    },
    context: { teaServed: 1, shakeLocked: 2 },
  };
}
const INITIAL = body(iso(T0), [row(1, 'tea', 'queued', '2026-12-16T04:56:00.000000+00:00'), row(2, 'tea', 'preparing', '2026-12-16T04:57:00.000000+00:00', 'guest')], [
  row(3, 'shake', 'queued', '2026-12-16T04:58:00.000000+00:00'),
]);
const wire = (b: LiveBody) => ({ ok: true, ...b });

// ---- fetch double + harness ----
type Outcome = { status: number; type?: string; json?: unknown; badJson?: true } | { network: true } | { hold: true };
type FetchCall = { url: string; init: RequestInit; at: number; settle(o: Outcome): void };

function fakeResponse(o: { status: number; type?: string; json?: unknown; badJson?: true }): Response {
  const type = o.type ?? 'basic';
  return {
    type,
    status: o.status,
    ok: o.status >= 200 && o.status < 300,
    redirected: false,
    headers: new Headers(type === 'opaqueredirect' ? {} : { 'content-type': 'application/json' }),
    json: () => (o.badJson || type === 'opaqueredirect' ? Promise.reject(new SyntaxError('Unexpected end of JSON input')) : Promise.resolve(o.json)),
    text: () => Promise.resolve(o.badJson ? '<html>' : JSON.stringify(o.json ?? null)),
  } as unknown as Response;
}
function abortError(): Error {
  const e = new Error('The operation was aborted.');
  e.name = 'AbortError';
  return e;
}
const okAt = (ms: number, tea: MonitorRow[] = [], shake: MonitorRow[] = []): Outcome => ({ status: 200, json: wire(body(iso(T0 + ms), tea, shake)) });
/** A good answer whose serverNow is the fake clock at the moment of the request. */
const OK_NOW = (): Outcome => ({ status: 200, json: wire(body(iso(Date.now()))) });
const E503: Outcome = { status: 503, json: { ok: false, code: 'error' } };

type Change = { at: number; state: MonitorState };
type Harness = {
  calls: FetchCall[];
  changes: Change[];
  navigate: ReturnType<typeof vi.fn>;
  setHidden(h: boolean): void;
  setOnline(o: boolean): void;
  poller: MonitorPoller;
};

function harness(
  mod: LogicModule,
  opts: { answer?: (n: number) => Outcome; hidden?: boolean; online?: boolean; initialAt?: number; initial?: LiveBody } = {},
): Harness {
  const calls: FetchCall[] = [];
  const changes: Change[] = [];
  let hidden = opts.hidden ?? false;
  let online = opts.online ?? true;
  const answer = opts.answer ?? (() => OK_NOW());
  const navigate = vi.fn();
  const env: MonitorEnv = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    isHidden: () => hidden,
    isOnline: () => online,
    navigate: (path) => navigate(path),
    fetch: (url, init) =>
      new Promise<Response>((resolve, reject) => {
        const apply = (o: Outcome) => {
          if ('hold' in o) {
            const signal = init.signal;
            if (signal?.aborted) reject(abortError());
            else signal?.addEventListener('abort', () => reject(abortError()));
            return;
          }
          if ('network' in o) reject(new TypeError('Failed to fetch'));
          else resolve(fakeResponse(o));
        };
        const n = calls.length;
        calls.push({ url, init, at: Date.now(), settle: apply });
        apply(answer(n));
      }),
  };
  const poller = mod.createMonitorPoller(
    { centerId: CENTER, initial: opts.initial ?? INITIAL, initialAt: opts.initialAt ?? T0 },
    env,
    (s) => changes.push({ at: Date.now(), state: structuredClone(s) }),
  );
  current.push(poller);
  return {
    calls,
    changes,
    navigate,
    setHidden: (h) => {
      hidden = h;
    },
    setOnline: (o) => {
      online = o;
    },
    poller,
  };
}

/** Let resolved fetch / json chains run and fire 0 ms timers, without moving the clock. */
async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 30; j++) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
  }
}
/** Advance the fake clock to exactly T0 + ms (absolute), running timers and promise chains on the way. */
async function at(ms: number): Promise<void> {
  const target = T0 + ms;
  const now = Date.now();
  if (target < now) throw new Error(`test bug: clock already at +${now - T0}`);
  await vi.advanceTimersByTimeAsync(target - now);
  await flush();
}
const rel = (c: { at: number }) => c.at - T0;
/** Announcements in the order they were made (distinct seq values seen through onChange and state()). */
function announcements(h: Harness): MonitorAnnouncement[] {
  const seen = new Map<number, MonitorAnnouncement>();
  for (const s of [...h.changes.map((c) => c.state), h.poller.state()]) {
    if (s.announcement && !seen.has(s.announcement.seq)) seen.set(s.announcement.seq, s.announcement.kind);
  }
  return [...seen.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}

let current: MonitorPoller[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: T0 });
  current = [];
});
afterEach(() => {
  for (const p of current) {
    try {
      p.stop();
    } catch {
      // a broken stop() is reported by its own test
    }
  }
  vi.useRealTimers();
});

function baseState(over: Partial<MonitorState> = {}): MonitorState {
  return {
    body: INITIAL,
    lastOkAt: T0,
    inFlight: false,
    manualInFlight: false,
    adoptedInFlight: false,
    lastAttemptFailed: false,
    online: true,
    stopReason: null,
    activeCenterName: null,
    announcement: null,
    ...over,
  };
}

// ---- constants and pure helpers ----
describe('queue-monitor-logic: constants (FR-4)', () => {
  it('MONITOR_REFRESH_MS 30000, MONITOR_TIMEOUT_MS 10000, MONITOR_STALE_MS 60000', async () => {
    const m = await load();
    expect(m.MONITOR_REFRESH_MS).toBe(30_000);
    expect(m.MONITOR_TIMEOUT_MS).toBe(10_000);
    expect(m.MONITOR_STALE_MS).toBe(60_000);
  });
});

describe('queue-monitor-logic: monitorIsStale (AC-A4, T-A7 inclusive)', () => {
  it('59,999 ms → not stale; 60,000 ms → stale; 60,001 ms → stale; 0 ms → not stale', async () => {
    const { monitorIsStale } = await load();
    expect(monitorIsStale(T0, T0 + 59_999)).toBe(false);
    expect(monitorIsStale(T0, T0 + 60_000)).toBe(true);
    expect(monitorIsStale(T0, T0 + 60_001)).toBe(true);
    expect(monitorIsStale(T0, T0)).toBe(false);
  });

  it('the module source does not use pollIsStale (strict >) and imports nothing from react, next or @supabase; the query module only as a type', async () => {
    await load(); // red for the same reason as every other case before the module exists
    const src = readFileSync(fileURLToPath(new URL('./queue-monitor-logic.ts', import.meta.url)), 'utf8');
    expect(src.includes('pollIsStale')).toBe(false);
    const specifiers = [...src.matchAll(/(?:^|\n)\s*(import|export)\s+(type\s+)?[^'"]*?from\s*['"]([^'"]+)['"]/g)].map((m) => ({
      typeOnly: Boolean(m[2]),
      spec: m[3]!,
    }));
    const bare = [...src.matchAll(/(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
    const dynamic = [...src.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
    const all = [...specifiers.map((s) => s.spec), ...bare, ...dynamic];
    for (const spec of all) {
      expect(spec).not.toMatch(/^(react|react-dom|next)(\/|$)/);
      expect(spec).not.toMatch(/^@supabase\//);
      expect(spec).not.toMatch(/supabase-server/);
    }
    for (const s of specifiers.filter((x) => /queue-monitor-query$/.test(x.spec))) expect(s.typeOnly).toBe(true);
    expect([...bare, ...dynamic].some((spec) => /queue-monitor-query$/.test(spec))).toBe(false);
  });
});

describe('queue-monitor-logic: monitorStatus (stopped > stale > failed > live)', () => {
  it('live; failed; stale beats failed at 60,000 ms; stopped beats stale; failed (not stale) at 59,999 ms', async () => {
    const { monitorStatus } = await load();
    expect(monitorStatus(baseState(), T0 + 1_000)).toBe('live');
    expect(monitorStatus(baseState({ lastAttemptFailed: true }), T0 + 1_000)).toBe('failed');
    expect(monitorStatus(baseState({ lastAttemptFailed: true }), T0 + 59_999)).toBe('failed');
    expect(monitorStatus(baseState({ lastAttemptFailed: true }), T0 + 60_000)).toBe('stale');
    expect(monitorStatus(baseState(), T0 + 60_000)).toBe('stale');
    expect(monitorStatus(baseState({ stopReason: 'center_unavailable', lastAttemptFailed: true }), T0 + 60_000)).toBe('stopped');
    expect(monitorStatus(baseState({ stopReason: 'center_changed', activeCenterName: 'E2E Center B' }), T0 + 1)).toBe('stopped');
  });
});

describe('queue-monitor-logic: nextDelayMs', () => {
  it('30000 when visible, online, running and idle; null when hidden, offline, stopped or inFlight', async () => {
    const { nextDelayMs } = await load();
    expect(nextDelayMs(baseState(), false)).toBe(30_000);
    expect(nextDelayMs(baseState(), true)).toBeNull();
    expect(nextDelayMs(baseState({ online: false }), false)).toBeNull();
    expect(nextDelayMs(baseState({ stopReason: 'access_changed' }), false)).toBeNull();
    expect(nextDelayMs(baseState({ inFlight: true }), false)).toBeNull();
    expect(nextDelayMs(baseState({ lastAttemptFailed: true }), false)).toBe(30_000);
  });
});

describe('queue-monitor-logic: waitingMs (AC-A1, fixed per snapshot, no client clock)', () => {
  it('serverNow − queuedAt in ms (PostgREST +00:00 text, µs truncate like Date.parse); 4 min → 240000', async () => {
    const { waitingMs } = await load();
    expect(waitingMs({ queuedAt: '2026-12-16T04:56:00.000000+00:00' }, '2026-12-16T05:00:00.000Z')).toBe(240_000);
    expect(waitingMs({ queuedAt: '2026-12-16T04:56:00.123456+00:00' }, '2026-12-16T05:00:00.000Z')).toBe(239_877);
    expect(waitingMs({ queuedAt: '2026-12-16T04:56:00+00:00' }, '2026-12-16T05:00:00.000Z')).toBe(240_000);
  });

  it('clamped at 0 when queuedAt is after serverNow', async () => {
    const { waitingMs } = await load();
    expect(waitingMs({ queuedAt: '2026-12-16T05:00:05+00:00' }, '2026-12-16T05:00:00.000Z')).toBe(0);
    expect(waitingMs({ queuedAt: '2026-12-16T05:00:00+00:00' }, '2026-12-16T05:00:00.000Z')).toBe(0);
  });

  it('independent of the client clock: same answer at T0 and one hour later', async () => {
    const { waitingMs } = await load();
    const a = waitingMs({ queuedAt: '2026-12-16T04:56:00+00:00' }, '2026-12-16T05:00:00.000Z');
    vi.setSystemTime(T0 + 3_600_000);
    const b = waitingMs({ queuedAt: '2026-12-16T04:56:00+00:00' }, '2026-12-16T05:00:00.000Z');
    expect(a).toBe(240_000);
    expect(b).toBe(240_000);
  });
});

describe('queue-monitor-logic: liveRequest (API §1a client call)', () => {
  it('exact url and init: cache no-store, redirect manual, the given signal, accept application/json; nothing else', async () => {
    const { liveRequest } = await load();
    const signal = new AbortController().signal;
    const { url, init } = liveRequest(CENTER, signal);
    expect(url).toBe(LIVE_URL);
    expect(Object.keys(init).sort()).toEqual(['cache', 'headers', 'redirect', 'signal']);
    expect(init.cache).toBe('no-store');
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBe(signal);
    expect(init.headers).toStrictEqual({ accept: 'application/json' });
  });

  it('the center id is encodeURIComponent-ed', async () => {
    const { liveRequest } = await load();
    expect(liveRequest('a b/c?d&e=#', new AbortController().signal).url).toBe('/console/queue/live?center=a%20b%2Fc%3Fd%26e%3D%23');
  });
});

describe('queue-monitor-logic: parseLiveBody (AC-A6)', () => {
  it('a valid body → a new object with exactly the LiveBody keys (ruling 11): equal to the body without ok, ok stripped', async () => {
    const { parseLiveBody } = await load();
    const json = wire(INITIAL);
    const parsed = parseLiveBody(json, CENTER);
    expect(parsed).toEqual(INITIAL);
    expect(parsed).not.toHaveProperty('ok');
    expect(parsed).not.toBe(json);
  });

  it('unknown keys are dropped at every level (top level, row, open, context) (ruling 11)', async () => {
    const { parseLiveBody } = await load();
    const json = structuredClone(wire(INITIAL)) as unknown as Record<string, unknown>;
    json.debug = 'x';
    json.visitIds = ['20000000-0000-4000-8000-000000000001'];
    (json.tea as Record<string, unknown>[])[0]!.visitId = '20000000-0000-4000-8000-000000000001';
    (json.shake as Record<string, unknown>[])[0]!.memberName = 'should not pass';
    (json.open as Record<string, unknown>).total = 3;
    (json.open as { tea: Record<string, unknown> }).tea.served = 0;
    (json.context as Record<string, unknown>).extra = 1;
    const parsed = parseLiveBody(json, CENTER);
    expect(parsed).toEqual(INITIAL);
    expect(parsed).not.toHaveProperty('debug');
    expect(parsed).not.toHaveProperty('visitIds');
    expect(parsed!.tea[0]).not.toHaveProperty('visitId');
    expect(parsed!.shake[0]).not.toHaveProperty('memberName');
    expect(Object.keys(parsed!.open).sort()).toEqual(['shake', 'tea']);
    expect(Object.keys(parsed!.open.tea).sort()).toEqual(['preparing', 'queued', 'ready']);
    expect(Object.keys(parsed!.context).sort()).toEqual(['shakeLocked', 'teaServed']);
  });

  it('tokenNo 1 and 9999 are valid (D-46 range)', async () => {
    const { parseLiveBody } = await load();
    const b = body(iso(T0), [row(1, 'tea', 'queued', '2026-12-16T04:56:00+00:00'), row(9999, 'tea', 'preparing', '2026-12-16T04:57:00+00:00')]);
    expect(parseLiveBody(wire(b), CENTER)).toEqual(b);
  });

  it('11 AC-33: ready rows (tea and shake, member and guest) parse; open counts {queued, preparing, ready} agree with the rows', async () => {
    const { parseLiveBody } = await load();
    const b = body(
      iso(T0),
      [row(1, 'tea', 'queued', '2026-12-16T04:56:00+00:00'), row(2, 'tea', 'ready', '2026-12-16T04:57:00+00:00', 'guest'), row(3, 'tea', 'preparing', '2026-12-16T04:58:00+00:00')],
      [row(4, 'shake', 'ready', '2026-12-16T04:59:00+00:00'), row(5, 'shake', 'ready', '2026-12-16T04:59:30+00:00')],
    );
    expect(b.open).toEqual({ tea: { queued: 1, preparing: 1, ready: 1 }, shake: { queued: 0, preparing: 0, ready: 2 } });
    const parsed = parseLiveBody(wire(b), CENTER);
    expect(parsed).toEqual(b);
    expect(parsed!.tea.map((r) => r.state)).toEqual(['queued', 'ready', 'preparing']);
    expect(parsed!.shake.map((r) => r.state)).toEqual(['ready', 'ready']);
    expect(Object.keys(parsed!.open.shake).sort()).toEqual(['preparing', 'queued', 'ready']);
  });

  it('empty lists and zero counts are valid', async () => {
    const { parseLiveBody } = await load();
    const empty = body(iso(T0));
    empty.context = { teaServed: 0, shakeLocked: 0 };
    expect(parseLiveBody(wire(empty), CENTER)).toEqual(empty);
  });

  const mutate = (f: (b: Record<string, unknown>) => void): unknown => {
    const b = structuredClone(wire(INITIAL)) as unknown as Record<string, unknown>;
    f(b);
    return b;
  };
  const tea0 = (b: Record<string, unknown>) => (b.tea as Record<string, unknown>[])[0]!;
  const cases: [string, unknown][] = [
    ['null', null],
    ['an array', [wire(INITIAL)]],
    ['a string', JSON.stringify(wire(INITIAL))],
    ['ok false', mutate((b) => (b.ok = false))],
    ['ok missing', mutate((b) => delete b.ok)],
    ["ok 'true' (string)", mutate((b) => (b.ok = 'true'))],
    ['centerId of another center', mutate((b) => (b.centerId = OTHER_CENTER))],
    ['centerId missing', mutate((b) => delete b.centerId)],
    ['centerName missing', mutate((b) => delete b.centerName)],
    ['centerName a number', mutate((b) => (b.centerName = 7))],
    ['serviceDay missing', mutate((b) => delete b.serviceDay)],
    ['serverNow missing', mutate((b) => delete b.serverNow)],
    ['serverNow a number', mutate((b) => (b.serverNow = T0))],
    ['timezone missing', mutate((b) => delete b.timezone)],
    ['tea not an array', mutate((b) => (b.tea = {}))],
    ['shake missing', mutate((b) => delete b.shake)],
    ['open missing', mutate((b) => delete b.open)],
    ["open.tea.queued '1' (string)", mutate((b) => ((b.open as { tea: Record<string, unknown> }).tea.queued = '1'))],
    ['open.shake missing', mutate((b) => delete (b.open as Record<string, unknown>).shake)],
    ['context missing', mutate((b) => delete b.context)],
    ['context.shakeLocked null', mutate((b) => ((b.context as Record<string, unknown>).shakeLocked = null))],
    ["row state 'served'", mutate((b) => (tea0(b).state = 'served'))],
    ["row state 'locked'", mutate((b) => (tea0(b).state = 'locked'))],
    ["row state 'completed'", mutate((b) => (tea0(b).state = 'completed'))],
    ["row visitKind 'staff'", mutate((b) => (tea0(b).visitKind = 'staff'))],
    ["row kind 'coffee'", mutate((b) => (tea0(b).kind = 'coffee'))],
    ['row tokenNo 1.5', mutate((b) => (tea0(b).tokenNo = 1.5))],
    ["row tokenNo '001' (string)", mutate((b) => (tea0(b).tokenNo = '001'))],
    ['row queuedAt null', mutate((b) => (tea0(b).queuedAt = null))],
    ['row queuedAt missing', mutate((b) => delete tea0(b).queuedAt)],
    ['a row that is not an object', mutate((b) => ((b.tea as unknown[])[0] = 'row'))],
    ['row tokenNo 0', mutate((b) => (tea0(b).tokenNo = 0))],
    ['row tokenNo 10000', mutate((b) => (tea0(b).tokenNo = 10000))],
    ['row tokenNo -1', mutate((b) => (tea0(b).tokenNo = -1))],
    // rows swapped between lists: open counts still agree whether counted per list or per row kind, so only the list check fires
    [
      'a row in the wrong list (a shake row in tea, a tea row in shake)',
      wire({
        ...body(iso(T0)),
        tea: [row(5, 'shake', 'queued', '2026-12-16T04:58:00+00:00')],
        shake: [row(6, 'tea', 'queued', '2026-12-16T04:59:00+00:00')],
        open: { tea: { queued: 1, preparing: 0, ready: 0 }, shake: { queued: 1, preparing: 0, ready: 0 } },
      }),
    ],
    ['open.tea.queued one more than the queued tea rows', mutate((b) => ((b.open as { tea: { queued: number } }).tea.queued += 1))],
    ['open.shake.preparing 1 with no preparing shake row', mutate((b) => ((b.open as { shake: { preparing: number } }).shake.preparing = 1))],
    // 11 E-13 (A9): the ready count is required and must agree with the rows
    ['open.tea.ready missing', mutate((b) => delete (b.open as { tea: Record<string, unknown> }).tea.ready)],
    ["open.tea.ready '0' (string)", mutate((b) => ((b.open as { tea: Record<string, unknown> }).tea.ready = '0'))],
    ['open.shake.ready 1 with no ready shake row', mutate((b) => ((b.open as { shake: { ready: number } }).shake.ready = 1))],
    ["row state 'Ready' (case differs)", mutate((b) => (tea0(b).state = 'Ready'))],
  ];
  for (const [name, json] of cases) {
    it(`null for ${name}`, async () => {
      expect((await load()).parseLiveBody(json, CENTER)).toBeNull();
    });
  }
});

describe('queue-monitor-logic: classifyLiveResponse (AC-A5, AC-A6)', () => {
  it("type 'opaqueredirect' (status 0) → stop access_changed", async () => {
    const { classifyLiveResponse } = await load();
    expect(classifyLiveResponse({ type: 'opaqueredirect', status: 0, json: null }, CENTER)).toEqual({ kind: 'stop', reason: 'access_changed' });
  });

  it('401 → stop access_changed', async () => {
    const { classifyLiveResponse } = await load();
    expect(classifyLiveResponse({ type: 'basic', status: 401, json: { ok: false, code: 'unauthorized' } }, CENTER)).toEqual({
      kind: 'stop',
      reason: 'access_changed',
    });
  });

  it('403 → stop center_unavailable', async () => {
    const { classifyLiveResponse } = await load();
    expect(classifyLiveResponse({ type: 'basic', status: 403, json: { ok: false, code: 'center_unavailable' } }, CENTER)).toEqual({
      kind: 'stop',
      reason: 'center_unavailable',
    });
  });

  it("409 center_changed with a string activeCenterName → stop center_changed with that name", async () => {
    const { classifyLiveResponse } = await load();
    expect(
      classifyLiveResponse({ type: 'basic', status: 409, json: { ok: false, code: 'center_changed', activeCenterName: 'E2E Center B' } }, CENTER),
    ).toEqual({ kind: 'stop', reason: 'center_changed', activeCenterName: 'E2E Center B' });
  });

  it('200 + a valid body → ok with the parsed body', async () => {
    const { classifyLiveResponse } = await load();
    const out = classifyLiveResponse({ type: 'basic', status: 200, json: wire(INITIAL) }, CENTER);
    expect(out.kind).toBe('ok');
    expect(out).toEqual({ kind: 'ok', body: INITIAL });
  });

  const failed: [string, { type: string; status: number; json: unknown } | 'timeout' | 'network'][] = [
    ['409 without activeCenterName', { type: 'basic', status: 409, json: { ok: false, code: 'center_changed' } }],
    ['409 with a non-string activeCenterName', { type: 'basic', status: 409, json: { ok: false, code: 'center_changed', activeCenterName: 5 } }],
    ['409 with another code', { type: 'basic', status: 409, json: { ok: false, code: 'conflict', activeCenterName: 'E2E Center B' } }],
    ['200 with a body parseLiveBody rejects', { type: 'basic', status: 200, json: { ok: true } }],
    ['200 for another center', { type: 'basic', status: 200, json: { ...wire(INITIAL), centerId: OTHER_CENTER } }],
    ['200 with no JSON (json null)', { type: 'basic', status: 200, json: null }],
    ['400', { type: 'basic', status: 400, json: { ok: false, code: 'invalid_request' } }],
    ['404', { type: 'basic', status: 404, json: null }],
    ['500', { type: 'basic', status: 500, json: null }],
    ['503', { type: 'basic', status: 503, json: { ok: false, code: 'error' } }],
    ["302 type 'basic'", { type: 'basic', status: 302, json: null }],
    ["'timeout'", 'timeout'],
    ["'network'", 'network'],
  ];
  for (const [name, r] of failed) {
    it(`${name} → failed`, async () => {
      expect((await load()).classifyLiveResponse(r, CENTER)).toEqual({ kind: 'failed' });
    });
  }
});

// ---- createMonitorPoller ----
describe('queue-monitor-logic: createMonitorPoller — schedule (AC-A3)', () => {
  it('initial state: the server-rendered body, lastOkAt = initialAt, idle, online, not stopped, no announcement; no request before or at start()', async () => {
    const mod = await load();
    const h = harness(mod);
    expect(h.poller.state()).toEqual(baseState());
    h.poller.start();
    await flush();
    expect(h.calls).toHaveLength(0);
    expect(h.poller.state()).toEqual(baseState());
  });

  it('first read at initialAt + 30,000 (none at 29,999), with liveRequest url and init', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    await at(29_999);
    expect(h.calls).toHaveLength(0);
    await at(30_000);
    expect(h.calls.map(rel)).toEqual([30_000]);
    expect(h.calls[0]!.url).toBe(LIVE_URL);
    const init = h.calls[0]!.init;
    expect(init.cache).toBe('no-store');
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toStrictEqual({ accept: 'application/json' });
  });

  it('the server render counts as the first read: initialAt 10 s before start → first read 20 s after start', async () => {
    const mod = await load();
    const h = harness(mod, { initialAt: T0 - 10_000 });
    h.poller.start();
    await at(19_999);
    expect(h.calls).toHaveLength(0);
    await at(20_000);
    expect(h.calls.map(rel)).toEqual([20_000]);
  });

  it('next read 30,000 ms after each answer (ok or failed), never overlapping: held read answered at +35,000 → next at +65,000', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 1 ? { hold: true } : n === 2 ? E503 : OK_NOW()) });
    h.poller.start();
    await at(30_000); // #0 ok at once
    await at(59_999);
    expect(h.calls.map(rel)).toEqual([30_000]);
    await at(60_000); // #1 held
    expect(h.calls.map(rel)).toEqual([30_000, 60_000]);
    expect(h.poller.state().inFlight).toBe(true);
    await at(65_000);
    h.calls[1]!.settle(okAt(65_000));
    await flush();
    expect(h.poller.state().inFlight).toBe(false);
    await at(94_999);
    expect(h.calls).toHaveLength(2);
    await at(95_000); // #2 failed (503)
    expect(h.calls.map(rel)).toEqual([30_000, 60_000, 95_000]);
    await at(124_999);
    expect(h.calls).toHaveLength(3);
    await at(125_000); // 30 s after the failed answer
    expect(h.calls.map(rel)).toEqual([30_000, 60_000, 95_000, 125_000]);
  });

  it('time limit 10,000 ms: the read\'s own AbortController aborts at +10,000 (not 9,999) → failed attempt; body kept; next read 30 s later', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(30_000);
    const signal = h.calls[0]!.init.signal!;
    await at(39_999);
    expect(signal.aborted).toBe(false);
    expect(h.poller.state().lastAttemptFailed).toBe(false);
    await at(40_000);
    expect(signal.aborted).toBe(true);
    const s = h.poller.state();
    expect(s.inFlight).toBe(false);
    expect(s.lastAttemptFailed).toBe(true);
    expect(s.body).toEqual(INITIAL);
    expect(s.lastOkAt).toBe(T0);
    await at(69_999);
    expect(h.calls).toHaveLength(1);
    await at(70_000);
    expect(h.calls.map(rel)).toEqual([30_000, 70_000]);
  });
});

describe('queue-monitor-logic: createMonitorPoller — Refresh now (AC-A3)', () => {
  it('a manual read replaces the pending timer: refreshNow at +10,000 → reads at +10,000, +40,000, +70,000 (none at +30,000)', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    await at(10_000);
    h.poller.refreshNow();
    await flush();
    expect(h.calls.map(rel)).toEqual([10_000]);
    await at(39_999);
    expect(h.calls.map(rel)).toEqual([10_000]);
    await at(70_000);
    expect(h.calls.map(rel)).toEqual([10_000, 40_000, 70_000]);
  });

  it('one in flight: refreshNow twice during a held automatic read sends nothing more; manualInFlight false for an automatic read', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(30_000);
    expect(h.poller.state()).toMatchObject({ inFlight: true, manualInFlight: false });
    h.poller.refreshNow();
    h.poller.refreshNow();
    await flush();
    expect(h.calls).toHaveLength(1);
  });

  it('a held manual read + two more presses = 1 request; manualInFlight true while it is held', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(5_000);
    h.poller.refreshNow();
    await flush();
    expect(h.poller.state()).toMatchObject({ inFlight: true, manualInFlight: true });
    h.poller.refreshNow();
    h.poller.refreshNow();
    await flush();
    expect(h.calls.map(rel)).toEqual([5_000]);
    await at(6_000);
    h.calls[0]!.settle(okAt(6_000));
    await flush();
    expect(h.poller.state()).toMatchObject({ inFlight: false, manualInFlight: false });
    h.poller.refreshNow();
    await flush();
    expect(h.calls.map(rel)).toEqual([5_000, 6_000]);
  });
});

describe('queue-monitor-logic: createMonitorPoller — visibility (AC-A3)', () => {
  it('onHidden clears the read timer (no request for 200 s); onVisible reads once at once, then every 30 s', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    await at(10_000);
    h.setHidden(true);
    h.poller.onHidden();
    await at(200_000);
    expect(h.calls).toHaveLength(0);
    h.setHidden(false);
    h.poller.onVisible();
    await flush();
    expect(h.calls.map(rel)).toEqual([200_000]);
    await at(229_999);
    expect(h.calls).toHaveLength(1);
    await at(230_000);
    expect(h.calls.map(rel)).toEqual([200_000, 230_000]);
  });

  it('a read in flight when the tab is hidden is still applied, and nothing is scheduled while hidden', async () => {
    const mod = await load();
    const fresh = [row(9, 'tea', 'queued', '2026-12-16T05:00:10.000000+00:00')];
    const h = harness(mod, { answer: (n) => (n === 0 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(30_000);
    await at(31_000);
    h.setHidden(true);
    h.poller.onHidden();
    await at(32_000);
    h.calls[0]!.settle(okAt(32_000, fresh));
    await flush();
    const s = h.poller.state();
    expect(s.body.tea).toEqual(fresh);
    expect(s.lastOkAt).toBe(T0 + 32_000);
    await at(200_000);
    expect(h.calls).toHaveLength(1);
  });

  it('onVisible sends nothing while a read is in flight', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(30_000);
    h.poller.onVisible();
    await flush();
    expect(h.calls).toHaveLength(1);
  });

  it('onVisible sends nothing while offline', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    h.setHidden(true);
    h.poller.onHidden();
    h.setOnline(false);
    h.poller.onOffline();
    await at(5_000);
    h.setHidden(false);
    h.poller.onVisible();
    await flush();
    expect(h.calls).toHaveLength(0);
  });
});

describe('queue-monitor-logic: createMonitorPoller — offline (FR-4, AC-A4, UX-AC-A9)', () => {
  it('onOffline: online false, auto-refresh paused (0 requests over 200 s), refreshNow ignored; stale still fires at 60,000 ms; onOnline → exactly one read at once, then 30 s cadence', async () => {
    const mod = await load();
    const { monitorStatus } = mod;
    const h = harness(mod);
    h.poller.start();
    await at(10_000);
    h.setOnline(false);
    h.poller.onOffline();
    expect(h.poller.state().online).toBe(false);
    h.poller.refreshNow();
    await at(59_999);
    expect(h.calls).toHaveLength(0);
    const before = h.changes.length;
    await at(60_000);
    expect(h.changes.length).toBeGreaterThan(before);
    expect(h.changes.some((c) => rel(c) === 60_000)).toBe(true);
    expect(monitorStatus(h.poller.state(), Date.now())).toBe('stale');
    h.poller.refreshNow();
    await at(200_000);
    expect(h.calls).toHaveLength(0);
    h.setOnline(true);
    h.poller.onOnline();
    await flush();
    expect(h.calls.map(rel)).toEqual([200_000]);
    expect(h.poller.state().online).toBe(true);
    expect(monitorStatus(h.poller.state(), Date.now())).toBe('live');
    await at(229_999);
    expect(h.calls).toHaveLength(1);
    await at(230_000);
    expect(h.calls.map(rel)).toEqual([200_000, 230_000]);
  });
});

describe('queue-monitor-logic: createMonitorPoller — offline at creation (ruling 14)', () => {
  it('created with isOnline() false: online false, start() schedules no read (0 fetches past 30 s), refreshNow ignored, stale onChange at 60 s; onOnline() → 1 fetch at once, then 30 s cadence', async () => {
    const mod = await load();
    const h = harness(mod, { online: false });
    expect(h.poller.state().online).toBe(false);
    h.poller.start();
    await at(30_000);
    h.poller.refreshNow();
    await at(59_999);
    expect(h.calls).toHaveLength(0);
    expect(h.poller.state().online).toBe(false);
    expect(h.changes.filter((c) => rel(c) > 0)).toHaveLength(0);
    await at(60_000);
    expect(h.changes.map(rel)).toContain(60_000);
    expect(mod.monitorStatus(h.poller.state(), Date.now())).toBe('stale');
    expect(h.calls).toHaveLength(0);
    await at(75_000);
    h.setOnline(true);
    h.poller.onOnline();
    await flush();
    expect(h.calls.map(rel)).toEqual([75_000]);
    expect(h.poller.state().online).toBe(true);
    await at(104_999);
    expect(h.calls).toHaveLength(1);
    await at(105_000);
    expect(h.calls.map(rel)).toEqual([75_000, 105_000]);
  });
});

describe('queue-monitor-logic: createMonitorPoller — stale wake-up (AC-A4)', () => {
  it('with no read at all (hidden from the start), onChange fires at exactly lastOkAt + 60,000 and the status is stale; nothing stale at 59,999', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    h.setHidden(true);
    h.poller.onHidden();
    await at(59_999);
    expect(mod.monitorStatus(h.poller.state(), Date.now())).toBe('live');
    expect(h.changes.filter((c) => rel(c) > 0)).toHaveLength(0);
    await at(60_000);
    expect(h.changes.filter((c) => rel(c) > 0).map(rel)).toContain(60_000);
    expect(mod.monitorStatus(h.poller.state(), Date.now())).toBe('stale');
    expect(h.calls).toHaveLength(0);
  });

  it('re-arms after every good read: read ok at +30,000, then hidden → no stale at +60,000 or +89,999; stale onChange at +90,000', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    await at(30_000);
    expect(h.poller.state().lastOkAt).toBe(T0 + 30_000);
    await at(31_000);
    h.setHidden(true);
    h.poller.onHidden();
    const mark = h.changes.length;
    await at(89_999);
    expect(h.changes.slice(mark).filter((c) => rel(c) > 31_000)).toHaveLength(0);
    expect(mod.monitorStatus(h.poller.state(), Date.now())).toBe('live');
    await at(90_000);
    expect(h.changes.slice(mark).map(rel)).toContain(90_000);
    expect(mod.monitorStatus(h.poller.state(), Date.now())).toBe('stale');
  });
});

describe('queue-monitor-logic: createMonitorPoller — answers (AC-A4)', () => {
  it('ok replaces body (never merged with an older read), sets lastOkAt, clears lastAttemptFailed', async () => {
    const mod = await load();
    const only = [row(7, 'tea', 'preparing', '2026-12-16T05:00:20.000000+00:00')];
    const h = harness(mod, { answer: (n) => (n === 0 ? E503 : okAt(60_000, only, [])) });
    h.poller.start();
    await at(30_000);
    expect(h.poller.state().lastAttemptFailed).toBe(true);
    await at(60_000);
    const s = h.poller.state();
    expect(s.lastAttemptFailed).toBe(false);
    expect(s.lastOkAt).toBe(T0 + 60_000);
    expect(s.body).toEqual(body(iso(T0 + 60_000), only, []));
    expect(s.body.tea).toEqual(only);
    expect(s.body.shake).toEqual([]);
  });

  const failures: [string, Outcome][] = [
    ['503', E503],
    ['500', { status: 500, json: null }],
    ['400', { status: 400, json: { ok: false, code: 'invalid_request' } }],
    ['a network error', { network: true }],
    ['200 with a non-JSON body', { status: 200, badJson: true }],
    ['200 for another center', { status: 200, json: { ...wire(body(iso(T0))), centerId: OTHER_CENTER } }],
    ['409 without activeCenterName', { status: 409, json: { ok: false, code: 'center_changed' } }],
  ];
  for (const [name, outcome] of failures) {
    it(`${name} → failed attempt: body and lastOkAt kept, lastAttemptFailed true, not stopped, polling continues 30 s later`, async () => {
      const mod = await load();
      const h = harness(mod, { answer: (n) => (n === 0 ? outcome : OK_NOW()) });
      h.poller.start();
      await at(30_000);
      const s = h.poller.state();
      expect(s.body).toEqual(INITIAL);
      expect(s.lastOkAt).toBe(T0);
      expect(s.lastAttemptFailed).toBe(true);
      expect(s.stopReason).toBeNull();
      expect(s.inFlight).toBe(false);
      expect(h.navigate).not.toHaveBeenCalled();
      await at(60_000);
      expect(h.calls.map(rel)).toEqual([30_000, 60_000]);
    });
  }
});

describe('queue-monitor-logic: createMonitorPoller — stop answers (AC-A5, AC-A6)', () => {
  async function expectNeverReadsAgain(h: Harness) {
    const n = h.calls.length;
    h.poller.refreshNow();
    h.poller.onVisible();
    h.poller.onOnline();
    await at(400_000);
    expect(h.calls).toHaveLength(n);
    expect(h.poller.state().inFlight).toBe(false);
  }

  it('403 → stopReason center_unavailable, status stopped, no navigation, never reads again (time, refreshNow, onVisible, onOnline)', async () => {
    const mod = await load();
    const h = harness(mod, { answer: () => ({ status: 403, json: { ok: false, code: 'center_unavailable' } }) });
    h.poller.start();
    await at(30_000);
    expect(h.poller.state()).toMatchObject({ stopReason: 'center_unavailable', activeCenterName: null });
    expect(mod.monitorStatus(h.poller.state(), Date.now())).toBe('stopped');
    expect(h.navigate).not.toHaveBeenCalled();
    await expectNeverReadsAgain(h);
  });

  it('409 center_changed → stopReason center_changed with activeCenterName, never reads again', async () => {
    const mod = await load();
    const h = harness(mod, { answer: () => ({ status: 409, json: { ok: false, code: 'center_changed', activeCenterName: 'E2E Center B' } }) });
    h.poller.start();
    await at(30_000);
    expect(h.poller.state()).toMatchObject({ stopReason: 'center_changed', activeCenterName: 'E2E Center B' });
    expect(h.navigate).not.toHaveBeenCalled();
    await expectNeverReadsAgain(h);
  });

  for (const [name, outcome] of [
    ['401', { status: 401, json: { ok: false, code: 'unauthorized' } }],
    ['an opaque redirect (status 0)', { status: 0, type: 'opaqueredirect' }],
  ] as [string, Outcome][]) {
    it(`${name} → stopReason access_changed and env.navigate('/console/access-changed') exactly once; never reads again`, async () => {
      const mod = await load();
      const h = harness(mod, { answer: () => outcome });
      h.poller.start();
      await at(30_000);
      expect(h.poller.state().stopReason).toBe('access_changed');
      expect(h.navigate).toHaveBeenCalledTimes(1);
      expect(h.navigate).toHaveBeenCalledWith('/console/access-changed');
      await expectNeverReadsAgain(h);
      expect(h.navigate).toHaveBeenCalledTimes(1);
    });
  }

  it('a stop answer to a manual read stops too (refreshNow → 403)', async () => {
    const mod = await load();
    const h = harness(mod, { answer: () => ({ status: 403, json: { ok: false, code: 'center_unavailable' } }) });
    h.poller.start();
    await at(3_000);
    h.poller.refreshNow();
    await flush();
    expect(h.poller.state().stopReason).toBe('center_unavailable');
    await expectNeverReadsAgain(h);
  });
});

describe('queue-monitor-logic: createMonitorPoller — announcements (UX §1f)', () => {
  it('automatic good reads announce nothing', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    await at(90_000);
    expect(h.calls).toHaveLength(3);
    expect(h.poller.state().announcement).toBeNull();
    expect(announcements(h)).toEqual([]);
  });

  it('manual_ok when a refreshNow read lands ok; a second one repeats the kind with seq + 1', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    await at(5_000);
    h.poller.refreshNow();
    await flush();
    const first = h.poller.state().announcement!;
    expect(first.kind).toBe('manual_ok');
    await at(6_000);
    h.poller.refreshNow();
    await flush();
    const second = h.poller.state().announcement!;
    expect(second.kind).toBe('manual_ok');
    expect(second.seq).toBe(first.seq + 1);
    expect(announcements(h)).toEqual(['manual_ok', 'manual_ok']);
  });

  it('failed only on the first failure after a good read; recovered on the next good read; then automatic reads add nothing', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 || n === 1 ? E503 : OK_NOW()) });
    h.poller.start();
    await at(30_000);
    expect(announcements(h)).toEqual(['failed']);
    await at(59_000); // second failure at +60,000 must not be announced as a failure (stale may be, see next case)
    expect(h.poller.state().announcement!.kind).toBe('failed');
    await at(60_000);
    expect(announcements(h).filter((k) => k === 'failed')).toEqual(['failed']);
    await at(90_000); // good read
    expect(announcements(h).at(-1)).toBe('recovered');
    expect(announcements(h).filter((k) => k === 'recovered')).toHaveLength(1);
    await at(150_000);
    expect(announcements(h).at(-1)).toBe('recovered');
    expect(announcements(h).filter((k) => k === 'recovered')).toHaveLength(1);
  });

  it('a failure then a good refreshNow read → recovered (wins over manual_ok)', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? E503 : OK_NOW()) });
    h.poller.start();
    await at(30_000);
    await at(31_000);
    h.poller.refreshNow();
    await flush();
    expect(announcements(h)).toEqual(['failed', 'recovered']);
  });

  it('stale once per stale period (hidden 60–180 s: one stale); onVisible good read → recovered', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    h.setHidden(true);
    h.poller.onHidden();
    await at(60_000);
    expect(announcements(h)).toEqual(['stale']);
    await at(180_000);
    expect(announcements(h)).toEqual(['stale']);
    h.setHidden(false);
    h.poller.onVisible();
    await flush();
    expect(announcements(h)).toEqual(['stale', 'recovered']);
  });

  it('failures running into a stale period: failed (first only), stale (once), then one recovered', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n < 4 ? E503 : OK_NOW()) }); // fails at +30, +60, +90, +120; ok at +150
    h.poller.start();
    await at(149_999);
    expect(announcements(h)).toEqual(['failed', 'stale']);
    await at(150_000);
    expect(announcements(h)).toEqual(['failed', 'stale', 'recovered']);
  });

  it('a stale period ends with a good read; the next stale period announces stale again (re-armed)', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    h.setHidden(true);
    h.poller.onHidden();
    await at(60_000);
    h.setHidden(false);
    h.poller.onVisible(); // good read at +60,000
    await flush();
    h.setHidden(true);
    h.poller.onHidden();
    await at(119_999);
    expect(announcements(h)).toEqual(['stale', 'recovered']);
    await at(120_000);
    expect(announcements(h)).toEqual(['stale', 'recovered', 'stale']);
  });
});

// R2 I-2 (spec §9 36, D-57): back/forward must not present a cached snapshot as current. `monitorInitialAt` =
// min(clientNow, Date.parse(serverNow)); unparsable → clientNow − MONITOR_STALE_MS (fails safe: stale, read at once).
describe('queue-monitor-logic: monitorInitialAt (R2 I-2, spec §9 36)', () => {
  it('(1) client ahead / cached snapshot: serverNow 300 s before the client clock → T0 − 300,000', async () => {
    const { monitorInitialAt } = await load();
    expect(monitorInitialAt(iso(T0 - 300_000), T0)).toBe(T0 - 300_000);
  });

  it('(2) client behind: serverNow 5 s after the client clock → T0 (never in the client future)', async () => {
    const { monitorInitialAt } = await load();
    expect(monitorInitialAt(iso(T0 + 5_000), T0)).toBe(T0);
  });

  it('(3) equal clocks → T0', async () => {
    const { monitorInitialAt } = await load();
    expect(monitorInitialAt(iso(T0), T0)).toBe(T0);
  });

  it("(4) unparsable serverNow ('' and 'not a date') → T0 − 60,000 (stale at once)", async () => {
    const { monitorInitialAt } = await load();
    expect(monitorInitialAt('', T0)).toBe(T0 - 60_000);
    expect(monitorInitialAt('not a date', T0)).toBe(T0 - 60_000);
  });

  it('(5) a poller built from a 120 s old snapshot: read at once (not at +30 s), stale + one stale announcement before it lands, recovered when it lands ok', async () => {
    const mod = await load();
    const initialAt = mod.monitorInitialAt(iso(T0 - 120_000), T0);
    const h = harness(mod, { initialAt, initial: body(iso(T0 - 120_000)), answer: (n) => (n === 0 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(0);
    expect(h.calls, 'one read after advancing 0 ms').toHaveLength(1);
    expect(rel(h.calls[0]!), 'the read starts at T0, not T0 + 30,000').toBe(0);
    expect(mod.monitorStatus(h.poller.state(), Date.now()), 'stale while the read is in flight').toBe('stale');
    expect(announcements(h), 'one stale announcement before the read lands').toEqual(['stale']);
    h.calls[0]!.settle(okAt(0));
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(mod.monitorStatus(h.poller.state(), Date.now())).toBe('live');
    expect(h.poller.state().lastOkAt).toBe(T0);
    expect(announcements(h)).toEqual(['stale', 'recovered']);
  });
});

describe('queue-monitor-logic: createMonitorPoller — stop() (unmount)', () => {
  it('stop() aborts the in-flight read, clears every timer (no read, no stale onChange), and leaves state() unchanged', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(30_000);
    const signal = h.calls[0]!.init.signal!;
    const before = structuredClone(h.poller.state());
    const changesBefore = h.changes.length;
    h.poller.stop();
    await flush();
    expect(signal.aborted).toBe(true);
    expect(h.poller.state()).toEqual(before);
    await at(400_000);
    expect(h.calls).toHaveLength(1);
    expect(h.changes).toHaveLength(changesBefore);
    expect(h.poller.state()).toEqual(before);
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('stop() while idle: no read and no onChange afterwards', async () => {
    const mod = await load();
    const h = harness(mod);
    h.poller.start();
    await at(1_000);
    const changesBefore = h.changes.length;
    h.poller.stop();
    await at(400_000);
    expect(h.calls).toHaveLength(0);
    expect(h.changes).toHaveLength(changesBefore);
  });
});

// ---- 08-A A10: adopted read (designer ux-08a.md §12 1; architect spec API §1b + §9 27, rows a–j) ----
// `MonitorState` gains `adoptedInFlight: boolean` (initially false; invariant adoptedInFlight ⇒ manualInFlight ⇒ inFlight).
// `refreshNow()` while online, not stopped and an automatic read is in flight adopts it: no fetch, no timer change,
// manualInFlight + adoptedInFlight true, exactly one onChange; further presses do nothing; on landing it announces as a
// manual read. Appended in A10; no A8 case above is edited. The local type is widened here only.
// Red against the A8 logic: the field is missing (undefined, not false) and a press during an automatic read is ignored.
type AdoptState = MonitorState & { adoptedInFlight: boolean };
const st = (h: Harness) => h.poller.state() as AdoptState;
const flags = (s: MonitorState) => {
  const a = s as AdoptState;
  return { inFlight: a.inFlight, manualInFlight: a.manualInFlight, adoptedInFlight: a.adoptedInFlight };
};
const invariantHolds = (s: MonitorState) => {
  const a = s as AdoptState;
  return (!a.adoptedInFlight || a.manualInFlight) && (!a.manualInFlight || a.inFlight);
};

describe('queue-monitor-logic: adopted read (§9 27)', () => {
  /** Automatic read #0 held from +30,000; later reads answer per `rest`. */
  async function heldAutomatic(rest: (n: number) => Outcome = () => OK_NOW()) {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? { hold: true } : rest(n)) });
    h.poller.start();
    await at(30_000);
    expect(flags(h.poller.state()), 'precondition: automatic read in flight').toEqual({ inFlight: true, manualInFlight: false, adoptedInFlight: false });
    return h;
  }

  it('(10) initial state: adoptedInFlight false (not undefined), before and after start()', async () => {
    const mod = await load();
    const h = harness(mod);
    expect(st(h).adoptedInFlight).toBe(false);
    h.poller.start();
    await flush();
    expect(st(h).adoptedInFlight).toBe(false);
  });

  it('(1) row c: refreshNow() during a held automatic read → no second fetch; {inFlight, manualInFlight, adoptedInFlight} all true; exactly one onChange', async () => {
    const h = await heldAutomatic();
    const before = h.changes.length;
    h.poller.refreshNow();
    await flush();
    expect(h.calls, 'no second request').toHaveLength(1);
    expect(flags(h.poller.state())).toEqual({ inFlight: true, manualInFlight: true, adoptedInFlight: true });
    expect(h.changes.length - before, 'exactly one onChange').toBe(1);
    expect(flags(h.changes.at(-1)!.state)).toEqual({ inFlight: true, manualInFlight: true, adoptedInFlight: true });
    for (const c of h.changes) expect(invariantHolds(c.state), 'adopted ⇒ manual ⇒ inFlight at every onChange').toBe(true);
  });

  it('(2) row d: a second and third press while adopted → still 1 fetch, no state change, no further onChange', async () => {
    const h = await heldAutomatic();
    h.poller.refreshNow();
    await flush();
    const before = h.changes.length;
    const snap = structuredClone(h.poller.state());
    h.poller.refreshNow();
    h.poller.refreshNow();
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(h.changes.length, 'no onChange').toBe(before);
    expect(h.poller.state()).toEqual(snap);
  });

  it('(3) row f: the adopted read lands ok → manual_ok; all three flags false; next fetch 30,000 ms after the answer', async () => {
    const h = await heldAutomatic();
    await at(32_000);
    h.poller.refreshNow();
    await flush();
    await at(35_000);
    h.calls[0]!.settle(okAt(35_000));
    await flush();
    expect(h.poller.state().announcement?.kind).toBe('manual_ok');
    expect(announcements(h)).toEqual(['manual_ok']);
    expect(flags(h.poller.state())).toEqual({ inFlight: false, manualInFlight: false, adoptedInFlight: false });
    expect(h.poller.state().lastOkAt).toBe(T0 + 35_000);
    await at(64_999);
    expect(h.calls).toHaveLength(1);
    await at(65_000);
    expect(h.calls.map(rel)).toEqual([30_000, 65_000]);
  });

  it('(4) row f: adopted ok after a failure → recovered (never manual_ok)', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? E503 : n === 1 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(30_000); // #0 failed
    expect(announcements(h)).toEqual(['failed']);
    await at(59_999);
    await at(60_000); // #1 automatic, held
    expect(flags(h.poller.state())).toMatchObject({ inFlight: true, manualInFlight: false });
    h.poller.refreshNow();
    await flush();
    expect(flags(h.poller.state())).toEqual({ inFlight: true, manualInFlight: true, adoptedInFlight: true });
    await at(61_000);
    h.calls[1]!.settle(okAt(61_000));
    await flush();
    expect(announcements(h).at(-1)).toBe('recovered');
    expect(announcements(h)).not.toContain('manual_ok');
    expect(flags(h.poller.state())).toEqual({ inFlight: false, manualInFlight: false, adoptedInFlight: false });
  });

  it('(5) row g: adopted failure after a good read → failed, body kept, flags false; a second adopted failure in a row → no new failed announcement', async () => {
    const mod = await load();
    const holdThen = new Set([1, 2]);
    const h = harness(mod, { answer: (n) => (holdThen.has(n) ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(30_000); // #0 ok
    const goodBody = structuredClone(h.poller.state().body);
    await at(60_000); // #1 automatic, held
    h.poller.refreshNow();
    await flush();
    await at(61_000);
    h.calls[1]!.settle(E503);
    await flush();
    expect(announcements(h).filter((k) => k === 'failed')).toEqual(['failed']);
    expect(h.poller.state().announcement?.kind).toBe('failed');
    expect(h.poller.state().lastAttemptFailed).toBe(true);
    expect(h.poller.state().body).toEqual(goodBody);
    expect(flags(h.poller.state())).toEqual({ inFlight: false, manualInFlight: false, adoptedInFlight: false });
    await at(91_000); // #2 automatic, 30 s after the failed answer, held
    expect(h.calls.map(rel)).toEqual([30_000, 60_000, 91_000]);
    h.poller.refreshNow();
    await flush();
    expect(flags(h.poller.state())).toEqual({ inFlight: true, manualInFlight: true, adoptedInFlight: true });
    await at(92_000);
    h.calls[2]!.settle({ network: true });
    await flush();
    expect(announcements(h).filter((k) => k === 'failed'), 'second failure in a row: not announced again').toEqual(['failed']);
    expect(flags(h.poller.state())).toEqual({ inFlight: false, manualInFlight: false, adoptedInFlight: false });
  });

  it('(6) row c/g: the adopted read keeps its own 10 s deadline from the automatic start (+40,000), not from the press (+35,000) → failed', async () => {
    const h = await heldAutomatic();
    await at(35_000);
    h.poller.refreshNow();
    await flush();
    const signal = h.calls[0]!.init.signal!;
    await at(39_999);
    expect(signal.aborted, 'not yet at +39,999').toBe(false);
    expect(st(h).adoptedInFlight).toBe(true);
    await at(40_000);
    expect(signal.aborted, 'aborted at automatic start + 10,000').toBe(true);
    expect(h.poller.state().lastAttemptFailed).toBe(true);
    expect(flags(h.poller.state())).toEqual({ inFlight: false, manualInFlight: false, adoptedInFlight: false });
    expect(h.calls).toHaveLength(1);
    expect(announcements(h)).toEqual(['failed']);
  });

  it('(7) row b: offline while an automatic read is held, then refreshNow() → nothing: no fetch, adoptedInFlight false, no onChange', async () => {
    const h = await heldAutomatic();
    h.setOnline(false);
    h.poller.onOffline();
    await flush();
    const before = h.changes.length;
    h.poller.refreshNow();
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(st(h).adoptedInFlight).toBe(false);
    expect(st(h).manualInFlight).toBe(false);
    expect(h.changes.length, 'no onChange').toBe(before);
  });

  it('(8) row j: stop() while adopted → state left exactly as it was (adoptedInFlight true included); no onChange afterwards', async () => {
    const h = await heldAutomatic();
    h.poller.refreshNow();
    await flush();
    expect(st(h).adoptedInFlight).toBe(true);
    const snap = structuredClone(h.poller.state());
    const before = h.changes.length;
    h.poller.stop();
    await flush();
    await at(200_000);
    expect(h.poller.state()).toEqual(snap);
    expect(h.changes.length).toBe(before);
    expect(h.calls).toHaveLength(1);
  });

  it('(9) row a/e: a plain manual read (nothing in flight) keeps adoptedInFlight false throughout', async () => {
    const mod = await load();
    const h = harness(mod, { answer: (n) => (n === 0 ? { hold: true } : OK_NOW()) });
    h.poller.start();
    await at(5_000);
    h.poller.refreshNow();
    await flush();
    expect(flags(h.poller.state())).toEqual({ inFlight: true, manualInFlight: true, adoptedInFlight: false });
    await at(6_000);
    h.calls[0]!.settle(okAt(6_000));
    await flush();
    expect(flags(h.poller.state())).toEqual({ inFlight: false, manualInFlight: false, adoptedInFlight: false });
    for (const c of h.changes) expect((c.state as AdoptState).adoptedInFlight, 'every onChange: false').toBe(false);
    expect(announcements(h)).toEqual(['manual_ok']);
  });
});
