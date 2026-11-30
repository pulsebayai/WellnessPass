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
