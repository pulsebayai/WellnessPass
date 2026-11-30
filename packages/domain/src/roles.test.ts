// 02 step 3 (FR-9, AC-28, AC-24 domain side): mobile mode and console admission from my_role_assignments rows.
// Contract: plan.md Decisions P-1 + architect ruling P-1 (neither function filters by is_active; the view does).
import { describe, expect, it } from 'vitest';
import { consoleAccess, mobileMode, staffRoles, type ConsoleCenter, type RoleAssignmentRow, type StaffRole } from './roles';

const A: ConsoleCenter = { id: '00000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const B: ConsoleCenter = { id: '00000000-0000-4000-8000-00000000000b', name: 'Bravo Test Center', slug: 'bravo-test' };
const C: ConsoleCenter = { id: '00000000-0000-4000-8000-00000000000c', name: 'Alpha Test Center', slug: 'alpha-test' };

let n = 0;
function row(role: StaffRole, center: ConsoleCenter | null): RoleAssignmentRow {
  n += 1;
  return {
    id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    role,
    center_id: center?.id ?? null,
    center_name: center?.name ?? null,
    center_slug: center?.slug ?? null,
    center_location: center ? 'Test location' : null,
    center_timezone: center ? 'Asia/Kolkata' : null,
  };
}

describe('staffRoles', () => {
  it('lists the three center-scoped and platform roles in enum order', () => {
    expect([...staffRoles]).toEqual(['staff', 'center_admin', 'platform_admin']);
  });
});

describe('mobileMode', () => {
  it('no rows → member', () => {
    expect(mobileMode([])).toBe('member');
  });
  it('staff → staff', () => {
    expect(mobileMode([row('staff', A)])).toBe('staff');
  });
  it('center_admin → staff', () => {
    expect(mobileMode([row('center_admin', A)])).toBe('staff');
  });
  it('platform_admin only → member', () => {
    expect(mobileMode([row('platform_admin', null)])).toBe('member');
  });
  it('member + staff → staff (platform_admin plus a staff row at a center)', () => {
    expect(mobileMode([row('platform_admin', null), row('staff', B)])).toBe('staff');
  });
});

describe('consoleAccess', () => {
  it('platform_admin row wins, centers = passed active centers sorted by name (localeCompare)', () => {
    const rows = [row('center_admin', A), row('platform_admin', null), row('staff', B)];
    const active = [A, B, C];
    expect(consoleAccess(rows, active)).toEqual({ admitted: true, role: 'platform_admin', centers: [C, B, A] });
    // input not mutated
    expect(active).toEqual([A, B, C]);
  });

  it('platform_admin with no active centers → admitted with an empty list', () => {
    expect(consoleAccess([row('platform_admin', null)], [])).toEqual({ admitted: true, role: 'platform_admin', centers: [] });
  });

  it('center_admin rows → admitted with those centers, sorted', () => {
    const rows = [row('center_admin', A), row('staff', C), row('center_admin', B)];
    // activeCenters is ignored for a center admin: their centers come from their own rows
    expect(consoleAccess(rows, [C])).toEqual({ admitted: true, role: 'center_admin', centers: [B, A] });
  });

  it('staff only → {admitted:false}', () => {
    expect(consoleAccess([row('staff', A), row('staff', B)], [A, B])).toEqual({ admitted: false });
  });

  it('no rows → {admitted:false}', () => {
    expect(consoleAccess([], [A, B, C])).toEqual({ admitted: false });
  });

  it('center_admin row with null center_id is ignored', () => {
    expect(consoleAccess([row('center_admin', null)], [A])).toEqual({ admitted: false });
    expect(consoleAccess([row('center_admin', null), row('center_admin', A)], [A, B])).toEqual({
      admitted: true,
      role: 'center_admin',
      centers: [A],
    });
  });
});
