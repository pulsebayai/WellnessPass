// Tokens from sdlc/product/references/ui-reference.md
export const colors = {
  cream: '#f6f6ef', paper: '#fffefa', ink: '#173b32', green: '#245c48', lime: '#c8df85',
  mint: '#dcebe1', muted: '#5c6e65', line: '#e3e8de', danger: '#9b2c1f',
  // 05 (designer B3, spec UX §9a): fill behind danger text (Cancel visit row, cancel/refund button); danger on it 6.33:1.
  dangerSoft: '#f7e8df',
} as const;
export const radius = { input: 12, card: 24 } as const;
