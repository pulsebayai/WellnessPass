import { errorCopy, isValidPin } from '@wp/domain';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius } from '../lib/theme';
import { webHiddenProps, webSubmitProps, webTextInputProps } from '../lib/webProps';
import { useWebTitle } from '../lib/useWebTitle';
import { OfflineBanner } from './OfflineBanner';
import type { SignInResult } from './SignInScreen';

export type ChangePin = (phoneE164: string, currentPin: string, newPin: string) => Promise<SignInResult>;

/** What the sign-in step shows after leaving this screen because of the server's answer (UX §5 / §10). */
export type SetPinExit = { message: string; kind: 'error' | 'info' };

type Props = {
  online: boolean;
  phoneE164: string;
  temporaryPin: string;
  changePin: ChangePin;
  /** "Back to sign in" / hardware back (no argument), or a status that returns to the sign-in step. */
  onBack: (exit?: SetPinExit) => void;
};

const TIMEOUT_MS = 15_000; // UX §5: a save that has not answered in 15 s counts as network lost
const MISMATCH = "PINs don't match.";
// Not an API code (spec §1): the PIN may already be saved when the outcome is unknown.
export const NETWORK_COPY = "We couldn't confirm your new PIN. Sign in with your new PIN; if that fails, use your temporary PIN.";
const NETWORK: SignInResult = { ok: false, code: 'network' };

// Android "Set a new PIN" (spec UX §5, states as web §1). The temporary PIN lives only in the parent's state.
export function SetPinScreen({ online, phoneE164, temporaryPin, changePin, onBack }: Props) {
  const [newPin, setNewPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [newError, setNewError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const newRef = useRef<ComponentRef<typeof TextInput>>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput>>(null);
  useWebTitle('Sign in · Wellness Pass');

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Hardware back = "Back to sign in" (ignored while saving, like the button).
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!inFlight.current) onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack]);

  const digitsOnly = (t: string) => t.replace(/\D/g, '').slice(0, 6);
  const ready = /^\d{6}$/.test(newPin) && /^\d{6}$/.test(confirm) && online && !busy;

  function refuseNew(message: string) {
    setNewPin('');
    setConfirm('');
    setNewError(message);
    newRef.current?.focus();
  }

  async function onSave() {
    if (!ready || inFlight.current) return;
    setAlert(null);
    setNewError(null);
    setConfirmError(null);
    // Client checks first (same order as web §1); the server checks again.
    if (!isValidPin(newPin)) { refuseNew(errorCopy('weak_pin', { surface: 'set_pin' })); return; }
    if (newPin === temporaryPin) { refuseNew(errorCopy('same_as_temporary', { surface: 'set_pin' })); return; }
    if (confirm !== newPin) {
      setConfirm('');
      setConfirmError(MISMATCH);
      confirmRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    // First answer wins: the server's, or network lost after 15 s (a late answer is then ignored).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<SignInResult>((resolve) => { timer = setTimeout(() => resolve(NETWORK), TIMEOUT_MS); });
    const answer = changePin(phoneE164, temporaryPin, newPin).catch((): SignInResult => NETWORK); // rejected = network lost
    const r = await Promise.race([answer, timeout]);
    clearTimeout(timer);
    if (mounted.current) finish(r);
  }

  function finish(r: SignInResult) {
    if (r.ok) return; // session stored: the app moves on to Loading → home; stay in "Saving…" until then
    inFlight.current = false;
    setBusy(false);
    switch (r.code) {
      case 'weak_pin':
      case 'same_as_temporary':
        refuseNew(errorCopy(r.code, { surface: 'set_pin' }));
        return;
      case 'invalid':
        onBack({ kind: 'error', message: errorCopy('invalid', { surface: 'sign_in' }) });
        return;
      case 'locked':
        onBack({ kind: 'error', message: errorCopy('locked', { surface: 'sign_in', retryAfterMin: r.retryAfterMin }) });
        return;
      case 'not_required':
        onBack({ kind: 'info', message: errorCopy('not_required', { surface: 'sign_in' }) });
        return;
      case 'network':
        onBack({ kind: 'error', message: NETWORK_COPY });
        return;
      case 'rate_limited':
        setAlert(errorCopy('rate_limited', { surface: 'set_pin' })); // values kept
        return;
      default:
        setAlert(errorCopy('error', { surface: 'set_pin' })); // values kept
    }
  }

  return (
    <View style={s.screen}>
      {!online && <OfflineBanner />}
      <Text style={s.brand}>WELLNESS PASS</Text>
      <Text style={s.title} accessibilityRole="header">Set a new PIN</Text>
      <Text style={s.body}>Welcome, this is your first sign-in. Choose a 6-digit PIN only you know.</Text>
      <Text style={s.rules}>6 digits. No repeated or sequential digits (like 111111 or 123456). Not your temporary PIN.</Text>

      <Text style={s.label}>New PIN</Text>
      <TextInput ref={newRef} testID="new-pin-input" accessibilityLabel="New PIN" style={s.input} keyboardType="number-pad"
        secureTextEntry maxLength={6} value={newPin} onChangeText={(t) => setNewPin(digitsOnly(t))}
        editable={!busy} aria-disabled={busy} {...webTextInputProps('pin')} {...webSubmitProps(onSave)} />
      {newError && <FieldError message={newError} />}

      <Text style={s.label}>Confirm new PIN</Text>
      <TextInput ref={confirmRef} testID="confirm-pin-input" accessibilityLabel="Confirm new PIN" style={s.input}
        keyboardType="number-pad" secureTextEntry maxLength={6} value={confirm} onChangeText={(t) => setConfirm(digitsOnly(t))}
        editable={!busy} aria-disabled={busy} {...webTextInputProps('pin')} {...webSubmitProps(onSave)} />
      {confirmError && <FieldError message={confirmError} />}

      {alert && <FieldError message={alert} />}

      <Pressable testID="save-pin-button" accessibilityRole="button" accessibilityLabel={busy ? 'Saving…' : 'Save PIN and continue'}
        accessibilityState={{ disabled: !ready, busy }} disabled={!ready} onPress={onSave}
        style={[s.button, !ready && s.buttonDisabled]}>
        {busy && <ActivityIndicator color={colors.paper} />}
        <Text style={s.buttonText}>{busy ? 'Saving…' : 'Save PIN and continue'}</Text>
      </Pressable>
      <Pressable testID="back-to-signin-button" accessibilityRole="button" accessibilityLabel="Back to sign in"
        accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => onBack()} style={s.secondary}>
        <Text style={s.secondaryText}>Back to sign in</Text>
      </Pressable>
    </View>
  );
}

/** Error line: "!" icon + text (never colour alone); the text is its own element. */
function FieldError({ message }: { message: string }) {
  return (
    <View style={s.errorRow}>
      <Text style={s.errorIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>!</Text>
      <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">{message}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream, padding: 24, justifyContent: 'center' },
  brand: { color: colors.green, fontWeight: '700', letterSpacing: 2, fontSize: 12 },
  title: { color: colors.ink, fontSize: 28, fontWeight: '600', marginBottom: 8, marginTop: 4 },
  body: { color: colors.ink, fontSize: 16, marginBottom: 8 },
  rules: { color: colors.muted, fontSize: 14, marginBottom: 8 },
  label: { color: colors.ink, fontSize: 14, fontWeight: '600', marginBottom: 6, marginTop: 12 },
  input: { height: 52, minHeight: 52, fontSize: 20, letterSpacing: 8, color: colors.ink, backgroundColor: colors.paper, borderColor: colors.line, borderWidth: 1, borderRadius: radius.input, paddingHorizontal: 12 },
  errorRow: { flexDirection: 'row', gap: 6, marginTop: 8 },
  errorIcon: { color: colors.danger, fontWeight: '700', fontSize: 14 },
  error: { flex: 1, color: colors.danger, fontSize: 14, fontWeight: '600' },
  button: { marginTop: 24, minHeight: 52, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
  secondary: { marginTop: 8, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { color: colors.green, fontWeight: '700', fontSize: 16 },
});
