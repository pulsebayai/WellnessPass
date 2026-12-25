// 14 (plan I-1 W-2, S6; spec §6.6; ux §0.3): web-only props for shared screens. Web build.
type RadioOpts = { groupId: string; index: number; selectedIndex: number; count: number; onSelect: (i: number) => void };
type KeyEvent = { key?: string; nativeEvent?: { key?: string }; preventDefault?: () => void };
type FocusTarget = { focus?: () => void };
type Dom = {
  document?: { querySelector(selector: string): FocusTarget | null };
  requestAnimationFrame?: (cb: () => void) => unknown;
};

export function webTextInputProps(kind: 'phone' | 'pin'): { autoComplete: 'off' | 'new-password'; inputMode: 'numeric' } {
  return kind === 'phone' ? { autoComplete: 'off', inputMode: 'numeric' } : { autoComplete: 'new-password', inputMode: 'numeric' };
}

export function webSubmitProps(onSubmit: () => void): { onSubmitEditing: () => void } {
  return { onSubmitEditing: onSubmit };
}

export function webRadioProps(o: RadioOpts): {
  tabIndex: 0 | -1;
  'aria-checked': boolean;
  dataSet: { wpRadio: string };
  onKeyDown: (e: KeyEvent) => void;
} {
  const tabbable = o.index === (o.selectedIndex < 0 ? 0 : o.selectedIndex);
  return {
    tabIndex: tabbable ? 0 : -1,
    // 14 S12 (ruling R15; spec §3.13): react-native-web never maps `accessibilityState.checked`.
    'aria-checked': o.index === o.selectedIndex,
    dataSet: { wpRadio: `${o.groupId}:${o.index}` },
    onKeyDown: (e) => {
      const k = e.nativeEvent?.key ?? e.key;
      let i: number;
      if (k === 'ArrowLeft' || k === 'ArrowUp') i = (o.index - 1 + o.count) % o.count;
      else if (k === 'ArrowRight' || k === 'ArrowDown') i = (o.index + 1) % o.count;
      else return;
      e.preventDefault?.();
      o.onSelect(i);
      const g = globalThis as unknown as Dom;
      g.requestAnimationFrame?.(() => {
        g.document?.querySelector(`[data-wp-radio="${o.groupId}:${i}"]`)?.focus?.();
      });
    },
  };
}

// 14 S11 (ruling R10; spec §3.12): react-native-web renders `role: 'heading'` + `aria-level` as <h1>/<h2>.
export function webHeadingProps(level: 1 | 2): { role: 'heading'; 'aria-level': 1 | 2 } {
  return { role: 'heading', 'aria-level': level };
}

// 14 S11 (ruling R12; spec §3.12): react-native-web drops `accessibilityElementsHidden`; `aria-hidden` hides a
// decorative glyph from screen readers (the text beside it carries the meaning). One frozen object for every call.
const HIDDEN: Readonly<{ 'aria-hidden': true }> = Object.freeze({ 'aria-hidden': true });

export function webHiddenProps(): Readonly<{ 'aria-hidden': true }> {
  return HIDDEN;
}

// 14-B B2 (ruling R19; ux §0.3): counter tab bar keyboard. react-native-web never maps `accessibilityState.selected`
// (F-a), presses a Pressable on Enter but on Space only for buttons (F-c): Left/Right select and move focus, Space
// selects, Enter is left to RNW.
export function webTabProps(o: RadioOpts): {
  tabIndex: 0 | -1;
  'aria-selected': boolean;
  dataSet: { wpTab: string };
  onKeyDown: (e: KeyEvent) => void;
} {
  const tabbable = o.index === (o.selectedIndex < 0 ? 0 : o.selectedIndex);
  return {
    tabIndex: tabbable ? 0 : -1,
    'aria-selected': o.index === o.selectedIndex,
    dataSet: { wpTab: `${o.groupId}:${o.index}` },
    onKeyDown: (e) => {
      const k = e.nativeEvent?.key ?? e.key;
      if (k === ' ' || k === 'Spacebar') {
        e.preventDefault?.();
        o.onSelect(o.index);
        return;
      }
      let i: number;
      if (k === 'ArrowLeft') i = (o.index - 1 + o.count) % o.count;
      else if (k === 'ArrowRight') i = (o.index + 1) % o.count;
      else return;
      e.preventDefault?.();
      o.onSelect(i);
      const g = globalThis as unknown as Dom;
      g.requestAnimationFrame?.(() => {
        g.document?.querySelector(`[data-wp-tab="${o.groupId}:${i}"]`)?.focus?.();
      });
    },
  };
}

// 14-B B2 (ruling R23, F-d): react-native-web forwards `inert`, so a hidden counter list leaves the Tab order and the
// accessibility tree. No `aria-hidden` (axe aria-hidden-focus in engines without `inert`).
const INERT: Readonly<{ inert: true }> = Object.freeze({ inert: true });
const EMPTY: Readonly<Record<string, never>> = Object.freeze({});

export function webInertProps(hidden: boolean): Readonly<{ inert: true }> | Readonly<Record<string, never>> {
  return hidden ? INERT : EMPTY;
}

// 14-B B3 (ruling R46): react-native-web never maps `accessibilityState.checked` (F-a) and presses a Pressable on Space
// only for buttons (F-c): `aria-checked` carries the state, Space toggles (no page scroll), Enter is left to RNW.
export function webCheckboxProps(o: { checked: boolean; onToggle: () => void }): {
  'aria-checked': boolean;
  onKeyDown: (e: KeyEvent) => void;
} {
  return {
    'aria-checked': o.checked,
    onKeyDown: (e) => {
      const k = e.nativeEvent?.key ?? e.key;
      if (k !== ' ' && k !== 'Spacebar') return;
      e.preventDefault?.();
      o.onToggle();
    },
  };
}

// 14 maint dialog-focus (W-FOCUS, F-2; architect ruling 25 Dec): spread on BottomSheet's `<Modal>` after its props.
// While visible: the shared frozen `{}` (slide-in kept). While closing: a shared frozen `{ animationType: 'none' }`, so
// react-native-web removes the closing Modal and its focus trap at once instead of after the 250 ms slide-out.
const SHEET_CLOSING: Readonly<{ animationType: 'none' }> = Object.freeze({ animationType: 'none' });

export function webSheetProps(visible: boolean): Readonly<{ animationType: 'none' }> | Readonly<Record<string, never>> {
  return visible ? EMPTY : SHEET_CLOSING;
}
