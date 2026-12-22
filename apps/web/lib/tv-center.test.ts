// 09 pilot-copy-display, plan step S4 (batch W-TV): the TV center-name reader and the IST date, pure logic in
// `apps/web/lib/tv-board-logic.ts` (spec "API / interfaces → tv-board-logic.ts additions"; AC-7 request shape, AC-8
// cadence, AC-9 validation, AC-10 reader side, AC-13 `istDate`, AC-14 fail-soft; Test strategy §1, §5).
// No network and no DOM: the reader gets an injected `TvPollEnv` (fake clock = Vitest fake timers, a fetch double that
// answers, fails, holds or rejects), the same double style as the 06 `tv-board-logic.test.ts` (which stays unedited:
// it keeps proving that `createPoller` makes no other call).
// Fixture slugs and invented center names only; no personal data.
//
// Loading (05/06 precedent): the module is loaded with a NON-literal specifier and a local type, so `typecheck` and
// `next build` stay green before the additions exist. Every test calls `load()` itself; before the builder's pass the
// module exists (06) but the new exports are missing, so each test fails on its own with "… is not a function" or an
// `undefined` constant naming the missing export.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---- local copy of the contract (spec "API / interfaces"; never imported) ----
type TvPollConfig = { restUrl: string; apikey: string; slug: string };
type TvPollEnv = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  fetch(url: string, init: RequestInit): Promise<Response>;
  isHidden(): boolean;
};
type TvPollSnapshot = { startedAt: number; intervalMs: number; lastOkAt: number | null; lastAttemptFailed: boolean; rows: unknown[] | null };
type TvPoller = { start(): void; stop(): void; onVisible(): void; onOnline(): void; snapshot(): TvPollSnapshot };
type TvCenterReader = { start(): void; stop(): void; onVisible(): void };
type LogicModule = {
  TV_CENTER_RETRY_MS: number;
  TV_CENTER_TIMEOUT_MS: number;
  istDate(epochMs: number): string;
  istTime(epochMs: number, withSeconds: boolean): string;
  centerRequest(cfg: TvPollConfig, signal: AbortSignal): { url: string; init: RequestInit };
  parseCenterName(body: unknown): string | null | undefined;
  createCenterNameReader(cfg: TvPollConfig, env: TvPollEnv, onName: (name: string | null) => void): TvCenterReader;
  createPoller(cfg: TvPollConfig, env: TvPollEnv, onChange: (s: TvPollSnapshot) => void): TvPoller;
};
const LOGIC_MODULE: string = '@/lib/tv-board-logic';
async function load(): Promise<LogicModule> {
  return (await import(/* @vite-ignore */ LOGIC_MODULE)) as LogicModule;
}

// ---- fixtures ----
const REST = 'http://127.0.0.1:54321/rest/v1';
const KEY = 'anon-key-for-tests';
const CFG: TvPollConfig = { restUrl: REST, apikey: KEY, slug: 'e2e-center' };
const CENTER_URL = `${REST}/rpc/tv_center`;
const T0 = Date.parse('2026-12-21T04:30:00.000Z');
const RETRY = 30_000; // spec AC-8: TV_CENTER_RETRY_MS
const TIMEOUT = 10_000; // spec AC-8: TV_CENTER_TIMEOUT_MS
const REFRESH = 600_000; // spec AC-8: SETTINGS_REFRESH_MS (10 min, D-59)
const NAME = 'E2E Center';
const OTHER = 'E2E Other Centre';

// ---- fetch double ----
type Outcome =
  | { status: number; body?: unknown; badJson?: true }
  | { network: true }
  | { hold: 'abortable' } // rejects (AbortError) when its signal aborts, else waits for the test
  | { hold: 'manual' }; // settles only when the test settles it (ignores its signal)
type Call = { url: string; init: RequestInit; at: number; kind: 'center' | 'board' | 'settings' | 'other'; settle(o: Outcome): void };

function fakeResponse(o: { status: number; body?: unknown; badJson?: true }): Response {
  return {
    status: o.status,
    ok: o.status >= 200 && o.status < 300,
    json: () => (o.badJson ? Promise.reject(new SyntaxError('Unexpected token < in JSON')) : Promise.resolve(o.body)),
  } as unknown as Response;
}
function abortError(): Error {
  const e = new Error('The operation was aborted.');
  e.name = 'AbortError';
  return e;
}
const kindOf = (url: string): Call['kind'] =>
  url.includes('/rpc/tv_center') ? 'center' : url.includes('/rpc/tv_board') ? 'board' : url.includes('/rpc/tv_settings') ? 'settings' : 'other';

type Env = { env: TvPollEnv; calls: Call[]; center(): Call[]; setHidden(h: boolean): void };
function makeEnv(answer: (kind: Call['kind'], n: number) => Outcome, hidden0 = false): Env {
  const calls: Call[] = [];
  let hidden = hidden0;
  const env: TvPollEnv = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    isHidden: () => hidden,
    fetch: (url, init) => {
      const kind = kindOf(url);
      const n = calls.filter((c) => c.kind === kind).length;
      return new Promise<Response>((resolve, reject) => {
        const apply = (o: Outcome) => {
          if ('hold' in o) {
            if (o.hold === 'abortable') {
              const signal = init.signal;
              if (signal?.aborted) reject(abortError());
              else signal?.addEventListener('abort', () => reject(abortError()));
            }
            return;
          }
          if ('network' in o) reject(new TypeError('Failed to fetch'));
          else resolve(fakeResponse(o));
        };
        calls.push({ url, init, at: Date.now(), kind, settle: apply });
        apply(answer(kind, n));
      });
    },
  };
  return {
    env,
    calls,
    center: () => calls.filter((c) => c.kind === 'center'),
    setHidden: (h) => {
      hidden = h;
    },
  };
}

type ReaderHarness = Env & { reader: TvCenterReader; names: (string | null)[] };
/** Reader with a fetch double; `center(n)` decides the n-th name read (0-based). */
function readerHarness(mod: LogicModule, center: (n: number) => Outcome, o: { hidden?: boolean } = {}): ReaderHarness {
  const e = makeEnv((kind, n) => (kind === 'center' ? center(n) : { network: true }), o.hidden ?? false);
  const names: (string | null)[] = [];
  const reader = mod.createCenterNameReader(CFG, e.env, (name) => names.push(name));
  readers.push(reader);
  return { ...e, reader, names };
}

const ok = (body: unknown): Outcome => ({ status: 200, body });

/** Let every resolved fetch / json chain run and fire 0 ms timers, without moving the clock. */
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
const rel = (c: Call) => c.at - T0;

let readers: TvCenterReader[] = [];
let pollers: TvPoller[] = [];
const TZ0 = process.env.TZ;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: T0 });
  readers = [];
  pollers = [];
});
afterEach(() => {
  for (const p of [...readers, ...pollers]) {
    try {
      p.stop();
    } catch {
      // a broken stop() is reported by its own test
    }
  }
  vi.useRealTimers();
  if (TZ0 === undefined) delete process.env.TZ;
  else process.env.TZ = TZ0;
});

function expectExactInit(init: RequestInit, body: string, signal?: AbortSignal) {
  expect(Object.keys(init).sort()).toStrictEqual(['body', 'cache', 'credentials', 'headers', 'method', 'signal']);
  expect(init.method).toBe('POST');
  expect(init.headers).toStrictEqual({ apikey: KEY, 'Content-Type': 'application/json', Accept: 'application/json' });
  expect(init.body).toBe(body);
  expect(init.cache).toBe('no-store');
  expect(init.credentials).toBe('omit');
  if (signal) expect(init.signal).toBe(signal);
  else expect(init.signal).toBeInstanceOf(AbortSignal);
  const headerNames = Object.keys(init.headers as Record<string, string>).map((h) => h.toLowerCase());
  for (const banned of ['authorization', 'prefer', 'cookie', 'sentry-trace', 'baggage']) expect(headerNames).not.toContain(banned);
  for (const banned of ['mode', 'keepalive', 'referrerPolicy', 'referrer']) expect(init).not.toHaveProperty(banned);
}

// ---------------------------------------------------------------------------------------------------------------
// constants, request (AC-7)
// ---------------------------------------------------------------------------------------------------------------
describe('tv-center: constants and request (AC-7)', () => {
  it('TV_CENTER_RETRY_MS = 30000, TV_CENTER_TIMEOUT_MS = 10000', async () => {
    const { TV_CENTER_RETRY_MS, TV_CENTER_TIMEOUT_MS } = await load();
    expect(TV_CENTER_RETRY_MS).toBe(30_000);
    expect(TV_CENTER_TIMEOUT_MS).toBe(10_000);
  });

  it('centerRequest: POST {restUrl}/rpc/tv_center, no query, body {"p_center_slug":slug}, apikey/content-type/accept only, no-store, omit (AC-7)', async () => {
    const { centerRequest } = await load();
    const signal = new AbortController().signal;
    const { url, init } = centerRequest(CFG, signal);
    expect(url).toBe(CENTER_URL);
    expect(url).not.toContain('?');
    expectExactInit(init, '{"p_center_slug":"e2e-center"}', signal);
    const other = centerRequest({ ...CFG, slug: 'e2e-tmp-abc12-3' }, signal);
    expect(other.url).toBe(CENTER_URL);
    expect(other.init.body).toBe('{"p_center_slug":"e2e-tmp-abc12-3"}');
  });

  it('createCenterNameReader: the read it sends is exactly centerRequest (URL and init), and only tv_center', async () => {
    const mod = await load();
    const h = readerHarness(mod, () => ok(NAME));
    h.reader.start();
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.url).toBe(CENTER_URL);
    expectExactInit(h.calls[0]!.init, '{"p_center_slug":"e2e-center"}');
    await at(3 * REFRESH);
    expect(h.calls.every((c) => c.kind === 'center' && c.url === CENTER_URL), 'only tv_center reads').toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// parseCenterName (AC-9)
// ---------------------------------------------------------------------------------------------------------------
describe('tv-center: parseCenterName (AC-9)', () => {
  it('a JSON string of 1–80 characters after trim → the trimmed name', async () => {
    const { parseCenterName } = await load();
    const eighty = 'N'.repeat(80);
    expect(parseCenterName(NAME)).toBe(NAME);
    expect(parseCenterName('  E2E Center  ')).toBe(NAME);
    expect(parseCenterName('\tE2E Center\n')).toBe(NAME);
    expect(parseCenterName('a')).toBe('a');
    expect(parseCenterName(eighty)).toBe(eighty);
    expect(parseCenterName(`  ${eighty} `)).toBe(eighty);
    const markup = '<b>A&B</b> "Centre"';
    expect(parseCenterName(markup), 'no escaping or stripping in the logic (React escapes)').toBe(markup);
  });

  it('JSON null → null (no active center: a shown name is removed)', async () => {
    const { parseCenterName } = await load();
    expect(parseCenterName(null)).toBeNull();
  });

  it('anything else → undefined (failed read)', async () => {
    const { parseCenterName } = await load();
    const bad: unknown[] = ['', '   ', 'N'.repeat(81), ` ${'N'.repeat(81)} `, undefined, 0, 42, true, false, {}, { name: NAME }, [NAME], [], Number.NaN];
    for (const b of bad) expect(parseCenterName(b), String(JSON.stringify(b) ?? b)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// istDate (AC-13): IST 'Ddd D Mon' by arithmetic
// ---------------------------------------------------------------------------------------------------------------
describe('tv-center: istDate (AC-13)', () => {
  it('the process time zone is not IST while these run (IST is proven by arithmetic, not by the host zone)', async () => {
    process.env.TZ = 'America/New_York';
    expect(new Date(Date.parse('2026-12-21T05:12:00Z')).getTimezoneOffset(), 'TZ switched (not +05:30)').not.toBe(-330);
    const { istDate } = await load();
    expect(istDate(Date.parse('2026-12-21T05:12:00.000Z'))).toBe('Mon 21 Dec');
    expect(istDate(Date.parse('2026-12-21T02:00:00.000Z')), 'New York local date would be 20 Dec').toBe('Mon 21 Dec');
  });

  it('IST midnight: 18:29:59.999Z is still the day, 18:30:00Z is the next day', async () => {
    process.env.TZ = 'America/New_York';
    const { istDate } = await load();
    const table: [string, string][] = [
      ['2026-12-21T05:12:00.000Z', 'Mon 21 Dec'],
      ['2026-12-20T18:35:00.000Z', 'Mon 21 Dec'],
      ['2026-12-21T18:29:59.999Z', 'Mon 21 Dec'],
      ['2026-12-21T18:30:00.000Z', 'Tue 22 Dec'],
      ['2026-12-31T18:29:59.999Z', 'Thu 31 Dec'],
      ['2026-12-31T18:30:00.000Z', 'Fri 1 Jan'],
      ['2028-02-28T18:30:00.000Z', 'Tue 29 Feb'],
      ['2028-02-29T18:29:59.999Z', 'Tue 29 Feb'],
      ['2028-02-29T18:30:00.000Z', 'Wed 1 Mar'],
      ['1970-01-01T00:00:00.000Z', 'Thu 1 Jan'],
      ['2027-03-01T00:00:00.000Z', 'Mon 1 Mar'],
    ];
    for (const [iso, want] of table) expect(istDate(Date.parse(iso)), iso).toBe(want);
  });

  it('every weekday and every month; day without a leading zero; one space between parts', async () => {
    process.env.TZ = 'America/New_York';
    const { istDate } = await load();
    const table: [string, string][] = [
      ['2027-01-04T06:30:00.000Z', 'Mon 4 Jan'],
      ['2027-01-05T06:30:00.000Z', 'Tue 5 Jan'],
      ['2027-01-06T06:30:00.000Z', 'Wed 6 Jan'],
      ['2027-01-07T06:30:00.000Z', 'Thu 7 Jan'],
      ['2027-01-08T06:30:00.000Z', 'Fri 8 Jan'],
      ['2027-01-09T06:30:00.000Z', 'Sat 9 Jan'],
      ['2027-01-10T06:30:00.000Z', 'Sun 10 Jan'],
      ['2027-01-15T06:30:00.000Z', 'Fri 15 Jan'],
      ['2027-02-15T06:30:00.000Z', 'Mon 15 Feb'],
      ['2027-03-15T06:30:00.000Z', 'Mon 15 Mar'],
      ['2027-04-15T06:30:00.000Z', 'Thu 15 Apr'],
      ['2027-05-15T06:30:00.000Z', 'Sat 15 May'],
      ['2027-06-15T06:30:00.000Z', 'Tue 15 Jun'],
      ['2027-07-15T06:30:00.000Z', 'Thu 15 Jul'],
      ['2027-08-15T06:30:00.000Z', 'Sun 15 Aug'],
      ['2027-09-15T06:30:00.000Z', 'Wed 15 Sep'],
      ['2027-10-15T06:30:00.000Z', 'Fri 15 Oct'],
      ['2027-11-15T06:30:00.000Z', 'Mon 15 Nov'],
      ['2027-12-15T06:30:00.000Z', 'Wed 15 Dec'],
    ];
    for (const [iso, want] of table) {
      const got = istDate(Date.parse(iso));
      expect(got, iso).toBe(want);
      expect(got, `${iso}: pattern`).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [1-9]\d? (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/);
    }
  });

  it('istDate and istTime agree at the flip: the date changes exactly when the clock shows 00:00', async () => {
    const { istDate, istTime } = await load();
    const before = Date.parse('2026-12-21T18:29:59.999Z');
    const after = before + 1;
    expect([istDate(before), istTime(before, false)]).toStrictEqual(['Mon 21 Dec', '23:59']);
    expect([istDate(after), istTime(after, false)]).toStrictEqual(['Tue 22 Dec', '00:00']);
  });

  it('tv-board-logic.ts uses no Intl and no toLocale* (code, comments stripped)', () => {
    const src = readFileSync(fileURLToPath(new URL('./tv-board-logic.ts', import.meta.url)), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    expect(code).not.toMatch(/\bIntl\b/);
    expect(code).not.toMatch(/toLocale/);
    expect(src, 'test precondition: istDate is defined in this file').toMatch(/export function istDate\b/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// createCenterNameReader (AC-8 cadence, AC-9 handling, AC-14 fail-soft)
// ---------------------------------------------------------------------------------------------------------------
describe('tv-center: createCenterNameReader cadence (AC-8)', () => {
  it('one read at start; success → next read exactly 10 min after the answer, none in between', async () => {
    const mod = await load();
    const h = readerHarness(mod, () => ok(NAME));
    h.reader.start();
    await flush();
    expect(h.center().map(rel)).toStrictEqual([0]);
    expect(h.names).toStrictEqual([NAME]);
    await at(REFRESH - 1);
    expect(h.center().map(rel), 'nothing before 10 min').toStrictEqual([0]);
    await at(REFRESH);
    expect(h.center().map(rel)).toStrictEqual([0, REFRESH]);
    await at(2 * REFRESH);
    expect(h.center().map(rel)).toStrictEqual([0, REFRESH, 2 * REFRESH]);
    expect(h.names, 'same name again → onName not called again').toStrictEqual([NAME]);
  });

  it('a JSON null answer is a success: next read in 10 min; no onName (the shown value is already none)', async () => {
    const mod = await load();
    const h = readerHarness(mod, () => ok(null));
    h.reader.start();
    await flush();
    await at(REFRESH - 1);
    expect(h.center().map(rel)).toStrictEqual([0]);
    await at(REFRESH);
    expect(h.center().map(rel)).toStrictEqual([0, REFRESH]);
    expect(h.names).toStrictEqual([]);
  });

  it('failure → retry 30 s after the failure; failure again → 30 s; then success → 10 min (AC-8, AC-14)', async () => {
    const mod = await load();
    const pgrst202 = { status: 404, body: { code: 'PGRST202', message: 'Could not find the function public.tv_center(p_center_slug) in the schema cache' } };
    const h = readerHarness(mod, (n) => (n < 2 ? pgrst202 : ok(NAME)));
    h.reader.start();
    await flush();
    expect(h.names, 'no name after a failed read').toStrictEqual([]);
    await at(RETRY - 1);
    expect(h.center().map(rel)).toStrictEqual([0]);
    await at(RETRY);
    expect(h.center().map(rel)).toStrictEqual([0, RETRY]);
    await at(2 * RETRY);
    expect(h.center().map(rel)).toStrictEqual([0, RETRY, 2 * RETRY]);
    expect(h.names).toStrictEqual([NAME]);
    await at(2 * RETRY + REFRESH - 1);
    expect(h.center()).toHaveLength(3);
    await at(2 * RETRY + REFRESH);
    expect(h.center().map(rel)).toStrictEqual([0, RETRY, 2 * RETRY, 2 * RETRY + REFRESH]);
  });

  it('no answer → the read is aborted at exactly 10 s, counts as failed, retry 30 s later; the shown name is kept', async () => {
    const mod = await load();
    const h = readerHarness(mod, (n) => (n === 1 ? { hold: 'abortable' } : ok(NAME)));
    h.reader.start();
    await flush();
    expect(h.names).toStrictEqual([NAME]);
    await at(REFRESH);
    const held = h.center()[1]!;
    expect(rel(held)).toBe(REFRESH);
    await at(REFRESH + TIMEOUT - 1);
    expect(held.init.signal?.aborted, 'not aborted before 10 s').toBe(false);
    await at(REFRESH + TIMEOUT);
    expect(held.init.signal?.aborted, 'aborted at 10 s').toBe(true);
    expect(h.names, 'an aborted read keeps the shown name').toStrictEqual([NAME]);
    await at(REFRESH + TIMEOUT + RETRY - 1);
    expect(h.center()).toHaveLength(2);
    await at(REFRESH + TIMEOUT + RETRY);
    expect(h.center().map(rel)).toStrictEqual([0, REFRESH, REFRESH + TIMEOUT + RETRY]);
  });

  it('at most one read in flight: a held read gets no second read from onVisible or from time passing', async () => {
    const mod = await load();
    const h = readerHarness(mod, (n) => (n === 0 ? { hold: 'manual' } : ok(NAME)));
    h.reader.start();
    await flush();
    await at(5000);
    h.reader.onVisible();
    await flush();
    expect(h.center(), 'onVisible while a read is in flight → no second read').toHaveLength(1);
    await at(9_999);
    expect(h.center()).toHaveLength(1);
    expect(h.center()[0]!.init.signal?.aborted).toBe(false);
    await at(TIMEOUT);
    expect(h.center()[0]!.init.signal?.aborted, 'aborted at 10 s').toBe(true);
  });

  it('hidden at start: no read while hidden; becoming visible → one read at once (due), then the normal cadence', async () => {
    const mod = await load();
    const h = readerHarness(mod, () => ok(NAME), { hidden: true });
    h.reader.start();
    await at(60_000);
    expect(h.center(), 'no read while hidden').toHaveLength(0);
    h.setHidden(false);
    h.reader.onVisible();
    await flush();
    expect(h.center().map(rel)).toStrictEqual([60_000]);
    expect(h.names).toStrictEqual([NAME]);
    await at(60_000 + REFRESH - 1);
    expect(h.center()).toHaveLength(1);
    await at(60_000 + REFRESH);
    expect(h.center().map(rel)).toStrictEqual([60_000, 60_000 + REFRESH]);
  });

  it('hidden when the read falls due: no read; visible later → one read at once; visible when not due → no read', async () => {
    const mod = await load();
    const h = readerHarness(mod, () => ok(NAME));
    h.reader.start();
    await flush();
    await at(100_000);
    h.setHidden(true);
    await at(REFRESH + 100_000);
    expect(h.center().map(rel), 'due at 10 min but hidden → no read').toStrictEqual([0]);
    h.setHidden(false);
    h.reader.onVisible();
    await flush();
    expect(h.center().map(rel), 'visible again and due → one read at once').toStrictEqual([0, REFRESH + 100_000]);
    // not due: visible events do nothing
    await at(REFRESH + 200_000);
    h.setHidden(true);
    h.setHidden(false);
    h.reader.onVisible();
    h.reader.onVisible();
    await flush();
    expect(h.center(), 'onVisible when no read is due → no read').toHaveLength(2);
    await at(2 * REFRESH + 100_000);
    expect(h.center().map(rel), 'the normal 10 min read still comes').toStrictEqual([0, REFRESH + 100_000, 2 * REFRESH + 100_000]);
  });

  it('after a failure, a visible event before the 30 s retry starts no read', async () => {
    const mod = await load();
    const h = readerHarness(mod, (n) => (n === 0 ? { status: 500, body: { code: 'XX000' } } : ok(NAME)));
    h.reader.start();
    await flush();
    await at(10_000);
    h.reader.onVisible();
    await flush();
    expect(h.center()).toHaveLength(1);
    await at(RETRY);
    expect(h.center().map(rel)).toStrictEqual([0, RETRY]);
  });

  it('stop(): aborts a read in flight; no onName, no read and no visible-read after', async () => {
    const mod = await load();
    const h = readerHarness(mod, (n) => (n === 1 ? { hold: 'manual' } : ok(NAME)));
    h.reader.start();
    await flush();
    await at(REFRESH);
    const inFlight = h.center()[1]!;
    expect(inFlight.init.signal?.aborted).toBe(false);
    const namesBefore = [...h.names];
    h.reader.stop();
    expect(inFlight.init.signal?.aborted, 'stop() aborts the read in flight').toBe(true);
    inFlight.settle(ok(OTHER)); // a late answer after stop
    await flush();
    await at(REFRESH + 2 * 3_600_000);
    h.reader.onVisible();
    await flush();
    expect(h.names, 'no onName after stop').toStrictEqual(namesBefore);
    expect(h.center(), 'no read after stop').toHaveLength(2);
  });

  it('stop() right after start (read answered later): nothing fires', async () => {
    const mod = await load();
    const h = readerHarness(mod, () => ({ hold: 'manual' }));
    h.reader.start();
    await flush();
    h.reader.stop();
    h.center()[0]!.settle(ok(NAME));
    await at(3 * REFRESH);
    expect(h.names).toStrictEqual([]);
    expect(h.center()).toHaveLength(1);
  });
});

describe('tv-center: createCenterNameReader answers (AC-9, AC-14)', () => {
  const failures: [string, Outcome][] = [
    ['HTTP 500', { status: 500, body: { code: 'XX000', message: 'mocked failure' } }],
    ['HTTP 404 PGRST202 (web before the migration, AC-14)', { status: 404, body: { code: 'PGRST202', message: 'not found' } }],
    ['HTTP 401 42501', { status: 401, body: { code: '42501', message: 'permission denied' } }],
    ['200 + a number', ok(42)],
    ['200 + an empty string', ok('')],
    ['200 + spaces only', ok('   ')],
    ['200 + 81 characters', ok('N'.repeat(81))],
    ['200 + an object', ok({ name: OTHER })],
    ['200 + an array', ok([OTHER])],
    ['200 + JSON error', { status: 200, badJson: true }],
    ['rejected fetch (network)', { network: true }],
  ];
  for (const [what, failure] of failures) {
    it(`failed read (${what}): the shown name is kept, no onName, retry in 30 s`, async () => {
      const mod = await load();
      const h = readerHarness(mod, (n) => (n === 1 ? failure : ok(NAME)));
      h.reader.start();
      await flush();
      expect(h.names).toStrictEqual([NAME]);
      await at(REFRESH);
      expect(h.center()).toHaveLength(2);
      expect(h.names, 'failed read → last good value kept').toStrictEqual([NAME]);
      await at(REFRESH + RETRY - 1);
      expect(h.center()).toHaveLength(2);
      await at(REFRESH + RETRY);
      expect(h.center().map(rel)).toStrictEqual([0, REFRESH, REFRESH + RETRY]);
      expect(h.names).toStrictEqual([NAME]);
    });
  }

  it('onName only when the shown value changes: A, A, null, null, B, failure, B → [A, null, B]', async () => {
    const mod = await load();
    const seq: Outcome[] = [ok(NAME), ok(` ${NAME} `), ok(null), ok(null), ok(OTHER), { status: 500 }, ok(OTHER)];
    const h = readerHarness(mod, (n) => seq[n] ?? ok(OTHER));
    h.reader.start();
    await flush();
    for (let i = 1; i <= 5; i++) await at(i * REFRESH);
    await at(5 * REFRESH + RETRY);
    expect(h.center().map(rel)).toStrictEqual([0, REFRESH, 2 * REFRESH, 3 * REFRESH, 4 * REFRESH, 5 * REFRESH, 5 * REFRESH + RETRY]);
    expect(h.names).toStrictEqual([NAME, null, OTHER]);
  });

  it('a 200 name is passed trimmed; markup is passed as plain text', async () => {
    const mod = await load();
    const markup = '<b>A&B</b> "Centre"';
    const h = readerHarness(mod, (n) => (n === 0 ? ok('  E2E Center ') : ok(markup)));
    h.reader.start();
    await flush();
    await at(REFRESH);
    expect(h.names).toStrictEqual([NAME, markup]);
  });
});

describe('tv-center: isolation from the 06 poller (AC-10)', () => {
  it('name reads failing every time do not touch the poller: board every 2 s, settings once, snapshot live; reads only tv_center', async () => {
    const mod = await load();
    const e = makeEnv((kind) => (kind === 'center' ? { status: 500, body: { code: 'XX000' } } : kind === 'board' ? ok([]) : kind === 'settings' ? ok(2000) : { network: true }));
    const snaps: TvPollSnapshot[] = [];
    const poller = mod.createPoller(CFG, e.env, (s) => snaps.push(s));
    pollers.push(poller);
    const names: (string | null)[] = [];
    const reader = mod.createCenterNameReader(CFG, e.env, (n) => names.push(n));
    readers.push(reader);
    poller.start();
    reader.start();
    await flush();
    await at(61_000);
    const board = e.calls.filter((c) => c.kind === 'board').map(rel);
    expect(board[0]).toBe(0);
    expect(board.slice(1).map((t, i) => t - board[i]!), 'board reads every 2000 ms').toStrictEqual(Array(board.length - 1).fill(2000));
    expect(e.calls.filter((c) => c.kind === 'settings').map(rel)).toStrictEqual([0]);
    expect(e.center().map(rel), 'name reads at 0, 30 s, 60 s').toStrictEqual([0, RETRY, 2 * RETRY]);
    expect(e.calls.filter((c) => c.kind === 'other')).toHaveLength(0);
    const last = poller.snapshot();
    expect(last.lastAttemptFailed, 'poller: last board read good').toBe(false);
    expect(last.lastOkAt).toBe(board[board.length - 1]! + T0);
    expect(snaps.every((s) => s.lastAttemptFailed === false), 'no failed poll caused by the name reader').toBe(true);
    expect(names).toStrictEqual([]);
  });

  it('a held name read does not hold the board: board reads continue every 2 s while it waits', async () => {
    const mod = await load();
    const e = makeEnv((kind) => (kind === 'center' ? { hold: 'manual' } : kind === 'board' ? ok([]) : ok(2000)));
    const poller = mod.createPoller(CFG, e.env, () => undefined);
    pollers.push(poller);
    const reader = mod.createCenterNameReader(CFG, e.env, () => undefined);
    readers.push(reader);
    poller.start();
    reader.start();
    await flush();
    await at(8000);
    expect(e.calls.filter((c) => c.kind === 'board').map(rel)).toStrictEqual([0, 2000, 4000, 6000, 8000]);
    expect(e.center()).toHaveLength(1);
    expect(poller.snapshot().lastAttemptFailed).toBe(false);
  });
});
