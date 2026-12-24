// 05 B3 (batch WB1) — shared `ReasonPicker` (spec UX §4 Cancel layout + Validation, §8 `cancel.*`; plan B3;
// UX-AC-11 / UX-AC-25 component part).
// Contract (tester, WB1):
//   - `ReasonPicker({ value, onChange, error, disabled })` (named export, components/ReasonPicker.tsx).
//     `value` = the reason string (chip text or trimmed free text, '' when none); `onChange(reason)`;
//     `error: boolean` = show validation (the sheet sets it after a press with an invalid reason, or on
//     `reason_required`); `disabled` locks chips and field (sheet busy).
//   - A radiogroup (`accessibilityRole="radiogroup"`, label "Reason") of 4 radio chips, in order: "Member left",
//     "Ordered by mistake", "Couldn't make the drink", "Other"; each ≥ 48 dp, `accessibilityState.checked`.
//     Choosing a chip calls `onChange(<chip text>)`. "Other" shows a text field labelled "Reason"; typing calls
//     `onChange(<trimmed text>)`; choosing another chip hides the field.
//   - With `error`: no reason chosen → "! Choose a reason." under the chips and, while shown, the radiogroup's
//     `accessibilityHint` is "Choose a reason." (04 F1); "Other" with fewer than 3 characters (trimmed;
//     `isValidReason`) → "! Enter a reason (at least 3 characters)." under the field. A valid reason shows no error.
//     The "!" glyph is hidden from TalkBack.
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { ReasonPicker } from './ReasonPicker';

const CHIPS = ['Member left', 'Ordered by mistake', "Couldn't make the drink", 'Other'];
const CHOOSE = 'Choose a reason.';
const SHORT = 'Enter a reason (at least 3 characters).';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

function Harness({ onChange, error = false, disabled = false }: { onChange: jest.Mock; error?: boolean; disabled?: boolean }) {
  const [value, setValue] = useState('');
  return (
    <ReasonPicker
      value={value}
      onChange={(v: string) => {
        onChange(v);
        setValue(v);
      }}
      error={error}
      disabled={disabled}
    />
  );
}

const radios = () => screen.getAllByRole('radio');
const radio = (name: string) => screen.getByRole('radio', { name });
const nameOf = (r: unknown) => {
  const n = r as HostNode;
  return String(n.props.accessibilityLabel ?? textIn(n).replace(/\s+/g, ' ').trim());
};
const checkedNames = () => radios().filter((r) => r.props.accessibilityState?.checked === true).map(nameOf);
const field = () => screen.queryAllByLabelText('Reason').find((el) => el.type === 'TextInput') ?? null;
const size = (el: { props: { style?: unknown } }) => {
  const st = (StyleSheet.flatten(el.props.style as never) ?? {}) as { minHeight?: number; height?: number };
  return Number(st.minHeight ?? st.height ?? 0);
};
const hidden = (n: HostNode | null): boolean => {
  for (let x = n; x; x = x.parent) {
    if (x.props.importantForAccessibility === 'no' || x.props.importantForAccessibility === 'no-hide-descendants') return true;
    if (x.props.accessibilityElementsHidden === true || x.props['aria-hidden'] === true) return true;
  }
  return false;
};
const textIn = (n: HostNode): string =>
  n.children.map((c) => (typeof c === 'string' ? c : textIn(c))).join(' ');
/** The error line holding `copy`: its row reads "! <copy>" and the "!" is hidden from TalkBack. */
const expectErrorLine = (copy: string) => {
  const el = screen.getByText(new RegExp(copy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))) as unknown as HostNode;
  const row = el.parent && el.parent.type !== 'Text' ? el.parent : el;
  expect(textIn(row).replace(/\s+/g, ' ').trim()).toBe(`! ${copy}`);
  const bang = screen.getAllByText('!').map((b) => b as unknown as HostNode);
  const own = bang.filter((b) => {
    for (let x: HostNode | null = b; x; x = x.parent) if (x === row) return true;
    return false;
  });
  if (own.length > 0) for (const b of own) expect(hidden(b)).toBe(true);
};

describe('ReasonPicker (UX §4)', () => {
  it('radiogroup with checked state; Other field; value = chip text or trimmed free text', async () => {
    const onChange = jest.fn();
    await render(<Harness onChange={onChange} />);
    const group = screen.getByRole('radiogroup');
    expect(group.props.accessibilityLabel).toBe('Reason');
    expect(radios().map(nameOf)).toEqual(CHIPS);
    expect(checkedNames()).toEqual([]);
    for (const r of radios()) expect(r.props.accessibilityState?.checked).toBe(false);
    expect(field()).toBeNull();

    await fireEvent.press(radio('Member left'));
    expect(onChange).toHaveBeenLastCalledWith('Member left');
    expect(checkedNames()).toEqual(['Member left']);

    await fireEvent.press(radio("Couldn't make the drink"));
    expect(onChange).toHaveBeenLastCalledWith("Couldn't make the drink");
    expect(checkedNames()).toEqual(["Couldn't make the drink"]);

    // Other → the "Reason" field; the value is the trimmed free text.
    await fireEvent.press(radio('Other'));
    expect(checkedNames()).toEqual(['Other']);
    const input = field();
    expect(input).not.toBeNull();
    await fireEvent.changeText(input!, '  Spilled the shake  ');
    expect(onChange).toHaveBeenLastCalledWith('Spilled the shake');
    expect(checkedNames()).toEqual(['Other']);

    // Another chip hides the field.
    await fireEvent.press(radio('Ordered by mistake'));
    expect(onChange).toHaveBeenLastCalledWith('Ordered by mistake');
    expect(field()).toBeNull();
    expect(checkedNames()).toEqual(['Ordered by mistake']);
  });

  it('disabled: chips and field locked', async () => {
    const onChange = jest.fn();
    const view = await render(<Harness onChange={onChange} />);
    await fireEvent.press(radio('Other'));
    onChange.mockClear();
    await view.rerender(<Harness onChange={onChange} disabled />);
    for (const r of radios()) expect(r.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(radio('Member left'));
    expect(onChange).not.toHaveBeenCalled();
    expect(field()?.props.editable).toBe(false);
  });

  it('chips ≥ 48 dp; errors exact "! Choose a reason." and "! Enter a reason (at least 3 characters)."', async () => {
    const onChange = jest.fn();
    const view = await render(<Harness onChange={onChange} />);
    for (const r of radios()) expect(size(r)).toBeGreaterThanOrEqual(48);

    // No error until the sheet asks for it.
    expect(screen.queryByText(new RegExp(CHOOSE))).toBeNull();
    expect(screen.getByRole('radiogroup').props.accessibilityHint ?? '').not.toBe(CHOOSE);

    await view.rerender(<Harness onChange={onChange} error />);
    expectErrorLine(CHOOSE);
    expect(screen.getByRole('radiogroup').props.accessibilityHint).toBe(CHOOSE);
    expect(screen.queryByText(new RegExp('at least 3 characters'))).toBeNull();

    // Other with 2 characters → the field error instead.
    await fireEvent.press(radio('Other'));
    await fireEvent.changeText(field()!, ' ab ');
    expectErrorLine(SHORT);
    expect(screen.queryByText(new RegExp(CHOOSE))).toBeNull();

    // 3 characters → valid, no error.
    await fireEvent.changeText(field()!, 'abc');
    expect(onChange).toHaveBeenLastCalledWith('abc');
    expect(screen.queryByText(new RegExp('at least 3 characters'))).toBeNull();
    expect(screen.queryByText(new RegExp(CHOOSE))).toBeNull();

    // A chip → valid, no error, no hint.
    await fireEvent.press(radio('Member left'));
    expect(screen.queryByText(new RegExp(CHOOSE))).toBeNull();
    expect(screen.getByRole('radiogroup').props.accessibilityHint ?? '').not.toBe(CHOOSE);
  });
});

// 14-B B3 (architect ruling R46): ReasonPicker spreads `webRadioProps(…)` on each chip; on native that is the shared
// frozen {}, so the Android chips are unchanged: no `aria-checked`, `tabIndex`, `dataSet` or `onKeyDown` on any chip,
// before or after a choice (the checked state stays `accessibilityState.checked`).
describe('ReasonPicker — 14-B B3 native output unchanged by the web radio props (R46)', () => {
  it('no chip carries aria-checked, tabIndex, dataSet or onKeyDown on native; accessibilityState.checked still set', async () => {
    const onChange = jest.fn();
    await render(<Harness onChange={onChange} />);
    const webOnly = ['aria-checked', 'tabIndex', 'dataSet', 'onKeyDown'];
    const leaked = () => radios().flatMap((r) => webOnly.filter((k) => k in (r.props as Record<string, unknown>)).map((k) => `${nameOf(r)}: ${k}`));
    expect(leaked()).toEqual([]);
    await fireEvent.press(radio('Ordered by mistake'));
    expect(onChange).toHaveBeenLastCalledWith('Ordered by mistake');
    expect(leaked()).toEqual([]);
    expect(checkedNames()).toEqual(['Ordered by mistake']);
  });
});
