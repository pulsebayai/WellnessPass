import type { MonitorRow, MonitorSnapshot } from './queue-monitor-query'; // type-only: the query module is server-only at runtime

/**
 * Console Queue monitor poller logic (08-A spec API §1b, §9 rulings 11–14; FR-4; AC-A3–A6). Pure: no React, no Next,
 * no Supabase, no DOM globals. The poller gets its clock, timers, fetch, visibility and connectivity from an injected
 * `MonitorEnv`; the client component only renders `state()` and wires browser events to it.
 */

export const MONITOR_REFRESH_MS = 30_000;
export const MONITOR_TIMEOUT_MS = 10_000;
export const MONITOR_STALE_MS = 2 * MONITOR_REFRESH_MS; // 60_000

export type LiveBody = MonitorSnapshot & { centerId: string; centerName: string };
export type MonitorStopReason = 'center_changed' | 'center_unavailable' | 'access_changed';
export type MonitorStatus = 'live' | 'failed' | 'stale' | 'stopped';
export type MonitorAnnouncement = 'manual_ok' | 'failed' | 'stale' | 'recovered'; // ux-08a.md §1f, in that order
export type MonitorState = {
  body: LiveBody; // last good body; never merged with older reads, never cleared by a failure
  lastOkAt: number; // env.now() when the last good body was accepted (the server render counts as the first)
  inFlight: boolean;
  manualInFlight: boolean; // the current read counts as manual: started by "Refresh now", or adopted (§9 27)
  adoptedInFlight: boolean; // an automatic read adopted by a later "Refresh now" (§9 27); implies manualInFlight
  lastAttemptFailed: boolean;
  online: boolean;
  stopReason: MonitorStopReason | null;
  activeCenterName: string | null; // set only with stopReason 'center_changed'
  announcement: { kind: MonitorAnnouncement; seq: number } | null; // seq increments per announcement
};
export type MonitorEnv = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  fetch(url: string, init: RequestInit): Promise<Response>;
  isHidden(): boolean;
  isOnline(): boolean;
  navigate(path: '/console/access-changed'): void;
};
export type LiveOutcome =
  | { kind: 'ok'; body: LiveBody }
  | { kind: 'failed' }
  | { kind: 'stop'; reason: MonitorStopReason; activeCenterName?: string };
export type MonitorPoller = {
  start(): void;
  stop(): void;
  refreshNow(): void; // no-op while inFlight, offline or stopped
  onVisible(): void;
  onHidden(): void;
  onOnline(): void;
  onOffline(): void;
  state(): MonitorState;
};

/**
 * The poller's `initialAt` for a server-rendered snapshot (spec §9 36, I-2; D-57): the snapshot's own time, never in the
 * client's future, so a cached snapshot restored by back/forward is aged by its real read time (stale and read at once
 * when old). An unreadable `serverNow` fails safe: stale at once.
 */
export function monitorInitialAt(serverNow: string, clientNow: number): number {
  const at = Date.parse(serverNow);
  return Number.isFinite(at) ? Math.min(clientNow, at) : clientNow - MONITOR_STALE_MS;
}

/** Inclusive (T-A7): stale from exactly MONITOR_STALE_MS after the last good read. */
export function monitorIsStale(lastOkAt: number, now: number): boolean {
  return now - lastOkAt >= MONITOR_STALE_MS;
}

/** stopped > stale > failed > live. */
export function monitorStatus(s: MonitorState, now: number): MonitorStatus {
  if (s.stopReason !== null) return 'stopped';
  if (monitorIsStale(s.lastOkAt, now)) return 'stale';
  if (s.lastAttemptFailed) return 'failed';
  return 'live';
}

/** Null when hidden, offline, stopped or a read is in flight; else MONITOR_REFRESH_MS. */
export function nextDelayMs(s: MonitorState, hidden: boolean): number | null {
  if (hidden || !s.online || s.stopReason !== null || s.inFlight) return null;
  return MONITOR_REFRESH_MS;
}

/** serverNow − queuedAt of one snapshot (ms, never negative); fixed until the next snapshot, no client clock. */
export function waitingMs(row: { queuedAt: string }, serverNow: string): number {
  const d = Date.parse(serverNow) - Date.parse(row.queuedAt);
  return Number.isFinite(d) ? Math.max(0, d) : 0;
}

export function liveRequest(centerId: string, signal: AbortSignal): { url: string; init: RequestInit } {
  return {
    url: `/console/queue/live?center=${encodeURIComponent(centerId)}`,
    init: { cache: 'no-store', redirect: 'manual', signal, headers: { accept: 'application/json' } },
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

function parseRow(v: unknown, kind: 'tea' | 'shake'): MonitorRow | null {
  if (!isObj(v)) return null;
  const { tokenNo, visitKind, state, queuedAt } = v;
  if (typeof tokenNo !== 'number' || !Number.isInteger(tokenNo) || tokenNo < 1 || tokenNo > 9999) return null;
  if (visitKind !== 'member' && visitKind !== 'guest') return null;
  if (v.kind !== kind) return null; // a row in the wrong list (ruling 12a)
  if (state !== 'queued' && state !== 'preparing' && state !== 'ready') return null;
  if (typeof queuedAt !== 'string') return null;
  return { tokenNo, visitKind, kind, state, queuedAt };
}

function parseRows(v: unknown, kind: 'tea' | 'shake'): MonitorRow[] | null {
  if (!Array.isArray(v)) return null;
  const rows: MonitorRow[] = [];
  for (const item of v) {
    const r = parseRow(item, kind);
    if (r === null) return null;
    rows.push(r);
  }
  return rows;
}

function parseOpenKind(v: unknown, rows: MonitorRow[]): { queued: number; preparing: number; ready: number } | null {
  if (!isObj(v) || !isCount(v.queued) || !isCount(v.preparing) || !isCount(v.ready)) return null;
  let queued = 0;
  let preparing = 0;
  let ready = 0;
  for (const r of rows) {
    if (r.state === 'queued') queued += 1;
    else if (r.state === 'preparing') preparing += 1;
    else ready += 1;
  }
  if (v.queued !== queued || v.preparing !== preparing || v.ready !== ready) return null; // counts must agree with the rows (ruling 12c)
  return { queued, preparing, ready };
}

/**
 * A new object with exactly the LiveBody keys (ruling 11: `ok` stripped, unknown keys dropped at every level), or null
 * when anything is missing, mistyped, outside its enumeration, for another center or inconsistent (ruling 12).
 */
export function parseLiveBody(json: unknown, centerId: string): LiveBody | null {
  if (!isObj(json) || json.ok !== true) return null;
  if (typeof json.centerId !== 'string' || json.centerId !== centerId) return null;
  const { centerName, serviceDay, serverNow, timezone } = json;
  if (typeof centerName !== 'string' || typeof serviceDay !== 'string' || typeof serverNow !== 'string' || typeof timezone !== 'string') return null;
  const tea = parseRows(json.tea, 'tea');
  const shake = parseRows(json.shake, 'shake');
  if (tea === null || shake === null) return null;
  const open = json.open;
  if (!isObj(open)) return null;
  const openTea = parseOpenKind(open.tea, tea);
  const openShake = parseOpenKind(open.shake, shake);
  if (openTea === null || openShake === null) return null;
  const context = json.context;
  if (!isObj(context) || !isCount(context.teaServed) || !isCount(context.shakeLocked)) return null;
  return {
    centerId,
    centerName,
    serviceDay,
    serverNow,
    timezone,
    tea,
    shake,
    open: { tea: openTea, shake: openShake },
    context: { teaServed: context.teaServed, shakeLocked: context.shakeLocked },
  };
}

export function classifyLiveResponse(r: { type: string; status: number; json: unknown } | 'timeout' | 'network', centerId: string): LiveOutcome {
  if (r === 'timeout' || r === 'network') return { kind: 'failed' };
  if (r.type === 'opaqueredirect' || r.status === 401) return { kind: 'stop', reason: 'access_changed' };
  if (r.status === 403) return { kind: 'stop', reason: 'center_unavailable' };
  if (r.status === 409) {
    if (isObj(r.json) && r.json.code === 'center_changed' && typeof r.json.activeCenterName === 'string') {
      return { kind: 'stop', reason: 'center_changed', activeCenterName: r.json.activeCenterName };
    }
    return { kind: 'failed' };
  }
  if (r.status === 200) {
    const body = parseLiveBody(r.json, centerId);
    return body === null ? { kind: 'failed' } : { kind: 'ok', body };
  }
  return { kind: 'failed' };
}

export function createMonitorPoller(
  cfg: { centerId: string; initial: LiveBody; initialAt: number },
  env: MonitorEnv,
  onChange: (s: MonitorState) => void,
): MonitorPoller {
  let s: MonitorState = {
    body: cfg.initial,
    lastOkAt: cfg.initialAt,
    inFlight: false,
    manualInFlight: false,
    adoptedInFlight: false,
    lastAttemptFailed: false,
    online: env.isOnline(), // ruling 14: a poller created offline starts offline
    stopReason: null,
    activeCenterName: null,
    announcement: null,
  };
  let disposed = false; // stop() (unmount): nothing changes and nothing is reported afterwards
  let readTimer: unknown = null;
  let staleTimer: unknown = null;
  let limitTimer: unknown = null;
  let controller: AbortController | null = null;
  let readSeq = 0; // identifies the current read; answers of older reads are ignored
  let annSeq = 0;
  let staleAnnounced = false; // a stale period has begun and was announced

  const set = (patch: Partial<MonitorState>) => {
    s = { ...s, ...patch };
  };
  const emit = () => {
    if (!disposed) onChange(s);
  };
  const announce = (kind: MonitorAnnouncement): MonitorState['announcement'] => {
    annSeq += 1;
    return { kind, seq: annSeq };
  };
  const clear = (h: unknown) => {
    if (h !== null) env.clearTimeout(h);
  };
  const clearRead = () => {
    clear(readTimer);
    readTimer = null;
  };
  const clearAll = () => {
    clearRead();
    clear(staleTimer);
    staleTimer = null;
    clear(limitTimer);
    limitTimer = null;
  };
  const stopped = () => disposed || s.stopReason !== null;

  const scheduleRead = (ms: number) => {
    clearRead();
    readTimer = env.setTimeout(() => {
      readTimer = null;
      read(false);
    }, Math.max(0, ms));
  };
  const scheduleNext = () => {
    const delay = nextDelayMs(s, env.isHidden());
    if (delay !== null) scheduleRead(delay);
  };
  const armStale = () => {
    clear(staleTimer);
    staleTimer = env.setTimeout(onStaleWake, Math.max(0, s.lastOkAt + MONITOR_STALE_MS - env.now()));
  };
  function onStaleWake() {
    staleTimer = null;
    if (stopped()) return;
    if (!monitorIsStale(s.lastOkAt, env.now())) {
      armStale();
      return;
    }
    if (!staleAnnounced) {
      staleAnnounced = true;
      set({ announcement: announce('stale') });
    }
    emit();
  }

  function finish(seq: number, outcome: LiveOutcome) {
    if (disposed || seq !== readSeq || !s.inFlight) return;
    clear(limitTimer);
    limitTimer = null;
    controller = null;
    const manual = s.manualInFlight;
    if (outcome.kind === 'stop') {
      clearAll();
      set({
        inFlight: false,
        manualInFlight: false,
        adoptedInFlight: false,
        stopReason: outcome.reason,
        activeCenterName: outcome.reason === 'center_changed' ? (outcome.activeCenterName ?? null) : null,
      });
      emit();
      if (outcome.reason === 'access_changed') env.navigate('/console/access-changed');
      return;
    }
    if (outcome.kind === 'ok') {
      const recovered = s.lastAttemptFailed || staleAnnounced;
      const kind: MonitorAnnouncement | null = recovered ? 'recovered' : manual ? 'manual_ok' : null;
      staleAnnounced = false;
      set({
        body: outcome.body,
        lastOkAt: env.now(),
        lastAttemptFailed: false,
        inFlight: false,
        manualInFlight: false,
        adoptedInFlight: false,
        ...(kind !== null ? { announcement: announce(kind) } : {}),
      });
      armStale();
    } else {
      const first = !s.lastAttemptFailed;
      set({
        lastAttemptFailed: true,
        inFlight: false,
        manualInFlight: false,
        adoptedInFlight: false,
        ...(first ? { announcement: announce('failed') } : {}),
      });
    }
    scheduleNext();
    emit();
  }

  function read(manual: boolean) {
    if (stopped() || s.inFlight || !s.online) return;
    clearRead();
    readSeq += 1;
    const seq = readSeq;
    const ctrl = new AbortController();
    controller = ctrl;
    limitTimer = env.setTimeout(() => {
      limitTimer = null;
      ctrl.abort();
      finish(seq, classifyLiveResponse('timeout', cfg.centerId));
    }, MONITOR_TIMEOUT_MS);
    set({ inFlight: true, manualInFlight: manual, adoptedInFlight: false });
    emit();
    const { url, init } = liveRequest(cfg.centerId, ctrl.signal);
    let res: Promise<Response>;
    try {
      res = env.fetch(url, init);
    } catch {
      finish(seq, classifyLiveResponse('network', cfg.centerId));
      return;
    }
    res.then(
      async (response) => {
        let json: unknown = null;
        if (response.type !== 'opaqueredirect') {
          try {
            json = await response.json();
          } catch {
            json = null; // a non-JSON body: classified as a failed attempt (or by status for 401/403)
          }
        }
        finish(seq, classifyLiveResponse({ type: response.type, status: response.status, json }, cfg.centerId));
      },
      () => {
        finish(seq, classifyLiveResponse('network', cfg.centerId));
      },
    );
  }

  return {
    start() {
      if (stopped()) return;
      armStale();
      if (s.online && !env.isHidden()) scheduleRead(cfg.initialAt + MONITOR_REFRESH_MS - env.now());
    },
    stop() {
      disposed = true;
      clearAll();
      if (controller !== null) controller.abort();
      controller = null;
    },
    refreshNow() {
      // §9 27: stopped or offline → nothing; an automatic read in flight is adopted (no request, its own deadline kept);
      // a manual or adopted read in flight → nothing; otherwise a new manual read.
      if (stopped() || !s.online) return;
      if (s.inFlight && !s.manualInFlight) {
        set({ manualInFlight: true, adoptedInFlight: true });
        emit();
        return;
      }
      if (s.inFlight) return;
      read(true);
    },
    onVisible() {
      read(false);
    },
    onHidden() {
      clearRead();
    },
    onOnline() {
      if (stopped()) return;
      set({ online: true });
      if (s.inFlight) emit();
      else read(false);
    },
    onOffline() {
      if (stopped()) return;
      clearRead();
      set({ online: false });
      emit();
    },
    state() {
      return s;
    },
  };
}
