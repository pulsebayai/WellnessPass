import { DEFAULT_POLL_INTERVAL_MS, SETTINGS_REFRESH_MS, normalizePollInterval, pollIsStale } from '@wp/domain';

/**
 * TV board logic (06, variant R; spec "API / interfaces → tv-board-logic.ts"). Pure: no React, no DOM globals, no
 * network on import. The poller gets its clock, timers, fetch and visibility from an injected `TvPollEnv`, so it never
 * reads `navigator.onLine` (D-57 amended) and never touches `window`/`document` itself.
 */

export type TvKind = 'tea' | 'shake';
export type TvRow = { token: number; kind: TvKind; state: string };
export type TvColumn = { rows: TvRow[]; more: number };
export type TvColumns = { tea: TvColumn; shake: TvColumn };
export type TvDisplayState = 'starting' | 'live' | 'stale';
export type TvConnection = 'connecting' | 'live' | 'reconnecting' | 'reconnectingNoTime';
export type TvPollSnapshot = {
  startedAt: number; // env.now() at start()
  intervalMs: number; // current board interval
  lastOkAt: number | null; // env.now() when the last good board read was accepted
  lastAttemptFailed: boolean; // the latest finished board read failed
  rows: TvRow[] | null; // rows of the last good board read (never merged with older reads)
};
export type TvPollConfig = { restUrl: string; apikey: string; slug: string };
export type TvPollEnv = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  fetch(url: string, init: RequestInit): Promise<Response>;
  isHidden(): boolean;
};
export type TvPoller = { start(): void; stop(): void; onVisible(): void; onOnline(): void; snapshot(): TvPollSnapshot };

export const TV_BOARD_SELECT = 'token_no,kind,state';

const IST_OFFSET_MS = 19_800_000; // UTC + 05:30
const DAY_MS = 86_400_000;

/** Request time limit: min(10000, max(3000, interval)). */
export function requestTimeoutMs(intervalMs: number): number {
  return Math.min(10_000, Math.max(3_000, intervalMs));
}

const pad2 = (n: number): string => (n < 10 ? '0' : '') + String(n);

/** IST wall time by arithmetic (no Intl, no time-zone data): 'HH:MM' or 'HH:MM:SS', 24 h, zero-padded. */
export function istTime(epochMs: number, withSeconds: boolean): string {
  const ms = (((epochMs + IST_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS;
  const totalS = Math.floor(ms / 1000);
  const h = Math.floor(totalS / 3600);
  const m = Math.floor((totalS % 3600) / 60);
  const s = totalS % 60;
  return withSeconds ? `${pad2(h)}:${pad2(m)}:${pad2(s)}` : `${pad2(h)}:${pad2(m)}`;
}

/** Server time minus device time; an unparsable server time gives 0 (never throws). */
export function clockOffsetMs(serverNowIso: string, deviceNowMs: number): number {
  const server = Date.parse(serverNowIso);
  if (Number.isNaN(server)) return 0;
  const offset = server - deviceNowMs;
  return Number.isFinite(offset) ? offset : 0;
}

/**
 * Client validation of a board body (spec "API: board read"): not an array → null (failed read). An item is kept when
 * `token_no` is an integer 1–9999 and `kind` is tea or shake; a non-string `state` becomes ''. Only token, kind and
 * state are copied.
 */
export function parseRows(body: unknown): TvRow[] | null {
  if (!Array.isArray(body)) return null;
  const out: TvRow[] = [];
  for (const item of body as unknown[]) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const token = r.token_no;
    if (typeof token !== 'number' || !Number.isInteger(token) || token < 1 || token > 9999) continue;
    const kind = r.kind;
    if (kind !== 'tea' && kind !== 'shake') continue;
    const state = typeof r.state === 'string' ? r.state : '';
    out.push({ token, kind, state });
  }
  return out;
}

function column(rows: readonly TvRow[], rowsPerColumn: number): TvColumn {
  const shown = rows.slice(0, rowsPerColumn);
  const more = rows.slice(rowsPerColumn).filter((r) => r.state === 'queued' || r.state === 'preparing').length;
  return { rows: shown, more };
}

/**
 * Row order and overflow (UX §5): split by kind in returned order; in Tea only, every `served` row moves (stably) before
 * the other tea rows; each column shows its first `rowsPerColumn` rows; `more` counts the hidden queued/preparing rows.
 * The input is never mutated.
 */
export function buildColumns(rows: readonly TvRow[], rowsPerColumn: number): TvColumns {
  const teaServed: TvRow[] = [];
  const teaOther: TvRow[] = [];
  const shake: TvRow[] = [];
  for (const r of rows) {
    if (r.kind === 'tea') (r.state === 'served' ? teaServed : teaOther).push(r);
    else shake.push(r);
  }
  return { tea: column([...teaServed, ...teaOther], rowsPerColumn), shake: column(shake, rowsPerColumn) };
}

/** Display state machine (spec table, first match; `fallback` is set only by the watchdog). */
export function displayState(s: TvPollSnapshot, nowMs: number): { state: TvDisplayState; connection: TvConnection } {
  const i = s.intervalMs;
  if (s.lastOkAt === null) {
    if (nowMs - s.startedAt > 2 * i) return { state: 'stale', connection: 'reconnectingNoTime' };
    if (s.lastAttemptFailed) return { state: 'starting', connection: 'reconnectingNoTime' };
    return { state: 'starting', connection: 'connecting' };
  }
  if (pollIsStale(s.lastOkAt, nowMs, i)) return { state: 'stale', connection: 'reconnecting' };
  if (s.lastAttemptFailed) return { state: 'live', connection: 'reconnecting' };
  return { state: 'live', connection: 'live' };
}

function rpcRequest(cfg: TvPollConfig, path: string, body: string, signal: AbortSignal): { url: string; init: RequestInit } {
  return {
    url: `${cfg.restUrl}${path}`,
    init: {
      method: 'POST',
      headers: { apikey: cfg.apikey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
      signal,
      cache: 'no-store',
      credentials: 'omit',
    },
  };
}

/** Board read (spec "API: board read"): anon, `apikey` only, no Authorization/Prefer/cookie. */
export function boardRequest(cfg: TvPollConfig, signal: AbortSignal): { url: string; init: RequestInit } {
  return rpcRequest(cfg, `/rpc/tv_board?select=${TV_BOARD_SELECT}`, JSON.stringify({ p_center_slug: cfg.slug }), signal);
}

/** Settings read (spec "API: settings read"). */
export function settingsRequest(cfg: TvPollConfig, signal: AbortSignal): { url: string; init: RequestInit } {
  return rpcRequest(cfg, '/rpc/tv_settings', '{}', signal);
}

/**
 * Poller (spec "createPoller"; polling contract for the TV): one board read and one settings read in flight at most;
 * the next board read starts at max(answer, start + interval); no backoff; paused while hidden; a request with no
 * answer is aborted after `requestTimeoutMs(interval)` and counts as failed. A read whose fetch ignores the abort keeps
 * its slot until the fetch settles, so no second board read ever starts beside it. After `stop()` nothing fires.
 */
export function createPoller(cfg: TvPollConfig, env: TvPollEnv, onChange: (s: TvPollSnapshot) => void): TvPoller {
  let startedAt = 0;
  let intervalMs = DEFAULT_POLL_INTERVAL_MS;
  let lastOkAt: number | null = null;
  let lastAttemptFailed = false;
  let rows: TvRow[] | null = null;
  let stopped = false;

  let boardCtl: AbortController | null = null;
  let boardStart = 0;
  let boardTimer: unknown = null;
  let boardAbortTimer: unknown = null;
  let settingsCtl: AbortController | null = null;
  let settingsTimer: unknown = null;
  let settingsAbortTimer: unknown = null;

  const snapshot = (): TvPollSnapshot => ({ startedAt, intervalMs, lastOkAt, lastAttemptFailed, rows });

  const clear = (h: unknown): null => {
    if (h !== null) env.clearTimeout(h);
    return null;
  };

  function scheduleBoard(): void {
    if (stopped) return;
    boardTimer = clear(boardTimer);
    const delay = boardStart + intervalMs - env.now();
    // Already due (answer at or after start + interval, e.g. a timeout): start at once, not through a 0 ms timer,
    // which some timer implementations push back by 1 ms. No recursion: readBoard's answer is always asynchronous.
    if (delay <= 0) {
      readBoard();
      return;
    }
    boardTimer = env.setTimeout(() => {
      boardTimer = null;
      readBoard();
    }, delay);
  }

  function readBoard(): void {
    if (stopped || boardCtl !== null || env.isHidden()) return;
    boardTimer = clear(boardTimer);
    boardStart = env.now();
    const ctl = new AbortController();
    boardCtl = ctl;
    boardAbortTimer = env.setTimeout(() => ctl.abort(), requestTimeoutMs(intervalMs));
    const { url, init } = boardRequest(cfg, ctl.signal);
    void (async () => {
      let parsed: TvRow[] | null = null;
      try {
        const res = await env.fetch(url, init);
        if (res.status === 200) parsed = parseRows(await res.json());
      } catch {
        parsed = null; // network, CORS, TLS, abort or JSON failure → failed read
      }
      if (boardCtl !== ctl) return; // stopped (and possibly restarted) meanwhile
      boardAbortTimer = clear(boardAbortTimer);
      boardCtl = null;
      if (stopped) return;
      if (parsed !== null && !ctl.signal.aborted) {
        lastOkAt = env.now();
        rows = parsed;
        lastAttemptFailed = false;
      } else {
        lastAttemptFailed = true;
      }
      onChange(snapshot());
      scheduleBoard();
    })();
  }

  function readSettings(): void {
    if (stopped || settingsCtl !== null || env.isHidden()) return;
    const ctl = new AbortController();
    settingsCtl = ctl;
    settingsAbortTimer = env.setTimeout(() => ctl.abort(), requestTimeoutMs(intervalMs));
    const { url, init } = settingsRequest(cfg, ctl.signal);
    void (async () => {
      let value: unknown;
      let ok = false;
      try {
        const res = await env.fetch(url, init);
        if (res.status === 200) {
          value = await res.json();
          ok = true;
        }
      } catch {
        ok = false; // a failed settings read keeps the current interval
      }
      if (settingsCtl !== ctl) return;
      settingsAbortTimer = clear(settingsAbortTimer);
      settingsCtl = null;
      if (stopped) return;
      if (ok && !ctl.signal.aborted) intervalMs = normalizePollInterval(value);
      onChange(snapshot());
    })();
  }

  function refresh(): void {
    settingsTimer = null;
    if (stopped) return;
    readSettings();
    settingsTimer = env.setTimeout(refresh, SETTINGS_REFRESH_MS);
  }

  return {
    start(): void {
      startedAt = env.now();
      intervalMs = DEFAULT_POLL_INTERVAL_MS;
      readSettings();
      readBoard();
      settingsTimer = env.setTimeout(refresh, SETTINGS_REFRESH_MS);
    },
    stop(): void {
      stopped = true;
      boardCtl?.abort();
      settingsCtl?.abort();
      boardCtl = null;
      settingsCtl = null;
      boardTimer = clear(boardTimer);
      boardAbortTimer = clear(boardAbortTimer);
      settingsTimer = clear(settingsTimer);
      settingsAbortTimer = clear(settingsAbortTimer);
    },
    onVisible(): void {
      readBoard();
      readSettings();
    },
    onOnline(): void {
      readBoard();
    },
    snapshot,
  };
}
