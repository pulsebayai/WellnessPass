# Architecture: Wellness Pass
Status: approved · Updated: 2026-11-30 (01 merged)

## Stack
- **Monorepo** (pnpm workspaces): `apps/mobile`, `apps/web`, `packages/domain`, `supabase/`. One repo, so business rules are shared.
- **apps/mobile**: Expo (React Native, Expo Router, TypeScript). One Android app with member and staff modes chosen by role. Shipped as an **EAS internal-distribution APK** (sideloaded), with JS fixes delivered by EAS Update per channel (dev/staging/prod). iOS is not in R1.
- **apps/web**: Next.js 16 (App Router, `proxy.ts`, TypeScript, Tailwind). Admin console (desktop-first) and TV board (`/tv/<center>`, read-only). Hosted on Vercel, functions in `bom1` (Mumbai) next to Supabase.
- **packages/domain**: pure TypeScript rules (order state machine, credit rules, token format) used by both apps and mirrored by DB constraints.
- **Backend**: Supabase, ap-south-1 (Mumbai): dev `ywubiirafqprhipoihak` (free-tier account); staging (free-tier account, tbd); prod (Pulsebay Ai Pro org, tbd). Postgres + RLS, Auth, Realtime (queue and TV), Edge Functions for privileged actions (onboarding, overrides).
- **Tests**: Vitest (domain, web) · jest-expo + RNTL (mobile) · pgTAP via `supabase test db` (schema, RLS, ledger) · Playwright (web e2e + smoke) · Maestro (Android e2e).

## Core entities
Member (global identity) 1─* CenterMembership *─1 Center · Subscription (per membership; source, external order ref) · CreditLedger (member_id + center_id; append-only) · Visit 1─2 Order (tea, shake; token, state) · Staff/RoleAssignment (center-scoped) · AuditEvent.

## Auth & permissions
- **R1 sign-in: phone + PIN, no SMS (D-02, D-10).** The center admin creates the member after checking the phone in person; activation code + PIN set-up arrive in 03. Auth users have **no password** (synthetic email `u-<uuid>@users.wellnesspass.invalid`); Edge Function `pin-login` checks the PIN (bcrypt in service-only `auth_pins`) and mints the session server-side via a magic-link token hash that is never emailed. Staff and admins (web console too) use the same phone + PIN.
- Lockout: 5 failed attempts → 15 min, counted atomically in `public.pin_attempt()` under a row lock. Per-IP limit 60/min (secondary, D-19): the browser IP forwarded by the web console with `PIN_LOGIN_FORWARD_SECRET`; else the platform-set client-IP header named in `PIN_LOGIN_CLIENT_IP_HEADER` (hosted: `cf-connecting-ip`; missing/invalid → one shared `no-client-ip` bucket); local stack (unset): right-most X-Forwarded-For. Accepted pilot risks: lockout reveals that a phone has an account; anyone can trigger a 15-min lockout for a known phone.
- Sign-outs use `scope: 'local'` (never revoke a user's other devices). Web role is checked before any session cookie is written; cookies are httpOnly, SameSite=Lax, Secure. OTP (SMS/WhatsApp) is a later roadmap item; the identity model (phone as key) does not change.
- Roles (D-16, built in 02): `member`, `staff` (center), `center_admin` (center), `platform_admin`. No separate "center owner" role in R1. Every row carries `center_id`; RLS restricts staff and admins to their assigned centers. Platform-admin actions are audited.

  | Can do | Member | Staff | Center admin | Platform admin |
  |---|---|---|---|---|
  | Own profile, balance, visits | ✓ | — | — | — |
  | Queue actions at their center | — | ✓ | ✓ | — |
  | Members, credits, refunds at their center | — | refunds only | ✓ | — |
  | Overrides | — | — | ✓ (with reason) | ✓ (with reason, audited) |
  | Create centers, assign center admins | — | — | — | ✓ |

## Cross-cutting rules
- **Membership validity (D-17):** credits never expire by date; a membership is inactive only when a center admin pauses it manually (with reason, audited) or it has 0 credits for ordering purposes.
- **Credits:** tea = 0, shake = 1. **Exactly 1 credit is debited when the combined tea + shake order is accepted** (D-03). Cancel or no-show → **no automatic refund**; only staff (or admin) can post a compensating `refund` entry, with a mandatory reason, audited. Unrefunded no-shows stay debited. Balance = SUM(ledger) per member + center, and the DB rejects a debit that would take it below 0 (row lock). Tea-only orders are rejected by a DB constraint.
- **Order states:** tea `queued → preparing → served → completed`. Completed is set by the member ("Done with tea") or by staff. Shake: `locked → queued → preparing → served`. The shake unlocks only when tea is completed. Visit completes when the shake is served.
- Every mutation goes through a server function with an idempotency key; one active visit per member per center.
- Every credit, override and role change writes an AuditEvent (actor, before/after, reason).
- The TV board and its Realtime channel expose token, counter and state only.
- **Database grants (every migration):** RLS on every table; revoke from `anon`/`authenticated` what they must not have, including **TRUNCATE, TRIGGER, REFERENCES** (hosted default privileges grant them; TRUNCATE bypasses RLS); grant `service_role` explicitly (hosted does not by default); SECURITY DEFINER functions: revoke EXECUTE from public/anon/authenticated. Enforced by pgTAP 0002/0004.
- **Dependencies:** Edge Functions pin exact npm versions; CI tools (vercel, eas-cli) are version-pinned.
- **Error tracking:** Sentry (web `wp-web`, mobile `wp-mobile`); every event and breadcrumb goes through `scrubEvent` (PINs, phones incl. E.164, tokens, cookies).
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
Migrations: files in `supabase/migrations` → dev on merge to main (`deploy.yml`) → staging at release → prod after sign-off, **prod only from main** and behind the GitHub `prod` environment reviewer. DB, function and e2e tests run in GitHub Actions only (D-08: no Docker images reachable locally or from Claude's workspace). Web dev URL: https://wellnesspass-dev.vercel.app (Vercel protection; CI uses a bypass cookie scoped to our origin). Mobile: EAS project `wellnesspass/wellnesspass`, channels dev/staging/production; APKs sideloaded.

## Release & regression policy (every release)
Regression = the whole suite (unit, DB/security, web e2e, Android e2e). Tests accumulate and are never edited to pass.
1. **Every PR:** lint, typecheck, unit, build, DB tests (ephemeral `supabase start` built only from migrations, no secrets) and Playwright run as parallel jobs, target ≤ 10 min; merge only when green; the PR carries the AC → test → result table. **Exception (D-07):** Maestro Android e2e runs only on PRs labelled `mobile-e2e` and in the nightly, because of emulator cost.
2. **Nightly (02:30 IST):** functions + Auth-settings + web e2e against hosted dev; Maestro against an ephemeral stack (hosted backend behaviour is covered by the hosted suites); a failure opens a `nightly-failure` issue. Checks: (a) migration history in sync **and** `db diff --remote` shows no object-level drift (platform default-privilege lines reported, not failed), (b) query timing on seeded volume (from 03, ≥ 50k ledger rows), (c) hosted Auth settings (signup/anonymous/OTP-create disabled); RLS on Realtime and Vercel protection from 06.
   Docs-only skip: changes only under `sdlc/**` or `*.md` run a "what changed" job and skip the suites. A code PR's last commit must have a full green run; release evidence cites that run.
3. **Every release:** (a) main green · (b) `regression.yml` passes against staging URLs + staging APK · (c) manual checklist on staging, including on a real Android phone · (d) owner approval. **Prod: smoke only** (web read-only smoke + API health). No data-writing tests against prod.
4. **Evidence:** every run uploads JUnit/JSON/HTML artifacts (30-day retention); each release commits `sdlc/releases/<Rn>.md` and copies summaries to `sdlc/releases/<Rn>/evidence/` (kept in git, so they outlive artifacts).
Release sign-off: Sid Krishnaraj · Evidence retention: 30 days (artifacts; to be revisited) · Regulated data never in fixtures: real phone numbers and member names. Fixtures use `+91 90000 0xxxx` test numbers and `.test` emails.
Test paths (tester-only): `**/*.test.ts`, `**/*.test.tsx`, `**/*.test.sh`, `scripts/tests/**`, `apps/web/e2e/**`, `apps/web/playwright.config.ts`, `apps/mobile/.maestro/**`, `supabase/tests/**`, `**/__fixtures__/**`, `**/test-utils/**`.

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
| 2026-11-30 | D-10 No-password auth users; `pin-login` mints sessions server-side (magic-link token hash, never emailed); atomic lockout | Lockout cannot be bypassed via the password grant; proven local + hosted | 01 |
| 2026-11-30 | D-11 dev + staging on a free-tier Supabase account; prod on Pulsebay Ai Pro org (backups) | Cost; prod needs backups | 01 |
| 2026-11-30 | D-12 Claude works in a cloud clone, pushes feature branches; merges and prod need the owner's explicit OK | Desktop workspace cannot push | 01 |
| 2026-11-30 | D-13 Per-IP pin-login limit 60/min with trusted IP (right-most XFF or secret-forwarded browser IP) | Shared center Wi-Fi and Vercel egress; per-phone lockout is primary | 01 |
| 2026-11-30 | D-14 Client roles never hold TRUNCATE/TRIGGER/REFERENCES; service_role granted explicitly | Hosted default privileges differ from local (found by drift check) | 01 |
| 2026-11-30 | D-15 Pilot risk acceptance: account-existence via lockout, nuisance lockouts, small timing gap, inline locked UX | Owner accepted for pilot | 01 |
| 2026-11-30 | D-16 Roles and permissions matrix (member / staff / center_admin / platform_admin; no center owner role in R1) | Owner accepted default proposal; closes PRD §12 roles item | 02 |
| 2026-11-30 | D-17 Credits never expire; admins can pause a membership manually | Owner decision; closes PRD §12 expiry/pause item | 03 |
| 2026-11-30 | D-18 Build order: 02 → 03 → 04 sequential; Batch A 05∥06; Batch B 07∥08; max 2 parallel | Schema dependency chain; owner review capacity ~8 h/day | — |
| 2026-11-30 | D-19 pin-login per-IP key = platform-set client-IP header (`PIN_LOGIN_CLIENT_IP_HEADER=cf-connecting-ip` on hosted, set by deploy.yml); web-forwarded IP first; missing/invalid → single `no-client-ip` bucket; never falls back to client-controlled headers | On hosted the right-most XFF is a rotating pool of Supabase gateway IPs, so buckets were not per client (issue #5). Supersedes the hosted half of D-13. Fallback if the header proves spoofable/missing: global failed-attempt cap (needs owner acceptance of DoS risk) | #5 |
| 2026-11-30 | D-26 pin-login: per-user in-memory single-flight (queued attempts re-check the lock and skip bcrypt) + bcrypt cost 8 with compare-and-swap rehash on successful login (`BCRYPT_COST` in `@wp/domain`); no migration, `pin_attempt()` stays authoritative | 20 concurrent wrong PINs ≈ 2 s CPU in one worker → 546 WORKER_LIMIT (issue #11); edge CPU limit same on free and Pro. Accepted: leaked-hash cracking ~4× cheaper (6-digit PINs already weak offline), per-worker not global, cost-10 accounts slower on wrong PIN until next login, no flight timeout | #11 (PR #13) |
