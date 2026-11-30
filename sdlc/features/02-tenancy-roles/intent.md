# Intent: Tenancy and center-scoped roles
Author: sdlc-planner · Status: approved (owner, 30 Nov 20:31 IST) · Date: 2026-11-30
Roadmap item: 02-tenancy-roles · Release: R1 · Moves product metric: Credit accuracy (enabler only, see Success metrics)

## Problem
After 01, the only notion of "who may do what" is a global `profiles.app_role` flag (temporary by design, 01 spec) [Certain]. There are no centers, so nothing can be scoped to a tenant. Every later feature (members, ledger, queue, TV) needs "user has role X at center Y", enforced by the database (Principle 3, PRD 13.2/13.5). Staff and admin accounts can today only be created by the fixture seed script, so a real center cannot be set up without a developer.

## Proposed outcome
- **Centers:** name, location (free text), timezone (default `Asia/Kolkata`), a stable public identifier for the QR/TV (slug, no personal or credit data), active flag. Platform admin creates, lists, deactivates.
- **Center-scoped role assignments** (`staff`, `center_admin` per center; `platform_admin` global) replace `profiles.app_role`, which is migrated then dropped. Reusable RLS helper(s) so every later table can say "caller has role X at this `center_id`". Helpers read the assignment table on each query (no role claims in the JWT), so a removal takes effect at once [Likely; architect confirms].
- **Accounts:** platform admin creates center admins; center admin (own center) or platform admin creates staff, entering name + phone + a one-time temporary PIN handed over in person. Assign/remove roles with the same permissions. Privileged writes go through server functions with idempotency keys.
- **Forced PIN change:** an account with a temporary PIN must set a new PIN at first sign-in, on mobile and web, before any other action works, enforced server-side.
- **Audit events:** append-only table (actor, action, object, center_id, before/after, reason, timestamp), exactly one row per center, role or account change, written in the same transaction. No UPDATE/DELETE by any role. PINs and hashes never appear in before/after. No read screen (07).
- **Web console** admits users with an active `center_admin` assignment or `platform_admin` only, shows the active center, and has a center picker when there is more than one. Screens: platform admin Centers (list/create/deactivate, add center admin); center admin Staff (list/add/remove at the active center).
- **Mobile** picks staff mode from role assignments: a staff or center-admin role at ≥ 1 active center → staff mode, showing the assigned center name(s). Otherwise member mode, which is unchanged.

## Users & systems affected
Platform admin, center admin (web) · staff (Android) · members: sign-in path only · Supabase schema/RLS, `pin-login` + new privileged function(s), web console, mobile home routing, fixture seed, pgTAP/Deno/Playwright/Maestro suites, architecture.md (02 holds the lock).

## Success metrics
Feature-level, all measurable in CI or at the staging checklist:
1. **Isolation:** a pgTAP matrix over every 02 table × {anon, member, staff@A, center_admin@A, platform_admin} shows 0 rows of center B readable by A-scoped roles and 0 successful cross-center writes. The matrix becomes the template 03–08 extend.
2. **Audit completeness:** for every mutating function, a test asserts exactly 1 audit row per change with actor, center and reason. UPDATE/DELETE on `audit_events` fails for every role.
3. **Forced PIN change:** 0 endpoints or tables reachable with a temporary-PIN account before the change (Deno + e2e).
4. **Setup time:** platform admin creates a center and its admin, the admin signs in, changes PIN and adds 2 staff, and both staff sign in on Android. Target ≤ 15 min wall clock, stopwatch-timed once on staging (checklist evidence).
5. **No regression:** all 01 tests still pass, apart from the intentional changes listed below.

Link to credit accuracy (honest): 02 creates no credits. It is the precondition, because a ledger cannot be trusted if another center's staff can read or write it. 02 cannot move the metric itself.

## Constraints
Phone + PIN only, no SMS (D-02/D-10) · DB, function and e2e tests in CI only (D-08) · grants rule (D-14): every new table revokes TRUNCATE/TRIGGER/REFERENCES and grants `service_role` explicitly; SECURITY DEFINER functions revoke EXECUTE from public/anon/authenticated · fixtures use only `+91 90000 0xxxx` and names like "E2E Center Admin" · no role beyond D-16 · sign-outs stay `scope: 'local'` · 02 must not depend on issue #5 · fits ~2 weeks (see Q5).

## Behaviour that must not change
Fixture member/staff/admin sign-in (phones `…0001/2/3`) · lockout (5 failures → 15 min, atomic) and the generic "Phone or PIN is incorrect" for unknown phones · web role check before any cookie is written; httpOnly/Secure/SameSite=Lax cookies; security headers · `/tv/demo` placeholder with no sign-in and no DB lookup · offline and a11y behaviour of sign-in · AC-8: a user reads only their own profile, except as widened deliberately for admins (below).
**Intentional changes** (spec ACs + tester-updated tests, not weakening): the fixture staff and admin are assigned to a seeded fixture center (`E2E Center`), so staff home shows the center instead of "No center assigned". "Admin" means `center_admin` at an active center. A 4th fixture platform admin (`+91 90000 00004`) is added. Center admins can read the profiles of staff at their center. [Likely] Hosted dev holds only fixture users, so the data migration is fixture-only; prod has no users yet [Certain].

## Out of scope
Members/center memberships, activation codes, member PIN set/reset, subscriptions, ledger (03) · QR scanning, center confirmation (04) · TV data/Realtime (06) · audit view screen, overrides (07) · center config for flavors/counters/plans (08) · cross-center transfers · deleting accounts or centers (deactivate only) · issue #5 (separate maint PR) · OTP · iOS.

## Decisions already made
- 2026-11-30 (owner, chat 19:40 IST): 02 holds the **schema lock and the architecture lock**.
- 2026-11-30 (owner): staff and center-admin **accounts are created in 02**. Platform admin creates center admins; center admin (own center) or platform admin creates staff. Name + phone + temporary PIN handed over in person; a **PIN change is forced at first sign-in** (mobile and web).
- 2026-11-30 (owner): staff assign/remove by center admin (own center) or platform admin anywhere. **Every role change is audited.**
- 2026-11-30 (owner): **issue #5 is a separate maint PR.** 02 does not depend on it; if both touch `pin-login`, #5 merges first.
- Earlier: D-16 roles matrix, D-17 no expiry + manual pause, D-02/D-10 phone + PIN auth, D-14 grants.

## Open questions — resolved (owner, 30 Nov 2026 20:31 IST, all recommended defaults)
1. **Phone already has an account:** attach the role to the existing person; they keep their current PIN; the temporary PIN field is ignored. UI says "Existing Wellness Pass account, they keep their current PIN". Accepted leak: creator learns the phone has an account (same class as D-15).
2. **Member and staff on mobile:** staff mode wins; a "Member view" switch is added in 03 once memberships exist.
3. **Forced PIN change:** `pin-login` mints no session for a temporary PIN and returns `pin_change_required`; a new `pin-change` function (phone + temporary PIN + new PIN, same lockout) sets the PIN, then mints the session. Issue #5 merges first if both are open; 02 rebases.
4. **Forgotten PIN (staff/admins, before 03):** in 02, whoever may create the account may "reset to a new temporary PIN" (audited, clears lockout, forces a change), reusing the Q3 path.
5. **Size:** one feature, two milestones. **A** (mergeable alone): all 02 migrations (centers, assignments, audit, RLS helpers, `must_change_pin`, `app_role` migration), fixture center, role-based routing on web + mobile. **B** (no migrations): account-creation, PIN-change and PIN-reset functions, console screens. If A has not merged by day 6, the orchestrator proposes 02a/02b to the owner. **Amended by owner (orchestrator's recommendation):** A may merge early to cut merge risk, but **03 does not start build until B merges**, because 03's member creation must reuse B's account/PIN function; 03 may draft intent and spec meanwhile. The schema lock stays with 02 until B merges.
