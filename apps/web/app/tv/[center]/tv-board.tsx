'use client';
import { useEffect, useRef, useState } from 'react';
import { formatToken } from '@wp/domain';
import {
  buildColumns,
  clockOffsetMs,
  createCenterNameReader,
  createPoller,
  displayState,
  istTime,
  type TvColumn,
  type TvConnection,
  type TvDisplayState,
  type TvKind,
  type TvPollEnv,
  type TvPollSnapshot,
  type TvRow,
} from '@/lib/tv-board-logic';
import { TV_COPY, TV_ROWS_PER_COLUMN, tvConnectionText, tvOverflowText, tvStateDisplay, type TvIcon } from '@/lib/tv-labels';
import { Clock, TvDate } from './clock';

// TV token board client (06, variant R; spec API → tv-board.tsx, UX §2–§8). Polls Supabase as anon with plain fetch
// through the W1 poller, runs one 1 s UI tick, and owns `data-state` (never `fallback`, which only the inline watchdog
// sets). No console output, no live region, nothing focusable (UX §6). Classes are only the tv-labels.ts TV_CSS ones.
// 09: header "Queue", center name from a separate anon reader (rpc/tv_center; never the poller, AC-10), rendered as a
// React text child only, and the IST date beside the clock (ux §3).

declare global {
  interface Window {
    WpTvBoardStarted?: boolean;
  }
}

export type TvBoardProps = { slug: string; restUrl: string; apikey: string; serverNow: string };

type View = { state: TvDisplayState; connection: TvConnection; nowMs: number | null };
const INITIAL_VIEW: View = { state: 'starting', connection: 'connecting', nowMs: null };

export function TvBoard({ slug, restUrl, apikey, serverNow }: TvBoardProps): React.JSX.Element {
  const rootRef = useRef<HTMLElement>(null);
  const offsetRef = useRef(0);
  const viewRef = useRef<View>(INITIAL_VIEW);
  const [view, setView] = useState<View>(INITIAL_VIEW);
  const [snap, setSnap] = useState<TvPollSnapshot | null>(null);
  const [centerName, setCenterName] = useState<string | null>(null);

  useEffect(() => {
    // 1. started flag (the watchdog reads it)
    window.WpTvBoardStarted = true;
    // 2. server-corrected clock
    offsetRef.current = clockOffsetMs(serverNow, Date.now());

    let current: TvPollSnapshot | null = null;
    // UI tick: re-render only when the shown state, connection or clock minute changes.
    const tick = (): void => {
      if (current === null) return;
      const t = Date.now();
      const next: View = { ...displayState(current, t), nowMs: t + offsetRef.current };
      const cur = viewRef.current;
      if (
        cur.state !== next.state ||
        cur.connection !== next.connection ||
        cur.nowMs === null ||
        istTime(cur.nowMs, false) !== istTime(t + offsetRef.current, false)
      ) {
        viewRef.current = next;
        setView(next);
      }
    };

    // 3. poller (fetch wrapped in an arrow: an unbound window.fetch throws "Illegal invocation")
    const env: TvPollEnv = {
      now: () => Date.now(),
      setTimeout: (f, ms) => window.setTimeout(f, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
      fetch: (u, i) => window.fetch(u, i),
      isHidden: () => document.hidden === true,
    };
    const poller = createPoller(
      { restUrl, apikey, slug },
      env,
      (s) => {
        current = s;
        setSnap(s);
        tick();
      },
    );
    // 4. start
    poller.start();
    current = poller.snapshot();
    // 4b. center name (09): its own reader after the poller; same env, no shared state (AC-10)
    const nameReader = createCenterNameReader({ restUrl, apikey, slug }, env, setCenterName);
    nameReader.start();
    // 5. visibility
    // On return, recompute the view at once (stale if the last good read is older than 2 × interval, UX S11),
    // not at the next 1 s tick; polling is unchanged (one read on return, AC-7).
    const onVisibility = (): void => {
      if (document.hidden !== true) {
        poller.onVisible();
        nameReader.onVisible();
        tick();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    // 6. online (navigator.onLine itself is never read)
    const onOnline = (): void => poller.onOnline();
    window.addEventListener('online', onOnline);
    // 7. UI tick, once at once
    const interval = window.setInterval(tick, 1000);
    tick();

    return () => {
      poller.stop();
      nameReader.stop();
      setCenterName(null);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.clearInterval(interval);
    };
  }, [slug, restUrl, apikey, serverNow]);

  // Writes data-state itself (also on mount), so a late start repairs the watchdog's `fallback` (UX-AC-26b).
  useEffect(() => {
    rootRef.current?.setAttribute('data-state', view.state);
  }, [view.state]);

  const columns = view.state === 'live' && snap !== null && snap.rows !== null ? buildColumns(snap.rows, TV_ROWS_PER_COLUMN) : null;
  const lastOkIst = snap !== null && snap.lastOkAt !== null ? istTime(snap.lastOkAt + offsetRef.current, true) : null;

  return (
    <main ref={rootRef} id="tv-board" data-testid="tv-board" data-state={view.state} className="tv-board" suppressHydrationWarning>
      <header className="tv-header">
        <div className="tv-brand">
          <p className="tv-eyebrow">{TV_COPY.eyebrow}</p>
          <h1 className="tv-heading">{TV_COPY.heading}</h1>
          <p data-testid="tv-center-name" className="tv-center">
            {centerName}
          </p>
        </div>
        <div className="tv-when">
          <TvDate nowMs={view.nowMs} />
          <Clock nowMs={view.nowMs} />
        </div>
      </header>
      <div className="tv-columns">
        <Column kind="tea" column={columns === null ? null : columns.tea} />
        <Column kind="shake" column={columns === null ? null : columns.shake} />
      </div>
      {view.state === 'starting' && (
        <div data-testid="tv-panel-starting" className="tv-panel">
          <p className="tv-panel-title">{TV_COPY.panelStartingTitle}</p>
          <p className="tv-panel-body">{TV_COPY.panelStartingBody}</p>
        </div>
      )}
      {view.state === 'stale' && (
        <div data-testid="tv-panel-stale" className="tv-panel">
          <p className="tv-panel-title">{TV_COPY.panelStaleTitle}</p>
          <p className="tv-panel-body">{TV_COPY.panelStaleBody}</p>
          <p className="tv-panel-body">{TV_COPY.panelStaleHelp}</p>
        </div>
      )}
      <div data-testid="tv-fallback" className="tv-fallback">
        <p className="tv-fallback-title">{TV_COPY.fallbackTitle}</p>
        <p className="tv-fallback-body">{TV_COPY.fallbackBody}</p>
        <p className="tv-fallback-staff">{TV_COPY.fallbackStaff}</p>
      </div>
      <p data-testid="tv-connection" className="tv-connection">
        <ConnectionIcon live={view.connection === 'live'} />
        {tvConnectionText(view.connection, lastOkIst)}
      </p>
    </main>
  );
}

/** One column: heading, then (live only) rows or the empty line, and the always-reserved overflow line. */
function Column({ kind, column }: { kind: TvKind; column: TvColumn | null }): React.JSX.Element {
  const headingId = `tv-heading-${kind}`;
  return (
    <section data-testid={`tv-column-${kind}`} className="tv-column" aria-labelledby={headingId}>
      <h2 id={headingId} className="tv-column-heading">
        {kind === 'tea' ? TV_COPY.columnTea : TV_COPY.columnShake}
      </h2>
      {column !== null &&
        (column.rows.length > 0 ? (
          <ul className="tv-rows">
            {column.rows.map((r) => (
              <Row key={r.token} row={r} />
            ))}
          </ul>
        ) : (
          <p data-testid={`tv-empty-${kind}`} className="tv-empty">
            {TV_COPY.empty}
          </p>
        ))}
      {column !== null && (
        <p data-testid={`tv-overflow-${kind}`} className="tv-overflow">
          {column.more > 0 || column.moreReady > 0 ? tvOverflowText(column.more, column.moreReady) : ''}
        </p>
      )}
    </section>
  );
}

/** Reads "Token 012 Waiting": hidden prefix, digits, icon (aria-hidden), status word. */
function Row({ row }: { row: TvRow }): React.JSX.Element {
  const token = formatToken(row.token);
  const { label, icon } = tvStateDisplay(row.kind, row.state);
  return (
    <li data-testid={`tv-row-${row.kind}-${token}`} className={icon === 'ready' ? 'tv-row tv-ready' : 'tv-row'}>
      <span className="tv-sr">{TV_COPY.srPrefix}</span>
      <span data-testid="tv-token" className="tv-token">
        {token}
      </span>
      <StatusIcon icon={icon} />
      <span data-testid="tv-status" className="tv-status">
        {label}
      </span>
    </li>
  );
}

// Inline SVG icons (UX §2e), drawn in currentColor; no font glyphs.
const RING = <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" />;
const ICON_SHAPES: Record<TvIcon, React.JSX.Element> = {
  // hollow ring
  queued: RING,
  // circle with the left half filled
  preparing: (
    <>
      {RING}
      <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" />
    </>
  ),
  // filled circle with a check cut out (even-odd hole); the 06 `served` icon, renamed `ready` in 11
  ready: (
    <path
      d="M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20zM6.5 12.6l1.8-1.8l2.2 2.2l5.2-5.2l1.8 1.8l-7 7z"
      fill="currentColor"
      fillRule="evenodd"
    />
  ),
  // ring with an "i"
  unknown: (
    <>
      {RING}
      <rect x="10.75" y="10.25" width="2.5" height="7" fill="currentColor" />
      <circle cx="12" cy="7.25" r="1.5" fill="currentColor" />
    </>
  ),
};

function StatusIcon({ icon }: { icon: TvIcon }): React.JSX.Element {
  return (
    <svg data-testid="tv-status-icon" data-icon={icon} className="tv-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {ICON_SHAPES[icon]}
    </svg>
  );
}

/** Connection icon: a small filled dot when live, a static ring with a gap otherwise. */
function ConnectionIcon({ live }: { live: boolean }): React.JSX.Element {
  return (
    <svg className="tv-conn-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {live ? (
        <circle cx="12" cy="12" r="6" fill="currentColor" />
      ) : (
        <path d="M12 3a9 9 0 1 1-9 9" fill="none" stroke="currentColor" strokeWidth="2.5" />
      )}
    </svg>
  );
}
