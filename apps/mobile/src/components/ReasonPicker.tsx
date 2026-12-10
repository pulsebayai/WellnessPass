import { isValidReason } from '@wp/domain';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius } from '../lib/theme';

type Props = {
  /** The reason: chip text or trimmed free text; '' when none. */
  value: string;
  onChange: (reason: string) => void;
  /** Show validation (the sheet sets it after a press with an invalid reason, or on `reason_required`). */
  error: boolean;
  /** Request in flight: chips and field locked. */
  disabled?: boolean;
};

// Shared reason picker (05 UX §4 Cancel layout + Validation, copy deck `cancel.*`): radiogroup "Reason" of 4 chips;
// "Other" shows a free-text "Reason" field. The picker chooses the error copy itself.
const PRESETS = ['Member left', 'Ordered by mistake', "Couldn't make the drink"] as const;
const OTHER = 'Other';
const CHOOSE = 'Choose a reason.';
const TOO_SHORT = 'Enter a reason (at least 3 characters).';

/** "! …" error line; the "!" glyph is skipped by TalkBack (Android: importantForAccessibility). */
function Problem({ text, live }: { text: string; live: boolean }) {
  return (
    <View style={s.errorRow} accessibilityLiveRegion={live ? 'polite' : undefined}>
      <Text style={s.errorIcon} importantForAccessibility="no">!</Text>
      <Text style={s.errorText}>{text}</Text>
    </View>
  );
}

export function ReasonPicker({ value, onChange, error, disabled = false }: Props) {
  const isPreset = (PRESETS as readonly string[]).includes(value);
  const [other, setOther] = useState(() => value !== '' && !isPreset);
  const [text, setText] = useState(() => (value !== '' && !isPreset ? value : ''));

  const choosePreset = (chip: string) => {
    if (disabled) return;
    setOther(false);
    onChange(chip);
  };
  const chooseOther = () => {
    if (disabled) return;
    setOther(true);
    onChange(text.trim());
  };
  const type = (t: string) => {
    setText(t);
    onChange(t.trim());
  };

  const showChoose = error && !other && !isPreset;
  const showShort = error && other && !isValidReason(text);

  const chips: Array<{ label: string; checked: boolean; onPress: () => void }> = [
    ...PRESETS.map((chip) => ({ label: chip, checked: !other && value === chip, onPress: () => choosePreset(chip) })),
    { label: OTHER, checked: other, onPress: chooseOther },
  ];

  return (
    <View>
      <View
        accessible
        accessibilityRole="radiogroup"
        accessibilityLabel="Reason"
        accessibilityHint={showChoose ? CHOOSE : undefined}
        style={s.group}
      >
        {chips.map((c) => (
          <Pressable
            key={c.label}
            accessibilityRole="radio"
            accessibilityLabel={c.label}
            accessibilityState={{ checked: c.checked, disabled }}
            onPress={c.onPress}
            style={[s.chip, c.checked && s.chipChecked]}
          >
            <Text style={s.chipText}>{c.label}</Text>
          </Pressable>
        ))}
      </View>
      {showChoose ? (
        <View style={s.error}>
          {/* The group's hint carries this error (04 F1), so the line is not a live region. */}
          <Problem text={CHOOSE} live={false} />
        </View>
      ) : null}
      {other ? (
        <View style={s.field}>
          <Text style={s.fieldLabel} importantForAccessibility="no" accessibilityElementsHidden>
            Reason
          </Text>
          <TextInput
            accessibilityLabel="Reason"
            value={text}
            onChangeText={type}
            editable={!disabled}
            maxLength={200}
            style={s.input}
          />
          {showShort ? (
            <View style={s.error}>
              <Problem text={TOO_SHORT} live />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  group: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 48, justifyContent: 'center', paddingHorizontal: 16, borderRadius: radius.input, borderWidth: 1,
    borderColor: colors.line, backgroundColor: colors.paper,
  },
  chipChecked: { borderColor: colors.green, borderWidth: 2, backgroundColor: colors.mint },
  chipText: { color: colors.ink, fontSize: 16, fontWeight: '600' },
  field: { marginTop: 16 },
  fieldLabel: { color: colors.ink, fontSize: 16, fontWeight: '600', marginBottom: 6 },
  input: {
    minHeight: 48, borderRadius: radius.input, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper,
    color: colors.ink, fontSize: 16, paddingHorizontal: 12,
  },
  error: { marginTop: 8 },
  errorRow: { flexDirection: 'row', gap: 8 },
  errorIcon: { color: colors.danger, fontWeight: '700' },
  errorText: { flex: 1, color: colors.danger, fontSize: 16, fontWeight: '600' },
});
