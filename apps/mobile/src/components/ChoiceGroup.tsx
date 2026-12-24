import { forwardRef, useId, type ComponentRef } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { colors } from '../lib/theme';
import { ChoiceTile } from './ChoiceTile';
import { ErrorLine } from './ErrorLine';

export type ChoiceOption = { id: string; label: string; sub?: string; accessibilityLabel?: string };

type Props = {
  /** Radiogroup name (TalkBack) and, unless `heading` is given, the visible heading. */
  label: string;
  heading?: string;
  options: readonly ChoiceOption[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  disabled: boolean;
  /** "! …" line under the group. */
  error?: string | null;
  /** `grid` = tiles (2 columns, 1 below 360 dp or above font scale 1.3); `row` = segmented row. */
  layout?: 'grid' | 'row';
  /** testID of the radiogroup View and of the error Text (10: test handles only). */
  testID?: string;
  errorTestID?: string;
};

// Radio group of choice tiles (04 UX §5). The group itself is the focus target after a failed Place order.
export const ChoiceGroup = forwardRef<ComponentRef<typeof View>, Props>(function ChoiceGroup(
  { label, heading, options, selectedId, onSelect, disabled, error, layout = 'grid', testID, errorTestID },
  ref,
) {
  const { width, fontScale } = useWindowDimensions();
  const oneColumn = width < 360 || fontScale > 1.3;
  const row = layout === 'row' && !oneColumn;
  const groupId = useId();
  const selectedIndex = options.findIndex((o) => o.id === selectedId);
  return (
    <View style={s.wrap}>
      <Text style={s.heading}>{heading ?? label}</Text>
      <View
        ref={ref}
        accessible
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        accessibilityHint={error ?? undefined}
        style={s.options}
        testID={testID}
      >
        {options.map((o, i) => (
          <ChoiceTile
            key={o.id}
            label={o.label}
            sub={o.sub}
            accessibilityLabel={o.accessibilityLabel}
            checked={selectedId === o.id}
            disabled={disabled}
            onPress={() => onSelect(o.id)}
            variant={row ? 'segment' : 'tile'}
            fullWidth={oneColumn}
            radio={{
              groupId,
              index: i,
              selectedIndex,
              count: options.length,
              onSelect: (j) => {
                if (!disabled) onSelect(options[j].id);
              },
            }}
          />
        ))}
      </View>
      {/* Focus-only (F1b): the group gets focus and its hint carries the error; the line is not a live region. */}
      {error ? <ErrorLine text={error} live={false} testID={errorTestID} /> : null}
    </View>
  );
});

const s = StyleSheet.create({
  wrap: { gap: 8 },
  heading: { color: colors.ink, fontSize: 18, fontWeight: '600' },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
