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
  dataSet: { wpRadio: string };
  onKeyDown: (e: KeyEvent) => void;
} {
  const tabbable = o.index === (o.selectedIndex < 0 ? 0 : o.selectedIndex);
  return {
    tabIndex: tabbable ? 0 : -1,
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
