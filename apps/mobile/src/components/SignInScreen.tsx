import { normalizePhoneIN } from '@wp/domain';
import { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius } from '../lib/theme';

export type SignInResult =
  | { ok: true }
  | { ok: false; code: 'invalid' | 'locked' | 'rate_limited' | 'error'; retryAfterMin?: number };

type Props = { online: boolean; submit: (phoneE164: string, pin: string) => Promise<SignInResult> };

const message = (r: Extract<SignInResult, { ok: false }>) => {
  switch (r.code) {
    case 'invalid': return 'Phone or PIN is incorrect.';
    case 'locked': return `Too many attempts. Try again in ${r.retryAfterMin ?? 15} min or ask your center admin.`;
    case 'rate_limited': return 'Too many attempts. Please wait a minute and try again.';
    default: return 'Something went wrong. Try again.';
  }
};

export function SignInScreen({ online, submit }: Props) {
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const digits = phone.replace(/\D/g, '');
  const ready = digits.length >= 10 && /^\d{6}$/.test(pin) && online && !busy;

  async function onPress() {
    if (!ready || inFlight.current) return;
    const p = normalizePhoneIN(phone);
    if (!p.ok) { setError('Phone or PIN is incorrect.'); return; }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await submit(p.e164, pin);
      if (!r.ok) { setError(message(r)); setPin(''); }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <View style={s.screen}>
      {!online && <OfflineBannerInline />}
      <Text style={s.brand}>WELLNESS PASS</Text>
      <Text style={s.title} accessibilityRole="header">Sign in</Text>
      <Text style={s.label}>Phone number</Text>
      <View style={s.phoneRow}>
        <Text style={s.prefix} importantForAccessibility="no">+91</Text>
        <TextInput testID="phone-input" accessibilityLabel="Phone number" style={s.phoneInput} keyboardType="phone-pad" maxLength={14}
          value={phone} onChangeText={setPhone} editable={!busy} aria-disabled={busy} />
      </View>
      <Text style={s.label}>PIN</Text>
      <TextInput testID="pin-input" accessibilityLabel="PIN" style={s.input} keyboardType="number-pad" secureTextEntry maxLength={6}
        value={pin} onChangeText={(t) => setPin(t.replace(/\D/g, '').slice(0, 6))} editable={!busy} aria-disabled={busy} />
      {error && (
        <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text>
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
  error: { color: colors.danger, marginTop: 12, fontSize: 14, fontWeight: '600' },
  button: { marginTop: 24, minHeight: 52, borderRadius: radius.input, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
  banner: { backgroundColor: colors.lime, paddingVertical: 10, paddingHorizontal: 16, borderRadius: 12, marginBottom: 16 },
  bannerText: { color: colors.ink, fontWeight: '600' },
});
