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
