# Test data hygiene
- **Reusable fixture users** (all environments except prod): `+91 90000 00001` E2E Member, `…00002` E2E Staff, `…00003` E2E Admin. Seeded/reset by `scripts/seed-fixtures.ts` at the start of every run; never recreated per run. Test-created users use random `+91 90000 5xxxx` numbers and are deleted at the end of the run.
- Fixture PIN: `482915` on the local/CI ephemeral stack only. Hosted dev/staging use the `FIXTURE_PIN` GitHub secret.
- Synthetic auth emails use `@users.wellnesspass.invalid`; test emails use `.test`. **The app never sends real email/SMS** in R1; any future sender must skip `.test`/`.invalid` domains.
- Never use real member names, phone numbers or screenshots of real members in fixtures, logs, Sentry or PRs.
- The seed script refuses any target that is not localhost or an approved non-production ref (`scripts/assert-dev-ref.sh`, `WP_NONPROD_REFS`).
- Data-writing tests never run against prod; prod gets `@smoke` only.

## Dev purge (dev only)
1. Confirm the target is dev: `bash scripts/assert-dev-ref.sh "$SUPABASE_URL"`.
2. Delete test-created users (phones matching `+91900005%`) from the Supabase dashboard → Authentication, or via the admin API; profiles and pins cascade.
3. Re-run `node scripts/seed-fixtures.ts` to restore the three fixtures.

## Shared-database lanes
PR CI uses an ephemeral database per job, so it needs no lanes. The nightly and manual regression runs are serialised per target by a GitHub concurrency group, so one run at a time per hosted database (N = 1). Revisit if parallel hosted runs are ever needed.
