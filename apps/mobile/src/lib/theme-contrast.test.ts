// 04 B9 — colour pairs (spec UX §0 state copy + "Accessibility mechanics for B9" item 6; UX-AC-22; ui-reference
// "Disabled"; R-8). Jest (apps/mobile has no Vitest; Test strategy §1 said vt).
// Contract (tester, B9):
//   - Every text/background pair the 04 screens use is ≥ 4.5:1 (WCAG 2.x relative luminance) on the theme tokens.
//   - `muted` on `line` (4.35:1) is below 4.5:1, which is why no 04 component may use it: no single style object in
//     the 04 component files sets `backgroundColor: colors.line` together with `color: colors.muted`.
import { colors } from './theme';

// Node built-ins without @types/node (apps/mobile types only jest): typed locally, loaded through jest.
declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>('path');

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(fg: string, bg: string): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
}

type Token = keyof typeof colors;
// [text, background, where] — every 04 pair (spec §0–§8, ui-reference).
const PAIRS_04: Array<[Token, Token, string]> = [
  ['ink', 'mint', 'state pills ● ◐ ○ ✓ i, notices, selected tiles, ended token block'],
  ['ink', 'line', '"Waiting for tea" pill; disabled Check in / Place order (§0 9.6)'],
  ['muted', 'paper', 'greyed offline states, "Updated …", tile sub-text'],
  ['muted', 'cream', 'disabled reasons, eyebrows, wallet sub-text'],
  ['paper', 'green', 'primary buttons, token block'],
  ['paper', 'ink', 'scanner top bar and bottom panel'],
  ['danger', 'paper', 'scanner invalid chip, camera-error card, errors on cards'],
  ['danger', 'cream', 'error lines on the screen'],
  ['green', 'cream', 'text buttons (Back, Cancel, Not now)'],
  ['green', 'paper', 'tile ✓ glyph, text buttons on cards'],
  ['ink', 'paper', 'cards, tiles'],
  ['ink', 'cream', 'screen text'],
  ['ink', 'lime', '"No connection" banner'],
];

describe('theme contrast (UX-AC-22)', () => {
  it('every 04 pair ≥ 4.5:1', () => {
    for (const [fg, bg, where] of PAIRS_04) {
      const ratio = contrast(colors[fg], colors[bg]);
      if (ratio < 4.5) throw new Error(`${fg} on ${bg} (${where}) is ${ratio.toFixed(2)}:1`);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
    // Spot checks against the ratios the spec quotes.
    expect(contrast(colors.ink, colors.mint)).toBeCloseTo(9.96, 1);
    expect(contrast(colors.ink, colors.line)).toBeCloseTo(9.87, 1);
    expect(contrast(colors.muted, colors.paper)).toBeCloseTo(5.37, 1);
    expect(contrast(colors.paper, colors.green)).toBeCloseTo(7.71, 1);
    expect(contrast(colors.paper, colors.ink)).toBeCloseTo(12.18, 1);
    // The banned pair really fails (R-8).
    expect(contrast(colors.muted, colors.line)).toBeLessThan(4.5);
  });

  it('no 04 component style puts `muted` on `line`', () => {
    const root = join(__dirname, '..', 'components');
    const files = [
      'checkin/CameraPermissionScreen.tsx',
      'checkin/ScannerScreen.tsx',
      'checkin/ConfirmCenterScreen.tsx',
      'checkin/OrderScreen.tsx',
      'checkin/CheckInBlocked.tsx',
      'VisitStatusScreen.tsx',
      'OrderStatePill.tsx',
      'ActiveVisitRow.tsx',
      'ChoiceTile.tsx',
      'ChoiceGroup.tsx',
      'MemberWallet.tsx',
    ];
    let objects = 0;
    for (const f of files) {
      const src = readFileSync(join(root, f), 'utf8');
      // Every innermost `{ … }` (one style object, or one inline style).
      for (const m of src.matchAll(/\{[^{}]*\}/g)) {
        const body = m[0];
        if (!/(backgroundColor|color)\s*:/.test(body)) continue;
        objects += 1;
        const lineFill = /backgroundColor\s*:\s*colors\.line\b/.test(body);
        const mutedText = /(^|[^A-Za-z])color\s*:\s*colors\.muted\b/.test(body);
        if (lineFill && mutedText) throw new Error(`${f}: muted text on a line fill in ${body}`);
      }
    }
    // The scan saw the style objects (a moved file would make it vacuous).
    expect(objects).toBeGreaterThan(40);
  });
});

// 05 B3 (batch WB1; spec UX §9a, UX-AC-23; designer B3 tokens, 10 Dec, architect N-11). Exactly one new token,
// `dangerSoft: '#f7e8df'`; every other 05-B colour reuses a 04 token, whose values stay unchanged.
describe('theme contrast 05 (UX-AC-23)', () => {
  // [text, background, where, ratio quoted in spec §9a]
  const PAIRS_05: Array<[Token, Token, string, number]> = [
    ['paper', 'green', 'queue primary buttons, selected counter tab', 7.71],
    ['ink', 'mint', 'staff pills, confirmation beat, notice slot, cancelled token block', 9.96],
    ['ink', 'line', '"Waiting for tea" pill', 9.87],
    ['muted', 'paper', 'greyed pill offline (fill removed), "Waiting 4 min", "Tea isn\'t served yet."', 5.37],
    ['muted', 'cream', 'status line, offline reasons, center-admin hint', 4.99],
    ['danger', 'dangerSoft', '"Cancel visit…" row, cancel/refund primary button', 6.33],
  ];

  it('new token dangerSoft is exactly #f7e8df; 04 tokens unchanged', () => {
    expect(colors).toHaveProperty('dangerSoft', '#f7e8df');
    expect(colors).toMatchObject({
      cream: '#f6f6ef', paper: '#fffefa', ink: '#173b32', green: '#245c48', lime: '#c8df85',
      mint: '#dcebe1', muted: '#5c6e65', line: '#e3e8de', danger: '#9b2c1f',
    });
  });

  it('every new pair ≥ 4.5:1 (paper on green, ink on mint, ink on line, muted on paper/cream, danger on dangerSoft, greyed pill muted on paper)', () => {
    for (const [fg, bg, where, quoted] of PAIRS_05) {
      const ratio = contrast(colors[fg], colors[bg]);
      if (ratio < 4.5) throw new Error(`${fg} on ${bg} (${where}) is ${ratio.toFixed(2)}:1`);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(quoted, 1);
    }
    expect(contrast(colors.danger, colors.dangerSoft)).toBeCloseTo(6.33, 1);
    // Still banned (R-8): muted text on a line fill.
    expect(contrast(colors.muted, colors.line)).toBeLessThan(4.5);
  });
});

// 11 B2 (batch W-B-QUEUE; ux §2a 5, §2c, §2d, §2l, UX-AC-21 "new pairs ≥ 4.5:1"; plan B2 "theme-contrast.test.ts
// additive pairs"). No new token. Every 11 staff-Queue pair reuses a 04/05 token; the new and changed Queue files never
// put `muted` text on a `line` fill (the disabled "Finish token {mine} first" is ink on line).
describe('theme contrast 11 (UX-AC-21)', () => {
  const PAIRS_11: Array<[Token, Token, string]> = [
    ['paper', 'green', 'selected filter segment "My queue" / "All" (bold)'],
    ['ink', 'paper', 'unselected filter segment (green border), elsewhere line, cards'],
    ['green', 'paper', '"Go to Shake" text button on the elsewhere card'],
    ['ink', 'line', 'disabled "Finish token {mine} first" and disabled "Start preparing" while arming'],
    ['muted', 'paper', '"Checked in …", "In line. Start the oldest token first.", owner and age lines, helper line'],
    ['muted', 'cream', 'header clock eyebrow "COUNTER · …", "{n} being made by others…"'],
    ['ink', 'mint', 'Ready / Preparing / New pills'],
  ];

  it('every 11 pair ≥ 4.5:1; tokens unchanged', () => {
    for (const [fg, bg, where] of PAIRS_11) {
      const ratio = contrast(colors[fg], colors[bg]);
      if (ratio < 4.5) throw new Error(`${fg} on ${bg} (${where}) is ${ratio.toFixed(2)}:1`);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
    expect(colors).toMatchObject({
      cream: '#f6f6ef', paper: '#fffefa', ink: '#173b32', green: '#245c48', lime: '#c8df85',
      mint: '#dcebe1', muted: '#5c6e65', line: '#e3e8de', danger: '#9b2c1f', dangerSoft: '#f7e8df',
    });
  });

  it('no 11 Queue component style puts `muted` on `line` (the new files exist and are scanned)', () => {
    const root = join(__dirname, '..', 'components');
    const files = [
      'queue/QueueFilter.tsx',
      'queue/ElsewhereLine.tsx',
      'HeaderClock.tsx',
      'queue/QueueScreen.tsx',
      'queue/QueueOrderCard.tsx',
      'queue/CounterTabBar.tsx',
      // 11 B3 (additive): the Post-serve card.
      'queue/PostServeCard.tsx',
    ];
    let objects = 0;
    for (const f of files) {
      const src = readFileSync(join(root, f), 'utf8');
      for (const m of src.matchAll(/\{[^{}]*\}/g)) {
        const body = m[0];
        if (!/(backgroundColor|color)\s*:/.test(body)) continue;
        objects += 1;
        const lineFill = /backgroundColor\s*:\s*colors\.line\b/.test(body);
        const mutedText = /(^|[^A-Za-z])color\s*:\s*colors\.muted\b/.test(body);
        if (lineFill && mutedText) throw new Error(`${f}: muted text on a line fill in ${body}`);
      }
    }
    expect(objects).toBeGreaterThan(30);
  });
});
