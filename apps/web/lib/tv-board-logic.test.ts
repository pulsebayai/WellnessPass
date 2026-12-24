// 06 tv-display, plan step 4a (batch W1): pure TV board logic and the poller (spec "API / interfaces" →
// `apps/web/lib/tv-board-logic.ts`, "API: board read", "API: settings read", polling contract; AC-5, AC-5b, AC-6–AC-9,
// UX-AC-2b (Vitest half), UX §5 row order / overflow (UX-AC-9, 10, 12, 31, 32), displayState table rows 1–6).
// No network and no DOM: the poller gets an injected `TvPollEnv` (fake clock = Vitest fake timers, a fetch double that
// answers, fails, holds or never settles). Fixture slugs only; no personal data.
//
// Loading (05 precedent, centers-query.test.ts): the module is loaded with a NON-literal specifier and a local type, so
// `typecheck` and `next build` stay green before the module exists. Every test calls `load()` itself, so before the
// builder's pass each test fails on its own with Vitest's missing-module error naming `tv-board-logic`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---- local copy of the module's contract (spec "API / interfaces → tv-board-logic.ts"; never imported) ----
type TvKind = 'tea' | 'shake';
type TvRow = { token: number; kind: TvKind; state: string };
// 11 B5 (C-6): `more` = hidden queued + preparing ("+{w} more waiting", the 06 rule); `moreReady` = hidden ready
// ("+{r} more ready").
type TvColumn = { rows: TvRow[]; more: number; moreReady: number };
type TvColumns = { tea: TvColumn; shake: TvColumn };
type TvDisplayState = 'starting' | 'live' | 'stale';
type TvConnection = 'connecting' | 'live' | 'reconnecting' | 'reconnectingNoTime';
type TvPollSnapshot = {
  startedAt: number;
  intervalMs: number;
  lastOkAt: number | null;
  lastAttemptFailed: boolean;
  rows: TvRow[] | null;
};
type TvPollConfig = { restUrl: string; apikey: string; slug: string };
type TvPollEnv = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  fetch(url: string, init: RequestInit): Promise<Response>;
  isHidden(): boolean;
};
type TvPoller = { start(): void; stop(): void; onVisible(): void; onOnline(): void; snapshot(): TvPollSnapshot };
type LogicModule = {
  TV_BOARD_SELECT: string;
  requestTimeoutMs(intervalMs: number): number;
  istTime(epochMs: number, withSeconds: boolean): string;
  clockOffsetMs(serverNowIso: string, deviceNowMs: number): number;
  parseRows(body: unknown): TvRow[] | null;
  buildColumns(rows: readonly TvRow[], rowsPerColumn: number): TvColumns;
  displayState(s: TvPollSnapshot, nowMs: number): { state: TvDisplayState; connection: TvConnection };
  boardRequest(cfg: TvPollConfig, signal: AbortSignal): { url: string; init: RequestInit };
  settingsRequest(cfg: TvPollConfig, signal: AbortSignal): { url: string; init: RequestInit };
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
const BOARD_URL = `${REST}/rpc/tv_board?select=token_no,kind,state`;
const SETTINGS_URL = `${REST}/rpc/tv_settings`;
const T0 = Date.parse('2026-12-11T04:30:00.000Z');
const MIN = 60_000;

// ---- fetch double + harness ----
type Outcome =
  | { status: number; body?: unknown; badJson?: true }
  | { network: true }
  | { hold: 'abortable' } // settles only when the test settles it, or rejects (AbortError) when its signal aborts
  | { hold: 'forever' }; // never settles, ignores its signal (an engine whose fetch does not honour abort)
type Call = {
  url: string;
  init: RequestInit;
  at: number;
  kind: 'board' | 'settings' | 'other';
  settle(o: Outcome): void;
};

const OK_EMPTY: Outcome = { status: 200, body: [] };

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

type Harness = {
  calls: Call[];
  board(): Call[];
  settings(): Call[];
  changes: TvPollSnapshot[];
  env: TvPollEnv;
  setHidden(h: boolean): void;
  poller: TvPoller;
};

function harness(
  mod: LogicModule,
  opts: { board?: (n: number) => Outcome; settings?: (n: number) => Outcome; hidden?: boolean } = {},
): Harness {
  const calls: Call[] = [];
  const changes: TvPollSnapshot[] = [];
  let hidden = opts.hidden ?? false;
  const boardOutcome = opts.board ?? (() => OK_EMPTY);
  const settingsOutcome = opts.settings ?? (() => ({ status: 200, body: 2000 }));
  const env: TvPollEnv = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    isHidden: () => hidden,
    fetch: (url, init) => {
      const kind: Call['kind'] = url.includes('/rpc/tv_board') ? 'board' : url.includes('/rpc/tv_settings') ? 'settings' : 'other';
      const n = calls.filter((c) => c.kind === kind).length;
      const first: Outcome = kind === 'board' ? boardOutcome(n) : kind === 'settings' ? settingsOutcome(n) : { network: true };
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
        apply(first);
      });
    },
  };
  const poller = mod.createPoller(CFG, env, (s) => changes.push(s));
  return {
    calls,
    board: () => calls.filter((c) => c.kind === 'board'),
    settings: () => calls.filter((c) => c.kind === 'settings'),
    changes,
    env,
    setHidden: (h) => {
      hidden = h;
    },
    poller,
  };
}

/** Let every resolved fetch / json / finally chain run (microtasks) and fire 0 ms timers, without moving the clock. */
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
const rel = (c: Call | undefined) => (c === undefined ? undefined : c.at - T0);
const gaps = (cs: Call[]) => cs.slice(1).map((c, i) => c.at - cs[i]!.at);

let current: TvPoller[] = [];
function track(h: Harness): Harness {
  current.push(h.poller);
  return h;
}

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
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ---- pure helpers ----
describe('tv-board-logic: pure helpers', () => {
  it('TV_BOARD_SELECT is token_no,kind,state', async () => {
    const { TV_BOARD_SELECT } = await load();
    expect(TV_BOARD_SELECT).toBe('token_no,kind,state');
  });

  it('requestTimeoutMs: 999→3000, 2000→3000, 5000→5000, 30000→10000', async () => {
    const { requestTimeoutMs } = await load();
    expect(requestTimeoutMs(999)).toBe(3000);
    expect(requestTimeoutMs(2000)).toBe(3000);
    expect(requestTimeoutMs(3000)).toBe(3000);
    expect(requestTimeoutMs(5000)).toBe(5000);
    expect(requestTimeoutMs(10000)).toBe(10000);
    expect(requestTimeoutMs(30000)).toBe(10000);
  });

  it('istTime: 00:00Z→05:30, 03:35Z→09:05, 18:30Z→00:00 (midnight), with seconds 18:29:59Z→23:59:59', async () => {
    const { istTime } = await load();
    expect(istTime(Date.parse('2026-12-11T00:00:00.000Z'), false)).toBe('05:30');
    expect(istTime(Date.parse('2026-12-11T03:35:00.000Z'), false)).toBe('09:05');
    expect(istTime(Date.parse('2026-12-11T18:30:00.000Z'), false)).toBe('00:00');
    expect(istTime(Date.parse('2026-12-11T18:29:59.000Z'), true)).toBe('23:59:59');
    expect(istTime(Date.parse('2026-12-11T18:29:59.999Z'), false)).toBe('23:59');
    expect(istTime(Date.parse('2026-12-11T03:35:07.000Z'), true)).toBe('09:05:07');
    expect(istTime(Date.parse('2026-12-11T05:12:42.500Z'), true)).toBe('10:42:42');
    expect(istTime(0, false)).toBe('05:30');
    expect(istTime(0, true)).toBe('05:30:00');
  });

  it("clockOffsetMs: server − device; 'not a date' → 0, no throw (UX-AC-2b half)", async () => {
    const { clockOffsetMs } = await load();
    const server = '2026-12-11T09:00:00.000Z';
    const serverMs = Date.parse(server);
    expect(clockOffsetMs(server, serverMs - 3 * 60 * MIN)).toBe(3 * 60 * MIN); // device 3 h behind
    expect(clockOffsetMs(server, serverMs + 5000)).toBe(-5000); // device 5 s ahead
    expect(clockOffsetMs(server, serverMs)).toBe(0);
    expect(() => clockOffsetMs('not a date', 123)).not.toThrow();
    expect(clockOffsetMs('not a date', 123)).toBe(0);
    expect(clockOffsetMs('', 123)).toBe(0);
  });
});

// ---- parseRows (spec "API: board read" → client validation) ----
describe('tv-board-logic: parseRows', () => {
  it('parseRows: a body that is not an array → null (failed read)', async () => {
    const { parseRows } = await load();
    for (const body of [null, undefined, {}, { token_no: 1, kind: 'tea', state: 'queued' }, 'x', 3, true]) {
      expect(parseRows(body), JSON.stringify(body) ?? 'undefined').toBeNull();
    }
  });

  it('parseRows: [] → [] and a valid item maps to exactly { token, kind, state } in returned order', async () => {
    const { parseRows } = await load();
    expect(parseRows([])).toStrictEqual([]);
    expect(
      parseRows([
        { token_no: 12, kind: 'shake', state: 'preparing' },
        { token_no: 1, kind: 'tea', state: 'queued' },
        { token_no: 9999, kind: 'tea', state: 'ready' },
        { token_no: 7, kind: 'tea', state: 'cancelled' },
      ]),
    ).toStrictEqual([
      { token: 12, kind: 'shake', state: 'preparing' },
      { token: 1, kind: 'tea', state: 'queued' },
      { token: 9999, kind: 'tea', state: 'ready' },
      { token: 7, kind: 'tea', state: 'cancelled' },
    ]);
  });

  it('parseRows: extra keys are not copied (row is exactly token, kind, state)', async () => {
    const { parseRows } = await load();
    expect(
      parseRows([{ token_no: 3, kind: 'tea', state: 'queued', queued_at: '2026-12-11T04:00:00Z', visit_id: 'x' }]),
    ).toStrictEqual([{ token: 3, kind: 'tea', state: 'queued' }]);
  });

  it('parseRows: token_no not an integer 1–9999 → item dropped', async () => {
    const { parseRows } = await load();
    const bad: unknown[] = [0, -1, 10000, 1.5, '12', null, undefined, Number.NaN, Number.POSITIVE_INFINITY];
    const body = [
      ...bad.map((t) => ({ token_no: t, kind: 'tea', state: 'queued' })),
      { kind: 'tea', state: 'queued' }, // missing token_no
      { token_no: 5, kind: 'tea', state: 'queued' },
    ];
    expect(parseRows(body)).toStrictEqual([{ token: 5, kind: 'tea', state: 'queued' }]);
  });

  it('parseRows: kind not tea or shake → item dropped', async () => {
    const { parseRows } = await load();
    const body = [
      { token_no: 1, kind: 'coffee', state: 'queued' },
      { token_no: 2, kind: 'Tea', state: 'queued' },
      { token_no: 3, kind: '', state: 'queued' },
      { token_no: 4, kind: null, state: 'queued' },
      { token_no: 5, state: 'queued' },
      { token_no: 6, kind: 'shake', state: 'queued' },
    ];
    expect(parseRows(body)).toStrictEqual([{ token: 6, kind: 'shake', state: 'queued' }]);
  });

  it('parseRows: an item that is not an object → dropped', async () => {
    const { parseRows } = await load();
    const body = [null, 7, 'tea', true, [1, 'tea', 'queued'], { token_no: 8, kind: 'tea', state: 'queued' }];
    expect(parseRows(body)).toStrictEqual([{ token: 8, kind: 'tea', state: 'queued' }]);
  });

  it("parseRows: a state that is not a string → '' (renders unknown), item kept", async () => {
    const { parseRows } = await load();
    const body = [
      { token_no: 1, kind: 'tea', state: null },
      { token_no: 2, kind: 'shake' },
      { token_no: 3, kind: 'tea', state: 4 },
      { token_no: 4, kind: 'shake', state: { x: 1 } },
    ];
    expect(parseRows(body)).toStrictEqual([
      { token: 1, kind: 'tea', state: '' },
      { token: 2, kind: 'shake', state: '' },
      { token: 3, kind: 'tea', state: '' },
      { token: 4, kind: 'shake', state: '' },
    ]);
  });
});

// ---- buildColumns (UX §5 row order and overflow) ----
// 11 E-12 (A9, 11-A part; spec AC-21/AC-30, "11-A compatibility strings" row "TV `ready`"): tv_board returns no served
// row and already puts `ready` rows first (server order: ready, then kind, queued_at, token); `served` is handled like
// any other non-ready state (no move). Collect-row mocks below are `ready` rows in server order (ready first).
// 11 B5 (ux §5, spec AC-30, C-6; UX-AC-17): the client also puts `ready` rows first in **both** columns (stable: ready
// rows in returned order, then the rest in returned order), so a non-ready-first answer still shows Ready first; the
// overflow splits into `moreReady` (hidden ready) and `more` (hidden queued + preparing; unknown states count in
// neither). Columns with nothing hidden carry `more: 0, moreReady: 0`.
const tea = (token: number, state: string): TvRow => ({ token, kind: 'tea', state });
const shake = (token: number, state: string): TvRow => ({ token, kind: 'shake', state });
const open = (kind: TvKind, from: number, n: number): TvRow[] =>
  Array.from({ length: n }, (_, i) => ({ token: from + i, kind, state: i % 2 === 0 ? 'queued' : 'preparing' }));
const ready = (kind: TvKind, from: number, n: number): TvRow[] =>
  Array.from({ length: n }, (_, i) => ({ token: from + i, kind, state: 'ready' }));
const tokens = (c: TvColumn) => c.rows.map((r) => r.token);

describe('tv-board-logic: buildColumns', () => {
  it('buildColumns: UX-AC-9 overflow (9 open tea → first 6, +3; 6 shake → 0; 7 tea → +1)', async () => {
    const { buildColumns } = await load();
    const nine = open('tea', 1, 9);
    const six = open('shake', 101, 6);
    const c = buildColumns([...nine, ...six], 6);
    expect(c.tea.rows).toStrictEqual(nine.slice(0, 6));
    expect(c.tea.more).toBe(3);
    expect(c.shake.rows).toStrictEqual(six);
    expect(c.shake.more).toBe(0);
    const c7 = buildColumns(open('tea', 1, 7), 6);
    expect(tokens(c7.tea)).toStrictEqual([1, 2, 3, 4, 5, 6]);
    expect(c7.tea.more).toBe(1);
    expect(c7.shake).toStrictEqual({ rows: [], more: 0, moreReady: 0 });
  });

  it('buildColumns: UX-AC-10 overflow counts only hidden open rows (2 ready then 6 open shake → R1, R2, O1–O4, more 2)', async () => {
    const { buildColumns } = await load();
    const o = open('shake', 1, 6);
    const r = ready('shake', 7, 2);
    const c = buildColumns([...r, ...o], 6);
    expect(c.shake.rows).toStrictEqual([...r, ...o.slice(0, 4)]);
    expect(c.shake.more).toBe(2);
    expect(c.shake.moreReady).toBe(0);
    expect(c.tea).toStrictEqual({ rows: [], more: 0, moreReady: 0 });
  });

  it('buildColumns: UX-AC-12 no re-sorting (tea 010, 008, 009; shake 005 queued, 003 preparing, 006 queued)', async () => {
    const { buildColumns } = await load();
    const rows = [tea(10, 'queued'), tea(8, 'preparing'), tea(9, 'queued'), shake(5, 'queued'), shake(3, 'preparing'), shake(6, 'queued')];
    const c = buildColumns(rows, 6);
    expect(tokens(c.tea)).toStrictEqual([10, 8, 9]);
    expect(tokens(c.shake)).toStrictEqual([5, 3, 6]);
    expect(c.shake.rows[2]).toStrictEqual(shake(6, 'queued'));
    expect(c.tea.more).toBe(0);
    expect(c.shake.more).toBe(0);
  });

  it('buildColumns: UX-AC-31 collect (ready) rows first as returned by the server, both columns, next read without 004', async () => {
    const { buildColumns } = await load();
    const read1 = [tea(4, 'ready'), tea(6, 'ready'), shake(3, 'ready'), tea(10, 'queued'), tea(11, 'preparing'), shake(5, 'queued')];
    const c1 = buildColumns(read1, 6);
    expect(c1.tea.rows).toStrictEqual([tea(4, 'ready'), tea(6, 'ready'), tea(10, 'queued'), tea(11, 'preparing')]);
    expect(c1.shake.rows).toStrictEqual([shake(3, 'ready'), shake(5, 'queued')]);
    const read2 = read1.filter((r) => !(r.kind === 'tea' && r.token === 4));
    const c2 = buildColumns(read2, 6);
    expect(tokens(c2.tea)).toStrictEqual([6, 10, 11]);
    // the input is not reordered in place
    expect(read1.map((r) => r.token)).toStrictEqual([4, 6, 3, 10, 11, 5]);
  });

  it('buildColumns: 11-A no served-row handling: a served or unknown-state tea row keeps its returned place (nothing moves)', async () => {
    const { buildColumns } = await load();
    const c = buildColumns([tea(1, 'queued'), tea(2, ''), tea(3, 'served'), tea(4, 'cancelled'), tea(5, 'preparing')], 6);
    expect(tokens(c.tea)).toStrictEqual([1, 2, 3, 4, 5]);
    const s = buildColumns([shake(7, 'preparing'), shake(8, 'served')], 6);
    expect(tokens(s.shake)).toStrictEqual([7, 8]);
  });

  it('buildColumns: 11-A a hidden served row is not counted (06 rule: hidden queued/preparing only)', async () => {
    const { buildColumns } = await load();
    const c = buildColumns([...open('tea', 1, 6), tea(7, 'served'), tea(8, 'queued')], 6);
    expect(tokens(c.tea)).toStrictEqual([1, 2, 3, 4, 5, 6]);
    expect(c.tea.more).toBe(1);
  });

  it('buildColumns: UX-AC-32 (a) tea C1, C2 (ready) then O1…O8 → C1, C2, O1–O4, +4', async () => {
    const { buildColumns } = await load();
    const o = open('tea', 1, 8);
    const cc = ready('tea', 21, 2);
    const c = buildColumns([...cc, ...o], 6);
    expect(c.tea.rows).toStrictEqual([...cc, ...o.slice(0, 4)]);
    expect(c.tea.more).toBe(4);
    expect(c.tea.moreReady).toBe(0);
  });

  it('buildColumns: UX-AC-32 (b) tea C1 (ready) then O1…O6 → C1, O1–O5, +1', async () => {
    const { buildColumns } = await load();
    const o = open('tea', 1, 6);
    const cc = ready('tea', 21, 1);
    const c = buildColumns([...cc, ...o], 6);
    expect(c.tea.rows).toStrictEqual([...cc, ...o.slice(0, 5)]);
    expect(c.tea.more).toBe(1);
  });

  it('buildColumns: UX-AC-32 (c) tea C1…C7 (ready) then O1–O3 → C1–C6; hidden: 1 ready (C7, 11 B5 split) + 3 waiting', async () => {
    const { buildColumns } = await load();
    const o = open('tea', 1, 3);
    const cc = ready('tea', 21, 7);
    const c = buildColumns([...cc, ...o], 6);
    expect(c.tea.rows).toStrictEqual(cc.slice(0, 6));
    expect(c.tea.more).toBe(3);
    expect(c.tea.moreReady, '11 B5: the hidden ready row C7 is counted as "more ready"').toBe(1);
  });

  it('buildColumns: UX-AC-32 (d) shake C1 (ready) then O1…O8 → C1, O1–O5, +3 (ready first in Shake too, from the server order)', async () => {
    const { buildColumns } = await load();
    const o = open('shake', 1, 8);
    const cc = ready('shake', 21, 1);
    const c = buildColumns([...cc, ...o], 6);
    expect(c.shake.rows).toStrictEqual([...cc, ...o.slice(0, 5)]);
    expect(c.shake.more).toBe(3);
  });

  it('buildColumns: UX-AC-32 (e) tea C1 (ready) then O1–O5 → C1, O1–O5, overflow 0', async () => {
    const { buildColumns } = await load();
    const o = open('tea', 1, 5);
    const cc = ready('tea', 21, 1);
    const c = buildColumns([...cc, ...o], 6);
    expect(c.tea.rows).toStrictEqual([...cc, ...o]);
    expect(c.tea.more).toBe(0);
  });

  it('buildColumns: overflow counts hidden queued/preparing only (hidden unknown-state rows not counted); rowsPerColumn honoured', async () => {
    const { buildColumns } = await load();
    const rows = [...open('shake', 1, 6), shake(7, ''), shake(8, 'cancelled'), shake(9, 'queued'), shake(10, 'preparing')];
    const c = buildColumns(rows, 6);
    expect(tokens(c.shake)).toStrictEqual([1, 2, 3, 4, 5, 6]);
    expect(c.shake.more).toBe(2);
    const c5 = buildColumns(open('tea', 1, 8), 5);
    expect(tokens(c5.tea)).toStrictEqual([1, 2, 3, 4, 5]);
    expect(c5.tea.more).toBe(3);
    expect(buildColumns([], 6)).toStrictEqual({ tea: { rows: [], more: 0, moreReady: 0 }, shake: { rows: [], more: 0, moreReady: 0 } });
  });
});

// ---- 11 B5: ready first in both columns + overflow split (ux §5, spec AC-30, C-6; UX-AC-16 Vitest half, UX-AC-17) ----
describe('tv-board-logic: buildColumns (11 B5 ready first + overflow split)', () => {
  it('UX-AC-17: 8 tea rows, 7 ready + 1 queued → 6 ready rows shown, moreReady 1, more 1', async () => {
    const { buildColumns } = await load();
    const r7 = ready('tea', 21, 7);
    const c = buildColumns([...r7, tea(1, 'queued')], 6);
    expect(c.tea.rows).toStrictEqual(r7.slice(0, 6));
    expect(c.tea.moreReady).toBe(1);
    expect(c.tea.more).toBe(1);
    expect(c.shake).toStrictEqual({ rows: [], more: 0, moreReady: 0 });
  });

  it('UX-AC-17 with the queued row returned first: the ready rows still lead and the queued row is the hidden "waiting" one', async () => {
    const { buildColumns } = await load();
    const r7 = ready('tea', 21, 7);
    const c = buildColumns([tea(1, 'queued'), ...r7], 6);
    expect(c.tea.rows).toStrictEqual(r7.slice(0, 6));
    expect(c.tea.moreReady).toBe(1);
    expect(c.tea.more).toBe(1);
  });

  it('UX-AC-16 (Vitest): tea 011 queued, 012 preparing, 013 ready + shake 020 ready → tea 013, 011, 012; shake 020', async () => {
    const { buildColumns } = await load();
    const input = [tea(11, 'queued'), tea(12, 'preparing'), tea(13, 'ready'), shake(20, 'ready')];
    const c = buildColumns(input, 6);
    expect(c.tea).toStrictEqual({ rows: [tea(13, 'ready'), tea(11, 'queued'), tea(12, 'preparing')], more: 0, moreReady: 0 });
    expect(c.shake).toStrictEqual({ rows: [shake(20, 'ready')], more: 0, moreReady: 0 });
    // next read: 013 served (tv_board no longer returns it) → absent, the rest keep their order
    const c2 = buildColumns(input.filter((r) => !(r.kind === 'tea' && r.token === 13)), 6);
    expect(tokens(c2.tea)).toStrictEqual([11, 12]);
    expect(tokens(c2.shake)).toStrictEqual([20]);
  });

  it('stable ready first in both columns: ready rows keep their returned order, then the rest in returned order; input not mutated', async () => {
    const { buildColumns } = await load();
    const input = [
      tea(5, 'queued'), shake(40, 'preparing'), tea(9, 'ready'), tea(3, 'preparing'), shake(42, 'ready'), tea(2, 'ready'),
      shake(41, 'queued'), tea(7, 'queued'), shake(39, 'ready'),
    ];
    const before = input.map((r) => ({ ...r }));
    const c = buildColumns(input, 6);
    expect(tokens(c.tea)).toStrictEqual([9, 2, 5, 3, 7]);
    expect(tokens(c.shake)).toStrictEqual([42, 39, 40, 41]);
    expect(input).toStrictEqual(before);
  });

  it('non-ready states (incl. unknown, served, cancelled) keep their relative order behind the ready rows', async () => {
    const { buildColumns } = await load();
    const c = buildColumns([tea(1, 'queued'), tea(2, ''), tea(3, 'served'), tea(4, 'ready'), tea(5, 'cancelled'), tea(6, 'preparing')], 6);
    expect(tokens(c.tea)).toStrictEqual([4, 1, 2, 3, 5, 6]);
  });

  it('ready rows sorted first even when they arrive last, so they fill the column and push waiting rows into "more"', async () => {
    const { buildColumns } = await load();
    const o = open('shake', 1, 4);
    const r = ready('shake', 31, 4);
    const c = buildColumns([...o, ...r], 6);
    expect(c.shake.rows).toStrictEqual([...r, ...o.slice(0, 2)]);
    expect(c.shake.moreReady).toBe(0);
    expect(c.shake.more).toBe(2);
  });

  it('only ready rows hidden → moreReady n, more 0; both hidden → both counts; hidden unknown/served count in neither', async () => {
    const { buildColumns } = await load();
    const onlyReady = buildColumns(ready('tea', 1, 9), 6);
    expect(tokens(onlyReady.tea)).toStrictEqual([1, 2, 3, 4, 5, 6]);
    expect(onlyReady.tea.moreReady).toBe(3);
    expect(onlyReady.tea.more).toBe(0);
    const both = buildColumns([...ready('shake', 1, 8), ...open('shake', 11, 3), shake(20, ''), shake(21, 'served'), shake(22, 'cancelled')], 6);
    expect(tokens(both.shake)).toStrictEqual([1, 2, 3, 4, 5, 6]);
    expect(both.shake.moreReady).toBe(2);
    expect(both.shake.more).toBe(3);
    const c5 = buildColumns([...ready('tea', 1, 6), tea(10, 'queued')], 5);
    expect(c5.tea.moreReady, 'rowsPerColumn honoured').toBe(1);
    expect(c5.tea.more).toBe(1);
  });
});

// ---- displayState (spec table, first match; i = s.intervalMs) ----
describe('tv-board-logic: displayState', () => {
  const S = 1_000_000;
  const snap = (p: Partial<TvPollSnapshot>): TvPollSnapshot => ({
    startedAt: S,
    intervalMs: 2000,
    lastOkAt: null,
    lastAttemptFailed: false,
    rows: null,
    ...p,
  });

  it('displayState: rows 1–6, boundaries 2i and 2i + 1', async () => {
    const { displayState } = await load();
    // row 1: never a good read and now − startedAt > 2i → stale / reconnectingNoTime (failed or not)
    expect(displayState(snap({}), S + 4001)).toStrictEqual({ state: 'stale', connection: 'reconnectingNoTime' });
    expect(displayState(snap({ lastAttemptFailed: true }), S + 4001)).toStrictEqual({ state: 'stale', connection: 'reconnectingNoTime' });
    // row 2: never a good read, a read failed, ≤ 2i → starting / reconnectingNoTime (C-8)
    expect(displayState(snap({ lastAttemptFailed: true }), S + 4000)).toStrictEqual({ state: 'starting', connection: 'reconnectingNoTime' });
    expect(displayState(snap({ lastAttemptFailed: true }), S + 3000)).toStrictEqual({ state: 'starting', connection: 'reconnectingNoTime' });
    // row 3: never a good read, nothing failed, ≤ 2i → starting / connecting
    expect(displayState(snap({}), S)).toStrictEqual({ state: 'starting', connection: 'connecting' });
    expect(displayState(snap({}), S + 4000)).toStrictEqual({ state: 'starting', connection: 'connecting' });
    // row 4: pollIsStale(lastOkAt, now, i) → stale / reconnecting (wins over a failed attempt)
    const ok = S + 10_000;
    expect(displayState(snap({ lastOkAt: ok }), ok + 4001)).toStrictEqual({ state: 'stale', connection: 'reconnecting' });
    expect(displayState(snap({ lastOkAt: ok, lastAttemptFailed: true }), ok + 4001)).toStrictEqual({ state: 'stale', connection: 'reconnecting' });
    // row 5: last attempt failed, last good read ≤ 2i old → live / reconnecting (S6)
    expect(displayState(snap({ lastOkAt: ok, lastAttemptFailed: true }), ok + 4000)).toStrictEqual({ state: 'live', connection: 'reconnecting' });
    expect(displayState(snap({ lastOkAt: ok, lastAttemptFailed: true }), ok + 3000)).toStrictEqual({ state: 'live', connection: 'reconnecting' });
    // row 6: otherwise → live / live
    expect(displayState(snap({ lastOkAt: ok, rows: [] }), ok)).toStrictEqual({ state: 'live', connection: 'live' });
    expect(displayState(snap({ lastOkAt: ok, rows: [] }), ok + 4000)).toStrictEqual({ state: 'live', connection: 'live' });
  });

  it('displayState: uses the snapshot interval (i = 3000 → boundaries 6000 / 6001)', async () => {
    const { displayState } = await load();
    expect(displayState(snap({ intervalMs: 3000 }), S + 6000)).toStrictEqual({ state: 'starting', connection: 'connecting' });
    expect(displayState(snap({ intervalMs: 3000 }), S + 6001)).toStrictEqual({ state: 'stale', connection: 'reconnectingNoTime' });
    const ok = S + 1000;
    expect(displayState(snap({ intervalMs: 3000, lastOkAt: ok }), ok + 6000)).toStrictEqual({ state: 'live', connection: 'live' });
    expect(displayState(snap({ intervalMs: 3000, lastOkAt: ok }), ok + 6001)).toStrictEqual({ state: 'stale', connection: 'reconnecting' });
  });
});

// ---- requests (AC-5) ----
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

describe('tv-board-logic: requests (AC-5)', () => {
  it('boardRequest: exact url and init (POST, select=token_no,kind,state, apikey/content-type/accept only, cache no-store, credentials omit; no Authorization, Prefer, mode, keepalive) (AC-5)', async () => {
    const mod = await load();
    const signal = new AbortController().signal;
    const { url, init } = mod.boardRequest(CFG, signal);
    expect(url).toBe(BOARD_URL);
    expectExactInit(init, '{"p_center_slug":"e2e-center"}', signal);
    // the poller sends exactly that request
    const h = track(harness(mod));
    h.poller.start();
    await flush();
    const b = h.board();
    expect(b).toHaveLength(1);
    expect(b[0]!.url).toBe(BOARD_URL);
    expectExactInit(b[0]!.init, '{"p_center_slug":"e2e-center"}');
    expect(h.calls.filter((c) => c.kind === 'other')).toHaveLength(0);
  });

  it('settingsRequest: exact url and init (AC-5)', async () => {
    const mod = await load();
    const signal = new AbortController().signal;
    const { url, init } = mod.settingsRequest(CFG, signal);
    expect(url).toBe(SETTINGS_URL);
    expectExactInit(init, '{}', signal);
    const h = track(harness(mod));
    h.poller.start();
    await flush();
    const s = h.settings();
    expect(s).toHaveLength(1);
    expect(s[0]!.url).toBe(SETTINGS_URL);
    expectExactInit(s[0]!.init, '{}');
  });
});

// ---- createPoller ----
describe('tv-board-logic: createPoller', () => {
  it('createPoller: snapshot at start (startedAt = now, 2000 ms, no good read, rows null)', async () => {
    const mod = await load();
    const h = track(harness(mod, { board: () => ({ hold: 'forever' }), settings: () => ({ hold: 'forever' }) }));
    expect(h.calls).toHaveLength(0); // nothing before start()
    h.poller.start();
    expect(h.poller.snapshot()).toStrictEqual({ startedAt: T0, intervalMs: 2000, lastOkAt: null, lastAttemptFailed: false, rows: null });
  });

  it('AC-5b: settings 3000 → next board reads 3000 ms apart', async () => {
    const mod = await load();
    const h = track(harness(mod, { settings: () => ({ status: 200, body: 3000 }) }));
    h.poller.start();
    await at(20_000);
    const b = h.board();
    expect(b.length).toBeGreaterThanOrEqual(6);
    expect(rel(b[0])).toBe(0);
    expect([2000, 3000]).toContain(b[1]!.at - b[0]!.at);
    expect(gaps(b.slice(1))).toStrictEqual(Array(b.length - 2).fill(3000));
    expect(h.poller.snapshot().intervalMs).toBe(3000);
  });

  it('AC-5b: first settings read fails → 2000', async () => {
    const mod = await load();
    const failures: Outcome[] = [{ status: 500, body: { message: 'x' } }, { network: true }, { status: 200, badJson: true }, { status: 401, body: 3000 }];
    for (const f of failures) {
      const start = Date.now();
      const h = track(harness(mod, { settings: () => f }));
      h.poller.start();
      await vi.advanceTimersByTimeAsync(10_000);
      await flush();
      const b = h.board();
      expect(b.map((c) => c.at - start), JSON.stringify(f)).toStrictEqual([0, 2000, 4000, 6000, 8000, 10_000]);
      expect(h.poller.snapshot().intervalMs).toBe(2000);
      h.poller.stop();
    }
  });

  it('AC-5b: later settings failure keeps 3000', async () => {
    const mod = await load();
    const h = track(harness(mod, { settings: (n) => (n === 0 ? { status: 200, body: 3000 } : { status: 500 }) }));
    h.poller.start();
    await at(600_000 + 15_000);
    expect(h.settings()).toHaveLength(2);
    expect(rel(h.settings()[1])).toBe(600_000);
    const after = h.board().filter((c) => c.at > T0 + 600_000);
    expect(after.length).toBeGreaterThanOrEqual(4);
    expect(gaps(after)).toStrictEqual(Array(after.length - 1).fill(3000));
    expect(h.poller.snapshot().intervalMs).toBe(3000);
  }, 30_000);

  it('AC-5b: 999, 30001, 2500.5, "3000" → 2000', async () => {
    const mod = await load();
    for (const v of [999, 30001, 2500.5, '3000']) {
      const start = Date.now();
      const h = track(harness(mod, { settings: () => ({ status: 200, body: v }) }));
      h.poller.start();
      await vi.advanceTimersByTimeAsync(8000);
      await flush();
      expect(h.board().map((c) => c.at - start), String(v)).toStrictEqual([0, 2000, 4000, 6000, 8000]);
      expect(h.poller.snapshot().intervalMs).toBe(2000);
      h.poller.stop();
    }
  });

  it('AC-5b: settings at start, +600000 ms, each visible; never more often', async () => {
    const mod = await load();
    const h = track(harness(mod, { board: (n) => (n % 3 === 1 ? { status: 500 } : OK_EMPTY) }));
    h.poller.start();
    await flush();
    expect(h.settings().map(rel)).toStrictEqual([0]);
    await at(599_999);
    expect(h.settings()).toHaveLength(1); // board reads and board failures never trigger a settings read
    await at(600_000);
    expect(h.settings().map(rel)).toStrictEqual([0, 600_000]);
    await at(1_199_999);
    expect(h.settings()).toHaveLength(2);
    await at(1_200_000);
    expect(h.settings().map(rel)).toStrictEqual([0, 600_000, 1_200_000]);
    // hidden, then visible again → one settings read at once
    h.setHidden(true);
    await at(1_205_000);
    h.setHidden(false);
    h.poller.onVisible();
    await flush();
    expect(h.settings().map(rel)).toStrictEqual([0, 600_000, 1_200_000, 1_205_000]);
    await at(1_210_000);
    expect(h.settings()).toHaveLength(4);
  }, 30_000);

  it('AC-6: held board read → no second board request for 60 s', async () => {
    const mod = await load();
    const h = track(harness(mod, { board: (n) => (n === 0 ? { hold: 'forever' } : OK_EMPTY) }));
    h.poller.start();
    await at(60_000);
    expect(h.board()).toHaveLength(1);
  });

  it('AC-6: next start = max(t, start + interval)', async () => {
    const mod = await load();
    // answer (success) at t = 500 → next at start + 2000
    const h1 = track(harness(mod, { board: (n) => (n === 0 ? { hold: 'abortable' } : OK_EMPTY) }));
    h1.poller.start();
    await at(500);
    h1.board()[0]!.settle(OK_EMPTY);
    await flush();
    await at(1999);
    expect(h1.board()).toHaveLength(1);
    await at(2000);
    expect(h1.board().map(rel)).toStrictEqual([0, 2000]);
    h1.poller.stop();

    // answer (failure) at start + 500 → next at start + 2000
    const s2 = Date.now() - T0;
    const h2 = track(harness(mod, { board: (n) => (n === 0 ? { hold: 'abortable' } : OK_EMPTY) }));
    h2.poller.start();
    await at(s2 + 500);
    h2.board()[0]!.settle({ status: 503 });
    await flush();
    await at(s2 + 1999);
    expect(h2.board()).toHaveLength(1);
    await at(s2 + 2000);
    expect(h2.board().map(rel)).toStrictEqual([s2, s2 + 2000]);
    h2.poller.stop();

    // answer at start + 2700 (later than start + interval, before the 3000 ms limit) → next at once
    const s3 = Date.now() - T0;
    const h3 = track(harness(mod, { board: (n) => (n === 0 ? { hold: 'abortable' } : OK_EMPTY) }));
    h3.poller.start();
    await at(s3 + 2700);
    expect(h3.board()).toHaveLength(1);
    h3.board()[0]!.settle(OK_EMPTY);
    await flush();
    expect(h3.board().map(rel)).toStrictEqual([s3, s3 + 2700]);
    await at(s3 + 4699);
    expect(h3.board()).toHaveLength(2);
    await at(s3 + 4700);
    expect(h3.board().map(rel)).toStrictEqual([s3, s3 + 2700, s3 + 4700]);
  });

  it('AC-6: no answer → aborted at requestTimeoutMs, counts as failed', async () => {
    const mod = await load();
    const h = track(harness(mod, { board: (n) => (n === 0 ? { hold: 'abortable' } : OK_EMPTY) }));
    h.poller.start();
    await at(2999);
    const first = h.board()[0]!;
    expect(first.init.signal?.aborted).toBe(false);
    expect(h.board()).toHaveLength(1);
    await at(3000);
    expect(first.init.signal?.aborted).toBe(true);
    const snapAfterAbort = h.changes.filter((s) => s.lastAttemptFailed);
    expect(snapAfterAbort.length).toBeGreaterThanOrEqual(1);
    expect(snapAfterAbort[0]!.lastOkAt).toBeNull();
    // next read = max(t = 3000, start 0 + 2000) = 3000
    expect(h.board().map(rel)).toStrictEqual([0, 3000]);

    // the limit follows the current interval: settings 5000 → requestTimeoutMs(5000) = 5000
    const h2 = track(harness(mod, { settings: () => ({ status: 200, body: 5000 }), board: (n) => (n === 1 ? { hold: 'abortable' } : OK_EMPTY) }));
    h2.poller.start();
    await at(Date.now() - T0 + 6000);
    const second = h2.board()[1]!;
    const t1 = second.at - T0;
    await at(t1 + 4999);
    expect(second.init.signal?.aborted).toBe(false);
    const n2 = h2.changes.length;
    await at(t1 + 5000);
    expect(second.init.signal?.aborted).toBe(true);
    // the first onChange after the abort is the failed read (the follow-up read then starts at once and succeeds)
    expect(h2.changes[n2]?.lastAttemptFailed).toBe(true);
  });

  it('AC-7: hidden → no request; visible → one board + one settings read at once, none if one is in flight', async () => {
    const mod = await load();
    // hidden from the start: nothing at all
    const h = track(harness(mod, { hidden: true }));
    h.poller.start();
    await at(20_000);
    expect(h.calls).toHaveLength(0);
    h.setHidden(false);
    h.poller.onVisible();
    await flush();
    expect(h.board().map(rel)).toStrictEqual([20_000]);
    expect(h.settings().map(rel)).toStrictEqual([20_000]);
    await at(22_000);
    expect(h.board().map(rel)).toStrictEqual([20_000, 22_000]);

    // hidden mid-run: polling pauses, then resumes with one read at once
    h.setHidden(true);
    await at(40_000);
    expect(h.board()).toHaveLength(2);
    expect(h.settings()).toHaveLength(1);
    h.setHidden(false);
    h.poller.onVisible();
    await flush();
    expect(h.board().map(rel)).toStrictEqual([20_000, 22_000, 40_000]);
    expect(h.settings().map(rel)).toStrictEqual([20_000, 40_000]);
    h.poller.stop();

    // board read in flight → onVisible starts no second board read (settings still read)
    const s = Date.now() - T0;
    const g = track(harness(mod, { board: (n) => (n === 0 ? { hold: 'forever' } : OK_EMPTY) }));
    g.poller.start();
    await at(s + 1000);
    g.poller.onVisible();
    await flush();
    expect(g.board()).toHaveLength(1);
    expect(g.settings()).toHaveLength(2);
    // settings read in flight → onVisible starts no second settings read
    const s2 = Date.now() - T0;
    const k = track(harness(mod, { settings: () => ({ hold: 'forever' }) }));
    k.poller.start();
    await at(s2 + 500);
    k.poller.onVisible();
    await flush();
    expect(k.settings()).toHaveLength(1);
    expect(k.board()).toHaveLength(2); // board idle at +500 → one read at once
  });

  it('AC-8: navigator.onLine never read (counting getter = 0); online event → one board read when visible and idle', async () => {
    const mod = await load();
    let onLineReads = 0;
    vi.stubGlobal('navigator', {
      get onLine() {
        onLineReads++;
        return false;
      },
      userAgent: 'tv-test',
    });
    const h = track(harness(mod, { board: (n) => (n === 3 ? { hold: 'forever' } : OK_EMPTY) }));
    h.poller.start();
    await at(4000);
    expect(h.board().map(rel)).toStrictEqual([0, 2000, 4000]); // polls at the interval although onLine is false
    // idle and visible → onOnline reads at once
    await at(4500);
    h.poller.onOnline();
    await flush();
    expect(h.board().map(rel)).toStrictEqual([0, 2000, 4000, 4500]);
    // read 4 (index 3) is held → onOnline starts nothing
    h.poller.onOnline();
    await flush();
    expect(h.board()).toHaveLength(4);
    h.poller.stop();
    // hidden → onOnline starts nothing
    const s = Date.now() - T0;
    const g = track(harness(mod));
    g.poller.start();
    await at(s + 500);
    g.setHidden(true);
    g.poller.onOnline();
    await flush();
    expect(g.board()).toHaveLength(1);
    expect(onLineReads).toBe(0);
  });

  it('AC-9: 500, non-array, network error, timeout → failed; next read at the normal interval', async () => {
    const mod = await load();
    const failures: Outcome[] = [
      { status: 500, body: { message: 'boom' } },
      { status: 401, body: { code: '42501' } },
      { status: 404, body: { code: 'PGRST202' } },
      { status: 200, body: { token_no: 1, kind: 'tea', state: 'queued' } }, // not an array
      { status: 200, badJson: true },
      { network: true },
    ];
    for (const f of failures) {
      const start = Date.now();
      const okRows = [{ token_no: 1, kind: 'tea', state: 'queued' }];
      const h = track(harness(mod, { board: (n) => (n === 0 ? { status: 200, body: okRows } : f) }));
      h.poller.start();
      await vi.advanceTimersByTimeAsync(2000);
      await flush();
      const snap = h.poller.snapshot();
      expect(snap.lastAttemptFailed, JSON.stringify(f)).toBe(true);
      expect(snap.lastOkAt).toBe(start);
      expect(snap.rows).toStrictEqual([{ token: 1, kind: 'tea', state: 'queued' }]);
      expect(h.changes.at(-1)?.lastAttemptFailed).toBe(true);
      await vi.advanceTimersByTimeAsync(8000);
      await flush();
      // every later read fails too: no backoff, never faster than the interval
      expect(h.board().map((c) => c.at - start), JSON.stringify(f)).toStrictEqual([0, 2000, 4000, 6000, 8000, 10_000]);
      h.poller.stop();
    }
    // timeout: read 2 starts at +2000, aborted at +5000 (requestTimeoutMs(2000) = 3000), next read at once, then +2000
    const start = Date.now();
    const h = track(harness(mod, { board: (n) => (n === 1 ? { hold: 'abortable' } : OK_EMPTY) }));
    h.poller.start();
    await vi.advanceTimersByTimeAsync(4999);
    await flush();
    const n = h.changes.length;
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    // the first onChange after the abort is the failed read (the follow-up read then starts at once and succeeds)
    expect(h.changes[n]?.lastAttemptFailed).toBe(true);
    expect(h.changes[n]?.lastOkAt).toBe(start);
    await vi.advanceTimersByTimeAsync(2000);
    await flush();
    expect(h.board().map((c) => c.at - start)).toStrictEqual([0, 2000, 5000, 7000]);
  });

  it('rows never merged with an older read', async () => {
    const mod = await load();
    const reads: Outcome[] = [
      { status: 200, body: [{ token_no: 1, kind: 'tea', state: 'queued' }, { token_no: 2, kind: 'tea', state: 'preparing' }] },
      { status: 200, body: [{ token_no: 3, kind: 'shake', state: 'queued' }] },
      { status: 500 },
      { status: 200, body: [] },
    ];
    const h = track(harness(mod, { board: (n) => reads[n] ?? OK_EMPTY }));
    h.poller.start();
    await flush();
    expect(h.poller.snapshot().rows).toStrictEqual([tea(1, 'queued'), tea(2, 'preparing')]);
    expect(h.poller.snapshot().lastOkAt).toBe(T0);
    expect(h.changes.at(-1)?.rows).toStrictEqual([tea(1, 'queued'), tea(2, 'preparing')]);
    await at(2000);
    expect(h.poller.snapshot().rows).toStrictEqual([shake(3, 'queued')]);
    expect(h.poller.snapshot().lastOkAt).toBe(T0 + 2000);
    await at(4000);
    expect(h.poller.snapshot().rows).toStrictEqual([shake(3, 'queued')]); // failure keeps the last good rows
    expect(h.poller.snapshot().lastOkAt).toBe(T0 + 2000);
    expect(h.poller.snapshot().lastAttemptFailed).toBe(true);
    await at(6000);
    expect(h.poller.snapshot().rows).toStrictEqual([]); // an empty good read empties the board
    expect(h.poller.snapshot().lastOkAt).toBe(T0 + 6000);
    expect(h.poller.snapshot().lastAttemptFailed).toBe(false);
  });

  it('stop(): no onChange and no request after', async () => {
    const mod = await load();
    const h = track(harness(mod, { board: (n) => (n === 1 ? { hold: 'abortable' } : OK_EMPTY) }));
    h.poller.start();
    await at(2000); // read 2 in flight
    const inFlight = h.board()[1]!;
    expect(inFlight.init.signal?.aborted).toBe(false);
    const changesBefore = h.changes.length;
    const callsBefore = h.calls.length;
    h.poller.stop();
    expect(inFlight.init.signal?.aborted).toBe(true);
    await flush();
    await at(2000 + 700_000); // past the abort limit, many intervals and a settings refresh
    h.poller.onVisible();
    h.poller.onOnline();
    await flush();
    expect(h.changes.length).toBe(changesBefore);
    expect(h.calls.length).toBe(callsBefore);
  });
});
