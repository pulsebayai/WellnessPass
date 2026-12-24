import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../lib/theme';
import { webHiddenProps, webRadioProps } from '../lib/webProps';

type Props = {
  /** Visible text. */
  label: string;
  /** Optional muted line under the label (e.g. "We pick a flavor for you"). */
  sub?: string;
  /** Spoken name; defaults to `label`. */
  accessibilityLabel?: string;
  checked: boolean;
  disabled: boolean;
  onPress: () => void;
  /** `tile` (≥ 56 dp, grid) or `segment` (≥ 48 dp, row). */
  variant?: 'tile' | 'segment';
  /** One column (small width / large font) → full width. */
  fullWidth?: boolean;
  /** Web keyboard and checked state for this option (14 S12, R15/R16); native ignores it. */
  radio: Parameters<typeof webRadioProps>[0];
};

// Radio tile (04 UX §5): selected = 2 dp green border + mint fill + "✓" glyph + `accessibilityState.checked`, never
// colour alone. The glyph is hidden from TalkBack (the checked state is announced).
export function ChoiceTile({ label, sub, accessibilityLabel, checked, disabled, onPress, variant = 'tile', fullWidth, radio }: Props) {
  // Locked (F3, ui-reference "Disabled"): `line` fill and border, ink text, no opacity fade; a checked tile keeps its look.
  const locked = disabled && !checked;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => {
        if (!disabled) onPress();
      }}
      style={[
        s.base,
        variant === 'segment' ? s.segment : s.tile,
        fullWidth ? s.full : variant === 'tile' ? s.half : null,
        checked ? s.checked : null,
        locked ? s.locked : null,
      ]}
      {...webRadioProps(radio)}
    >
      <View style={s.row}>
        {checked ? (
          <Text style={s.glyph} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>
            ✓
          </Text>
        ) : null}
        <Text style={s.label}>{label}</Text>
      </View>
      {sub ? <Text style={[s.sub, locked ? s.lockedSub : null]}>{sub}</Text> : null}
    </Pressable>
  );
}

const s = StyleSheet.create({
  base: {
    borderRadius: radius.input,
    borderWidth: 2,
    borderColor: colors.line,
    backgroundColor: colors.paper,
    paddingHorizontal: 12,
    paddingVertical: 10,
    justifyContent: 'center',
  },
  tile: { minHeight: 56 },
  segment: { minHeight: 48, flexGrow: 1, flexBasis: 0, alignItems: 'center' },
  half: { flexBasis: '47%', flexGrow: 1 },
  full: { alignSelf: 'stretch', flexBasis: '100%' },
  checked: { borderColor: colors.green, backgroundColor: colors.mint },
  locked: { backgroundColor: colors.line, borderColor: colors.line },
  lockedSub: { color: colors.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  glyph: { color: colors.green, fontWeight: '700', fontSize: 16 },
  label: { flexShrink: 1, color: colors.ink, fontSize: 16, fontWeight: '600' },
  sub: { color: colors.muted, fontSize: 14, marginTop: 2 },
});
