// 02 step 12 — Playwright globalTeardown (spec Test strategy §5 Cleanup). With a service key (local stack or hosted
// dev only; admin-db refuses anything else): deletes this run's throwaway users (+91 90000 5xxxx only; profiles,
// pins and role assignments cascade) and deactivates this run's e2e-tmp-<runId>-* centers (never deleted).
// Ids come from the per-run ledger files written by test-utils/admin-db.ts. Without a key it does nothing.
// 03 change #8 (D-38): a user holding a membership is never deleted; it is reported as "D-38 rule break" (one check,
// no retry). Member-pool users (+91 90000 6xxxx–9xxxx) are never in the ledger and never deleted.
import fs from 'node:fs';
import { adminDb, hasServiceKey, ledgerPath, membershipProblem, readLedger, runId } from './test-utils/admin-db';

const THROWAWAY_PHONE = /^\+?91900005\d{4}$/;

export default async function globalTeardown() {
  if (!hasServiceKey()) return;
  const id = runId();
  const admin = adminDb();
  const failures: string[] = [];

  for (const userId of readLedger('users', id)) {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error || !data.user) continue; // already deleted by the spec's afterAll
    if (!THROWAWAY_PHONE.test(data.user.phone ?? '')) {
      failures.push(`${userId}: not a +91 90000 5xxxx user, left in place`);
      continue;
    }
    const problem = await membershipProblem(userId);
    if (problem) {
      failures.push(problem);
      continue;
    }
    const del = await admin.auth.admin.deleteUser(userId);
    if (del.error) failures.push(`${userId}: ${del.error.message}`);
  }

  const centers = readLedger('centers', id);
  if (centers.length) {
    const { error } = await admin
      .from('centers')
      .update({ is_active: false })
      .in('id', centers)
      .like('slug', `e2e-tmp-${id}-%`)
      .eq('is_active', true);
    if (error) failures.push(`centers: ${error.message}`);
  }

  for (const kind of ['users', 'centers'] as const) fs.rmSync(ledgerPath(kind, id), { force: true });
  if (failures.length) throw new Error(`global-teardown: cleanup incomplete: ${failures.join('; ')}`);
}
