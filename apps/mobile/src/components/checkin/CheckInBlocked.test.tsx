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
