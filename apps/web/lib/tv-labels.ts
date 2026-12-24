import type { TvConnection, TvKind } from './tv-board-logic';

/**
 * TV board copy, state → label/icon, CSS and watchdog text (06, variant R; spec "API / interfaces → tv-labels.ts",
 * "UX flows & screens" §2–§5c). Every string is verbatim UX §4. Special characters are literal characters in the source
 * (not escapes); keep exactly these code points: – U+2013 EN DASH, … U+2026 HORIZONTAL ELLIPSIS, · U+00B7 MIDDLE DOT.
 */

export const TV_ROWS_PER_COLUMN = 6; // owner 11 Dec; 5 only if UX-AC-30 fails (with the 10vh token size in TV_CSS)
export const TV_START_WATCHDOG_MS = 20_000;

export const TV_COPY = {
  title: 'Queue · Wellness Pass',
  eyebrow: 'Wellness Pass',
  heading: 'Queue',
  columnTea: 'Tea',
  columnShake: 'Shake',
  stateQueued: 'Waiting',
  statePreparing: 'Preparing',
  stateReady: 'Ready, Collect!!', // 11: both kinds (owner text, verbatim)
  stateUnknown: 'Ask at the counter',
  srPrefix: 'Token ',
  empty: 'No tokens waiting',
  connConnecting: 'Connecting…',
  connReconnectingNoTime: 'Reconnecting…',
  panelStartingTitle: 'Starting the board…',
  panelStartingBody: 'Token numbers will show here in a moment.',
  panelStaleTitle: 'Reconnecting…',
  panelStaleBody: 'Token numbers will show again when the connection is back.',
  panelStaleHelp: 'Please ask at the counter.',
  fallbackTitle: "The live board can't run in this browser.",
  fallbackBody: 'Please ask at the counter for your token.',
  fallbackStaff: 'Staff: open this page in a newer browser. See the TV set-up sheet.',
  clockPlaceholder: '--:--',
  datePlaceholder: '', // 09: tv-date is empty before the first client tick (ux §3.4, spec AC-13)
} as const;

export type TvIcon = 'queued' | 'preparing' | 'ready' | 'unknown';

/**
 * State → label and icon (11: `ready` is "Ready, Collect!!" for both kinds; tv_board returns no served row). Anything
 * outside queued/preparing/ready is unknown and never echoed. `kind` is kept in the signature for the 06 callers.
 */
export function tvStateDisplay(_kind: TvKind, state: string): { label: string; icon: TvIcon } {
  switch (state) {
    case 'queued':
      return { label: TV_COPY.stateQueued, icon: 'queued' };
    case 'preparing':
      return { label: TV_COPY.statePreparing, icon: 'preparing' };
    case 'ready':
      return { label: TV_COPY.stateReady, icon: 'ready' };
    default:
      return { label: TV_COPY.stateUnknown, icon: 'unknown' };
  }
}

/**
 * Overflow line (11 B5, ux §5, C-6): "+{r} more ready · +{w} more waiting", each part only when > 0; '' when both are
 * 0. `waiting` = hidden queued + preparing, `ready` = hidden ready.
 */
export function tvOverflowText(waiting: number, ready = 0): string {
  const parts: string[] = [];
  if (ready > 0) parts.push(`+${ready} more ready`);
  if (waiting > 0) parts.push(`+${waiting} more waiting`);
  return parts.join(' \u00b7 ');
}

/** Connection line (UX §4); `lastOkIst` = IST 'HH:MM:SS' of the last good read, or null if there was none. */
export function tvConnectionText(c: TvConnection, lastOkIst: string | null): string {
  switch (c) {
    case 'connecting':
      return TV_COPY.connConnecting;
    case 'live':
      return `Live · updated ${lastOkIst ?? ''}`.trimEnd();
    case 'reconnecting':
      return lastOkIst === null ? TV_COPY.connReconnectingNoTime : `Reconnecting… · last updated ${lastOkIst}`;
    case 'reconnectingNoTime':
      return TV_COPY.connReconnectingNoTime;
  }
}

/*
 * Board CSS (UX §2, §3, §5a, §5c): plain and unlayered, so it wins over Tailwind's layered preflight and still styles
 * the server shell on an engine below the Next 16 floor. Every vh size has a px declaration (the 1280×720 value) just
 * before it. Colours are the globals.css token hex values written literally: ink #173b32, cream #f6f6ef,
 * lime #c8df85. No animation, transition or transform motion.
 *
 * Classes for TvBoard / page.tsx (every class used inside the board and the <noscript> block is one of these):
 *   tv-board            main root (data-testid tv-board, data-state)
 *   tv-header, tv-brand, tv-eyebrow, tv-heading, tv-clock
 *   tv-center (09, center name in tv-brand; hidden when empty), tv-when (09, right group: tv-date + tv-clock), tv-date (09)
 *   tv-columns          wrapper of the two column sections
 *   tv-column           section per column; tv-column-heading (h2); tv-rows (ul); tv-row (li); tv-ready (ready row, lime; the 06 `tv-served`
 *                       renamed in 11; never `tv-row-…`, a prefix the W2 tests forbid anywhere in the served HTML)
 *   tv-token, tv-icon, tv-status, tv-sr (visually hidden "Token " prefix)
 *   tv-empty, tv-overflow
 *   tv-panel            starting / stale panel; tv-panel-title, tv-panel-body
 *   tv-fallback         hidden fallback block inside the board (shown only under [data-state="fallback"])
 *   tv-noscript         the <noscript> fallback block (always shown when it renders)
 *   tv-fallback-title, tv-fallback-body, tv-fallback-staff
 *   tv-connection, tv-conn-icon
 */
export const TV_CSS = `
html, body { margin: 0; padding: 0; background: #173b32; color: #f6f6ef; }
.tv-board {
  box-sizing: border-box;
  height: 720px; height: 100vh;
  margin: 0;
  padding: 36px 64px; padding: 5vh 5vw;
  overflow: hidden;
  background: #173b32;
  color: #f6f6ef;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.15;
  cursor: none;
}
.tv-board, .tv-board * { animation: none; transition: none; }
.tv-board h1, .tv-board h2, .tv-board p, .tv-board ul, .tv-board li { margin: 0; padding: 0; }
.tv-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  height: 50px; height: 7vh;
  margin-bottom: 11px; margin-bottom: 1.5vh;
}
.tv-brand { display: flex; align-items: baseline; flex: 1 1 auto; min-width: 0; }
.tv-eyebrow {
  color: #c8df85;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  font-size: 20px; font-size: 2.8vh;
  margin-right: 24px; margin-right: 1.5vw;
}
.tv-eyebrow, .tv-heading { flex: none; }
.tv-heading { color: #f6f6ef; font-weight: 700; font-size: 32px; font-size: 4.5vh; }
.tv-center {
  color: #f6f6ef;
  font-weight: 400;
  font-size: 32px; font-size: 4.5vh;
  border-left: 3px solid #c8df85; border-left: 0.4vh solid #c8df85;
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tv-header .tv-center { margin-left: 19px; margin-left: 1.5vw; padding-left: 19px; padding-left: 1.5vw; }
.tv-center:empty { display: none; }
.tv-when { display: flex; align-items: baseline; flex: none; margin-left: 26px; margin-left: 2vw; }
.tv-date { color: #f6f6ef; font-weight: 400; font-variant-numeric: tabular-nums; font-size: 32px; font-size: 4.5vh; }
.tv-header .tv-date { margin-right: 19px; margin-right: 1.5vw; }
.tv-clock { color: #f6f6ef; font-variant-numeric: tabular-nums; font-size: 32px; font-size: 4.5vh; }
.tv-columns { display: flex; justify-content: space-between; }
.tv-column { width: 550px; width: 43vw; }
.tv-column-heading {
  box-sizing: border-box;
  color: #c8df85;
  font-weight: 700;
  font-size: 36px; font-size: 5vh;
  height: 47px; height: 6.5vh;
  border-bottom: 3px solid #c8df85; border-bottom: 0.4vh solid #c8df85;
}
.tv-rows { list-style: none; }
.tv-row {
  display: flex;
  align-items: center;
  overflow: hidden;
  height: 76px; height: 10.5vh;
}
.tv-ready { color: #c8df85; }
.tv-token {
  flex: none;
  width: 2.6em;
  text-align: right;
  white-space: nowrap;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  font-size: 58px; font-size: 8vh;
}
.tv-icon {
  display: block;
  flex: none;
  width: 32px; width: 4.5vh;
  height: 32px; height: 4.5vh;
  margin: 0 16px 0 24px; margin: 0 1.2vw 0 1.8vw;
}
.tv-status { font-size: 29px; font-size: 4vh; }
.tv-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.tv-empty { color: #f6f6ef; font-size: 29px; font-size: 4vh; margin-top: 14px; margin-top: 2vh; }
.tv-overflow {
  color: #f6f6ef;
  font-size: 25px; font-size: 3.5vh;
  height: 36px; height: 5vh;
  line-height: 36px; line-height: 5vh;
}
.tv-panel {
  box-sizing: border-box;
  background: #c8df85;
  color: #173b32;
  margin-top: 14px; margin-top: 2vh;
  padding: 29px 38px; padding: 4vh 3vw;
}
.tv-panel-title { font-weight: 700; font-size: 43px; font-size: 6vh; }
.tv-panel-body { font-size: 25px; font-size: 3.5vh; margin-top: 11px; margin-top: 1.5vh; }
.tv-fallback { display: none; }
.tv-fallback, .tv-noscript { color: #f6f6ef; margin-top: 29px; margin-top: 4vh; }
.tv-noscript { box-sizing: border-box; padding: 0 64px; padding: 0 5vw; }
.tv-fallback-title { font-weight: 700; font-size: 43px; font-size: 6vh; }
.tv-fallback-body { font-size: 25px; font-size: 3.5vh; margin-top: 14px; margin-top: 2vh; }
.tv-fallback-staff { font-size: 20px; font-size: 2.8vh; margin-top: 14px; margin-top: 2vh; }
.tv-connection {
  display: flex;
  align-items: center;
  color: #f6f6ef;
  font-size: 20px; font-size: 2.8vh;
  height: 29px; height: 4vh;
}
.tv-conn-icon {
  display: block;
  flex: none;
  width: 20px; width: 2.8vh;
  height: 20px; height: 2.8vh;
  margin-right: 13px; margin-right: 1vw;
}
[data-state="fallback"] .tv-panel, [data-state="fallback"] .tv-columns, [data-state="fallback"] .tv-connection { display: none; }
[data-state="fallback"] .tv-fallback { display: block; }
@media (max-width: 639px), (orientation: portrait) {
  .tv-board { height: auto; overflow: visible; overflow-x: hidden; padding: 16px; }
  .tv-header { height: auto; margin-bottom: 12px; flex-wrap: wrap; }
  .tv-brand { flex-wrap: wrap; width: 100%; }
  .tv-center { font-size: 18px; flex-basis: 100%; border-left: 0; }
  .tv-header .tv-center { margin: 4px 0 0 0; padding-left: 0; }
  .tv-when { font-size: 24px; width: 100%; margin-left: 0; }
  .tv-date { font-size: 24px; }
  .tv-eyebrow { font-size: 14px; }
  .tv-heading, .tv-clock { font-size: 24px; }
  .tv-columns { display: block; }
  .tv-column { width: auto; margin-bottom: 16px; }
  .tv-column-heading { font-size: 24px; height: auto; padding-bottom: 4px; border-bottom: 3px solid #c8df85; }
  .tv-row { height: 56px; }
  .tv-token { font-size: 40px; }
  .tv-icon { width: 22px; height: 22px; margin: 0 10px 0 12px; }
  .tv-status, .tv-empty { font-size: 18px; }
  .tv-overflow { font-size: 18px; height: 28px; line-height: 28px; }
  .tv-panel { padding: 16px; }
  .tv-panel-title { font-size: 28px; }
  .tv-panel-body { font-size: 18px; }
  .tv-fallback-title { font-size: 28px; }
  .tv-fallback-body { font-size: 18px; }
  .tv-fallback-staff { font-size: 16px; }
  .tv-noscript { padding: 0 16px; }
  .tv-connection { font-size: 16px; height: 28px; }
  .tv-conn-icon { width: 16px; height: 16px; margin-right: 8px; }
}
`;

/** Rendered inside <noscript> (JS off): hide the starting panel, the column sections and the connection line. */
export const TV_NOSCRIPT_CSS = `
.tv-panel, .tv-columns, .tv-connection { display: none; }
.tv-board { height: auto; }
`;

/** Inline ES3 watchdog (UX §5a): after 20 s, if the client has not started, switch the board to the fallback. */
export const TV_WATCHDOG_JS =
  '(function(){setTimeout(function(){if(window.WpTvBoardStarted!==true){var b=document.getElementById("tv-board");if(b){b.setAttribute("data-state","fallback");}}},' +
  TV_START_WATCHDOG_MS +
  ');})();';
