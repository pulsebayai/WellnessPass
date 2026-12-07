// 04 B5 — shared Blocked screen (UX §7 a, b, c, c′, e, f; AC-26 code mapping, UX-AC-12/14/17 render part).
// Contract (tester, B5):
//   - `CheckInBlocked({ reason, centerName?, onScanAgain, onClose })`, `reason` one of
//       'membership_paused' (§7a) · 'no_credits' (§7b) · 'not_member' (§7c, server code at submit, named) ·
//       'not_your_center' (§7c′, decided at Confirm from `my_memberships`, never named) ·
//       'center_inactive' (§7e) · 'center_not_found' (§7f).
//     §7d (active visit) is not a blocked screen (status screen + notice), so it has no `reason` here.
//   - Layout: header button "Close" → `onClose`; status card with the info glyph "i" as its own element (hidden from
//     TalkBack), h1 (`accessibilityRole="header"`) + body, exact §7 copy; one primary action, then "Back to home".
//     a, b, e: "Back to home" is the only action besides Close; c, c′, f: primary "Scan again" → `onScanAgain`, then
//     "Back to home" → `onClose`. Info tone: never the error glyph "!" (never a red screen, §7).
//   - For the server codes the h1 is exactly `errorCopy(code, { surface: 'checkin', center })` (UX-AC-17).
//   - Pure presentation: no read, no request.
jest.mock('../../lib/supabase', () => ({
  supabase: {
    from: jest.fn(() => {
      throw new Error('the blocked screen must not read tables');
    }),
    rpc: jest.fn(),
    functions: { invoke: jest.fn() },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));
jest.mock('../../lib/useOnline', () => ({ useOnline: jest.fn(() => true) }));

import { fireEvent, render, screen } from '@testing-library/react-native';
import { errorCopy, type ErrorCode } from '@wp/domain';
import type { ComponentProps } from 'react';
import { supabase } from '../../lib/supabase';
import { CheckInBlocked } from './CheckInBlocked';

type Props = ComponentProps<typeof CheckInBlocked>;
type Reason = Props['reason'];

const SCAN_AGAIN = 'Scan again';
const BACK_HOME = 'Back to home';
const CLOSE = 'Close';

type Case = {
  reason: Reason;
  centerName?: string;
  h1: string;
  body: string;
  scanAgain: boolean;
  /** Server code whose `errorCopy(…, {surface:'checkin'})` must equal the h1 (UX-AC-17); none for §7c′. */
  code?: ErrorCode;
};

// UX §7 table, verbatim (spec §12 `blocked.*` = §7 table).
const CASES: Case[] = [
  {
    reason: 'membership_paused',
    centerName: 'E2E Center',
    h1: 'Paused at E2E Center',
    body: "Your membership at E2E Center is paused, so you can't order here right now. Your credits are kept. Please speak to the center admin.",
    scanAgain: false,
    code: 'membership_paused',
  },
  {
    reason: 'no_credits',
    centerName: 'E2E Center',
    h1: 'No credits left at E2E Center',
    body: 'You have 0 shakes left at E2E Center. Ask the center admin to add your plan. Tea is served only with a shake order.',
    scanAgain: false,
    code: 'no_credits',
  },
  {
    reason: 'not_member',
    centerName: 'E2E Center B',
    h1: "You're not a member at E2E Center B",
    body: 'This QR code is for E2E Center B. Ask the center admin there to add you, or scan the code at your own center.',
    scanAgain: true,
    code: 'not_member',
  },
  {
    reason: 'not_your_center',
    h1: "You're not a member at this center",
    body: 'Ask the center admin here to add you, or scan the code at your own center.',
    scanAgain: true,
  },
  {
    reason: 'center_inactive',
    centerName: 'E2E Center',
    h1: "E2E Center isn't taking check-ins",
    body: 'Check-in is turned off at this center right now. Please ask at the counter.',
    scanAgain: false,
    code: 'center_inactive',
  },
  {
    reason: 'center_not_found',
    h1: "We don't recognise this center",
    body: "This code doesn't match a Wellness Pass center. Scan the QR code shown at your center's counter.",
    scanAgain: true,
    code: 'center_not_found',
  },
];

const mockInvoke = jest.mocked(supabase.functions.invoke);
const mockRpc = jest.mocked(supabase.rpc);
const mockFrom = jest.mocked(supabase.from);

beforeEach(() => {
  jest.clearAllMocks();
});

describe('CheckInBlocked (UX §7)', () => {
  it('exact copy a–f', async () => {
    for (const c of CASES) {
      const props: Props = {
        reason: c.reason,
        ...(c.centerName !== undefined ? { centerName: c.centerName } : {}),
        onScanAgain: jest.fn(),
        onClose: jest.fn(),
      } as Props;
      const view = await render(<CheckInBlocked {...props} />);

      // h1: exact copy, a header, and (server codes) the same string errorCopy returns for the check-in surface.
      const h1 = screen.getByRole('header', { name: c.h1 });
      expect(h1).toBeOnTheScreen();
      if (c.code) expect(errorCopy(c.code, { surface: 'checkin', center: c.centerName })).toBe(c.h1);
      // Body: exact copy, one element.
      expect(screen.getByText(c.body)).toBeOnTheScreen();

      // Info tone: an "i" glyph, never the error "!" (§7: never a red screen).
      expect(screen.getAllByText('i', { includeHiddenElements: true }).length).toBeGreaterThan(0);
      expect(screen.queryAllByText('!', { includeHiddenElements: true })).toHaveLength(0);

      // §7c′ never names a center (the slug matched no membership; no server call, R-1).
      if (c.reason === 'not_your_center') {
        expect(screen.queryByText(/E2E Center/)).toBeNull();
        expect(screen.queryByLabelText(/E2E Center/)).toBeNull();
      }

      // Actions: exactly one "Back to home"; "Scan again" only for c, c′, f.
      expect(screen.getAllByRole('button', { name: BACK_HOME })).toHaveLength(1);
      if (c.scanAgain) {
        expect(screen.getAllByRole('button', { name: SCAN_AGAIN })).toHaveLength(1);
      } else {
        expect(screen.queryByRole('button', { name: SCAN_AGAIN })).toBeNull();
      }
      // Nothing else to press besides Close, Scan again, Back to home.
      const allowed = [CLOSE, BACK_HOME, ...(c.scanAgain ? [SCAN_AGAIN] : [])];
      expect(screen.getAllByRole('button')).toHaveLength(allowed.length);

      // Wiring: Close and Back to home → onClose; Scan again → onScanAgain.
      await fireEvent.press(screen.getByRole('button', { name: CLOSE }));
      expect(props.onClose).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByRole('button', { name: BACK_HOME }));
      expect(props.onClose).toHaveBeenCalledTimes(2);
      if (c.scanAgain) {
        await fireEvent.press(screen.getByRole('button', { name: SCAN_AGAIN }));
        expect(props.onScanAgain).toHaveBeenCalledTimes(1);
        expect(props.onClose).toHaveBeenCalledTimes(2);
      } else {
        expect(props.onScanAgain).not.toHaveBeenCalled();
      }

      await view.unmount();
    }
    // Presentation only: no read and no request.
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9 — accessibility pass (spec UX §0 "Accessibility mechanics for B9" items 1, 2, 4, 5; §7; UX-AC-22, 23, 24).
// Additions only: no case, helper or mock line above is changed.
// Contract (tester, B9): primary action minHeight 52, "Back to home" / "Close" ≥ 48; on show, accessibility focus
// moves once to the h1 and nothing is announced (no announcement call, no live region: focus or announce, never
// both); the "i" glyph is hidden; at 320 dp × 200 % everything sits in the ScrollView, nothing absolutely positioned.
// ---------------------------------------------------------------------------------------------
import { act as b9Act } from '@testing-library/react-native';
import * as B9RN from 'react-native';

type B9Json = { type: string; props: Record<string, unknown>; children: Array<B9Json | string> | null };
type B9Entry = { node: B9Json; ancestors: B9Json[] };
const b9Walk = (): B9Entry[] => {
  const out: B9Entry[] = [];
  const visit = (n: B9Json | string, ancestors: B9Json[]) => {
    if (typeof n === 'string') return;
    out.push({ node: n, ancestors });
    for (const c of n.children ?? []) visit(c, [...ancestors, n]);
  };
  const root = screen.toJSON() as unknown as B9Json | B9Json[] | null;
  for (const n of Array.isArray(root) ? root : root ? [root] : []) visit(n, []);
  return out;
};
const b9Flat = (n: { props: Record<string, unknown> }) =>
  (B9RN.StyleSheet.flatten(n.props.style as never) ?? {}) as Record<string, unknown>;
const b9MinHeight = (n: { props: Record<string, unknown> }) => Number(b9Flat(n).minHeight ?? 0);
const b9OwnText = (n: B9Json) => (n.children ?? []).filter((c): c is string => typeof c === 'string').join('');
const b9HidesAll = (n: B9Json) =>
  n.props.importantForAccessibility === 'no-hide-descendants' || n.props.accessibilityElementsHidden === true;
const b9Hidden = (e: B9Entry) => e.node.props.importantForAccessibility === 'no' || b9HidesAll(e.node) || e.ancestors.some(b9HidesAll);
/** Every Text showing `text` (own string children). */
const b9TextEntries = (text: string | RegExp) =>
  b9Walk().filter((e) => e.node.type === 'Text' && (typeof text === 'string' ? b9OwnText(e.node) === text : text.test(b9OwnText(e.node))));
const b9InLiveRegion = (e: B9Entry) =>
  [e.node, ...e.ancestors].some((n) => n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive');
const b9InScroll = (e: B9Entry) => e.ancestors.some((a) => a.type === 'RCTScrollView');
/** No element is pinned with absolute position (no fixed bottom bar at 200 %). */
const b9NoFixedBar = () => {
  for (const e of b9Walk()) expect(b9Flat(e.node).position).not.toBe('absolute');
};
/** Readable text of a node handed to a focus call: its label, else its (nested) string children and `text` props. */
const b9NodeText = (node: unknown): string => {
  const p = (node as { props?: Record<string, unknown> } | null)?.props ?? {};
  if (typeof p.accessibilityLabel === 'string') return p.accessibilityLabel;
  const out: string[] = [];
  const walk = (c: unknown) => {
    if (typeof c === 'string' || typeof c === 'number') out.push(String(c));
    else if (Array.isArray(c)) c.forEach(walk);
    else if (c && typeof c === 'object' && 'props' in c) {
      const cp = (c as { props: Record<string, unknown> }).props;
      if (typeof cp.text === 'string') out.push(cp.text);
      walk(cp.children);
    }
  };
  walk(p.children);
  return out.join(' ');
};
const b9SpyA11y = () => {
  const send = jest.spyOn(B9RN.AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  const focus = jest.spyOn(B9RN.AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  const say = jest.spyOn(B9RN.AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const sayOpts = jest.spyOn(B9RN.AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
  return {
    focused: (): string[] => [
      ...send.mock.calls.filter(([, t]) => t === 'focus').map(([n]) => b9NodeText(n)),
      ...focus.mock.calls.map(([n]) => b9NodeText(n)),
    ],
    announced: (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m)),
    clear: () => {
      send.mockClear();
      focus.mockClear();
      say.mockClear();
      sayOpts.mockClear();
    },
  };
};
const b9Glyphs = ['!', 'i', '✓'];
/** Every "!", "i", "✓" glyph on screen is hidden from TalkBack. */
const b9GlyphsHidden = () => {
  for (const e of b9Walk().filter((x) => x.node.type === 'Text' && b9Glyphs.includes(b9OwnText(x.node)))) {
    expect(b9Hidden(e)).toBe(true);
  }
};
/** 320 dp wide at font scale 200 % (UX-AC-23). */
const b9SmallLargeFont = () =>
  jest
    .spyOn(B9RN as unknown as Record<string, unknown>, 'useWindowDimensions', 'get')
    .mockReturnValue((() => ({ width: 320, height: 640, scale: 2, fontScale: 2 })) as never);
/** Message shown by focus or by announcement, never both: true when it is announced (call or live region). */
const b9AnnouncedOrLive = (text: string | RegExp, announced: string[]) => {
  const re = typeof text === 'string' ? null : text;
  const calls = announced.filter((m) => (re ? re.test(m) : m.includes(text as string))).length;
  const live = b9TextEntries(text).some(b9InLiveRegion);
  return { calls, live };
};

describe('CheckInBlocked — accessibility (B9)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  beforeEach(() => {
    a11y = b9SpyA11y();
  });
  const b9Wait = async (ms: number) => {
    await b9Act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  };
  const b9Render = (c: Case) =>
    render(<CheckInBlocked reason={c.reason} centerName={c.centerName} onScanAgain={jest.fn()} onClose={jest.fn()} />);

  it('targets: primary minHeight 52, "Back to home" and "Close" ≥ 48 (§0 9.1)', async () => {
    for (const c of CASES) {
      await b9Render(c);
      const primary = screen.getByRole('button', { name: c.scanAgain ? SCAN_AGAIN : BACK_HOME });
      expect(b9MinHeight(primary)).toBeGreaterThanOrEqual(52);
      expect(b9MinHeight(screen.getByRole('button', { name: BACK_HOME }))).toBeGreaterThanOrEqual(48);
      expect(b9MinHeight(screen.getByRole('button', { name: CLOSE }))).toBeGreaterThanOrEqual(48);
      await screen.unmount();
    }
  });

  it('focus or announce, never both: §7 blocked h1 → focus once, not announced (no live region); "i" hidden (§0 9.4, 9.5)', async () => {
    for (const c of CASES) {
      a11y.clear();
      await b9Render(c);
      await b9Wait(600);
      expect(screen.getByRole('header', { name: c.h1 })).toBeOnTheScreen();
      expect(a11y.focused().filter((t) => t === c.h1)).toHaveLength(1);
      expect(a11y.focused()).toHaveLength(1);
      for (const text of [c.h1, c.body]) {
        const { calls, live } = b9AnnouncedOrLive(text, a11y.announced());
        expect(calls).toBe(0);
        expect(live).toBe(false);
      }
      b9GlyphsHidden();
      await screen.unmount();
    }
  });

  it('320 dp × 200 %: card and actions in a ScrollView, no fixed bottom bar (UX-AC-23)', async () => {
    b9SmallLargeFont();
    for (const c of CASES) {
      await b9Render(c);
      for (const text of [c.h1, c.body, BACK_HOME, ...(c.scanAgain ? [SCAN_AGAIN] : [])]) {
        const entry = b9TextEntries(text)[0];
        expect(entry).toBeDefined();
        expect(b9InScroll(entry!)).toBe(true);
      }
      b9NoFixedBar();
      await screen.unmount();
    }
  });
});
