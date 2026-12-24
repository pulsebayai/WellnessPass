// 14-B B2 (batch W-STAFF; architect ruling R21; ux §0.4 "Refresh without pull-to-refresh", §4; plan-14B "Files that
// change" components/web/WebQueueBar): the web half of the Queue's second header row, loaded by its explicit `.web`
// path (jest-expo resolves native). B2 contract:
//   - `WebQueueBar({ onRefresh, onSignOut })` renders one row holding the shared `WebRefreshButton` with the label
//     "Refresh queue" (visible text "Refresh", testID `web-refresh-button`, ≥ 48 dp);
//   - pressing it calls `onRefresh` exactly once per press, with no argument use; nothing else is pressable;
//   - without `onSignOut` there is no Sign out (`queue-signout-button` is B4's, only when `onSignOut` is given).
// `./WebRefreshButton` is mapped to its real `.web` sibling (so the row is the shipped composition) and expo-router's
// `useIsFocused` is mocked true (the Queue's home route is focused).
jest.mock('expo-router', () => ({ useIsFocused: jest.fn(() => true) }));
jest.mock('./WebRefreshButton', () => jest.requireActual('./WebRefreshButton.web'));

import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules-free explicit `.web` load */

type Bar = (p: { onRefresh: () => void; onSignOut?: () => void }) => unknown;
const loadWeb = () => require('./WebQueueBar.web') as { WebQueueBar: Bar };

beforeEach(() => {
  jest.clearAllMocks();
});

describe('14-B B2 WebQueueBar.web — the Queue Refresh row (R21, ux §0.4)', () => {
  it('exports exactly WebQueueBar', () => {
    const mod = loadWeb() as unknown as Record<string, unknown>;
    expect(Object.keys(mod).filter((k) => k !== '__esModule')).toEqual(['WebQueueBar']);
  });

  it('renders one "Refresh" button named "Refresh queue" (web-refresh-button, ≥ 48 dp) and no Sign out without onSignOut', async () => {
    const { WebQueueBar } = loadWeb();
    const view = await render(createElement(WebQueueBar as never, { onRefresh: jest.fn() }));
    const buttons = screen.getAllByTestId('web-refresh-button');
    expect(buttons).toHaveLength(1);
    const b = buttons[0]!;
    expect(b.props.accessibilityLabel).toBe('Refresh queue');
    expect(b.props.accessibilityRole).toBe('button');
    expect(screen.getByText('Refresh')).toBeTruthy();
    const st = StyleSheet.flatten(b.props.style) as { minHeight?: number; minWidth?: number };
    expect(st.minHeight ?? 0).toBeGreaterThanOrEqual(48);
    expect(screen.queryByTestId('queue-signout-button')).toBeNull();
    expect(screen.queryByText('Sign out')).toBeNull();
    await view.unmount();
  });

  it('each press calls onRefresh exactly once', async () => {
    const { WebQueueBar } = loadWeb();
    const onRefresh = jest.fn();
    const view = await render(createElement(WebQueueBar as never, { onRefresh }));
    fireEvent.press(screen.getByTestId('web-refresh-button'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByTestId('web-refresh-button'));
    expect(onRefresh).toHaveBeenCalledTimes(2);
    await view.unmount();
  });
});
