# Test data hygiene
- **Reusable fixtures** (all environments except prod), seeded/reset by `scripts/seed-fixtures.ts` at the start of every run; never recreated per run (ids stay stable):
  - Centers (upserted by slug, Asia/Kolkata, always re-activated): `e2e-center` E2E Center, `e2e-center-b` E2E Center B.
  - Users and their only active role assignments: `+91 90000 00001` E2E Member (none), `…00002` E2E Staff (staff @ E2E Center), `…00003` E2E Admin (center_admin @ E2E Center), `…00004` E2E Platform Admin (platform_admin), `…00005` E2E Staff B (staff @ E2E Center B).
  - Each seed revokes any other active assignment of a fixture user, resets PIN, `failed_attempts`, `locked_until` and sets `must_change_pin=false` (service role, no audit rows).
  - Seed order: centers re-activated → fixture menus → fixture users, roles, PIN reset → fixture wallets.
  - **Fixture menus (04 AC-20):** both fixture centers get the placeholder menu `MENU_DEFAULT` from `scripts/menu-default.ts` (tea flavors Ginger, Lemon, Peach; temperatures Hot, Cold; shakes Vanilla, Chocolate, Strawberry; placeholder content until the owner supplies real menus, Q11), written through `public.ops_upsert_menu_item` (the only write path; service role). Upsert by (center, kind, code): ids stay stable, a drifted label or sort order is restored, items are set active and never deactivated, extra items are left alone. The menu step writes no ledger, visit, order or audit row.
  - **Tests only read fixture menus** (never deactivate or relabel them; a test that drifts a label restores it). Tests that need their own menu use a throwaway `e2e-tmp-*` center and write `MENU_DEFAULT` there with `ops_upsert_menu_item`.
  - **Check-ins:** fixtures `…00001`/`…00002` are **never checked in** (a check-in debits their wallet). Every check-in uses a fresh pool member (`+91 90000 6xxxx–9xxxx`) with its own grant or opening balance (O-5: one active visit per member per center).
  - **Fixture wallets (03 AC-29):** `…00001` E2E Member: opening balance 10 at E2E Center, and grant 5 with order ID `E2E-FIX-B-0001` at E2E Center B (two-center wallet); `…00002` E2E Staff: opening balance 3 at E2E Center (staff Member view). Actors: `…00003` at E2E Center, `…00004` at E2E Center B; consent confirmed with `PRIVACY_NOTICE_VERSION`.
  - The first seed writes the fixture memberships and wallet entries through the real SQL functions (with their audit rows); a re-seed writes none. The seed exits **4** on wallet drift and prints only the membership id. Exit 4 stops `deploy.yml` before the Web and EAS steps.
  - Wallet rule (live entries only; a voided entry and its void row are ignored): no live entries → the seed (re-)enters the target; live entries exactly equal to the target → nothing; anything else → drift (exit 4).
  - **Tests never write to fixture wallets** (no grant, opening balance, void, pause, rename or order with `…00001`/`…00002`); they only read them.
  - Tests never remove fixture roles or reset fixture PINs (exceptions: local-only flows on the ephemeral stack, restored by the next seed).
- **Queue actions (05):** fixtures `…00001`/`…00002` are never checked in, cancelled or refunded. Fixture staff at E2E Center act (ephemeral Maestro only) on **pool** members' visits only. Pool members may check in again once their visit has ended; every test ends the visits it starts (serve, or cancel through `queue-action` / `queue_cancel_visit`), so the pool stays reusable. Pool staff and pool members both come from `+91 90000 6xxxx–9xxxx`.
  - Hosted (nightly) `queue-action.test.ts` uses **one** reusable center per environment, `e2e-queue-n` "E2E Queue N": looked up by slug, created once if missing, reactivated at the start and deactivated at the end; never a new center per run or per case. It reuses a fixed small pool ("E2E Queue Pool 1–4", "E2E Queue Staff 1–2", "E2E Queue CA") found by display name and created once; each run grants its members only what it debits.
  - Leftover guard: an active visit found at the start (a crashed run) is cancelled without refund and logged; it is never read as a result.
  - **Platform settings are shared state:** hosted tests never change `platform_settings` (or send identical values → `noop:true`); ephemeral tests that change it restore the defaults (2000 ms, 2000 ms, 60 s) at the end.
  - Ephemeral stack only: a throwaway center per file is fine. The stale-visit timezone trick (check in at `Pacific/Pago_Pago`, then set the center to `Pacific/Kiritimati` as owner) is used only on throwaway centers.
- **Credit adjustments (07):** fixture wallets (`…00001`, `…00002`) are never adjusted. Adjustments, refunds and visits only on **pool** members `+91 90000 6xxxx–9xxxx` at throwaway centers `e2e-tmp-*`, or at the reusable hosted center `e2e-adjust-n` "E2E Adjust N" (looked up by slug, reactivated at the start, deactivated in `finally`; fixed pool "E2E Adjust Pool 1–3", "E2E Adjust CA 1–2", each run adding only its own ledger rows to pool wallets).
  - Pool admins for the D-41 own-membership cases also come from the pool. Fixture CA (`…00003`) and PA (`…00004`) only read (audit page at E2E Center; Platform scope) or act at throwaway centers where the PA's role allows it.
  - Adjustment reasons carry a run marker (`E2E adjust <runId>`) and never a phone or name. pgTAP personas use `+91 90000 030xx`/`044xx` in-transaction and are rolled back. Volume members (`2xxxx`) are never adjusted.
- **Guest visits (07-B):** guests need no account, so **no pool member and no fixture wallet** is used for a guest. Actors: Deno (fn) — fixed pool "E2E Guest Staff 1–2", "E2E Guest CA" (`+91 90000 6xxxx–9xxxx`, never deleted), throwaway `5xxxx` users for pending-PIN and rate-limit cases; Playwright — pool staff at throwaway centers; Maestro — fixture staff `…00002` at E2E Center on the **ephemeral** stack only.
  - Centers: ephemeral/PR — throwaway `e2e-tmp-<runId>-<n>`; hosted (nightly, fn) — **one reusable center `e2e-guest-n`** (looked up by slug, created once if missing, reactivated at the start, test menu upserted through `ops_upsert_menu_item`, deactivated in `finally`). Never `e2e-queue-n` or `e2e-adjust-n` (their files reconcile every visit of the center), never E2E Center on hosted dev.
  - Every guest visit a test creates ends in that test (served or cancelled without refund), so no stale guest visit is left; hosted growth ≤ 5 guest visits + 10 orders + their audit rows per nightly at `e2e-guest-n` (owner 15 Dec, commit 54e0d73: 5, was 3, so the B4 refusal cases also run on hosted dev). pgTAP personas `+91 90000 030xx`, in-transaction, rolled back. Cancel reasons carry a run marker, never a phone or name.
  - 07-B down test (`07b_down.test.sh`, ephemeral only): phones `+91 90000 07092` / `+91 90000 67092`.
- **Test-created data:** users use random `+91 90000 5xxxx` numbers and are deleted at the end of the run; the `5xxxx` range **never gets a membership**. Centers use slug `e2e-tmp-<runId>-<n>` and name `E2E Tmp <n>`; they are **deactivated, never deleted** (role assignments reference them).
- **Member pool:** any test user that gets a membership comes from `+91 90000 6xxxx–9xxxx` and is **never deleted** (D-38: memberships and wallet history are never deleted, so their accounts cannot be).
- **Volume range:** `+91 90000 2xxxx` members and the probe admin `+91 90000 29990`, dev only (`scripts/assert-dev-db-url.sh`), never deleted.
- **Volume menus (04 AC-20):** `scripts/seed-volume.ts` writes the same `MENU_DEFAULT` at `vol-a` and `vol-b` on every run, in SQL sent with psql after its guards that calls `public.ops_upsert_menu_item` (never a direct `menu_items` insert, never REST).
- Fixture PIN: `482915` on the local/CI ephemeral stack only. Hosted dev/staging use the `FIXTURE_PIN` GitHub secret.
- Synthetic auth emails use `@users.wellnesspass.invalid`; test emails use `.test`. **The app never sends real email/SMS** in R1; any future sender must skip `.test`/`.invalid` domains.
- Never use real member names, phone numbers or screenshots of real members in fixtures, logs, Sentry or PRs.
- The seed script refuses any target that is not localhost or an approved non-production ref (`scripts/assert-dev-ref.sh`, `WP_NONPROD_REFS`).
- Data-writing tests never run against prod; prod gets `@smoke` only.

## Dev purge (dev only)
1. Confirm the target is dev: `bash scripts/assert-dev-ref.sh "$SUPABASE_URL"`.
2. Delete test-created users (phones matching `+91900005%`) **that have no membership** (`center_memberships`) from the Supabase dashboard → Authentication, or via the admin API; profiles and pins cascade. Never delete pool (`6xxxx–9xxxx`), volume (`2xxxx`) or fixture users.
3. Re-run `node scripts/seed-fixtures.ts` to restore the five fixture users, two fixture centers and fixture wallets. Leftover `e2e-tmp-*` centers stay (deactivated).

## Fixture wallet drift (seed exit 4)
The seed printed `fixture wallet drift: <membership id>`: that fixture wallet has live entries other than its target (e.g. a stray test write). Never DELETE or UPDATE ledger rows.
1. In the console (as an admin other than the member, D-41), open that membership's history and **void** the stray live entry with a reason (a compensating entry). If the target entry itself is wrong, void it too.
2. Re-run the seed (or `deploy.yml`). If the live set is now exactly the target, nothing is written; if it is empty, the seed re-enters the target.

## Orphan GoTrue user (`account_conflict`)
`console-admin` `account.create_or_attach` answers 409 `account_conflict` when GoTrue already has a user with the phone but no `profiles` row holds it (a creation that failed outside the compensating delete). The function log line says `account_conflict` and never holds the phone. A possible orphan is also logged up front as `console-admin: compensation skipped <user id>` (A-39: the profile read failed after a failed creation, so the GoTrue user was not deleted); check that id with step 2 below. Any environment; on prod only with the owner's OK.
1. Ask the center admin for the phone in person (it is never in logs or Sentry). In the dashboard → Authentication, find the user by that phone.
2. Confirm it is an orphan: `select 1 from public.profiles where id = '<user id>'` and `select 1 from public.profiles where phone_e164 = '<+91…>'` both return no row, and `role_assignments` has no row for the id.
3. Delete that auth user (dashboard or `auth.admin.deleteUser(id)`); nothing else references it.
4. The center admin retries "Add" with a new temporary PIN. If the conflict persists, stop and open an issue (no phone in it).

## Shared-database lanes
PR CI uses an ephemeral database per job, so it needs no lanes. The nightly and manual regression runs are serialised per target by a GitHub concurrency group, so one run at a time per hosted database (N = 1). Revisit if parallel hosted runs are ever needed.
