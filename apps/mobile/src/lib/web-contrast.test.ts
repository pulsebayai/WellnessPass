// 14 S6 (batch W-SHIM; ux §0.3, UX-AC-W5; spec AC-13): the web focus ring that `webPlatform.web.ts` installs is
// the theme green and has ≥ 3:1 contrast (WCAG 1.4.11 non-text contrast) against both page fills it sits on with
// its 2 px offset: `cream` (screen) and `paper` (cards, sheets). The colour is read from the stylesheet that
// `installWebPlatform()` actually inserts, not from a copy.
import { AccessibilityInfo } from 'react-native';
import { installWebGlobals, type WebGlobals } from '../test-utils/webGlobals';
import { colors } from './theme';
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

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

const gl = globalThis as Record<string, unknown>;
let web: WebGlobals;
let savedAnnounce: typeof AccessibilityInfo.announceForAccessibility;

/** The `#rrggbb` outline colour of the `:focus-visible` rule inserted by installWebPlatform(). */
function ringColour(): string {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require('./webPlatform.web');
  });
  (mod.installWebPlatform as () => void)();
  const css = web
    .dom!.document.all()
    .filter((e) => e.tagName === 'STYLE')
    .map((e) => e.textContent)
    .join('\n')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1]!.includes(':focus-visible')) continue;
    const c = /outline(?:-color)?\s*:[^;]*?(#[0-9a-f]{6})\b/.exec(m[2]!);
    if (c) return c[1]!;
  }
  throw new Error('no :focus-visible outline colour (#rrggbb) in the inserted stylesheet');
}

beforeEach(() => {
  savedAnnounce = AccessibilityInfo.announceForAccessibility;
  delete gl.__wpBooted;
  web = installWebGlobals({ dom: true });
});
afterEach(() => {
  web.restore();
  AccessibilityInfo.announceForAccessibility = savedAnnounce;
  delete gl.__wpBooted;
});

describe('14 S6 web focus ring contrast (UX-AC-W5)', () => {
  it('the ring colour is the theme green #245c48', () => {
    expect(colors.green.toLowerCase()).toBe('#245c48');
    expect(ringColour()).toBe(colors.green.toLowerCase());
  });

  it.each([
    ['cream', colors.cream],
    ['paper', colors.paper],
  ])('ring ≥ 3:1 on %s', (_name, bg) => {
    const ratio = contrast(ringColour(), bg);
    expect(ratio).toBeGreaterThanOrEqual(3);
  });

  it('spot check: green on cream ≈ 7.3:1, green on paper ≈ 7.7:1', () => {
    expect(contrast(colors.green, colors.cream)).toBeGreaterThan(7);
    expect(contrast(colors.green, colors.paper)).toBeCloseTo(7.71, 1);
  });
});
