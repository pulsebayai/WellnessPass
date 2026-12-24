// 06 tv-display, plan step 4a (batch W1): TV copy, state → label/icon, constants, CSS and watchdog text
// (spec "API / interfaces → tv-labels.ts", "UX flows & screens" §2–§5a, §4 copy table; AC-3 constants half,
// UX-AC-4 / UX-AC-6 wording, A3 served wording with the en dash U+2013).
// 11 E-12 (A9, 11-A part; spec "11-A compatibility strings" row "TV `ready`", ux §5): one label `stateReady` =
// "Ready, Collect!!" for both kinds (owner text, verbatim); `TV_SERVED_TEA_LABEL` and `stateServedTea`/`stateServedShake`
// retired; icon and row style `served` renamed `ready` (CSS class `tv-ready`, lime); a `served` state is no longer a TV
// state (tv_board returns none from 11-A4) and renders as unknown.
// 11 B5 (ux §5, C-6; UX-AC-17): `tvOverflowText(waiting, ready = 0)` = "+{r} more ready · +{w} more waiting", each part
// only when > 0 ('' when both are 0); the 06 one-argument call keeps "+{n} more waiting".
// Every expected string is typed here from UX §4, never imported from the module. Special characters are written as
// escapes so no editor or font can swap them: EN DASH U+2013, HORIZONTAL ELLIPSIS U+2026, MIDDLE DOT U+00B7.
//
// Loading (05 precedent, centers-query.test.ts): non-literal specifier + local type, so `typecheck` and `next build`
// stay green before the module exists; every test calls `load()` itself and fails alone with Vitest's missing-module
// error naming `tv-labels` until the builder's pass.
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type TvKind = 'tea' | 'shake';
type TvConnection = 'connecting' | 'live' | 'reconnecting' | 'reconnectingNoTime';
type TvIcon = 'queued' | 'preparing' | 'ready' | 'unknown';
type LabelsModule = {
  TV_ROWS_PER_COLUMN: number;
  TV_START_WATCHDOG_MS: number;
  TV_COPY: Record<string, string>;
  tvStateDisplay(kind: TvKind, state: string): { label: string; icon: TvIcon };
  // 11 B5 (ux §5, C-6): waiting = hidden queued + preparing, ready = hidden ready (optional, default 0; the 06 call
  // tvOverflowText(n) keeps its meaning).
  tvOverflowText(waiting: number, ready?: number): string;
  tvConnectionText(c: TvConnection, lastOkIst: string | null): string;
  TV_CSS: string;
  TV_NOSCRIPT_CSS: string;
  TV_WATCHDOG_JS: string;
};
const LABELS_MODULE: string = '@/lib/tv-labels';
async function load(): Promise<LabelsModule> {
  return (await import(/* @vite-ignore */ LABELS_MODULE)) as LabelsModule;
}

const EN_DASH = '–';
const ELLIPSIS = '…';
const MIDDOT = '·';
const SERVED_TEA = `Ready ${EN_DASH} please collect`; // 06 label, retired in 11 (must not appear)
const READY = 'Ready, Collect!!'; // 11 owner text, verbatim: capital C, comma, two '!'

// UX §4, key by key (spec TV_COPY type lists exactly these keys).
const EXPECTED_COPY: Record<string, string> = {
  title: `Queue ${MIDDOT} Wellness Pass`,
  eyebrow: 'Wellness Pass',
  heading: 'Queue',
  columnTea: 'Tea',
  columnShake: 'Shake',
  stateQueued: 'Waiting',
  statePreparing: 'Preparing',
  stateReady: READY,
  stateUnknown: 'Ask at the counter',
  srPrefix: 'Token ',
  empty: 'No tokens waiting',
  connConnecting: `Connecting${ELLIPSIS}`,
  connReconnectingNoTime: `Reconnecting${ELLIPSIS}`,
  panelStartingTitle: `Starting the board${ELLIPSIS}`,
  panelStartingBody: 'Token numbers will show here in a moment.',
  panelStaleTitle: `Reconnecting${ELLIPSIS}`,
  panelStaleBody: 'Token numbers will show again when the connection is back.',
  panelStaleHelp: 'Please ask at the counter.',
  fallbackTitle: "The live board can't run in this browser.",
  fallbackBody: 'Please ask at the counter for your token.',
  fallbackStaff: 'Staff: open this page in a newer browser. See the TV set-up sheet.',
  clockPlaceholder: '--:--',
  datePlaceholder: '', // 09 ux §3.4: tv-date is empty before the first client tick (spec AC-13)
};

const EXPECTED_WATCHDOG =
  '(function(){setTimeout(function(){if(window.WpTvBoardStarted!==true){var b=document.getElementById("tv-board");' +
  'if(b){b.setAttribute("data-state","fallback");}}},20000);})();';

// ---- tiny CSS reader (enough for a plain stylesheet: rules, one level of @media) ----
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}
/** Selector / at-rule preludes: the text before every `{`. */
function preludes(css: string): string[] {
  return [...stripComments(css).matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim());
}
/** Declaration blocks: innermost `{ … }` bodies. */
function blocks(css: string): string[] {
  return [...stripComments(css).matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!);
}
function declarations(block: string): { prop: string; value: string }[] {
  return block
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d.includes(':'))
    .map((d) => {
      const i = d.indexOf(':');
      return { prop: d.slice(0, i).trim().toLowerCase(), value: d.slice(i + 1).trim() };
    });
}
function classSelectors(css: string): string[] {
  return preludes(css)
    .filter((p) => !p.startsWith('@'))
    .flatMap((p) => [...p.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]!));
}

describe('tv-labels: copy and constants', () => {
  it('TV_COPY: every string equals UX §4', async () => {
    const { TV_COPY } = await load();
    expect(Object.keys(TV_COPY).sort()).toStrictEqual(Object.keys(EXPECTED_COPY).sort());
    for (const [k, v] of Object.entries(EXPECTED_COPY)) expect(TV_COPY[k], k).toBe(v);
  });

  it('11 stateReady = "Ready, Collect!!" exactly (16 code points, ASCII only); TV_SERVED_TEA_LABEL and the served labels retired', async () => {
    const mod = (await load()) as unknown as Record<string, unknown>;
    const { TV_COPY } = mod as unknown as LabelsModule;
    expect(TV_COPY.stateReady).toBe(READY);
    expect([...TV_COPY.stateReady!].map((c) => c.codePointAt(0))).toStrictEqual([...READY].map((c) => c.charCodeAt(0)));
    expect(TV_COPY.stateReady!.length).toBe(16);
    expect(TV_COPY.stateReady).toMatch(/^[\x20-\x7e]+$/); // no typographic look-alikes
    expect(mod, 'TV_SERVED_TEA_LABEL retired').not.toHaveProperty('TV_SERVED_TEA_LABEL');
    expect(TV_COPY, 'stateServedTea retired').not.toHaveProperty('stateServedTea');
    expect(TV_COPY, 'stateServedShake retired').not.toHaveProperty('stateServedShake');
    expect(Object.values(TV_COPY), 'the 06 served wording is gone').not.toContain(SERVED_TEA);
    expect(Object.values(TV_COPY), '"Served" is no TV label').not.toContain('Served');
  });

  it('TV_ROWS_PER_COLUMN = 6; TV_START_WATCHDOG_MS = 20000', async () => {
    const { TV_ROWS_PER_COLUMN, TV_START_WATCHDOG_MS } = await load();
    expect(TV_ROWS_PER_COLUMN).toBe(6);
    expect(TV_START_WATCHDOG_MS).toBe(20000);
  });

  it("tvStateDisplay: tea and shake × queued, preparing, ready, served, '', 'cancelled'", async () => {
    const { tvStateDisplay } = await load();
    const unknown = { label: 'Ask at the counter', icon: 'unknown' };
    expect(tvStateDisplay('tea', 'queued')).toStrictEqual({ label: 'Waiting', icon: 'queued' });
    expect(tvStateDisplay('tea', 'preparing')).toStrictEqual({ label: 'Preparing', icon: 'preparing' });
    expect(tvStateDisplay('tea', 'ready')).toStrictEqual({ label: READY, icon: 'ready' });
    expect(tvStateDisplay('tea', 'served')).toStrictEqual(unknown); // 11: no served row on the TV (AC-21); no special label
    expect(tvStateDisplay('tea', '')).toStrictEqual(unknown);
    expect(tvStateDisplay('tea', 'cancelled')).toStrictEqual(unknown);
    expect(tvStateDisplay('shake', 'queued')).toStrictEqual({ label: 'Waiting', icon: 'queued' });
    expect(tvStateDisplay('shake', 'preparing')).toStrictEqual({ label: 'Preparing', icon: 'preparing' });
    expect(tvStateDisplay('shake', 'ready')).toStrictEqual({ label: READY, icon: 'ready' });
    expect(tvStateDisplay('shake', 'served')).toStrictEqual(unknown);
    expect(tvStateDisplay('shake', '')).toStrictEqual(unknown);
    expect(tvStateDisplay('shake', 'cancelled')).toStrictEqual(unknown);
    // any other value (case differs, locked, completed, injected text) is unknown and never echoed
    for (const s of ['Served', 'QUEUED', 'Ready', 'READY', 'locked', 'completed', '<b>x</b>']) {
      expect(tvStateDisplay('tea', s), s).toStrictEqual(unknown);
      expect(tvStateDisplay('shake', s), s).toStrictEqual(unknown);
    }
  });

  it('tvOverflowText(1) and (3)', async () => {
    const { tvOverflowText } = await load();
    expect(tvOverflowText(1)).toBe('+1 more waiting');
    expect(tvOverflowText(3)).toBe('+3 more waiting');
  });

  it('11 B5 tvOverflowText(waiting, ready): "+{r} more ready · +{w} more waiting", each part only when > 0, ready first (ux §5, C-6)', async () => {
    const { tvOverflowText } = await load();
    expect(tvOverflowText(1, 1)).toBe(`+1 more ready ${MIDDOT} +1 more waiting`); // UX-AC-17
    expect(tvOverflowText(3, 2)).toBe(`+2 more ready ${MIDDOT} +3 more waiting`);
    expect(tvOverflowText(0, 2)).toBe('+2 more ready');
    expect(tvOverflowText(3, 0)).toBe('+3 more waiting');
    expect(tvOverflowText(0, 0)).toBe('');
    expect(tvOverflowText(0)).toBe('');
    // the separator is space, U+00B7 MIDDLE DOT, space (not a bullet or a period)
    const both = tvOverflowText(4, 5);
    expect([...both].filter((c) => c.codePointAt(0)! > 0x7e).map((c) => c.codePointAt(0))).toStrictEqual([0xb7]);
    expect(both.split(` ${MIDDOT} `)).toStrictEqual(['+5 more ready', '+4 more waiting']);
  });

  it('tvConnectionText: 4 connections, with and without a time', async () => {
    const { tvConnectionText } = await load();
    const t = '10:42:07';
    expect(tvConnectionText('connecting', null)).toBe(`Connecting${ELLIPSIS}`);
    expect(tvConnectionText('connecting', t)).toBe(`Connecting${ELLIPSIS}`);
    expect(tvConnectionText('live', t)).toBe(`Live ${MIDDOT} updated 10:42:07`);
    expect(tvConnectionText('reconnecting', t)).toBe(`Reconnecting${ELLIPSIS} ${MIDDOT} last updated 10:42:07`);
    expect(tvConnectionText('reconnecting', null)).toBe(`Reconnecting${ELLIPSIS}`);
    expect(tvConnectionText('reconnectingNoTime', null)).toBe(`Reconnecting${ELLIPSIS}`);
    expect(tvConnectionText('reconnectingNoTime', t)).toBe(`Reconnecting${ELLIPSIS}`);
  });
});

describe('tv-labels: watchdog', () => {
  it('TV_WATCHDOG_JS: exact text; no =>, const, let, class, backtick, classList, dataset; compiles (vm.Script)', async () => {
    const { TV_WATCHDOG_JS } = await load();
    expect(TV_WATCHDOG_JS).toBe(EXPECTED_WATCHDOG);
    for (const banned of ['=>', 'const ', 'let ', 'class ', '`', 'classList', 'dataset', '</']) {
      expect(TV_WATCHDOG_JS, banned).not.toContain(banned);
    }
    expect(() => new vm.Script(TV_WATCHDOG_JS)).not.toThrow();
  });

  it('TV_WATCHDOG_JS in vm: data-state="fallback" only after 20000 ms and only if WpTvBoardStarted !== true', async () => {
    const { TV_WATCHDOG_JS } = await load();
    type Ctx = Record<string, unknown> & { window?: Record<string, unknown> };
    function run(started: unknown, hasBoard = true) {
      const timers: { fn: () => void; ms: number }[] = [];
      const attrs: [string, string][] = [];
      const lookups: string[] = [];
      const board = { setAttribute: (k: string, v: string) => attrs.push([k, v]) };
      const ctx: Ctx = {
        setTimeout: (fn: () => void, ms: number) => {
          timers.push({ fn, ms });
          return 1;
        },
        document: {
          getElementById: (id: string) => {
            lookups.push(id);
            return hasBoard ? board : null;
          },
        },
      };
      ctx.window = ctx;
      if (started !== undefined) ctx.WpTvBoardStarted = started;
      vm.runInNewContext(TV_WATCHDOG_JS, ctx);
      return { timers, attrs, lookups, ctx };
    }
    // not started: nothing at load; one 20000 ms timer; when it fires → data-state="fallback" on #tv-board
    const a = run(undefined);
    expect(a.attrs).toStrictEqual([]);
    expect(a.timers.map((t) => t.ms)).toStrictEqual([20000]);
    a.timers[0]!.fn();
    expect(a.lookups).toStrictEqual(['tv-board']);
    expect(a.attrs).toStrictEqual([['data-state', 'fallback']]);
    // started (flag true) before the timer fires → nothing changes
    const b = run(undefined);
    b.ctx.WpTvBoardStarted = true;
    b.timers[0]!.fn();
    expect(b.attrs).toStrictEqual([]);
    // started from the beginning → nothing
    const c = run(true);
    c.timers[0]!.fn();
    expect(c.attrs).toStrictEqual([]);
    // a truthy but non-true flag does not count as started
    const d = run('yes');
    d.timers[0]!.fn();
    expect(d.attrs).toStrictEqual([['data-state', 'fallback']]);
    // no #tv-board element → no throw, nothing set
    const e = run(undefined, false);
    expect(() => e.timers[0]!.fn()).not.toThrow();
    expect(e.attrs).toStrictEqual([]);
  });
});

describe('tv-labels: CSS constants (AC-3 constants half)', () => {
  it('TV_CSS: no @layer, @import, animation or transition (except none/0s); px before every vh; fallback rules; narrow @media; class selectors start tv-', async () => {
    const { TV_CSS } = await load();
    expect(typeof TV_CSS).toBe('string');
    const css = stripComments(TV_CSS);
    expect(css.trim().length).toBeGreaterThan(0);
    expect(css).not.toMatch(/@layer/i);
    expect(css).not.toMatch(/@import/i);
    expect(css).not.toMatch(/@keyframes/i);
    expect(css).not.toContain('</'); // cannot close its <style> element

    // animation / transition: only none or 0s
    for (const block of blocks(css)) {
      for (const { prop, value } of declarations(block)) {
        if (/^(animation|transition)(-|$)/.test(prop)) {
          expect(['none', '0s'], `${prop}: ${value}`).toContain(value.toLowerCase());
        }
      }
    }

    // every declaration using vh has a px declaration of the same property just before it
    let vhCount = 0;
    for (const block of blocks(css)) {
      const decls = declarations(block);
      decls.forEach((d, i) => {
        if (/(^|[\s(,])-?\d*\.?\d+vh\b/.test(d.value)) {
          vhCount++;
          const prev = decls[i - 1];
          expect(prev?.prop, `px fallback before "${d.prop}: ${d.value}"`).toBe(d.prop);
          expect(prev?.value ?? '', `px fallback before "${d.prop}: ${d.value}"`).toMatch(/\d(\.\d+)?px\b/);
          expect(prev?.value ?? '', `px fallback before "${d.prop}: ${d.value}"`).not.toMatch(/vh\b/);
        }
      });
    }
    expect(vhCount, 'TV sizes are in vh (UX §0 rule 2)').toBeGreaterThan(0);

    // [data-state="fallback"] rules (watchdog fallback, UX §5a)
    expect(preludes(css).some((p) => /\[data-state=(["']?)fallback\1\]/.test(p))).toBe(true);
    // the narrow / portrait block (UX §5c)
    expect(css).toMatch(/@media\s*\(\s*max-width\s*:\s*639px\s*\)\s*,\s*\(\s*orientation\s*:\s*portrait\s*\)\s*\{/);

    // class selectors are all tv- prefixed
    const classes = classSelectors(css);
    expect(classes.length).toBeGreaterThan(0);
    for (const c of classes) expect(c, `class selector .${c}`).toMatch(/^tv-/);
  });

  it('TV_NOSCRIPT_CSS: class selectors start tv-', async () => {
    const { TV_NOSCRIPT_CSS } = await load();
    expect(typeof TV_NOSCRIPT_CSS).toBe('string');
    const css = stripComments(TV_NOSCRIPT_CSS);
    expect(css.trim().length).toBeGreaterThan(0);
    expect(css).not.toMatch(/@layer|@import/i);
    expect(css).not.toContain('</');
    const classes = classSelectors(css);
    expect(classes.length).toBeGreaterThan(0);
    for (const c of classes) expect(c, `class selector .${c}`).toMatch(/^tv-/);
  });

  // 11 E-12 (A9): the 06 `tv-served` style is renamed `tv-ready` (ux §5 "lime text (the 06 `tv-served` style, renamed)").
  it('11 TV_CSS: .tv-ready { color: #c8df85 } (lime); no .tv-served selector left', async () => {
    const { TV_CSS } = await load();
    const css = stripComments(TV_CSS);
    const classes = classSelectors(css);
    expect(classes, 'tv-ready styled').toContain('tv-ready');
    expect(classes, 'tv-served renamed').not.toContain('tv-served');
    const lime = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => !m[1]!.trim().startsWith('@') && m[1]!.split(',').map((x) => x.trim()).includes('.tv-ready'))
      .flatMap((m) => declarations(m[2]!))
      .filter((d) => d.prop === 'color')
      .map((d) => d.value.toLowerCase());
    expect(lime, '.tv-ready colour').toContain('#c8df85');
  });

  // 09 W-TV (spec AC-12/AC-13 FR-4, ux §3.2 and §3.5; UX-AC-25 CSS half): header classes for the center name, the date
  // and their right-hand group. Additive: the test above keeps checking px-before-vh and the tv- prefix for them too.
  it('TV_CSS header (09): tv-brand shrinks, tv-center one line with ellipsis and hidden when empty, tv-when / tv-date sizes, narrow rules', async () => {
    const { TV_CSS } = await load();
    const css = stripComments(TV_CSS);
    const narrowAt = css.search(/@media\s*\(\s*max-width\s*:\s*639px\s*\)\s*,\s*\(\s*orientation\s*:\s*portrait\s*\)\s*\{/);
    expect(narrowAt, 'narrow @media block present').toBeGreaterThan(-1);
    const open = css.indexOf('{', narrowAt);
    let depth = 0;
    let close = -1;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        close = i;
        break;
      }
    }
    expect(close, 'narrow @media block closed').toBeGreaterThan(open);
    const top = css.slice(0, narrowAt) + css.slice(close + 1);
    const narrow = css.slice(open + 1, close);
    /** Declarations of every rule whose selector list holds exactly `sel` (other @media blocks excluded from `top`). */
    const decls = (part: string, sel: string) =>
      [...part.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => !m[1]!.trim().startsWith('@') && m[1]!.split(',').map((s) => s.trim()).includes(sel))
        .flatMap((m) => declarations(m[2]!));
    const values = (part: string, sel: string, prop: string) => decls(part, sel).filter((d) => d.prop === prop).map((d) => d.value.toLowerCase());
    const has = (part: string, sel: string, prop: string, value: string | RegExp, what: string) => {
      const v = values(part, sel, prop);
      expect(v.some((x) => (typeof value === 'string' ? x === value : value.test(x))), `${what}: ${sel} { ${prop}: ${String(value)} } (have ${JSON.stringify(v)})`).toBe(true);
    };

    // left group may shrink so the name can be cut (ux §3.2)
    has(top, '.tv-brand', 'min-width', /^0(px)?$/, 'top');
    has(top, '.tv-brand', 'flex', '1 1 auto', 'top');
    // center name: one line, ellipsis, takes no space when empty (UX-AC-19, 21)
    has(top, '.tv-center', 'white-space', 'nowrap', 'top');
    has(top, '.tv-center', 'overflow', 'hidden', 'top');
    has(top, '.tv-center', 'text-overflow', 'ellipsis', 'top');
    has(top, '.tv-center', 'min-width', /^0(px)?$/, 'top');
    has(top, '.tv-center', 'font-size', '32px', 'top');
    has(top, '.tv-center', 'font-size', '4.5vh', 'top');
    has(top, '.tv-center', 'color', '#f6f6ef', 'top');
    has(top, '.tv-center:empty', 'display', 'none', 'top');
    // right group and date (ux §3.2): never shrinks; date same size as the clock, tabular figures
    has(top, '.tv-when', 'display', 'flex', 'top');
    has(top, '.tv-when', 'flex', 'none', 'top');
    has(top, '.tv-date', 'font-size', '32px', 'top');
    has(top, '.tv-date', 'font-size', '4.5vh', 'top');
    has(top, '.tv-date', 'color', '#f6f6ef', 'top');
    has(top, '.tv-date', 'font-variant-numeric', 'tabular-nums', 'top');
    // header height unchanged (ux rule 5): 50px / 7vh
    has(top, '.tv-header', 'height', '50px', 'top');
    has(top, '.tv-header', 'height', '7vh', 'top');

    // narrow / portrait (ux §3.5)
    has(narrow, '.tv-header', 'flex-wrap', 'wrap', 'narrow');
    has(narrow, '.tv-brand', 'flex-wrap', 'wrap', 'narrow');
    has(narrow, '.tv-brand', 'width', '100%', 'narrow');
    has(narrow, '.tv-center', 'font-size', '18px', 'narrow');
    has(narrow, '.tv-center', 'flex-basis', '100%', 'narrow');
    has(narrow, '.tv-when', 'font-size', '24px', 'narrow');
    has(narrow, '.tv-when', 'width', '100%', 'narrow');
    has(narrow, '.tv-when', 'margin-left', /^0(px)?$/, 'narrow');
  });
});
