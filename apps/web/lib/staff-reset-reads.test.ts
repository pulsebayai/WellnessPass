// 03 step A14 — UX-AC-18 "no membership read is made for it" (owner cut: the staff Reset PIN dialog always shows the
// generic sentence "If they are also a member somewhere, this PIN is used there too.", so the Staff page, person
// detail and the shared Reset PIN dialog never read memberships; spec UX §8, API → Reads "Staff list / person detail:
// unchanged"; O-1).
// Static guard over the source files of those surfaces: none names a membership relation. The Staff page's reads
// live in its section component (`StaffTable.tsx`), so that file is checked with it.
// Expected GREEN at the test commit (guard): the verifier checks it fails on an injected reference.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Surface → source files (relative to apps/web). */
const SURFACES: Record<string, string[]> = {
  'Staff page': ['app/console/staff/page.tsx', 'components/console/StaffTable.tsx'],
  'person detail': ['app/console/people/[assignmentId]/page.tsx'],
  'Reset PIN dialog (PersonRowActions)': ['components/console/PersonRowActions.tsx'],
};

/** Membership relations (03 M1): the base table, the roster view and the per-membership reset decision. */
const FORBIDDEN = ['center_memberships', 'member_roster', 'member_reset_permission'];

function source(rel: string): string {
  const file = path.join(WEB, rel);
  expect(fs.existsSync(file), `${rel} exists`).toBe(true);
  const text = fs.readFileSync(file, 'utf8');
  expect(text.length, `${rel} is not empty`).toBeGreaterThan(0);
  return text;
}

describe('staff Reset PIN surfaces make no membership read (UX-AC-18, owner cut)', () => {
  for (const [surface, files] of Object.entries(SURFACES)) {
    for (const rel of files) {
      it(`${surface}: ${rel} references no ${FORBIDDEN.join(', ')}`, () => {
        const text = source(rel);
        for (const name of FORBIDDEN) {
          expect(text.includes(name), `${rel} references ${name}`).toBe(false);
        }
      });
    }
  }

  it('the checked files are the live surfaces (staff page renders StaffTable; both use PersonRowActions)', () => {
    expect(source('app/console/staff/page.tsx')).toMatch(/from '@\/components\/console\/StaffTable'/);
    expect(source('components/console/StaffTable.tsx')).toMatch(/from '\.\/PersonRowActions'/);
    expect(source('app/console/people/[assignmentId]/page.tsx')).toMatch(/from '@\/components\/console\/PersonRowActions'/);
    expect(source('components/console/PersonRowActions.tsx')).toMatch(/Reset PIN/);
  });
});
