// AC-1, AC-2 (shell by role), AC-5 (sign out)
import { fireEvent, render, screen } from '@testing-library/react-native';
import { HomeScreen } from './HomeScreen';

describe('HomeScreen', () => {
  it('member sees their name and the no-center empty state', async () => {
    await render(<HomeScreen profile={{ display_name: 'E2E Member', app_role: 'member' }} onSignOut={jest.fn()} />);
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    expect(screen.getByText('No center yet')).toBeOnTheScreen();
  });

  it('staff sees the staff shell', async () => {
    await render(<HomeScreen profile={{ display_name: 'E2E Staff', app_role: 'staff' }} onSignOut={jest.fn()} />);
    expect(screen.getByText('No center assigned')).toBeOnTheScreen();
    expect(screen.queryByText('No center yet')).toBeNull();
  });

  it('Sign out calls the handler', async () => {
    const onSignOut = jest.fn();
    await render(<HomeScreen profile={{ display_name: 'E2E Member', app_role: 'member' }} onSignOut={onSignOut} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('dev/staging builds show a Sentry test button (AC-15); other builds do not', async () => {
    const onTestError = jest.fn();
    await render(<HomeScreen profile={{ display_name: 'E2E Member', app_role: 'member' }} onSignOut={jest.fn()} onTestError={onTestError} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Send test error to Sentry' }));
    expect(onTestError).toHaveBeenCalledTimes(1);
  });

  it('no Sentry test button without a handler', async () => {
    await render(<HomeScreen profile={{ display_name: 'E2E Member', app_role: 'member' }} onSignOut={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Send test error to Sentry' })).toBeNull();
  });
});
