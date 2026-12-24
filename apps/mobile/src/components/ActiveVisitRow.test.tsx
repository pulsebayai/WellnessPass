// 04 B8 — wallet "View your order" row (UX §1 Active visit row, R-4: one row, not a card; §12 `wallet.visitRow`;
// UX-AC-8 part).
// Contract (tester, B8): `ActiveVisitRow({ visit })` (components/ActiveVisitRow.tsx), `visit` = the member's active
// `my_visits` row at the wallet's selected center. One pressable row, `accessibilityRole="button"`, label
// "View your order, token 0 1 2", visible text "View your order · Token 012" + a chevron (glyph not read), ≥ 48 dp.
// No order states on the wallet. Press → the status screen for that center:
// `router.push({ pathname: '/visit', params: { centerId } })` (push or navigate; never replace: Back returns here).
jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return { useRouter: jest.fn(() => nav), useLocalSearchParams: jest.fn(() => ({})), router: nav };
});

import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { StyleSheet } from 'react-native';
import type { MyVisit } from '../lib/supabase';
import { ActiveVisitRow } from './ActiveVisitRow';

const nav = router as unknown as { push: jest.Mock; replace: jest.Mock; navigate: jest.Mock };
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const VISIT_A: MyVisit = {
  visit_id: '22222222-0000-4000-8000-000000000001',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  token_no: 12,
  service_day: '2026-12-07',
  status: 'active',
  accepted_at: '2026-12-07T05:10:00.000+00:00',
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Hot',
  surprise: false,
  shake_state: 'locked',
  shake_label: 'Vanilla',
};

/** Navigations that put the status screen for `centerId` on top of the wallet. */
const toStatus = (centerId: string) =>
  [...nav.push.mock.calls, ...nav.navigate.mock.calls].filter(([to]) => {
    const t = to as { pathname?: string; params?: { centerId?: string } };
    return t?.pathname === '/visit' && t.params?.centerId === centerId;
  });

beforeEach(() => jest.clearAllMocks());

describe('ActiveVisitRow', () => {
  it('label "View your order, token …", ≥ 48 dp, role button → status', async () => {
    await render(<ActiveVisitRow visit={VISIT_A} />);
    const row = screen.getByRole('button', { name: 'View your order, token 0 1 2' });
    expect(screen.getByText('View your order · Token 012')).toBeOnTheScreen();
    expect(Number((StyleSheet.flatten(row.props.style) ?? {}).minHeight)).toBeGreaterThanOrEqual(48);
    // No order state on the wallet row (R-4).
    expect(screen.queryByText(/In queue|Waiting for tea|Being prepared|Ready, Collect!!|Ready|Enjoy your tea|Served|Done/)).toBeNull();

    await fireEvent.press(row);
    expect(toStatus(CENTER_A)).toHaveLength(1);
    expect(nav.replace).not.toHaveBeenCalled();

    // 4-digit tokens after 999 (formatToken), digit by digit for TalkBack.
    await render(<ActiveVisitRow visit={{ ...VISIT_A, token_no: 1234 }} />);
    expect(screen.getByRole('button', { name: 'View your order, token 1 2 3 4' })).toBeOnTheScreen();
    expect(screen.getByText('View your order · Token 1234')).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9 — accessibility pass (spec UX §0 "Accessibility mechanics for B9" items 1, 4; UX-AC-22). Additions only.
// Contract (tester, B9): the row is one ≥ 48 dp button stop; its visible text is not a separate stop (grouped in the
// button) and the chevron glyph is hidden from TalkBack.
// ---------------------------------------------------------------------------------------------
describe('ActiveVisitRow — accessibility (B9)', () => {
  it('targets: one ≥ 48 dp button stop; text grouped, chevron hidden (§0 9.1, 9.4)', async () => {
    await render(<ActiveVisitRow visit={VISIT_A} />);
    const row = screen.getByRole('button', { name: 'View your order, token 0 1 2' });
    expect(row.props.accessible).toBe(true);
    expect(Number((StyleSheet.flatten(row.props.style) ?? {}).minHeight)).toBeGreaterThanOrEqual(48);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    const chevron = screen.getByText('›', { includeHiddenElements: true });
    expect(chevron.props.importantForAccessibility === 'no' || chevron.props.accessibilityElementsHidden === true).toBe(true);
    expect(screen.queryByText('›')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B10b — single navigation (B11 reviewer I-2; plan B10b, P-10). Additions only. Contract: the row pushes through
// `useNavGuard()` (lib/navGuard); rendered alone it owns one guard, so a second tap before the wallet is left pushes
// nothing more.
// ---------------------------------------------------------------------------------------------
describe('ActiveVisitRow — single navigation (B10b, I-2)', () => {
  it('double tap row → one push to /visit', async () => {
    await render(<ActiveVisitRow visit={VISIT_A} />);
    const row = screen.getByRole('button', { name: 'View your order, token 0 1 2' });
    await fireEvent.press(row);
    await fireEvent.press(row);
    expect(toStatus(CENTER_A)).toHaveLength(1);
    expect(nav.push.mock.calls.length + nav.navigate.mock.calls.length).toBe(1);
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// 05 B6 (spec AC-32, AC-14 lazy close; #10 C-1): `my_visits` gains `is_current_day`. An `active` visit with
// `is_current_day = false` (an earlier service day, not yet closed) is treated as ended: no "View your order" row.
// `is_current_day` true (or a 04 row without the field) keeps the row. Additions only.
// ---------------------------------------------------------------------------------------------
describe('ActiveVisitRow — earlier service day (05 B6)', () => {
  it('is_current_day false → no row (nothing rendered, no button); true → the row', async () => {
    const stale = { ...VISIT_A, end_reason: null, ended_at: null, is_current_day: false, refunded: false } as MyVisit;
    const view = await render(<ActiveVisitRow visit={stale} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/View your order/, { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByLabelText(/View your order/, { includeHiddenElements: true })).toBeNull();
    await view.unmount();

    const today = { ...stale, is_current_day: true } as MyVisit;
    await render(<ActiveVisitRow visit={today} />);
    expect(screen.getByRole('button', { name: 'View your order, token 0 1 2' })).toBeOnTheScreen();
    expect(nav.push).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// 11 A8 (spec "11-A compatibility strings"; E-16 ActiveVisitRow compat): a visit whose tea or shake is `ready` still
// shows only the row (R-4: no order state on the wallet, "Ready, Collect!!" included). Additions only.
// ---------------------------------------------------------------------------------------------
describe('ActiveVisitRow — 11 A8 ready visit', () => {
  it.each([
    [{ tea_state: 'ready' }],
    [{ tea_state: 'completed', shake_state: 'ready' }],
  ] as const)('%o → the row only, no state text', async (over) => {
    await render(<ActiveVisitRow visit={{ ...VISIT_A, ...over } as MyVisit} />);
    expect(screen.getByRole('button', { name: 'View your order, token 0 1 2' })).toBeOnTheScreen();
    expect(screen.queryByText(/Ready, Collect!!|Ready|Collect your/, { includeHiddenElements: true })).toBeNull();
  });
});
