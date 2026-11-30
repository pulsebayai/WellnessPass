# Architecture: Wellness Pass
Status: approved · Updated: 2026-11-30

## Stack
- **Monorepo** (pnpm workspaces): `apps/mobile`, `apps/web`, `packages/domain`, `supabase/`. One repo, so business rules are shared.
- **apps/mobile**: Expo (React Native, Expo Router, TypeScript). One Android app with member and staff modes chosen by role. Shipped as an **EAS internal-distribution APK** (sideloaded), with JS fixes delivered by EAS Update per channel (dev/staging/prod). iOS is not in R1.
- **apps/web**: Next.js (App Router, TypeScript, Tailwind). Admin console (desktop-first) and TV board (`/tv/<center>`, read-only). Hosted on Vercel *(proposed)*.
- **packages/domain**: pure TypeScript rules (order state machine, credit rules, token format) used by both apps and mirrored by DB constraints.
- **Backend**: Supabase in the Mumbai region *(confirm availability at project creation)*: Postgres + RLS, Auth, Realtime (queue and TV), Edge Functions for privileged actions (onboarding, overrides).
- **Tests**: Vitest (domain, web) · jest-expo + RNTL (mobile) · pgTAP via `supabase test db` (schema, RLS, ledger) · Playwright (web e2e + smoke) · Maestro (Android e2e).

## Core entities
Member (global identity) 1─* CenterMembership *─1 Center · Subscription (per membership; source, external order ref) · CreditLedger (member_id + center_id; append-only) · Visit 1─2 Order (tea, shake; token, state) · Staff/RoleAssignment (center-scoped) · AuditEvent.

## Auth & permissions
- **R1 sign-in: phone + PIN, no SMS.** The center admin creates the member with their phone after checking it in person (Supabase admin `createUser` with `phone_confirm: true`). The console shows a one-time activation code; the member enters phone + code in the app and sets a 6-digit PIN. The session persists on the device. PIN resets happen only at the center via the admin. Staff and admins use the same mechanism; admins on the web console may use email + password.
- Rate limit plus lockout after 5 failed PIN attempts. OTP (SMS/WhatsApp) is a later roadmap item; the identity model (phone as key) does not change.
- Roles: `member`, `staff` (center), `center_admin` (center), `platform_admin`. Every row carries `center_id`; RLS restricts staff and admins to their assigned centers. Platform-admin actions are audited.

## Cross-cutting rules
- **Credits:** tea = 0, shake = 1. **Exactly 1 credit is debited when the combined tea + shake order is accepted** (D-03). Cancel or no-show → **no automatic refund**; only staff (or admin) can post a compensating `refund` entry, with a mandatory reason, audited. Unrefunded no-shows stay debited. Balance = SUM(ledger) per member + center, and the DB rejects a debit that would take it below 0 (row lock). Tea-only orders are rejected by a DB constraint.
- **Order states:** tea `queued → preparing → served → completed`. Completed is set by the member ("Done with tea") or by staff. Shake: `locked → queued → preparing → served`. The shake unlocks only when tea is completed. Visit completes when the shake is served.
- Every mutation goes through a server function with an idempotency key; one active visit per member per center.
- Every credit, override and role change writes an AuditEvent (actor, before/after, reason).
- The TV board and its Realtime channel expose token, counter and state only.
- Accessibility: status shown with text + icon, never colour alone; staff touch targets ≥ 48 dp.
- Show connection state; a queue action is disabled until the server confirms the previous one.

## External integrations
None in R1. Later: SMS/WhatsApp OTP provider (needs TRAI DLT registration), Play Store.

## Environments & deploy
| Env | Supabase | Web | Mobile | Data |
|---|---|---|---|---|
| dev | `wp-dev` | Vercel preview | EAS `dev` channel APK | fixtures only |
| staging | `wp-staging` | Vercel staging | EAS `staging` channel APK | fixtures only |
| prod | `wp-prod` | Vercel prod | EAS `production` channel APK | **real data only here** |
Migrations: files in `supabase/migrations` → dev on merge → staging at release → prod after sign-off. There is no local Docker on the owner's machine, so DB and e2e tests run in GitHub Actions.

## Release & regression policy (every release)
Regression = the whole suite (unit, DB/security, web e2e, Android e2e). Tests accumulate and are never edited to pass.
1. **Every PR:** lint, typecheck, unit, build, DB tests (ephemeral `supabase start` built only from migrations, no secrets) and Playwright run as parallel jobs, target ≤ 10 min; merge only when green; the PR carries the AC → test → result table. **Exception (D-07):** Maestro Android e2e runs only on PRs labelled `mobile-e2e` and in the nightly, because of emulator cost.
2. **Nightly:** full suite including Maestro against dev; a failure notifies the owner. Also checks (a) every migration file is applied on dev (diff live schema vs files), (b) queue and ledger query timing on seeded volume (≥ 50k ledger rows), (c) hosted-only behaviour (Auth settings, RLS on Realtime, Vercel protection).
   Docs-only skip: changes only under `sdlc/**` or `*.md` run a "what changed" job and skip the suites. A code PR's last commit must have a full green run; release evidence cites that run.
3. **Every release:** (a) main green · (b) `regression.yml` passes against staging URLs + staging APK · (c) manual checklist on staging, including on a real Android phone · (d) owner approval. **Prod: smoke only** (web read-only smoke + API health). No data-writing tests against prod.
4. **Evidence:** every run uploads JUnit/JSON/HTML artifacts (30-day retention); each release commits `sdlc/releases/<Rn>.md` and copies summaries to `sdlc/releases/<Rn>/evidence/` (kept in git, so they outlive artifacts).
Release sign-off: Sid Krishnaraj · Evidence retention: 30 days (artifacts; to be revisited) · Regulated data never in fixtures: real phone numbers and member names. Fixtures use `+91 90000 0xxxx` test numbers and `.test` emails.
Test paths (tester-only): `**/*.test.ts`, `**/*.test.tsx`, `apps/web/e2e/**`, `apps/mobile/.maestro/**`, `supabase/tests/**`, `**/__fixtures__/**`, `**/test-utils/**`.

## Role orchestration
All seven roles on Opus 5.5 (`.claude/agents/`); builder never edits test paths, tester never edits source, verifier and reviewer are read-only.

## Decision log
| Date | Decision | Reason | Feature |
|---|---|---|---|
| 2026-11-30 | D-01 Android APK (sideloaded, EAS) for member + staff in R1; Next.js for admin + TV; iOS later | Owner requirement; avoids store review for pilot | — |
| 2026-11-30 | D-02 Phone + PIN with in-person admin activation instead of SMS OTP in R1 | Avoids DLT registration lead time; onboarding is face to face | — |
| 2026-11-30 | D-03 Debit 1 credit when combined order is accepted; refunds only manual by staff/admin with reason | Owner: tea + shake always go together; supersedes PRD "debit on serve". Risk: no-shows stay charged unless staff act | — |
| 2026-11-30 | D-04 Member marks tea Completed; staff can too; staff mark Served | Staff cannot see when member finishes | — |
| 2026-11-30 | D-05 External purchase = manual entry with external order ID | Owner decision; PRD §12 open item closed | — |
| 2026-11-30 | D-06 Evidence retention 30 days (below 90-day default) | Owner decision; revisit before wider rollout | — |
| 2026-11-30 | D-07 Maestro on labelled PRs + nightly, not every PR | Emulator cost/time; risk: Android regressions found up to 1 day late | — |
| 2026-11-30 | D-08 DB/e2e tests run in GitHub Actions, not locally | No Docker on owner machine | — |
| 2026-11-30 | D-09 Single release R1 = all features 01–08, end-to-end pilot | Owner decision; risk: first real-member feedback only after all 8 features | — |
