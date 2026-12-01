# Architecture: Wellness Pass
Status: approved · Updated: 2026-12-01 (02 A: centers, roles, audit)

## Stack
- **Monorepo** (pnpm workspaces): `apps/mobile`, `apps/web`, `packages/domain`, `supabase/`. One repo, so business rules are shared.
- **apps/mobile**: Expo (React Native, Expo Router, TypeScript). One Android app with member and staff modes chosen by role. Shipped as an **EAS internal-distribution APK** (sideloaded), with JS fixes delivered by EAS Update per channel (dev/staging/prod). iOS is not in R1. In 02 staff home lists assigned centers; an on-device active center arrives with 04/05 (D-29).
- **apps/web**: Next.js 16 (App Router, `proxy.ts`, TypeScript, Tailwind). Admin console (desktop-first) and TV board (`/tv/<center>`, read-only). Hosted on Vercel, functions in `bom1` (Mumbai) next to Supabase. Active center = `wp_active_center` cookie, a UI preference, never authZ.
- **packages/domain**: pure TypeScript rules (order state machine, credit rules, token format) used by both apps and mirrored by DB constraints.
- **Backend**: Supabase, ap-south-1 (Mumbai): dev `ywubiirafqprhipoihak` (free-tier account); staging (free-tier account, tbd); prod (Pulsebay Ai Pro org, tbd). Postgres + RLS, Auth, Realtime (queue and TV), Edge Functions for privileged actions (onboarding, overrides): `pin-login`, `pin-change` (public), `console-admin` (JWT) (functions in 02 B).
- **Tests**: Vitest (domain, web) · jest-expo + RNTL (mobile) · pgTAP via `supabase test db` (schema, RLS, ledger) · Playwright (web e2e + smoke) · Maestro (Android e2e).

## Core entities
Member (global identity) 1─* CenterMembership *─1 Center · Subscription (per membership; source, external order ref) · CreditLedger (member_id + center_id; append-only) · Visit 1─2 Order (tea, shake; token, state) · Center (slug = public QR/TV id, immutable, never reused; timezone; active; deactivate/reactivate, no delete) · RoleAssignment (user + `staff`\|`center_admin` + center, or `platform_admin` without center; soft-revoked; one active role per person per center) · AuditEvent (append-only; no PIN, phone or name) · IdempotencyKey (per actor).

## Auth & permissions
- **R1 sign-in: phone + PIN, no SMS (D-02, D-10).** The center admin creates the member after checking the phone in person; activation code + PIN set-up arrive in 03. Auth users have **no password** (synthetic email `u-<uuid>@users.wellnesspass.invalid`); Edge Function `pin-login` checks the PIN (bcrypt in service-only `auth_pins`) and mints the session server-side via a magic-link token hash that is never emailed. Staff and admins (web console too) use the same phone + PIN.
- Lockout: 5 failed attempts → 15 min, counted atomically in `public.pin_attempt()` under a row lock; bcrypt cost `BCRYPT_COST` (8), one compare at a time per user per worker (D-26). Per-IP limit 60/min (secondary, D-19): the browser IP forwarded by the web console with `PIN_LOGIN_FORWARD_SECRET`; else the platform-set client-IP header named in `PIN_LOGIN_CLIENT_IP_HEADER` (hosted: `cf-connecting-ip`; missing/invalid → one shared `no-client-ip` bucket); local stack (unset): right-most X-Forwarded-For. Accepted pilot risks: lockout reveals that a phone has an account; anyone can trigger a 15-min lockout for a known phone.
- Sign-outs use `scope: 'local'` (never revoke a user's other devices). Web role is checked before any session cookie is written; cookies are httpOnly, SameSite=Lax, Secure. OTP (SMS/WhatsApp) is a later roadmap item; the identity model (phone as key) does not change.
- Roles (D-16) live in `role_assignments`, not the JWT: `member` (no row), `staff`/`center_admin` (per center), `platform_admin`; no "center owner" role in R1. RLS helpers in schema `private` (`my_center_ids(roles)`, `is_platform_admin()`, `has_center_role()`, `visible_profile_ids()`) read them on every query, so a revoke or deactivation is immediate (D-20). Inactive centers grant nothing. Platform admins create and manage center admins; center admins (own center) and platform admins create and manage staff; center admins never manage center admins; nobody removes their own role. Accounts get a temporary PIN handed over in person. Platform-admin actions are audited.
- Temporary PINs (D-21, D-28; functions in 02 B): `auth_pins.must_change_pin`. `pin-login` returns `pin_change_required` and no session; `pin-change` (same lockout) sets the PIN and mints the session. While a change is pending every RLS helper denies. Reset (by whoever may create the account) sets a new temporary PIN, clears the lockout, revokes refresh sessions. Temporary PINs are suggested client-side by `suggestPin()`, editable, validated by `isValidPin` server-side, shown once, never stored in clear, no expiry in R1.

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
- **Database grants (every migration):** RLS on every table; revoke from `anon`/`authenticated` what they must not have, including **TRUNCATE, TRIGGER, REFERENCES** (hosted default privileges grant them; TRUNCATE bypasses RLS); grant `service_role` explicitly (hosted does not by default); SECURITY DEFINER and trigger functions: revoke EXECUTE from public/anon/authenticated. Enforced by pgTAP 0002/0004/0009. Exceptions (D-24): RLS helpers in `private` (not exposed by the Data API) grant EXECUTE to `authenticated`; helpers taking an explicit user id are service_role only. `authenticated` may SELECT only `auth_pins(user_id, must_change_pin)`, under RLS. Policy template for center-scoped tables: `center_id in (select private.my_center_ids('{…}'))` [`or (select private.is_platform_admin())`], with an index on `center_id`.
- **Privileged writes:** an Edge Function verifies the JWT and calls one service-role SQL function that does authZ, the mutation, exactly one audit row and idempotency in one transaction (D-22). Audit rows never hold PINs, hashes, phones or names; the DB enforces it (D-23). Console lists mask phones (`maskPhoneIN`); only the person detail view shows the full number (D-27, UI rule; RLS decides who may read it).
- **Dependencies:** Edge Functions pin exact npm versions; CI tools (vercel, eas-cli) are version-pinned.
- **Error tracking:** Sentry (web `wp-web`, mobile `wp-mobile`); every event and breadcrumb goes through `scrubEvent` (PINs, phones incl. E.164, tokens, cookies).
- Accessibility: status shown with text + icon, never colour alone; staff touch targets ≥ 48 dp.
- Show connection state; a queue action is disabled until the server confirms the previous one.

## External integrations
None in R1. Later: SMS/WhatsApp OTP provider (needs TRAI DLT registration), Play Store.

## Environments & deploy
| Env | Supabase | Web | Mobile | Data |
|---|---|---|---|---|
| dev | `ywubiirafqprhipoihak` (free-tier account) | Vercel preview | EAS `dev` channel APK | fixtures only |
| staging | tbd (free-tier account) | Vercel staging | EAS `staging` channel APK | fixtures only |
| prod | tbd (Pulsebay Ai Pro org) | Vercel prod | EAS `production` channel APK | **real data only here** |

Sentry: one project per app, `wp-web` and `wp-mobile`, shared by all environments and split by the `environment` tag (`NEXT_PUBLIC_WP_ENV` / `EXPO_PUBLIC_WP_ENV`). `wp-*` names are Sentry projects, not Supabase projects.
Migrations: files in `supabase/migrations` → dev on merge to main (`deploy.yml`) → staging at release → prod after sign-off, **prod only from main** and behind the GitHub `prod` environment reviewer. DB, function and e2e tests run in GitHub Actions only (D-08: no Docker images reachable locally or from Claude's workspace). Web dev URL: https://wellnesspass-dev.vercel.app (Vercel protection; CI uses a bypass cookie scoped to our origin). Mobile: EAS project `wellnesspass/wellnesspass`, channels dev/staging/production; APKs sideloaded.

## Release & regression policy (every release)
Regression = the whole suite (unit, DB/security, web e2e, Android e2e). Tests accumulate and are never edited to pass.
1. **Every PR:** lint, typecheck, unit, build, DB tests (ephemeral `supabase start` built only from migrations, no secrets) and Playwright run as parallel jobs, target ≤ 10 min; merge only when green; the PR carries the AC → test → result table. **Exception (D-07):** Maestro Android e2e runs only on PRs labelled `mobile-e2e` and in the nightly, because of emulator cost.
2. **Nightly (02:30 IST):** functions + Auth-settings + web e2e against hosted dev; Maestro against an ephemeral stack (hosted backend behaviour is covered by the hosted suites); a failure opens a `nightly-failure` issue. Checks: (a) migration history in sync **and** `db diff --remote` shows no object-level drift (platform default-privilege lines reported, not failed), (b) query timing on seeded volume (from 03, ≥ 50k ledger rows), (c) hosted Auth settings (signup/anonymous/OTP-create disabled); RLS on Realtime and Vercel protection from 06.
   Docs-only skip: changes only under `sdlc/**` or `*.md` run a "what changed" job and skip the suites. A code PR's last commit must have a full green run; release evidence cites that run.
3. **Every release:** (a) main green · (b) `regression.yml` passes against staging URLs + staging APK · (c) manual checklist on staging, including on a real Android phone · (d) owner approval. **Prod: smoke only** (web read-only smoke + API health; Playwright `--grep @smoke --no-deps`, so no setup project signs in). No data-writing tests against prod.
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
| 2026-12-01 | D-20 Center-scoped role assignments read live by RLS helpers; no JWT role claims | Revoke/deactivation effective on the next query; no token refresh race | 02 |
| 2026-12-01 | D-21 Forced PIN change via `pin-change`; no session for a temporary PIN (functions in 02 B) | Whoever handed over the PIN cannot keep using the account | 02 |
| 2026-12-01 | D-22 Privileged writes = JWT-verifying Edge Function + service-role SQL function (authZ, mutation, audit, idempotency, one transaction) (functions in 02 B) | One place for authZ; no partial writes; retries safe | 02 |
| 2026-12-01 | D-23 Audit append-only by grants + trigger; no PIN or personal data (DB checks) | Trustworthy history. Accepted: table owner can still `DISABLE TRIGGER` (Postgres-inherent; app never uses the owner); phone check matches unspaced E.164 `+91[6-9]…` only and `reason` is free text, so the guarantee is server-built `before`/`after` + banned keys | 02 |
| 2026-12-01 | D-24 `private` RLS helpers and the `auth_pins(user_id, must_change_pin)` column grant: exceptions to the definer/grant rules | Helpers must run inside RLS as the caller; clients must see their own pending flag | 02 |
| 2026-12-01 | D-25 Centers: deactivate/reactivate, no delete; slug immutable, never reused; deactivation suspends, does not revoke, assignments; one active role per person per center; no self-removal | QR/TV ids stay stable; history kept (audit rows; `role_assignments` rows cascade only if the auth account itself is deleted, which no R1 path does except test teardown, A-34). Platform admin may attach a center role to own account (audited) and reset PINs at inactive centers; a self-held center role is then removable only by another platform admin | 02 |
| 2026-12-01 | D-27 Console phones masked in lists, full only on person detail | Owner R1 | 02 |
| 2026-12-01 | D-28 Temporary PIN: client-side `suggestPin()`, editable, shown once, no expiry (functions in 02 B) | Owner R4 | 02 |
| 2026-12-01 | D-29 Android staff home lists center names; no mobile active center until 04/05 | Owner R3 | 02 |
