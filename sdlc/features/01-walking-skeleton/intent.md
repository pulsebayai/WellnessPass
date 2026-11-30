# Intent: Walking skeleton
Author: sdlc-planner (orchestrator-drafted; role agents are created in this feature) · Status: approved · Date: 2026-11-30
Roadmap item: 01-walking-skeleton · Release: R1 · Moves product metric: none directly (enables all)

## Problem
Nothing exists yet. Until the thinnest end-to-end path runs, from an Android phone through Supabase in Mumbai to the web console, every later feature carries integration risk (EAS builds, sideloading, RLS, Realtime, CI cost). Without a proven regression and evidence kit, the release policy cannot be met.

## Proposed outcome
- pnpm monorepo: `apps/mobile` (Expo), `apps/web` (Next.js), `packages/domain`, `supabase/`.
- Supabase **dev** project (Mumbai) with a first migration: `members` linked to `auth.users`, RLS on.
- **Sign-in with phone + PIN** for a seeded fixture member and fixture staff user (lockout after 5 failures). Activation-code onboarding is built in 03.
- Mobile: sign-in → member home shell ("No center yet") or staff home shell, chosen by role. Installable as a dev-channel APK on a real Android phone.
- Web: admin sign-in → empty console shell; `/tv/[center]` placeholder route. Deployed to Vercel (dev).
- Quality kit: verification scripts, `ci.yml` (full suite, ephemeral DB, docs-only skip), `regression.yml` (nightly dev + dispatch dev/staging/prod-smoke), summary script, read-only smoke suite, fixture hygiene, `sdlc/releases/README.md`, REVIEW.md, production-gate hook, the seven `.claude/agents/`.

## Users & systems affected
Developers and the owner only. Systems: GitHub Actions, Supabase (dev), EAS Build/Update, Vercel.

## Success metrics
1. The APK installs on a real Android phone; the fixture member signs in and sees the home shell.
2. PR CI completes in ≤ 10 min (Maestro excluded per D-07).
3. One manual `regression.yml` run against dev passes and produces an evidence artifact.
4. A docs-only PR skips the suites; a code PR runs all of them.

## Constraints
No Docker locally, so DB and e2e tests run in CI (D-08) · no SMS (D-02) · Android only · fixtures use test phone numbers only · 30-day artifact retention.

## Behaviour that must not change
n/a (new product)

## Out of scope
Centers, roles beyond member/staff/admin flags (02) · admin onboarding, activation codes, credits (03) · QR, orders, queues (04–05) · TV data (06) · staging and prod environments are *created* but not released to · iOS · monitoring beyond Sentry wiring.

## Open questions
1. **Supabase dev project:** the owner created a dedicated WellnessPass project. It is not visible to the connected Supabase connector (which shows only the *Pulsebay Ai* org), so the project ref and region (must be ap-south-1) are still needed.

## Resolved
- Expo (EAS), Vercel and Sentry accounts exist, dedicated to Wellness Pass. **Sentry is in scope** for mobile + web error tracking. Owner performs all logins; secrets go into GitHub/EAS/Vercel env settings, never into the repo.
- GitHub remote: https://github.com/pulsebayai/WellnessPass (reachable, empty).

_Docs-only PR proof for AC-11 (CI must skip the suites)._
