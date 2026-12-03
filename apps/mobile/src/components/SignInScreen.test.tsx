// AC-3, AC-4, AC-9, AC-10 (UI states of the sign-in screen)
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SignInScreen, type SignInResult } from './SignInScreen';

const fill = async (phone = '9000000001', pin = '482915') => {
  await fireEvent.changeText(screen.getByLabelText('Phone number'), phone);
  await fireEvent.changeText(screen.getByLabelText('PIN'), pin);
};
const button = () => screen.getByRole('button', { name: /sign in|signing in/i });

describe('SignInScreen', () => {
  it('keeps Sign in disabled until 10 phone digits and a 6-digit PIN are entered', async () => {
    await render(<SignInScreen online submit={jest.fn()} />);
    expect(button()).toBeDisabled();
    await fill('90000', '482915');
    expect(button()).toBeDisabled();
    await fill('9000000001', '4829');
    expect(button()).toBeDisabled();
    await fill();
    expect(button()).toBeEnabled();
  });

  it('submits once, shows the submitting state and ignores a double tap', async () => {
    let resolve!: (r: SignInResult) => void;
    const submit = jest.fn(() => new Promise<SignInResult>((r) => (resolve = r)));
    await render(<SignInScreen online submit={submit} />);
    await fill();
    // fireEvent resolves with the handler's promise, which stays pending until we resolve it.
    const first = fireEvent.press(button());
    await new Promise((r) => setTimeout(r, 0));
    await fireEvent.press(button()); // disabled while submitting → handler not called
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith('+919000000001', '482915');
    expect(screen.getByText('Signing in…')).toBeOnTheScreen();
    expect(screen.getByLabelText('PIN')).toBeDisabled();
    resolve({ ok: true });
    await first;
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toBeOnTheScreen());
  });

  it('shows the generic invalid message as an alert and clears the PIN', async () => {
    const submit = jest.fn(async (): Promise<SignInResult> => ({ ok: false, code: 'invalid' }));
    await render(<SignInScreen online submit={submit} />);
    await fill();
    await fireEvent.press(button());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Phone or PIN is incorrect.'));
    expect(screen.getByLabelText('PIN')).toHaveDisplayValue('');
  });

  it('shows the locked card with minutes remaining', async () => {
    const submit = jest.fn(async (): Promise<SignInResult> => ({ ok: false, code: 'locked', retryAfterMin: 12 }));
    await render(<SignInScreen online submit={submit} />);
    await fill();
    await fireEvent.press(button());
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Too many attempts. Try again in 12 min or ask your center admin.'),
    );
  });

  it('shows a server error message', async () => {
    const submit = jest.fn(async (): Promise<SignInResult> => ({ ok: false, code: 'error' }));
    await render(<SignInScreen online submit={submit} />);
    await fill();
    await fireEvent.press(button());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.'));
  });

  it('offline: shows the banner, disables Sign in and sends nothing', async () => {
    const submit = jest.fn();
    await render(<SignInScreen online={false} submit={submit} />);
    await fill();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(button()).toBeDisabled();
    await fireEvent.press(button());
    expect(submit).not.toHaveBeenCalled();
  });

  it('rejects an invalid phone locally without calling the server', async () => {
    const submit = jest.fn();
    await render(<SignInScreen online submit={submit} />);
    await fill('5123456789', '482915');
    await fireEvent.press(button());
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Phone or PIN is incorrect.');
  });

  it('labels fields for TalkBack in order phone → PIN → Sign in', async () => {
    await render(<SignInScreen online submit={jest.fn()} />);
    const labelled = screen.getAllByLabelText(/Phone number|PIN/).map((n) => n.props.accessibilityLabel);
    expect(labelled).toEqual(['Phone number', 'PIN']);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeOnTheScreen();
  });

  // 02 step 30 (AC-29, UX-AC-7): added case; the 8 cases above are unchanged.
  it('pin_change_required → Set a new PIN', async () => {
    const submit = jest.fn(async () => ({ ok: false, code: 'pin_change_required' }) as unknown as SignInResult);
    await render(<SignInScreen online submit={submit} changePin={jest.fn()} />);
    await fill('9000000001', '739146');
    await fireEvent.press(button());
    expect(await screen.findByRole('header', { name: 'Set a new PIN' })).toBeOnTheScreen();
    expect(submit).toHaveBeenCalledWith('+919000000001', '739146');
    expect(screen.getByLabelText('New PIN')).toBeOnTheScreen();
    expect(screen.getByLabelText('Confirm new PIN')).toBeOnTheScreen();
    expect(screen.queryByText('Something went wrong. Try again.')).toBeNull();
    expect(screen.queryByText('Phone or PIN is incorrect.')).toBeNull();
  });
});
