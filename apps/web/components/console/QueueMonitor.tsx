'use client';
import { useEffect, useRef, useState } from 'react';
import type { MonitorSnapshot } from '@/lib/queue-monitor-query';
import {
  createMonitorPoller,
  monitorInitialAt,
  monitorStatus,
  type LiveBody,
  type MonitorEnv,
  type MonitorPoller,
  type MonitorState,
} from '@/lib/queue-monitor-logic';
import { QueueCounterTable } from './QueueCounterTable';

// 08-A queue monitor client (spec API §1a, §1b; FR-4; ux-08a.md §1a–§1f). Renders `poller.state()` and wires browser
// events (visibility, online/offline) to the poller; every polling decision lives in `queue-monitor-logic.ts`. The first
// snapshot comes from the server render; later reads name the rendered center (D-30). Auto-refresh never moves focus and
// announces only the §1f events through the hidden announcer; the status text is not a live region.

export type QueueMonitorProps = { centerId: string; centerName: string; snapshot: MonitorSnapshot };

const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

/** Clock text in `tz` (UX §0.6): "10:42:15 am" with seconds, "10:42 am" without; '' if the zone is unusable. */
function clockText(ms: number, tz: string, seconds: boolean): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? NaN);
    const h23 = get('hour') % 24;
    const h12 = h23 % 12 === 0 ? 12 : h23 % 12;
    const mm = String(get('minute')).padStart(2, '0');
    const ss = String(get('second')).padStart(2, '0');
    return `${h12}:${mm}${seconds ? `:${ss}` : ''} ${h23 < 12 ? 'am' : 'pm'}`;
  } catch {
    return '';
  }
}

/** Announcer copy for an announcement (§1f), with the counts of the body it was made for. */
function announcementText(s: MonitorState): string {
  switch (s.announcement?.kind) {
    case 'manual_ok': {
      const tea = s.body.open.tea.queued + s.body.open.tea.preparing + s.body.open.tea.ready;
      const shake = s.body.open.shake.queued + s.body.open.shake.preparing + s.body.open.shake.ready;
      return `Updated. Tea counter ${tea} open, shake counter ${shake} open.`;
    }
    case 'failed':
      return "Couldn't refresh the queue.";
    case 'stale':
      return 'The queue is not up to date.';
    case 'recovered':
      return 'The queue is up to date again.';
    default:
      return '';
  }
}

export function QueueMonitor({ centerId, centerName, snapshot }: QueueMonitorProps) {
  // Before the poller exists (server render and hydration) the page shows the server snapshot.
  const [view, setView] = useState<{ s: MonitorState | null; n: number }>({ s: null, n: 0 });
  const [announced, setAnnounced] = useState('');
  const pollerRef = useRef<MonitorPoller | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const keepFocusRef = useRef(false);

  useEffect(() => {
    let lastSeq = 0;
    const env: MonitorEnv = {
      now: () => Date.now(),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
      fetch: (url, init) => window.fetch(url, init),
      isHidden: () => document.hidden,
      isOnline: () => navigator.onLine,
      navigate: (path) => window.location.assign(path),
    };
    const initial: LiveBody = { ...snapshot, centerId, centerName };
    const poller = createMonitorPoller({ centerId, initial, initialAt: monitorInitialAt(snapshot.serverNow, Date.now()) }, env, (s) => {
      if (s.announcement !== null && s.announcement.seq !== lastSeq) {
        lastSeq = s.announcement.seq;
        setAnnounced(announcementText(s));
      }
      setView((v) => ({ s, n: v.n + 1 }));
    });
    pollerRef.current = poller;
    setView((v) => ({ s: poller.state(), n: v.n + 1 }));

    const onVisibility = () => (document.hidden ? poller.onHidden() : poller.onVisible());
    const onOnline = () => poller.onOnline();
    const onOffline = () => poller.onOffline();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    poller.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      poller.stop();
      pollerRef.current = null;
    };
    // The server snapshot is the poller's first read only; a new center remounts this component (key = centerId).
  }, [centerId]);

  const s = view.s;
  const manualBusy = s?.manualInFlight === true;
  const adopted = s?.adoptedInFlight === true;

  // After "Refresh now" focus stays on the button (§1f), even if the browser dropped it while the button was disabled.
  useEffect(() => {
    if (manualBusy || !keepFocusRef.current) return;
    keepFocusRef.current = false;
    const active = document.activeElement;
    if (buttonRef.current && (active === null || active === document.body)) buttonRef.current.focus();
  }, [manualBusy]);

  const body: LiveBody = s?.body ?? { ...snapshot, centerId, centerName };
  const lastOkAt = s?.lastOkAt ?? Date.parse(snapshot.serverNow);
  const online = s?.online ?? true;
  const status = s ? monitorStatus(s, Date.now()) : 'live';
  const tz = body.timezone;

  const intro = (
    <p className="mb-4 mt-1 text-sm text-muted">
      {`Open orders at ${centerName} today, longest wait first. Staff move orders on their phones; nothing can be changed here.`}
    </p>
  );
  const announcer = (
    <p data-testid="queue-announcer" role="status" className="sr-only">
      {announced}
    </p>
  );

  if (s?.stopReason === 'center_changed' || s?.stopReason === 'center_unavailable') {
    return (
      <>
        {intro}
        {announcer}
        <div role="alert" className="rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium">
            {s.stopReason === 'center_changed'
              ? `The center changed in another tab. Reload to see the queue for ${s.activeCenterName ?? ''}.`
              : "This center's queue is no longer available to you. Reload the page."}
          </p>
          <a href="/console/queue" className={`mt-2 inline-block ${linkClass}`}>
            Reload
          </a>
        </div>
      </>
    );
  }

  const refreshNow = () => {
    // A press while busy (adopted read, aria-disabled) is ignored by the poller and must not reset the focus flag.
    if (s?.manualInFlight) {
      pollerRef.current?.refreshNow();
      return;
    }
    keepFocusRef.current = document.activeElement === buttonRef.current;
    pollerRef.current?.refreshNow();
  };

  return (
    <>
      {intro}

      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <p data-testid="queue-refresh-status" className="min-h-12 flex-1 basis-64 py-3 text-sm text-muted">
          {status === 'stale'
            ? `Last updated ${clockText(lastOkAt, tz, true)}`
            : `Updated ${clockText(lastOkAt, tz, true)} · refreshes every 30 seconds`}
        </p>
        <div className="flex w-full flex-col gap-1 md:w-auto">
          <button
            ref={buttonRef}
            type="button"
            onClick={refreshNow}
            disabled={!online || (manualBusy && !adopted)}
            aria-disabled={adopted && online ? 'true' : undefined}
            className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full border border-green bg-paper px-5 font-medium text-green hover:bg-mint focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:cursor-not-allowed disabled:border-line disabled:text-muted aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:text-muted md:w-auto"
          >
            {manualBusy && (
              <span aria-hidden="true" className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
            )}
            {manualBusy ? 'Refreshing…' : 'Refresh now'}
          </button>
          {!online && <p className="text-sm text-muted">Connect to the internet to refresh.</p>}
        </div>
      </div>
      {announcer}

      {(status === 'failed' || status === 'stale') && (
        <p data-testid="queue-refresh-line" className="mt-3 rounded-lg bg-lime px-3 py-2 text-sm text-ink">
          <span aria-hidden="true">!</span>{' '}
          {status === 'stale'
            ? `Not updated since ${clockText(lastOkAt, tz, false)}. These orders may have changed.`
            : "Couldn't refresh. Trying again in 30 seconds."}
        </p>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <QueueCounterTable kind="tea" rows={body.tea} serverNow={body.serverNow} open={body.open.tea} contextCount={body.context.teaServed} />
        <QueueCounterTable
          kind="shake"
          rows={body.shake}
          serverNow={body.serverNow}
          open={body.open.shake}
          contextCount={body.context.shakeLocked}
        />
      </div>

      <p className="mt-6 text-xs text-muted">{`Times in ${tz}. Tokens only: names and phone numbers are not shown here.`}</p>
    </>
  );
}
