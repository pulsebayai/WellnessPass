// 02 step 30 — Android forced PIN change (AC-29, UX-AC-7, UX-AC-19 labels/targets, UX-AC-20 offline).
// Spec UX §5 (states as web §1, copy §10). Contract used here:
//   <SetPinScreen online phoneE164 temporaryPin changePin onBack />
//     changePin(phoneE164, currentPin, newPin): Promise<SignInResult>  (auth.ts changePinAndSignIn)
//     onBack(): called by "Back to sign in" (status-driven returns are asserted through SignInScreen below)
//   <SignInScreen online submit changePin /> routes to SetPinScreen on pin_change_required and back again.
// Fixtures: +91 90000 00001 (test number), temporary PIN 739146, new PIN 593017 (both pass isValidPin).
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { SetPinScreen } from './SetPinScreen';
import { SignInScreen, type SignInResult } from './SignInScreen';

const PHONE = '+919000000001';
const TEMP = '739146';
const NEW = '593017';

const TITLE = 'Set a new PIN';
const BODY = 'Welcome, this is your first sign-in. Choose a 6-digit PIN only you know.';
const RULES = '6 digits. No repeated or sequential digits (like 111111 or 123456). Not your temporary PIN.';
const MISMATCH = "PINs don't match.";
const WEAK = 'Choose a less obvious PIN.';
const SAME = 'Choose a PIN different from your temporary PIN.';
const NETWORK = "We couldn't confirm your new PIN. Sign in with your new PIN; if that fails, use your temporary PIN.";
const NOT_REQUIRED = 'Your PIN is already set. Sign in with it.';
const INVALID = 'Phone or PIN is incorrect.';
const LOCKED_12 = 'Too many attempts. Try again in 12 min or ask your center admin.';
const RATE_LIMITED = 'Too many attempts. Please wait a minute and try again.';
const GENERIC = 'Something went wrong. Try again.';

type ChangePin = (phoneE164: string, currentPin: string, newPin: string) => Promise<SignInResult>;

const save = () => screen.getByRole('button', { name: /^(Save PIN and continue|Saving…)$/ });
const newPin = () => screen.getByLabelText('New PIN');
const confirmPin = () => screen.getByLabelText('Confirm new PIN');

async function enter(a: string, b: string) {
  await fireEvent.changeText(newPin(), a);
  await fireEvent.changeText(confirmPin(), b);
}

async function renderSetPin(changePin: jest.Mock, opts: { online?: boolean; onBack?: jest.Mock } = {}) {
  const onBack = opts.onBack ?? jest.fn();
  await render(
    <SetPinScreen online={opts.online ?? true} phoneE164={PHONE} temporaryPin={TEMP} changePin={changePin as ChangePin} onBack={onBack} />,
  );
  return { onBack };
}

/** Real routing: SignInScreen with a temporary PIN → pin_change_required → Set a new PIN. */
async function signInToSetPin(changePin: jest.Mock) {
  const submit = jest.fn(async (): Promise<SignInResult> => ({ ok: false, code: 'pin_change_required' } as unknown as SignInResult));
  await render(<SignInScreen online submit={submit} changePin={changePin as ChangePin} />);
  await fireEvent.changeText(screen.getByLabelText('Phone number'), '9000000001');
  await fireEvent.changeText(screen.getByLabelText('PIN'), TEMP);
  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByText(TITLE)).toBeOnTheScreen();
  expect(submit).toHaveBeenCalledWith(PHONE, TEMP);
}

/** Back on the sign-in step: its header and PIN field are shown, Set a new PIN is gone. */
async function expectSignInStep() {
  await waitFor(() => expect(screen.getByRole('header', { name: 'Sign in' })).toBeOnTheScreen());
  expect(screen.queryByText(TITLE)).toBeNull();
  expect(screen.getByLabelText('PIN')).toBeOnTheScreen();
}

function targetHeight(node: { props: { style?: unknown } }): number {
  const st = (StyleSheet.flatten(node.props.style as never) ?? {}) as { minHeight?: unknown; height?: unknown };
  const n = (v: unknown) => (typeof v === 'number' ? v : 0);
  return Math.max(n(st.minHeight), n(st.height));
}

afterEach(() => {
  jest.useRealTimers();
});

describe('SetPinScreen (UX §5)', () => {
  it('idle: title, body and rules; Save disabled until both fields have 6 digits', async () => {
    const changePin = jest.fn();
    await renderSetPin(changePin);
    expect(screen.getByRole('header', { name: TITLE })).toBeOnTheScreen();
    expect(screen.getByText(BODY)).toBeOnTheScreen();
    expect(screen.getByText(RULES)).toBeOnTheScreen();
    expect(save()).toBeDisabled();
    await enter(NEW, '');
    expect(save()).toBeDisabled();
    await enter(NEW, '5930');
    expect(save()).toBeDisabled();
    await enter(NEW, NEW);
    expect(save()).toBeEnabled();
    expect(changePin).not.toHaveBeenCalled();
  });

  it('mismatch: "PINs don\'t match.", Confirm cleared, New PIN kept, nothing sent', async () => {
    const changePin = jest.fn();
    await renderSetPin(changePin);
    await enter(NEW, '593018');
    await fireEvent.press(save());
    expect(await screen.findByText(MISMATCH)).toBeOnTheScreen();
    expect(confirmPin()).toHaveDisplayValue('');
    expect(newPin()).toHaveDisplayValue(NEW);
    expect(changePin).not.toHaveBeenCalled();
  });

  it('weak PIN (client check): "Choose a less obvious PIN.", both cleared, nothing sent', async () => {
    const changePin = jest.fn();
    await renderSetPin(changePin);
    await enter('123456', '123456');
    await fireEvent.press(save());
    expect(await screen.findByText(WEAK)).toBeOnTheScreen();
    expect(newPin()).toHaveDisplayValue('');
    expect(confirmPin()).toHaveDisplayValue('');
    expect(changePin).not.toHaveBeenCalled();
  });

  it('same as temporary (client check): its copy, both cleared, nothing sent', async () => {
    const changePin = jest.fn();
    await renderSetPin(changePin);
    await enter(TEMP, TEMP);
    await fireEvent.press(save());
    expect(await screen.findByText(SAME)).toBeOnTheScreen();
    expect(newPin()).toHaveDisplayValue('');
    expect(confirmPin()).toHaveDisplayValue('');
    expect(changePin).not.toHaveBeenCalled();
  });

  it.each([
    ['weak_pin', WEAK],
    ['same_as_temporary', SAME],
  ])('server %s (client check bypassed): same copy, both cleared, still on Set a new PIN', async (code, copy) => {
    const changePin = jest.fn(async () => ({ ok: false, code }) as unknown as SignInResult);
    await renderSetPin(changePin);
    await enter(NEW, NEW);
    await fireEvent.press(save());
    expect(await screen.findByText(copy)).toBeOnTheScreen();
    expect(changePin).toHaveBeenCalledWith(PHONE, TEMP, NEW);
    expect(newPin()).toHaveDisplayValue('');
    expect(confirmPin()).toHaveDisplayValue('');
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
  });

  it('saving: "Saving…", fields disabled; success does not go back to sign-in', async () => {
    let resolve!: (r: SignInResult) => void;
    const changePin = jest.fn(() => new Promise<SignInResult>((r) => (resolve = r)));
    const { onBack } = await renderSetPin(changePin);
    await enter(NEW, NEW);
    const pressed = fireEvent.press(save());
    await new Promise((r) => setTimeout(r, 0));
    expect(changePin).toHaveBeenCalledTimes(1);
    expect(changePin).toHaveBeenCalledWith(PHONE, TEMP, NEW);
    expect(screen.getByText('Saving…')).toBeOnTheScreen();
    expect(save()).toBeDisabled();
    expect(newPin()).toBeDisabled();
    expect(confirmPin()).toBeDisabled();
    resolve({ ok: true });
    await pressed;
    expect(onBack).not.toHaveBeenCalled();
    for (const copy of [MISMATCH, WEAK, SAME, NETWORK, GENERIC]) expect(screen.queryByText(copy)).toBeNull();
  });

  it('double tap submits once', async () => {
    let resolve!: (r: SignInResult) => void;
    const changePin = jest.fn(() => new Promise<SignInResult>((r) => (resolve = r)));
    await renderSetPin(changePin);
    await enter(NEW, NEW);
    // Same pattern as 01's SignInScreen case: the first press stays pending; overlapping act() calls are unsupported.
    const first = fireEvent.press(save());
    await new Promise((r) => setTimeout(r, 0));
    await fireEvent.press(save());
    await fireEvent.press(save());
    expect(changePin).toHaveBeenCalledTimes(1);
    resolve({ ok: true });
    await first;
    expect(changePin).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['rate_limited', RATE_LIMITED],
    ['error', GENERIC],
  ])('%s: §10 copy, values kept, can retry', async (code, copy) => {
    const changePin = jest.fn(async () => ({ ok: false, code }) as unknown as SignInResult);
    await renderSetPin(changePin);
    await enter(NEW, NEW);
    await fireEvent.press(save());
    expect(await screen.findByText(copy)).toBeOnTheScreen();
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
    expect(newPin()).toHaveDisplayValue(NEW);
    expect(confirmPin()).toHaveDisplayValue(NEW);
    expect(save()).toBeEnabled();
  });

  it('offline: "No connection" banner, Save disabled, nothing sent', async () => {
    const changePin = jest.fn();
    await renderSetPin(changePin, { online: false });
    await enter(NEW, NEW);
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(save()).toBeDisabled();
    await fireEvent.press(save());
    expect(changePin).not.toHaveBeenCalled();
  });

  it('"Back to sign in" calls onBack and sends nothing', async () => {
    const changePin = jest.fn();
    const { onBack } = await renderSetPin(changePin);
    await enter(NEW, NEW);
    await fireEvent.press(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(changePin).not.toHaveBeenCalled();
  });

  it('labels and order New PIN → Confirm new PIN → Save PIN and continue → Back to sign in; targets ≥ 48 dp', async () => {
    await renderSetPin(jest.fn());
    const fields = screen.getAllByLabelText(/^(New PIN|Confirm new PIN)$/);
    expect(fields.map((n) => n.props.accessibilityLabel)).toEqual(['New PIN', 'Confirm new PIN']);
    for (const f of fields) {
      expect(f.props.keyboardType).toBe('number-pad');
      expect(f.props.secureTextEntry).toBe(true);
      expect(f.props.maxLength).toBe(6);
    }
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((n) => n.props.accessibilityLabel)).toEqual(['Save PIN and continue', 'Back to sign in']);
    for (const node of [...fields, ...buttons]) {
      // minHeight/height on the labelled element itself (hitSlop does not count); label kept in the diff.
      const label = node.props.accessibilityLabel;
      expect({ label, atLeast48: targetHeight(node) >= 48 }).toEqual({ label, atLeast48: true });
    }
  });
});

describe('SignInScreen ↔ SetPinScreen routing (UX §5)', () => {
  it('"Back to sign in" returns to the sign-in step with the PIN cleared', async () => {
    const changePin = jest.fn();
    await signInToSetPin(changePin);
    await fireEvent.press(screen.getByRole('button', { name: 'Back to sign in' }));
    await expectSignInStep();
    expect(screen.getByLabelText('PIN')).toHaveDisplayValue('');
    expect(changePin).not.toHaveBeenCalled();
  });

  it('invalid → back to sign-in with "Phone or PIN is incorrect." and the PIN cleared', async () => {
    const changePin = jest.fn(async (): Promise<SignInResult> => ({ ok: false, code: 'invalid' }));
    await signInToSetPin(changePin);
    await enter(NEW, NEW);
    await fireEvent.press(save());
    await expectSignInStep();
    expect(screen.getByText(INVALID)).toBeOnTheScreen();
    expect(screen.getByLabelText('PIN')).toHaveDisplayValue('');
    expect(changePin).toHaveBeenCalledWith(PHONE, TEMP, NEW);
  });

  it('locked → back to sign-in with the locked message and minutes', async () => {
    const changePin = jest.fn(async (): Promise<SignInResult> => ({ ok: false, code: 'locked', retryAfterMin: 12 }));
    await signInToSetPin(changePin);
    await enter(NEW, NEW);
    await fireEvent.press(save());
    await expectSignInStep();
    expect(screen.getByText(LOCKED_12)).toBeOnTheScreen();
  });

  it('not_required → back to sign-in with "Your PIN is already set. Sign in with it."', async () => {
    const changePin = jest.fn(async () => ({ ok: false, code: 'not_required' }) as unknown as SignInResult);
    await signInToSetPin(changePin);
    await enter(NEW, NEW);
    await fireEvent.press(save());
    await expectSignInStep();
    expect(screen.getByText(NOT_REQUIRED)).toBeOnTheScreen();
  });

  it('network lost (changePin rejects) → back to sign-in with the network copy', async () => {
    const changePin = jest.fn(async (): Promise<SignInResult> => {
      throw new TypeError('Network request failed');
    });
    await signInToSetPin(changePin);
    await enter(NEW, NEW);
    await fireEvent.press(save());
    await expectSignInStep();
    expect(screen.getByText(NETWORK)).toBeOnTheScreen();
  });

  it('15 s timeout → sign-in with the network copy', async () => {
    const changePin = jest.fn(() => new Promise<SignInResult>(() => {})); // never answers
    await signInToSetPin(changePin);
    jest.useFakeTimers();
    await enter(NEW, NEW);
    // The press act() stays open until onSave settles, i.e. until the 15 s timeout here, so the clock is advanced
    // inside that scope rather than in a second act() (overlapping act() calls are unsupported, RNTL 14).
    const pressed = fireEvent.press(save());
    await jest.advanceTimersByTimeAsync(14_000);
    expect(changePin).toHaveBeenCalledTimes(1);
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
    expect(screen.getByText('Saving…')).toBeOnTheScreen();
    await jest.advanceTimersByTimeAsync(1_000);
    await pressed;
    await expectSignInStep();
    expect(screen.getByText(NETWORK)).toBeOnTheScreen();
  });
});

// 02 step 30 follow-up (added): changePinAndSignIn resolves {ok:false, code:'network'} when the outcome is unknown
// (fetch rejected/aborted, 200 without tokens, non-JSON body); the screen maps it like a rejection.
describe('SignInScreen ↔ SetPinScreen: network code (02 step 30 follow-up)', () => {
  it("changePin resolves code 'network' → back to sign-in with the network copy, never the generic error", async () => {
    const changePin = jest.fn(async () => ({ ok: false, code: 'network' }) as unknown as SignInResult);
    await signInToSetPin(changePin);
    await enter(NEW, NEW);
    await fireEvent.press(save());
    await expectSignInStep();
    expect(screen.getByText(NETWORK)).toBeOnTheScreen();
    expect(screen.queryByText(GENERIC)).toBeNull();
    expect(changePin).toHaveBeenCalledTimes(1);
  });
});
