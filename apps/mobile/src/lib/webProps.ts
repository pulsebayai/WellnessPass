// 14 (plan I-1 W-2): web-only props for shared screens. Native build: every helper returns the same frozen empty
// object, so a spread adds nothing on Android (RN honours tabIndex, autoComplete, inputMode, onSubmitEditing there).
const NONE: Readonly<Record<string, never>> = Object.freeze({});

export function webTextInputProps(_kind: 'phone' | 'pin'): Readonly<Record<string, never>> {
  return NONE;
}

export function webSubmitProps(_onSubmit: () => void): Readonly<Record<string, never>> {
  return NONE;
}

export function webRadioProps(_o: {
  groupId: string;
  index: number;
  selectedIndex: number;
  count: number;
  onSelect: (i: number) => void;
}): Readonly<Record<string, never>> {
  return NONE;
}
