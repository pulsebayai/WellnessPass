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
