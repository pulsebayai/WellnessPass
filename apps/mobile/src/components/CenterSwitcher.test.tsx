// 03 B4 — Android center switcher (UX §9b; UX-AC-24 jx, UX-AC-31; PRD §13.3/13.4 no side-by-side balances).
// Contract (tester, M1): `CenterSwitcher({ visible, memberships, selectedCenterId, onSelect, onClose, focusRef })`
// is a full-screen RN `Modal` ("Choose a center"); hardware back = `onRequestClose` = Close. Choosing a row calls
// `onSelect(centerId)`, announces "Showing <center>." and moves accessibility focus to `focusRef` (the wallet's
// center name) with `AccessibilityInfo.sendAccessibilityEvent(node, 'focus')` or `setAccessibilityFocus`.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { createRef, type ComponentRef } from 'react';
import { AccessibilityInfo, StyleSheet, Text } from 'react-native';
import { CenterSwitcher } from './CenterSwitcher';

type Props = Parameters<typeof CenterSwitcher>[0];
type Membership = Props['memberships'][number];

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const A: Membership = {
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance: 10,
};
const B: Membership = {
  membership_id: 'bbbbbbbb-0000-4000-8000-0000000000b1',
  center_id: CENTER_B,
  center_name: 'E2E Center B',
  center_location: 'E2E Test Street',
  status: 'paused',
  balance: 5,
};

const INTRO = "Each center keeps its own credits. Switching shows that center's balance and history. Nothing moves between centers.";

async function renderSwitcher(over: Partial<Props> = {}) {
  const props: Props = {
    visible: true,
    memberships: [A, B],
    selectedCenterId: CENTER_A,
    onSelect: jest.fn(),
    onClose: jest.fn(),
    focusRef: createRef<ComponentRef<typeof Text>>(),
    ...over,
  };
  await render(<CenterSwitcher {...props} />);
  return props;
}

// Text content of one host Text node (string children only; nested Text nodes are queried separately).
const textOf = (t: { children: unknown[] }) => t.children.filter((c) => typeof c === 'string').join('');
const minHeight = (el: { props: { style?: unknown } }) =>
  Number((StyleSheet.flatten(el.props.style as never) ?? {}).minHeight);

describe('CenterSwitcher', () => {
  it('names + status, no balances', async () => {
    await renderSwitcher();
    expect(screen.getByText('Choose a center')).toBeOnTheScreen();
    expect(screen.getByText(INTRO)).toBeOnTheScreen();
    expect(screen.getByText('E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('E2E Center B')).toBeOnTheScreen();
    expect(screen.getByText('E2E Test Street')).toBeOnTheScreen();
    // Status is text + icon (UX-AC-31).
    expect(screen.getByText(/Active/)).toBeOnTheScreen();
    expect(screen.getByText(/Paused/)).toBeOnTheScreen();
    const tree = JSON.stringify(screen.toJSON());
    expect(tree).toContain('●');
    expect(tree).toContain('‖');
    // No balances anywhere in the chooser (neither visible nor in a label).
    expect(screen.queryByText('10')).toBeNull();
    expect(screen.queryByText('5')).toBeNull();
    // Owner change #16 (5 Dec): the no-balance words are checked on the center rows, not the whole screen,
    // because the spec intro itself says "Switching shows that center's balance and history".
    for (const r of screen.getAllByRole('radio')) {
      const rowText = within(r).queryAllByText(/./).map((t) => textOf(t)).join(' ');
      expect(rowText).toMatch(/E2E Center/); // the row text was actually collected
      expect(rowText).not.toMatch(/\b(10|5)\b|shakes? left|credits? left|balance|shake/i);
      expect(String(r.props.accessibilityLabel ?? '')).not.toMatch(/\b(10|5)\b|shake|balance/i);
    }
  });

  it('radio role + checked', async () => {
    await renderSwitcher();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    const checked = screen.getByRole('radio', { checked: true });
    const unchecked = screen.getByRole('radio', { checked: false });
    expect(within(checked).getByText('E2E Center')).toBeOnTheScreen();
    expect(within(unchecked).getByText('E2E Center B')).toBeOnTheScreen();
    expect(checked.props.accessibilityState?.checked).toBe(true);
    expect(unchecked.props.accessibilityState?.checked).toBe(false);
  });

  it('rows ≥ 56 dp', async () => {
    await renderSwitcher();
    for (const r of screen.getAllByRole('radio')) expect(minHeight(r)).toBeGreaterThanOrEqual(56);
  });

  it('Close/back', async () => {
    const props = await renderSwitcher();
    const close = screen.getByRole('button', { name: 'Close' });
    expect(minHeight(close)).toBeGreaterThanOrEqual(48);
    await fireEvent.press(close);
    expect(props.onClose).toHaveBeenCalledTimes(1);

    // Hardware back on Android = the Modal's onRequestClose = Close.
    let node = screen.getByText('Choose a center').parent;
    while (node && node.type !== 'Modal') node = node.parent;
    expect(node).not.toBeNull();
    await fireEvent(node!, 'requestClose');
    expect(props.onClose).toHaveBeenCalledTimes(2);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('choose → onSelect(centerId), announces Showing E2E Center B., focus call', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const announceOpts = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
      .mockImplementation(() => undefined);
    const sendEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
    const setFocus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
    try {
      const focusRef = createRef<ComponentRef<typeof Text>>();
      const onSelect = jest.fn();
      const onClose = jest.fn();
      await render(
        <>
          <Text ref={focusRef}>Wallet center name</Text>
          <CenterSwitcher
            visible
            memberships={[A, B]}
            selectedCenterId={CENTER_A}
            onSelect={onSelect}
            onClose={onClose}
            focusRef={focusRef}
          />
        </>,
      );
      await fireEvent.press(screen.getByRole('radio', { checked: false }));
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(CENTER_B);

      const announced = () => [...announce.mock.calls, ...announceOpts.mock.calls].map((c) => c[0]);
      await waitFor(() => expect(announced()).toContain('Showing E2E Center B.'));
      await waitFor(() => {
        const focusedByEvent = sendEvent.mock.calls.some(([target, type]) => type === 'focus' && target === focusRef.current);
        expect(focusedByEvent || setFocus.mock.calls.length > 0).toBe(true);
      });
    } finally {
      announce.mockRestore();
      announceOpts.mockRestore();
      sendEvent.mockRestore();
      setFocus.mockRestore();
    }
  });
});
