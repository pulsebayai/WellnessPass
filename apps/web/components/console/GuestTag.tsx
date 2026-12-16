// Web "◇ Guest" tag (08-A, ux-08a.md §1b, §6): an outline chip, text + glyph, never colour alone (07-B guest wording).
// Chosen by `visits.kind = 'guest'` only, never inferred from a missing name. Server-safe (no hooks).
export function GuestTag() {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-green bg-paper px-2 py-0.5 align-middle text-xs font-semibold text-ink">
      <span aria-hidden="true">◇</span> Guest
    </span>
  );
}
