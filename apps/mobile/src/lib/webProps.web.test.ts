// 14 S6 (batch W-SHIM; plan S6 interface, Architect review I-1 W-2, I-3, I-6; spec §6.6; ux §0.3): the web halves
// of the I-1 helpers, loaded by explicit `.web` path (jest-expo resolves native).
//   webTextInputProps('phone') = { autoComplete: 'off', inputMode: 'numeric' }
//   webTextInputProps('pin')   = { autoComplete: 'new-password', inputMode: 'numeric' }
//   webSubmitProps(fn)         = { onSubmitEditing: fn }
//   webRadioProps({ groupId, index, selectedIndex, count, onSelect }) =
//     { tabIndex: index === (selectedIndex < 0 ? 0 : selectedIndex) ? 0 : -1,
//       'aria-checked': index === selectedIndex (S12 R15),
//       dataSet: { wpRadio: `${groupId}:${index}` }, onKeyDown }
//     onKeyDown: ArrowLeft/ArrowUp → i = (index − 1 + count) % count; ArrowRight/ArrowDown → i = (index + 1) % count;
//     then preventDefault(), onSelect(i), and in requestAnimationFrame focus
//     document.querySelector(`[data-wp-radio="${groupId}:${i}"]`); any other key untouched (Tab leaves the group).
// Also the web halves of IS_WEB (true) and NativeOnly (renders null).
import { createElement } from 'react';
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { installWebGlobals, type MiniElement, type WebGlobals } from '../test-utils/webGlobals';
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

type RadioOpts = { groupId: string; index: number; selectedIndex: number; count: number; onSelect: (i: number) => void };
type KeyEvent = { key: string; nativeEvent: { key: string }; preventDefault: jest.Mock; stopPropagation: jest.Mock };
type RadioProps = { tabIndex: number; 'aria-checked': boolean; dataSet: { wpRadio: string }; onKeyDown: (e: KeyEvent) => void };
type Mod = {
  webTextInputProps: (kind: 'phone' | 'pin') => Record<string, unknown>;
  webSubmitProps: (onSubmit: () => void) => Record<string, unknown>;
  webRadioProps: (o: RadioOpts) => RadioProps;
};

function load<T>(id: string): T {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require(id);
  });
  return mod as unknown as T;
}
const loadWeb = () => load<Mod>('./webProps.web');
const key = (k: string): KeyEvent => ({ key: k, nativeEvent: { key: k }, preventDefault: jest.fn(), stopPropagation: jest.fn() });

let web: WebGlobals | undefined;
afterEach(() => {
  web?.restore();
  web = undefined;
});
beforeEach(() => {
  jest.clearAllMocks();
});

describe('14 S6 webProps.web — text inputs (spec §6.6, I-3)', () => {
  it("phone: autoComplete 'off', inputMode 'numeric', nothing else", () => {
    expect(loadWeb().webTextInputProps('phone')).toStrictEqual({ autoComplete: 'off', inputMode: 'numeric' });
  });
  it("pin: autoComplete 'new-password', inputMode 'numeric', nothing else", () => {
    expect(loadWeb().webTextInputProps('pin')).toStrictEqual({ autoComplete: 'new-password', inputMode: 'numeric' });
  });
});

describe('14 S6 webProps.web — Enter submits (ux §0.3)', () => {
  it('webSubmitProps(fn) is exactly { onSubmitEditing: fn } with the same function', () => {
    const fn = jest.fn();
    const p = loadWeb().webSubmitProps(fn);
    expect(Object.keys(p)).toEqual(['onSubmitEditing']);
    expect(p.onSubmitEditing).toBe(fn);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('14 S6 webProps.web — radio group roving focus (ux §0.3, I-6)', () => {
  const opts = (o: Partial<RadioOpts>): RadioOpts => ({ groupId: 'g1', index: 0, selectedIndex: -1, count: 3, onSelect: jest.fn(), ...o });

  it('has exactly aria-checked, tabIndex, dataSet and onKeyDown', () => {
    const p = loadWeb().webRadioProps(opts({}));
    expect(Object.keys(p).sort()).toEqual(['aria-checked', 'dataSet', 'onKeyDown', 'tabIndex']);
    expect(typeof p.onKeyDown).toBe('function');
  });

  it('dataSet.wpRadio = `${groupId}:${index}` and nothing else', () => {
    const m = loadWeb();
    expect(m.webRadioProps(opts({ groupId: ':r1:', index: 2 })).dataSet).toStrictEqual({ wpRadio: ':r1::2' });
    expect(m.webRadioProps(opts({ groupId: 'g1', index: 0 })).dataSet).toStrictEqual({ wpRadio: 'g1:0' });
  });

  it('nothing selected: only the first option is tabbable (0), the others -1', () => {
    const m = loadWeb();
    expect([0, 1, 2].map((index) => m.webRadioProps(opts({ index, selectedIndex: -1 })).tabIndex)).toEqual([0, -1, -1]);
  });

  it('option 2 selected: only option 2 is tabbable', () => {
    const m = loadWeb();
    expect([0, 1, 2].map((index) => m.webRadioProps(opts({ index, selectedIndex: 2 })).tabIndex)).toEqual([-1, -1, 0]);
    expect([0, 1, 2].map((index) => m.webRadioProps(opts({ index, selectedIndex: 1 })).tabIndex)).toEqual([-1, 0, -1]);
  });

  it.each([
    ['ArrowRight', 0, 1],
    ['ArrowDown', 0, 1],
    ['ArrowRight', 2, 0],
    ['ArrowDown', 2, 0],
    ['ArrowLeft', 1, 0],
    ['ArrowUp', 1, 0],
    ['ArrowLeft', 0, 2],
    ['ArrowUp', 0, 2],
  ])('%s on option %i (count 3) selects option %i and prevents the default', (k, index, want) => {
    web = installWebGlobals({ dom: true });
    const onSelect = jest.fn();
    const e = key(k);
    loadWeb().webRadioProps(opts({ index, selectedIndex: index, onSelect })).onKeyDown(e);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(want);
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it('moves focus to the newly selected option in the next animation frame (not before)', () => {
    web = installWebGlobals({ dom: true });
    const doc = web.dom!.document;
    const els: MiniElement[] = [0, 1, 2].map((i) => {
      const el = doc.createElement('div');
      el.setAttribute('role', 'radio');
      el.setAttribute('data-wp-radio', `g1:${i}`);
      doc.body.appendChild(el);
      return el;
    });
    const other = doc.createElement('div');
    other.setAttribute('data-wp-radio', 'g2:1');
    doc.body.appendChild(other);
    const query = jest.spyOn(doc, 'querySelector');

    loadWeb().webRadioProps(opts({ index: 0, selectedIndex: 0 })).onKeyDown(key('ArrowRight'));
    expect(els[1]!.focusCalls).toBe(0);
    web.dom!.flushFrames();
    expect(query).toHaveBeenCalledWith('[data-wp-radio="g1:1"]');
    expect(els[1]!.focusCalls).toBe(1);
    expect(els[0]!.focusCalls + els[2]!.focusCalls + other.focusCalls).toBe(0);
  });

  it('a missing target element in the next frame does not throw', () => {
    web = installWebGlobals({ dom: true });
    loadWeb().webRadioProps(opts({ index: 0, selectedIndex: 0 })).onKeyDown(key('ArrowLeft'));
    expect(() => web!.dom!.flushFrames()).not.toThrow();
  });

  it.each(['Tab', 'Enter', ' ', 'Home', 'a', 'Escape'])('key %j is untouched: no select, no preventDefault, no focus', (k) => {
    web = installWebGlobals({ dom: true });
    const onSelect = jest.fn();
    const e = key(k);
    loadWeb().webRadioProps(opts({ index: 1, selectedIndex: 1, onSelect })).onKeyDown(e);
    expect(onSelect).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(web.dom!.pendingFrames()).toBe(0);
  });
});

describe('14 S6 webCaps.web and NativeOnly.web (W-3, W-1)', () => {
  it('IS_WEB is exactly true on web', () => {
    expect(load<{ IS_WEB: unknown }>('./webCaps.web').IS_WEB).toBe(true);
  });

  it('NativeOnly renders nothing on web', async () => {
    const { NativeOnly } = load<{ NativeOnly: (p: { children?: unknown }) => unknown }>('../components/web/NativeOnly.web');
    const view = await render(
      createElement(NativeOnly as never, null, createElement(Text, { testID: 'inside' }, 'Check in')),
    );
    expect(screen.queryByTestId('inside', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByText('Check in', { includeHiddenElements: true })).toBeNull();
    await view.unmount();
  });
});

// 14 S11 addendum (rulings R10, R12; spec §3.12): web values of the heading and hidden helpers.
//   webHeadingProps(level) = { role: 'heading', 'aria-level': level }   (react-native-web renders <h1>/<h2>)
//   webHiddenProps()       = one module-level frozen { 'aria-hidden': true }
describe('14 S11 webProps.web — webHeadingProps / webHiddenProps (R10, R12)', () => {
  type Mod11 = { webHeadingProps: (level: 1 | 2) => Record<string, unknown>; webHiddenProps: () => Record<string, unknown> };
  const load11 = () => load<Mod11>('./webProps.web');

  it("webHeadingProps(1) / (2) are exactly { role: 'heading', 'aria-level': level }", () => {
    const m = load11();
    expect(m.webHeadingProps(1)).toStrictEqual({ role: 'heading', 'aria-level': 1 });
    expect(m.webHeadingProps(2)).toStrictEqual({ role: 'heading', 'aria-level': 2 });
  });

  it("webHiddenProps() is exactly { 'aria-hidden': true }, frozen, the same object on every call", () => {
    const m = load11();
    const a = m.webHiddenProps();
    expect(a).toStrictEqual({ 'aria-hidden': true });
    expect(Object.isFrozen(a)).toBe(true);
    expect(m.webHiddenProps()).toBe(a);
  });
});

// 14 S12 ruling R15 (spec §3.13, T10 item 5): react-native-web 0.21 drops `accessibilityState`, so on web the radio's
// checked state reaches the DOM only through `aria-checked`, a boolean true exactly for the selected option.
describe('14 S12 webProps.web — webRadioProps aria-checked (R15)', () => {
  const opts = (o: Partial<RadioOpts>): RadioOpts => ({ groupId: 'g1', index: 0, selectedIndex: -1, count: 3, onSelect: jest.fn(), ...o });

  it("'aria-checked' is the boolean true only for index === selectedIndex (none selected → all false)", () => {
    const m = loadWeb();
    const checked = (selectedIndex: number) => [0, 1, 2].map((index) => m.webRadioProps(opts({ index, selectedIndex }))['aria-checked']);
    expect(checked(-1)).toStrictEqual([false, false, false]);
    expect(checked(0)).toStrictEqual([true, false, false]);
    expect(checked(1)).toStrictEqual([false, true, false]);
    expect(checked(2)).toStrictEqual([false, false, true]);
  });
});

// 14-B B2 (batch W-STAFF; architect ruling R19; spec §3.12 / ux §0.3 "Counter tab bar: tablist, Left/Right move,
// Enter/Space select"; RNW 0.21.4 facts F-a, F-b, F-c): the web tab helper, exact shape
//   webTabProps({ groupId, index, selectedIndex, count, onSelect }) =
//     { tabIndex: index === (selectedIndex < 0 ? 0 : selectedIndex) ? 0 : -1,
//       'aria-selected': index === selectedIndex,
//       dataSet: { wpTab: `${groupId}:${index}` }, onKeyDown }
//   onKeyDown (key = e.nativeEvent?.key ?? e.key):
//     ArrowLeft → i = (index − 1 + count) % count; ArrowRight → i = (index + 1) % count; then preventDefault(),
//       onSelect(i) (automatic activation), and in requestAnimationFrame focus `[data-wp-tab="${groupId}:${i}"]`;
//     Space (' ' or 'Spacebar') → preventDefault() (no page scroll) and onSelect(index); no focus move;
//     Enter is NOT handled (RNW presses on Enter already; handling it too would select twice);
//     any other key (ArrowUp/ArrowDown, Tab, Home, …) untouched.
describe('14-B B2 webProps.web — webTabProps (R19)', () => {
  type TabOpts = { groupId: string; index: number; selectedIndex: number; count: number; onSelect: (i: number) => void };
  type TabProps = { tabIndex: number; 'aria-selected': boolean; dataSet: { wpTab: string }; onKeyDown: (e: KeyEvent) => void };
  const loadTab = () => load<{ webTabProps: (o: TabOpts) => TabProps }>('./webProps.web');
  const opts = (o: Partial<TabOpts>): TabOpts => ({ groupId: 't1', index: 0, selectedIndex: 0, count: 3, onSelect: jest.fn(), ...o });

  it('is exported and returns exactly aria-selected, dataSet, onKeyDown and tabIndex', () => {
    const m = loadTab();
    expect(typeof m.webTabProps).toBe('function');
    const p = m.webTabProps(opts({}));
    expect(Object.keys(p).sort()).toEqual(['aria-selected', 'dataSet', 'onKeyDown', 'tabIndex']);
    expect(typeof p.onKeyDown).toBe('function');
  });

  it('dataSet is exactly { wpTab: `${groupId}:${index}` } (no wpRadio)', () => {
    const m = loadTab();
    expect(m.webTabProps(opts({ groupId: 'abc', index: 2 })).dataSet).toStrictEqual({ wpTab: 'abc:2' });
  });

  it('roving tabIndex: only the selected tab is 0; nothing selected → the first tab is 0', () => {
    const m = loadTab();
    const t = (selectedIndex: number) => [0, 1, 2].map((index) => m.webTabProps(opts({ index, selectedIndex })).tabIndex);
    expect(t(0)).toEqual([0, -1, -1]);
    expect(t(1)).toEqual([-1, 0, -1]);
    expect(t(2)).toEqual([-1, -1, 0]);
    expect(t(-1)).toEqual([0, -1, -1]);
  });

  it("'aria-selected' is the boolean true only for index === selectedIndex (F-a: accessibilityState is not mapped)", () => {
    const m = loadTab();
    const sel = (selectedIndex: number) => [0, 1, 2].map((index) => m.webTabProps(opts({ index, selectedIndex }))['aria-selected']);
    expect(sel(-1)).toStrictEqual([false, false, false]);
    expect(sel(0)).toStrictEqual([true, false, false]);
    expect(sel(2)).toStrictEqual([false, false, true]);
  });

  it.each([
    ['ArrowRight', 0, 1],
    ['ArrowRight', 1, 2],
    ['ArrowRight', 2, 0],
    ['ArrowLeft', 2, 1],
    ['ArrowLeft', 1, 0],
    ['ArrowLeft', 0, 2],
  ])('%s on tab %i (count 3) selects tab %i and prevents the default', (k, index, want) => {
    web = installWebGlobals({ dom: true });
    const onSelect = jest.fn();
    const e = key(k);
    loadTab().webTabProps(opts({ index, selectedIndex: index, onSelect })).onKeyDown(e);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(want);
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it('reads the key from nativeEvent first (react-native-web synthetic event)', () => {
    web = installWebGlobals({ dom: true });
    const onSelect = jest.fn();
    const e = { key: 'x', nativeEvent: { key: 'ArrowRight' }, preventDefault: jest.fn(), stopPropagation: jest.fn() };
    loadTab().webTabProps(opts({ index: 0, onSelect })).onKeyDown(e);
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it('moves focus to the newly selected tab in the next animation frame (not before), by data-wp-tab', () => {
    web = installWebGlobals({ dom: true });
    const doc = web.dom!.document;
    const els: MiniElement[] = [0, 1, 2].map((i) => {
      const el = doc.createElement('div');
      el.setAttribute('role', 'tab');
      el.setAttribute('data-wp-tab', `t1:${i}`);
      doc.body.appendChild(el);
      return el;
    });
    const radio = doc.createElement('div');
    radio.setAttribute('data-wp-radio', 't1:2');
    doc.body.appendChild(radio);
    const query = jest.spyOn(doc, 'querySelector');

    loadTab().webTabProps(opts({ index: 0, selectedIndex: 0 })).onKeyDown(key('ArrowLeft'));
    expect(els[2]!.focusCalls).toBe(0);
    web.dom!.flushFrames();
    expect(query).toHaveBeenCalledWith('[data-wp-tab="t1:2"]');
    expect(els[2]!.focusCalls).toBe(1);
    expect(els[0]!.focusCalls + els[1]!.focusCalls + radio.focusCalls).toBe(0);
  });

  it('a missing target element in the next frame does not throw', () => {
    web = installWebGlobals({ dom: true });
    loadTab().webTabProps(opts({ index: 1, selectedIndex: 1 })).onKeyDown(key('ArrowRight'));
    expect(() => web!.dom!.flushFrames()).not.toThrow();
  });

  it.each([' ', 'Spacebar'])('Space (%j) selects this tab, prevents the page scroll, and moves no focus', (k) => {
    web = installWebGlobals({ dom: true });
    const onSelect = jest.fn();
    const e = key(k);
    loadTab().webTabProps(opts({ index: 2, selectedIndex: 0, onSelect })).onKeyDown(e);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(web.dom!.pendingFrames()).toBe(0);
  });

  it.each(['Enter', 'ArrowUp', 'ArrowDown', 'Tab', 'Home', 'End', 'a', 'Escape'])(
    'key %j is untouched: no select, no preventDefault, no focus (Enter: RNW presses it, F-c)',
    (k) => {
      web = installWebGlobals({ dom: true });
      const onSelect = jest.fn();
      const e = key(k);
      loadTab().webTabProps(opts({ index: 1, selectedIndex: 0, onSelect })).onKeyDown(e);
      expect(onSelect).not.toHaveBeenCalled();
      expect(e.preventDefault).not.toHaveBeenCalled();
      expect(web.dom!.pendingFrames()).toBe(0);
    },
  );

  it('webRadioProps is unchanged by R19 (still aria-checked + data-wp-radio, S12-pinned)', () => {
    const m = load<Mod>('./webProps.web');
    const p = m.webRadioProps({ groupId: 'g', index: 0, selectedIndex: 0, count: 2, onSelect: jest.fn() });
    expect(Object.keys(p).sort()).toEqual(['aria-checked', 'dataSet', 'onKeyDown', 'tabIndex']);
    expect(p.dataSet).toStrictEqual({ wpRadio: 'g:0' });
  });
});

// 14-B B2 (batch W-STAFF; architect ruling R23, RNW 0.21.4 fact F-d: `inert` is forwarded to the DOM): the web inert
// helper. webInertProps(true) = one module-level frozen { inert: true }; webInertProps(false) = one module-level frozen
// {}; no `aria-hidden` (an aria-hidden subtree that stays focusable in an engine without `inert` is an axe
// aria-hidden-focus failure) and no dataSet (no MutationObserver mirror).
describe('14-B B2 webProps.web — webInertProps (R23)', () => {
  const loadInert = () => load<{ webInertProps: (hidden: boolean) => Record<string, unknown> }>('./webProps.web');

  it('hidden: exactly { inert: true }, frozen, the same object on every call', () => {
    const m = loadInert();
    expect(typeof m.webInertProps).toBe('function');
    const a = m.webInertProps(true);
    expect(a).toStrictEqual({ inert: true });
    expect(Object.isFrozen(a)).toBe(true);
    expect(m.webInertProps(true)).toBe(a);
    expect(a).not.toHaveProperty('aria-hidden');
    expect(a).not.toHaveProperty('dataSet');
  });

  it('visible: exactly {}, frozen, the same object on every call, not the hidden object', () => {
    const m = loadInert();
    const b = m.webInertProps(false);
    expect(b).toStrictEqual({});
    expect(Object.isFrozen(b)).toBe(true);
    expect(m.webInertProps(false)).toBe(b);
    expect(b).not.toBe(m.webInertProps(true));
  });

  it('spread on a list container: hidden adds only inert, visible adds nothing', () => {
    const m = loadInert();
    expect({ pointerEvents: 'none', ...m.webInertProps(true) }).toStrictEqual({ pointerEvents: 'none', inert: true });
    expect({ pointerEvents: 'auto', ...m.webInertProps(false) }).toStrictEqual({ pointerEvents: 'auto' });
  });
});

// 14-B B3 (architect ruling R46; F-6, red 51585439708: axe aria-required-attr on CancelSheet's role="checkbox"):
// `webCheckboxProps({ checked, onToggle })` on web = exactly { 'aria-checked': checked, onKeyDown }. react-native-web
// never maps `accessibilityState.checked` (F-a) and presses a Pressable on Space only for buttons (F-c), so Space (' ' or
// 'Spacebar', read from nativeEvent first) → preventDefault() (no page scroll) and onToggle() once; Enter is left to RNW
// (it already presses), so Enter and every other key do nothing (no toggle, no preventDefault).
describe('14-B B3 webProps.web — webCheckboxProps (R46)', () => {
  type CheckboxProps = { 'aria-checked': boolean; onKeyDown: (e: KeyEvent) => void };
  const loadBox = () => load<{ webCheckboxProps: (o: { checked: boolean; onToggle: () => void }) => CheckboxProps }>('./webProps.web');

  it('is exported and returns exactly aria-checked and onKeyDown', () => {
    const m = loadBox();
    expect(typeof m.webCheckboxProps).toBe('function');
    const p = m.webCheckboxProps({ checked: false, onToggle: jest.fn() });
    expect(Object.keys(p).sort()).toEqual(['aria-checked', 'onKeyDown']);
    expect(typeof p.onKeyDown).toBe('function');
  });

  it("'aria-checked' is the boolean `checked` (true / false)", () => {
    const m = loadBox();
    expect(m.webCheckboxProps({ checked: true, onToggle: jest.fn() })['aria-checked']).toBe(true);
    expect(m.webCheckboxProps({ checked: false, onToggle: jest.fn() })['aria-checked']).toBe(false);
  });

  it('Space (" " and "Spacebar") → preventDefault and onToggle exactly once per press', () => {
    const m = loadBox();
    for (const k of [' ', 'Spacebar']) {
      const onToggle = jest.fn();
      const e = key(k);
      m.webCheckboxProps({ checked: false, onToggle }).onKeyDown(e);
      expect(onToggle).toHaveBeenCalledTimes(1);
      expect(onToggle).toHaveBeenCalledWith();
      expect(e.preventDefault).toHaveBeenCalledTimes(1);
    }
  });

  it('reads the key from nativeEvent first (react-native-web synthetic event)', () => {
    const m = loadBox();
    const onToggle = jest.fn();
    const e = { key: 'Unidentified', nativeEvent: { key: ' ' }, preventDefault: jest.fn(), stopPropagation: jest.fn() };
    m.webCheckboxProps({ checked: true, onToggle }).onKeyDown(e);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('Enter and other keys do nothing (Enter is pressed by RNW itself; toggling here too would toggle twice)', () => {
    const m = loadBox();
    const onToggle = jest.fn();
    const p = m.webCheckboxProps({ checked: false, onToggle });
    for (const k of ['Enter', 'Tab', 'ArrowDown', 'ArrowRight', 'a', 'Escape']) {
      const e = key(k);
      p.onKeyDown(e);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(onToggle).not.toHaveBeenCalled();
  });
});

// 14 maint dialog-focus (batch W-FOCUS; architect ruling 25 Dec, sdlc/maint/14-dialog-focus.md; F-2 lost key press):
// `webSheetProps(visible)` is spread on BottomSheet's `<Modal>`. While visible: a shared frozen `{}` (the slide-in
// animation is kept). While closing: exactly a shared frozen `{ animationType: 'none' }`, so react-native-web removes
// the closing Modal (and its ModalFocusTrap) at once instead of keeping the trap active through the 250 ms slide-out.
describe('14 maint W-FOCUS webProps.web — webSheetProps (F-2)', () => {
  type ModS = { webSheetProps: (visible: boolean) => Record<string, unknown> };
  const loadSheet = () => load<ModS>('./webProps.web');

  it('visible: a frozen empty object, the same one on every call', () => {
    const m = loadSheet();
    expect(typeof m.webSheetProps).toBe('function');
    const p = m.webSheetProps(true);
    expect(p).toStrictEqual({});
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.getOwnPropertySymbols(p)).toHaveLength(0);
    expect(m.webSheetProps(true)).toBe(p);
  });

  it("not visible: exactly a frozen { animationType: 'none' }, the same one on every call", () => {
    const m = loadSheet();
    const p = m.webSheetProps(false);
    expect(p).toStrictEqual({ animationType: 'none' });
    expect(Object.keys(p)).toEqual(['animationType']);
    expect(Object.isFrozen(p)).toBe(true);
    expect(m.webSheetProps(false)).toBe(p);
    expect(m.webSheetProps(true)).not.toBe(p);
  });

  it('spread after the Modal props: closing overrides the slide animation, open keeps it', () => {
    const m = loadSheet();
    expect({ animationType: 'slide', transparent: true, ...m.webSheetProps(false) }).toStrictEqual({ animationType: 'none', transparent: true });
    expect({ animationType: 'slide', transparent: true, ...m.webSheetProps(true) }).toStrictEqual({ animationType: 'slide', transparent: true });
  });
});
