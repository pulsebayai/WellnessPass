// Status as text + icon, never colour alone (spec UX §0, UX-AC-18). The icon is decorative; the text carries it.
export type Status = 'active' | 'inactive' | 'must_set_pin' | 'paused';

const BADGES: Record<Status, { icon: string; text: string; className: string }> = {
  active: { icon: '●', text: 'Active', className: 'bg-mint text-green' },
  inactive: { icon: '○', text: 'Inactive', className: 'bg-line text-ink' },
  must_set_pin: { icon: '!', text: 'Must set PIN', className: 'bg-lime text-ink' },
  // 03: membership paused by a center admin (D-17; spec UX §0 "‖ Paused", ink on line).
  paused: { icon: '‖', text: 'Paused', className: 'bg-line text-ink' },
};

export function StatusBadge({ status }: { status: Status }) {
  const b = BADGES[status];
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${b.className}`}>
      <span aria-hidden="true">{b.icon}</span> {b.text}
    </span>
  );
}
