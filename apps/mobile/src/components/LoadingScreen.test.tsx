// Review B5/B6: the launch screen must never be a dead end (offline, profile load failure).
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LoadingScreen } from './LoadingScreen';

describe('LoadingScreen', () => {
  it('shows a spinner while loading', async () => {
    await render(<LoadingScreen online state="loading" onRetry={jest.fn()} onSignOut={jest.fn()} />);
    expect(screen.getByLabelText('Loading')).toBeOnTheScreen();
  });

  it('offline: shows the No connection banner and a way out', async () => {
    const onSignOut = jest.fn();
    await render(<LoadingScreen online={false} state="loading" onRetry={jest.fn()} onSignOut={onSignOut} />);
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('error: explains, offers Try again and Sign out', async () => {
    const onRetry = jest.fn();
    await render(<LoadingScreen online state="error" onRetry={onRetry} onSignOut={jest.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't load your account.");
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------------------------
// 03 B6 (UX-AC-28; owner option A, 5 Dec; deviation B6 (c)). Additions only; the cases above are unchanged.
// A first load that fails while offline (no account read yet, so the role is unknown) shows everyone the wallet's
// offline card: banner, the "your center" fallback text, Try again and Sign out, and not the 02 account error.
// A first-load failure while online keeps the 02 "We couldn't load your account."
// ---------------------------------------------------------------------------------------------
const B6_OFFLINE_CARD = "You're offline. Your credits at your center show again when you're back online.";
const B6_ACCOUNT_ERROR = "We couldn't load your account.";

describe('LoadingScreen — 03 B6 cold-start offline card', () => {
  it('error while offline: offline card with the exact copy, banner, Try again, Sign out; no account error', async () => {
    const onRetry = jest.fn();
    const onSignOut = jest.fn();
    await render(<LoadingScreen online={false} state="error" onRetry={onRetry} onSignOut={onSignOut} />);
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByText(B6_OFFLINE_CARD)).toBeOnTheScreen();
    expect(screen.queryByText(B6_ACCOUNT_ERROR)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByLabelText('Loading')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('signout-button')).toBeOnTheScreen();
  });

  it('error while online: still the 02 account error, no offline card, no banner', async () => {
    await render(<LoadingScreen online state="error" onRetry={jest.fn()} onSignOut={jest.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(B6_ACCOUNT_ERROR);
    expect(screen.queryByText(B6_OFFLINE_CARD)).toBeNull();
    expect(screen.queryByText('No connection')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
  });
});
