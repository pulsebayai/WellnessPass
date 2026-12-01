// AC-1, AC-2 (shell by role), AC-5 (sign out); 02: AC-28, UX-AC-1, UX-AC-19, UX-AC-23 (sort).
// 02 step 14, approved test change #6: props move from `profile.app_role` to `displayName`, `mode`, `centers`;
// staff now sees their center names instead of "No center assigned".
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { HomeScreen } from './HomeScreen';

const CENTER = { id: 'c-a', name: 'E2E Center', location: null, role: 'staff' as const };
const CENTER_B = { id: 'c-b', name: 'E2E Center B', location: null, role: 'staff' as const };
const CARD = /, (Staff|Center admin), Active$/;

describe('HomeScreen', () => {
  it('member sees their name and the no-center empty state', async () => {
    await render(<HomeScreen displayName="E2E Member" mode="member" centers={[]} onSignOut={jest.fn()} />);
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    expect(screen.getByText('No center yet')).toBeOnTheScreen();
  });

  it('staff sees E2E Center', async () => {
    await render(<HomeScreen displayName="E2E Staff" mode="staff" centers={[CENTER]} onSignOut={jest.fn()} />);
    expect(screen.getByText('Hello, E2E Staff')).toBeOnTheScreen();
    expect(screen.getByText('Your centers')).toBeOnTheScreen();
    const card = screen.getByLabelText('E2E Center, Staff, Active');
    expect(within(card).getByText('E2E Center')).toBeOnTheScreen();
    expect(within(card).getByText(/Staff/)).toBeOnTheScreen();
    expect(within(card).getByText(/Active/)).toBeOnTheScreen();
    expect(screen.getByText(/Queues arrive soon/)).toBeOnTheScreen();
    expect(screen.queryByText('No center assigned')).toBeNull();
    expect(screen.queryByText('No center yet')).toBeNull();
    expect(screen.queryByText('Manage staff on the web console.')).toBeNull();
  });

  it('Sign out calls the handler', async () => {
    const onSignOut = jest.fn();
    await render(<HomeScreen displayName="E2E Member" mode="member" centers={[]} onSignOut={onSignOut} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('dev/staging builds show a Sentry test button (AC-15); other builds do not', async () => {
    const onTestError = jest.fn();
    await render(<HomeScreen displayName="E2E Member" mode="member" centers={[]} onSignOut={jest.fn()} onTestError={onTestError} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Send test error to Sentry' }));
    expect(onTestError).toHaveBeenCalledTimes(1);
  });

  it('no Sentry test button without a handler', async () => {
    await render(<HomeScreen displayName="E2E Member" mode="member" centers={[]} onSignOut={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Send test error to Sentry' })).toBeNull();
  });

  // ---- 02 step 14 additions ----

  it('centers sorted by name', async () => {
    await render(<HomeScreen displayName="E2E Staff B" mode="staff" centers={[CENTER_B, CENTER]} onSignOut={jest.fn()} />);
    const labels = screen.getAllByLabelText(CARD).map((el) => el.props.accessibilityLabel as string);
    expect(labels).toEqual(['E2E Center, Staff, Active', 'E2E Center B, Staff, Active']);
  });

  it('each card is one accessibility element "E2E Center, Staff, Active"', async () => {
    await render(<HomeScreen displayName="E2E Staff" mode="staff" centers={[CENTER]} onSignOut={jest.fn()} />);
    const cards = screen.getAllByLabelText(CARD);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.props.accessibilityLabel).toBe('E2E Center, Staff, Active');
    expect(cards[0]!.props.accessible).toBe(true);
    // Cards are not tappable (R3: no chooser in 02); Sign out is the only button.
    expect(cards[0]!.props.onPress).toBeUndefined();
    expect(screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string)).toEqual(['Sign out']);
  });

  it('center admin sees "Manage staff on the web console."', async () => {
    await render(
      <HomeScreen displayName="E2E Admin" mode="staff" centers={[{ ...CENTER, role: 'center_admin' as const }]} onSignOut={jest.fn()} />,
    );
    expect(screen.getByLabelText('E2E Center, Center admin, Active')).toBeOnTheScreen();
    expect(screen.getByText('Manage staff on the web console.')).toBeOnTheScreen();
  });

  it('Sign out ≥ 48 dp', async () => {
    await render(<HomeScreen displayName="E2E Staff" mode="staff" centers={[CENTER]} onSignOut={jest.fn()} />);
    const style = StyleSheet.flatten(screen.getByRole('button', { name: 'Sign out' }).props.style) ?? {};
    expect(Number(style.minHeight)).toBeGreaterThanOrEqual(48);
  });
});
