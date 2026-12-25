// 14 S6 (batch W-SHIM; plan Architect review I-1, W-2/W-3/W-1, W-6): on native every web-props helper returns the
// SAME frozen empty object, so a spread in a shared screen adds nothing on Android (RN 0.88 honours `tabIndex`,
// `autoComplete`, `inputMode` and `onSubmitEditing` on Android, so these must never reach native).
// Also the native halves of the other I-1 helpers: `IS_WEB` is false (webCaps.ts) and `NativeOnly` renders its
// children (components/web/NativeOnly.tsx).
import { createElement } from 'react';
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

type RadioOpts = { groupId: string; index: number; selectedIndex: number; count: number; onSelect: (i: number) => void };
type Mod = {
  webTextInputProps: (kind: 'phone' | 'pin') => object;
  webSubmitProps: (onSubmit: () => void) => object;
  webRadioProps: (o: RadioOpts) => object;
};
const requireResolve = (require as unknown as { resolve: (id: string) => string }).resolve;

function load<T>(id: string): T {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require(id);
  });
  return mod as unknown as T;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('14 S6 webProps (native: one frozen {}, W-2)', () => {
  it('jest resolves ./webProps to the native file', () => {
    expect(requireResolve('./webProps')).toMatch(/[\\/]webProps\.ts$/);
  });

  it('every helper returns the same frozen empty object, for every argument', () => {
    const m = load<Mod>('./webProps');
    const onSelect = jest.fn();
    const submit = jest.fn();
    const all = [
      m.webTextInputProps('phone'),
      m.webTextInputProps('pin'),
      m.webSubmitProps(submit),
      m.webSubmitProps(() => undefined),
      m.webRadioProps({ groupId: 'g', index: 0, selectedIndex: -1, count: 3, onSelect }),
      m.webRadioProps({ groupId: 'g', index: 2, selectedIndex: 2, count: 3, onSelect }),
    ];
    for (const p of all) {
      expect(p).toBe(all[0]);
      expect(Object.isFrozen(p)).toBe(true);
      expect(Object.keys(p)).toHaveLength(0);
      expect(Object.getOwnPropertySymbols(p)).toHaveLength(0);
      expect(Object.getPrototypeOf(p)).toBe(Object.prototype);
    }
    expect(onSelect).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it('spreading the result adds no prop (native output unchanged)', () => {
    const m = load<Mod>('./webProps');
    const props = { testID: 'x', ...m.webTextInputProps('pin'), ...m.webSubmitProps(jest.fn()) };
    expect(props).toEqual({ testID: 'x' });
  });
});

describe('14 S6 webCaps (native IS_WEB, W-3)', () => {
  it('IS_WEB is exactly false on native', () => {
    expect(requireResolve('./webCaps')).toMatch(/[\\/]webCaps\.ts$/);
    expect(load<{ IS_WEB: unknown }>('./webCaps').IS_WEB).toBe(false);
  });
});

describe('14 S6 NativeOnly (native renders its children, W-1)', () => {
  it('renders its children unchanged', async () => {
    const { NativeOnly } = load<{ NativeOnly: (p: { children?: unknown }) => unknown }>('../components/web/NativeOnly');
    const view = await render(
      createElement(NativeOnly as never, null, createElement(Text, { testID: 'inside' }, 'Check in')),
    );
    expect(screen.getByTestId('inside')).toBeTruthy();
    expect(screen.getByText('Check in')).toBeTruthy();
    await view.unmount();
  });
});

// 14 S11 addendum (rulings R10, R12; spec §3.12, T10 "S11 rulings tests"): the two new helpers return the very same
// frozen empty object on native, so a spread on a shared native element adds no prop (no `role`, `aria-level` or
// `aria-hidden`, which RN 0.88 would honour on Android).
describe('14 S11 webProps (native) — webHeadingProps / webHiddenProps (R10, R12)', () => {
  type Mod11 = Mod & { webHeadingProps: (level: 1 | 2) => object; webHiddenProps: () => object };

  it('webHeadingProps(1), webHeadingProps(2) and webHiddenProps() are the same frozen {} as the S6 helpers', () => {
    const m = load<Mod11>('./webProps');
    expect(typeof m.webHeadingProps).toBe('function');
    expect(typeof m.webHiddenProps).toBe('function');
    const base = m.webTextInputProps('pin');
    for (const p of [m.webHeadingProps(1), m.webHeadingProps(2), m.webHiddenProps(), m.webHiddenProps()]) {
      expect(p).toBe(base);
      expect(Object.isFrozen(p)).toBe(true);
      expect(Object.keys(p)).toHaveLength(0);
    }
  });

  it('spreading them adds no prop', () => {
    const m = load<Mod11>('./webProps');
    const props = { accessibilityRole: 'header', ...m.webHeadingProps(2), ...m.webHiddenProps() };
    expect(props).toEqual({ accessibilityRole: 'header' });
  });
});

// 14-B B2 (batch W-STAFF; architect rulings R19, R23; plan-14B "Files that change" lib/webProps): the two new helpers
// return the very same frozen empty object on native, so a spread on a shared native element (CounterTabBar's tabs,
// QueueScreen's two list containers) adds no prop: no `tabIndex`, `aria-selected`, `dataSet`, `onKeyDown` or `inert`
// reaches Android, for every argument, and `onSelect` is never called.
describe('14-B B2 webProps (native) — webTabProps / webInertProps (R19, R23)', () => {
  type TabOpts = RadioOpts;
  type ModB = Mod & { webTabProps: (o: TabOpts) => object; webInertProps: (hidden: boolean) => object };

  it('webTabProps(…) and webInertProps(true|false) are the same frozen {} as the S6 helpers', () => {
    const m = load<ModB>('./webProps');
    expect(typeof m.webTabProps).toBe('function');
    expect(typeof m.webInertProps).toBe('function');
    const base = m.webTextInputProps('pin');
    const onSelect = jest.fn();
    const all = [
      m.webTabProps({ groupId: 'g', index: 0, selectedIndex: 0, count: 3, onSelect }),
      m.webTabProps({ groupId: 'g', index: 2, selectedIndex: -1, count: 3, onSelect }),
      m.webInertProps(true),
      m.webInertProps(false),
    ];
    for (const p of all) {
      expect(p).toBe(base);
      expect(Object.isFrozen(p)).toBe(true);
      expect(Object.keys(p)).toHaveLength(0);
      expect(Object.getOwnPropertySymbols(p)).toHaveLength(0);
    }
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('spreading them adds no prop (native output unchanged)', () => {
    const m = load<ModB>('./webProps');
    const props = {
      accessibilityRole: 'tab',
      ...m.webTabProps({ groupId: 'g', index: 1, selectedIndex: 1, count: 3, onSelect: jest.fn() }),
      ...m.webInertProps(true),
    };
    expect(props).toEqual({ accessibilityRole: 'tab' });
  });
});

// 14-B B3 (architect ruling R46; plan-14B rulings R46–R47): `webCheckboxProps({ checked, onToggle })` returns the very
// same frozen empty object on native, so the spread on CancelSheet's refund checkbox adds no prop on Android (no
// `aria-checked` or `onKeyDown`), for every argument, and `onToggle` is never called.
describe('14-B B3 webProps (native) — webCheckboxProps (R46)', () => {
  type ModC = Mod & { webCheckboxProps: (o: { checked: boolean; onToggle: () => void }) => object };

  it('webCheckboxProps({ checked: true|false, onToggle }) is the same frozen {} as the S6 helpers', () => {
    const m = load<ModC>('./webProps');
    expect(typeof m.webCheckboxProps).toBe('function');
    const base = m.webTextInputProps('pin');
    const onToggle = jest.fn();
    for (const p of [m.webCheckboxProps({ checked: true, onToggle }), m.webCheckboxProps({ checked: false, onToggle })]) {
      expect(p).toBe(base);
      expect(Object.isFrozen(p)).toBe(true);
      expect(Object.keys(p)).toHaveLength(0);
      expect(Object.getOwnPropertySymbols(p)).toHaveLength(0);
    }
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('spreading it adds no prop (native output unchanged)', () => {
    const m = load<ModC>('./webProps');
    const props = { accessibilityRole: 'checkbox', ...m.webCheckboxProps({ checked: true, onToggle: jest.fn() }) };
    expect(props).toEqual({ accessibilityRole: 'checkbox' });
  });
});

// 14 maint dialog-focus (batch W-FOCUS; architect ruling 25 Dec, sdlc/maint/14-dialog-focus.md): the native
// `webSheetProps(visible)` returns the very same frozen empty object as every other helper, so the spread on
// BottomSheet's `<Modal>` adds no prop on Android (its `animationType="slide"` is unchanged, open or closing).
describe('14 maint W-FOCUS webProps (native) — webSheetProps', () => {
  type ModS = Mod & { webSheetProps: (visible: boolean) => object };

  it('webSheetProps(true|false) is the same frozen {} as the S6 helpers', () => {
    const m = load<ModS>('./webProps');
    expect(typeof m.webSheetProps).toBe('function');
    const base = m.webTextInputProps('pin');
    for (const p of [m.webSheetProps(true), m.webSheetProps(false)]) {
      expect(p).toBe(base);
      expect(Object.isFrozen(p)).toBe(true);
      expect(Object.keys(p)).toHaveLength(0);
      expect(Object.getOwnPropertySymbols(p)).toHaveLength(0);
    }
  });

  it('spreading it adds no prop (native Modal keeps animationType "slide")', () => {
    const m = load<ModS>('./webProps');
    expect({ animationType: 'slide', ...m.webSheetProps(false) }).toEqual({ animationType: 'slide' });
  });
});
