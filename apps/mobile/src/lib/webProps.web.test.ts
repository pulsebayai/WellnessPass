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
