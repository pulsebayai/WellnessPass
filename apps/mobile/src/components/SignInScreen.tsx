import { errorCopy, normalizePhoneIN } from '@wp/domain';
import { type ComponentRef, useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius } from '../lib/theme';
import { webHiddenProps, webSubmitProps, webTextInputProps } from '../lib/webProps';
import { useWebRefocus } from '../lib/useWebRefocus';
import { useWebTitle } from '../lib/useWebTitle';
import { SetPinScreen, type ChangePin, type SetPinExit } from './SetPinScreen';

export type SignInResult =
  | { ok: true }
  | {
      ok: false;
      // 'network' = outcome unknown (pin-change may have saved the PIN); not an API code.
      code: 'invalid' | 'locked' | 'rate_limited' | 'error' | 'pin_change_required' | 'weak_pin' | 'same_as_temporary' | 'not_required' | 'network';
      retryAfterMin?: number;
    };

type Props = {
  online: boolean;
  submit: (phoneE164: string, pin: string) => Promise<SignInResult>;
  /** 02: forced PIN change (auth.ts changePinAndSignIn); without it a temporary PIN shows the generic error. */
  changePin?: ChangePin;
  /** Polite info line above the form on the sign-in step (e.g. "Your access changed. Please sign in again."). */
  info?: string | null;
};

const message = (r: Extract<SignInResult, { ok: false }>) =>
  r.code === 'invalid' || r.code === 'locked' || r.code === 'rate_limited'
    ? errorCopy(r.code, { surface: 'sign_in', retryAfterMin: r.retryAfterMin })
    : errorCopy('error', { surface: 'sign_in' });

export function SignInScreen({ online, submit, changePin, info }: Props) {
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pinErrorSeq, setPinErrorSeq] = useState(0);
  // Temporary PIN for "Set a new PIN": component state only, cleared on back (and gone on unmount).
  const [pending, setPending] = useState<{ phoneE164: string; temporaryPin: string } | null>(null);
  const inFlight = useRef(false);
  const pinRef = useRef<ComponentRef<typeof TextInput>>(null);

  const backToSignIn = useCallback((exit?: SetPinExit) => {
    setPending(null);
    setPin('');
    setError(exit?.kind === 'error' ? exit.message : null);
    setNotice(exit?.kind === 'info' ? exit.message : null);
  }, []);

  const digits = phone.replace(/\D/g, '');
  const ready = digits.length >= 10 && /^\d{6}$/.test(pin) && online && !busy;

  async function onPress() {
    if (!ready || inFlight.current) return;
    const p = normalizePhoneIN(phone);
    if (!p.ok) { setError('Phone or PIN is incorrect.'); return; }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await submit(p.e164, pin);
      if (!r.ok && r.code === 'pin_change_required' && changePin) {
        setPending({ phoneE164: p.e164, temporaryPin: pin });
        setPin('');
      } else if (!r.ok) {
        setError(message(r));
        setPin('');
        if (r.code === 'invalid' || r.code === 'locked' || r.code === 'rate_limited') setPinErrorSeq((n) => n + 1);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  useWebTitle('Sign in · Wellness Pass');
  useWebRefocus(pinRef, pinErrorSeq);

  if (pending && changePin) {
    return (
      <SetPinScreen online={online} phoneE164={pending.phoneE164} temporaryPin={pending.temporaryPin}
        changePin={changePin} onBack={backToSignIn} />
    );
  }

  const infoLine = notice ?? (error ? null : info);
  return (
    <View style={s.screen}>
      {!online && <OfflineBannerInline />}
      {infoLine && (
        <View style={s.info} accessibilityLiveRegion="polite">
          <Text style={s.infoIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>i</Text>
          <Text testID="signin-info" style={s.infoText}>{infoLine}</Text>
        </View>
      )}
      <Text style={s.brand}>WELLNESS PASS</Text>
      <Text style={s.title} accessibilityRole="header">Sign in</Text>
      <Text style={s.label}>Phone number</Text>
      <View style={s.phoneRow}>
        <Text style={s.prefix} importantForAccessibility="no">+91</Text>
        <TextInput testID="phone-input" accessibilityLabel="Phone number" style={s.phoneInput} keyboardType="phone-pad" maxLength={14}
          value={phone} onChangeText={setPhone} editable={!busy} aria-disabled={busy}
          {...webTextInputProps('phone')} {...webSubmitProps(onPress)} />
      </View>
      <Text style={s.label}>PIN</Text>
      <TextInput ref={pinRef} testID="pin-input" accessibilityLabel="PIN" style={s.input} keyboardType="number-pad" secureTextEntry maxLength={6}
        value={pin} onChangeText={(t) => setPin(t.replace(/\D/g, '').slice(0, 6))} editable={!busy} aria-disabled={busy}
        {...webTextInputProps('pin')} {...webSubmitProps(onPress)} />
      {error && (
        <View style={s.errorRow}>
          <Text style={s.errorIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>!</Text>
          <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text>
        </View>
      )}
      <Pressable testID="signin-button" accessibilityRole="button" accessibilityLabel={busy ? 'Signing in…' : 'Sign in'}
        accessibilityState={{ disabled: !ready, busy }} disabled={!ready} onPress={onPress}
        style={[s.button, !ready && s.buttonDisabled]}>
        {busy && <ActivityIndicator color={colors.paper} />}
        <Text style={s.buttonText}>{busy ? 'Signing in…' : 'Sign in'}</Text>
      </Pressable>
    </View>
  );
}

function OfflineBannerInline() {
  // Inline to keep the sign-in screen self-contained; same pattern as OfflineBanner.
  return (
    <View style={s.banner} accessibilityLiveRegion="polite">
      <Text style={s.bannerText}>No connection</Text>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream, padding: 24, justifyContent: 'center' },
  brand: { color: colors.green, fontWeight: '700', letterSpacing: 2, fontSize: 12 },
  title: { color: colors.ink, fontSize: 28, fontWeight: '600', marginBottom: 24, marginTop: 4 },
  label: { color: colors.ink, fontSize: 14, fontWeight: '600', marginBottom: 6, marginTop: 12 },
  phoneRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.paper, borderColor: colors.line, borderWidth: 1, borderRadius: radius.input },
  prefix: { paddingHorizontal: 12, color: colors.muted, fontSize: 16 },
  phoneInput: { flex: 1, minHeight: 52, fontSize: 16, color: colors.ink },
  input: { minHeight: 52, fontSize: 20, letterSpacing: 8, color: colors.ink, backgroundColor: colors.paper, borderColor: colors.line, borderWidth: 1, borderRadius: radius.input, paddingHorizontal: 12 },
  errorRow: { flexDirection: 'row', gap: 6, marginTop: 12 },
  errorIcon: { color: colors.danger, fontWeight: '700', fontSize: 14 },
  error: { flex: 1, color: colors.danger, fontSize: 14, fontWeight: '600' },
  info: { flexDirection: 'row', gap: 8, backgroundColor: colors.mint, padding: 16, borderRadius: 12, marginBottom: 16 },
  infoIcon: { color: colors.ink, fontWeight: '700' },
  infoText: { flex: 1, color: colors.ink, fontSize: 16 },
  button: { marginTop: 24, minHeight: 52, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
  banner: { backgroundColor: colors.lime, paddingVertical: 10, paddingHorizontal: 16, borderRadius: 12, marginBottom: 16 },
  bannerText: { color: colors.ink, fontWeight: '600' },
});
