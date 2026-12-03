# Test data hygiene
- **Reusable fixtures** (all environments except prod), seeded/reset by `scripts/seed-fixtures.ts` at the start of every run; never recreated per run (ids stay stable):
  - Centers (upserted by slug, Asia/Kolkata, always re-activated): `e2e-center` E2E Center, `e2e-center-b` E2E Center B.
  - Users and their only active role assignments: `+91 90000 00001` E2E Member (none), `…00002` E2E Staff (staff @ E2E Center), `…00003` E2E Admin (center_admin @ E2E Center), `…00004` E2E Platform Admin (platform_admin), `…00005` E2E Staff B (staff @ E2E Center B).
  - Each seed revokes any other active assignment of a fixture user, resets PIN, `failed_attempts`, `locked_until` and sets `must_change_pin=false`. The seed writes as service role and writes **no audit rows** (non-prod tooling).
  - Tests never remove fixture roles or reset fixture PINs (exceptions: local-only flows on the ephemeral stack, restored by the next seed).
- **Test-created data:** users use random `+91 90000 5xxxx` numbers and are deleted at the end of the run. Centers use slug `e2e-tmp-<runId>-<n>` and name `E2E Tmp <n>`; they are **deactivated, never deleted** (role assignments reference them).
- Fixture PIN: `482915` on the local/CI ephemeral stack only. Hosted dev/staging use the `FIXTURE_PIN` GitHub secret.
- Synthetic auth emails use `@users.wellnesspass.invalid`; test emails use `.test`. **The app never sends real email/SMS** in R1; any future sender must skip `.test`/`.invalid` domains.
- Never use real member names, phone numbers or screenshots of real members in fixtures, logs, Sentry or PRs.
- The seed script refuses any target that is not localhost or an approved non-production ref (`scripts/assert-dev-ref.sh`, `WP_NONPROD_REFS`).
- Data-writing tests never run against prod; prod gets `@smoke` only.

## Dev purge (dev only)
1. Confirm the target is dev: `bash scripts/assert-dev-ref.sh "$SUPABASE_URL"`.
2. Delete test-created users (phones matching `+91900005%`) from the Supabase dashboard → Authentication, or via the admin API; profiles and pins cascade.
3. Re-run `node scripts/seed-fixtures.ts` to restore the five fixture users and two fixture centers. Leftover `e2e-tmp-*` centers stay (deactivated).

## Orphan GoTrue user (`account_conflict`)
`console-admin` `account.create_or_attach` answers 409 `account_conflict` when GoTrue already has a user with the phone but no `profiles` row holds it (a creation that failed outside the compensating delete). The function log line says `account_conflict` and never holds the phone. A possible orphan is also logged up front as `console-admin: compensation skipped <user id>` (A-39: the profile read failed after a failed creation, so the GoTrue user was not deleted); check that id with step 2 below. Any environment; on prod only with the owner's OK.
1. Ask the center admin for the phone in person (it is never in logs or Sentry). In the dashboard → Authentication, find the user by that phone.
2. Confirm it is an orphan: `select 1 from public.profiles where id = '<user id>'` and `select 1 from public.profiles where phone_e164 = '<+91…>'` both return no row, and `role_assignments` has no row for the id.
3. Delete that auth user (dashboard or `auth.admin.deleteUser(id)`); nothing else references it.
4. The center admin retries "Add" with a new temporary PIN. If the conflict persists, stop and open an issue (no phone in it).

## Shared-database lanes
PR CI uses an ephemeral database per job, so it needs no lanes. The nightly and manual regression runs are serialised per target by a GitHub concurrency group, so one run at a time per hosted database (N = 1). Revisit if parallel hosted runs are ever needed.
