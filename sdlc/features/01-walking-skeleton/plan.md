# Plan: Walking skeleton
Spec: ./spec.md · Status: approved · Holds: schema lock
Drafted by planner · reviewed by architect (architecture/schema compliance) · annotated by tester (tests first)
Pinned at scaffold (30 Nov 2026, from npm): expo 58.1 · jest-expo 58.0 · next 16.4 · @supabase/supabase-js 2.119 · @supabase/ssr 0.12 · supabase CLI 3.4 · @sentry/react-native 8.37 · @sentry/nextjs 11.20 · @playwright/test 1.65 · vitest 5.1. Exact versions live in the lockfile.

## Owner prerequisites (before the step that needs them; secrets go into GitHub/EAS/Vercel settings, never into chat or the repo)
| Needed by | Item |
|---|---|
| Step 4 | GitHub: allow Actions; add the `mobile-e2e` label |
| Step 12 | GitHub secrets: `SUPABASE_ACCESS_TOKEN` (free-tier account), `DEV_PROJECT_REF=ywubiirafqprhipoihak`, `DEV_DB_PASSWORD`, `DEV_SERVICE_ROLE_KEY`, `DEV_ANON_KEY` |
| Step 12 | `EXPO_TOKEN`; EAS project created under your Expo account (`eas init`, run by you on your Mac) |
| Step 12 | `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` |
| Step 11 | `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`; DSNs for projects `wp-mobile`, `wp-web` |
| Step 12 | One Android phone (Android 10+) with "install unknown apps" allowed for the browser |

## Files that change
| Path | New/Mod | Why |
|---|---|---|
| `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `.nvmrc` | new | monorepo + verification scripts |
| `packages/domain/**` | new | phone/PIN rules |
| `supabase/config.toml`, `supabase/migrations/0001_profiles_and_pins.sql`, `supabase/migrations/down/0001_down.sql`, `supabase/seed.sql` | new | schema (schema lock) |
| `supabase/functions/pin-login/**` | new | D-10 sign-in |
| `apps/web/**` (excluding `e2e/`) | new | login, console shell, TV placeholder, headers, Sentry |
| `apps/mobile/**` (excluding `.maestro/`) | new | sign-in, home shells, secure session, offline, Sentry |
| `scripts/seed-fixtures.ts`, `scripts/regression-summary.ts`, `scripts/assert-dev-ref.sh` | new | fixtures + evidence |
| `.github/workflows/ci.yml`, `regression.yml`, `android-e2e.yml` | new | PR suite, nightly/dispatch, Maestro |
| `.claude/settings.json`, `.claude/hooks/production-gate.sh`, `.claude/agents/sdlc-*.md` (7) | new | model pin, gate hook, roles |
| `REVIEW.md`, `sdlc/releases/README.md`, `docs/test-data.md` | new | review rules, release procedure, fixture hygiene + dev purge |
| Tests (tester only): `packages/domain/**/*.test.ts`, `supabase/tests/**`, `apps/web/e2e/**`, `apps/mobile/src/**/*.test.tsx`, `apps/mobile/.maestro/**`, `scripts/tests/**` | new | ACs |

## Migrations
`0001_profiles_and_pins.sql` exactly as in spec.md (enum `app_role`, `profiles`, `auth_pins`, RLS). Down script for dev/staging only.

## Steps
Each step: **tester** writes failing tests → **verifier** confirms they fail for the expected reason → **builder** implements → **verifier** runs the loop + diff-scope check → commit + push. "CI" means proof comes from the GitHub Actions run on the branch (D-08).

- [x] 1. **Monorepo scaffold** (builder only; config, no behaviour). pnpm workspace, TS strict, ESLint + Prettier, root scripts `lint · typecheck · test · test:db · test:e2e · test:e2e:android · build` (empty packages pass). Proof: `pnpm lint && pnpm typecheck && pnpm test && pnpm build` exit 0 locally.
- [x] 2. **Agents, hook, review rules.** Tester: `scripts/tests/production-gate.test.sh` covering every AC-14 command (blocked) and 6 safe commands (allowed). Builder: `.claude/hooks/production-gate.sh`, `.claude/settings.json` (`model: opus`, `ANTHROPIC_DEFAULT_OPUS_MODEL=claude-opus-5-5`, PreToolUse hook), 7 agent files, `REVIEW.md`. Proof: hook test passes (AC-14).
- [x] 3. **Domain rules.** Tester: Vitest cases for `normalizePhoneIN` (10-digit, +91, 0-prefix, spaces, invalid, non-6–9 start) and `isValidPin` (length, digits, banned PINs). Builder: implement. Proof: `pnpm test` green.
- [x] 4. **PR CI.** Builder: `ci.yml` with a `changes` job (paths filter: docs = `sdlc/**`, `**/*.md`) and parallel jobs lint · typecheck · unit · build (+ db, functions, web-e2e added by later steps); JUnit reporters; `regression-summary.ts` writes the job summary; artifacts `if: always()`, 30-day retention; concurrency per ref. Proof: CI green on the branch, summary visible.
- [x] 5. **Schema + RLS.** Tester: pgTAP `supabase/tests/0001_rls.test.sql` (AC-8: own-row read, anon none, `auth_pins` invisible to `authenticated`, phone check constraint). Builder: `supabase init`, migration 0001 + down, CI `db` job (`supabase start` → `db reset` → `test db`). Proof: db job green; test seen red before the migration.
- [x] 6. **pin-login + D-10 spike.** Tester: Deno tests `supabase/tests/functions/pin-login.test.ts` (success → valid session usable for `select` on own profile; wrong PIN ×5 → 423; locked + correct PIN → 423; after lock expiry → success + reset; unknown phone → same 401 body; password grant with any password → fails; **no email captured in the local mail catcher**). Builder: Edge Function per spec; CI `functions` job (`supabase functions serve` + `deno test`). Proof: functions job green. **If session minting via magic link fails → stop, `Blocked - needs architect` (fallback: custom-JWT Auth hook).**
- [x] 7. **Fixtures.** Tester: test that `seed-fixtures.ts` refuses a non-dev ref and is idempotent (run twice → same 3 users, counters reset). Builder: `seed.sql` (local), `seed-fixtures.ts` (hosted dev), `assert-dev-ref.sh`, `docs/test-data.md` (fixture rules, `.test` emails, dev purge procedure). Proof: unit + db jobs green.
- [x] 8. **Web app.** Tester: Playwright `login.spec.ts` (AC-6 incl. member rejected, no cookie), `tv.spec.ts` (AC-7), `a11y.spec.ts` (axe on /login, AC-10 web), `smoke.spec.ts` `@smoke` (AC-13, read-only). Builder: Next.js app, `/login` server action → pin-login, role check, `/console` guard, `/tv/[center]`, security headers in `next.config`, Tailwind tokens from ui-reference. CI `web-e2e` job against the local stack. Proof: web-e2e green; ≤ 10 min total PR run.
- [x] 9. **Mobile app.** Designer writes `sdlc/product/references/ui-reference.md` first (tokens, type scale, states). Tester: RNTL tests for every sign-in state (idle/disabled, submitting no double submit, invalid, locked, offline, server error), session restore + sign-out, home shell by role, a11y labels/order (AC-3, 4, 5, 9, 10). Builder: Expo Router app, `expo-secure-store` session, NetInfo banner, member/staff shells. Proof: unit job green; `npx expo export -p android` succeeds in build job.
- [x] 10. **Android e2e.** Tester: Maestro flows `signin-member.yaml`, `signin-staff.yaml`, `session-restore.yaml`, `offline.yaml` (AC-1, 2, 5, 9). Builder: `android-e2e.yml` (prebuild + Gradle release APK, emulator API 34, local Supabase stack), triggered by label `mobile-e2e`, nightly, dispatch. Proof: one labelled-PR run green.
- [x] 11. **Sentry.** Tester: unit test that `beforeSend` scrubs `pin`/`phone` from event bodies and breadcrumbs (both apps). Builder: `@sentry/react-native` + `@sentry/nextjs`, env + release tags, source maps upload in CI. Proof: unit green; AC-15 manual check after step 12.
- [x] 12. **Dev environment live** (needs owner prerequisites). Builder: CI `deploy-dev` job on push to the branch's PR merge (and manual): `supabase db push` + `functions deploy` to `ywubiirafqprhipoihak`, Vercel deploy (dev), `eas update --channel dev`; `eas.json` profiles dev/staging/production (APK, internal). Seed dev fixtures. Owner: builds `eas build -p android --profile dev` (or CI with `EXPO_TOKEN`), installs on a real phone. Proof: AC-16 + AC-15 recorded in session log.
- [x] 13. **Regression workflow.** Tester: `regression-summary.ts` unit test (JUnit → Markdown table; counts; env/SHA/URL lines). Builder: `regression.yml` (nightly 21:00 UTC = 02:30 IST, dispatch `target` dev|staging|prod + `base_url`; dev/staging full suite against deployed URL incl. Maestro on dev; prod = `@smoke` only; concurrency group per target; artifact `regression-evidence-<target>`; on failure open/append a GitHub issue labelled `nightly-failure`; nightly checks (a) migration drift `supabase db diff` against files, (b) seeded-volume query timing (placeholder table until 03 adds ledger; recorded as N/A), (c) hosted Auth settings: password sign-in disabled path verified by test). Proof: one dispatch `target=dev` green with evidence (AC-12).
- [x] 14. **Release kit docs.** Builder: `sdlc/releases/README.md` (Stage 5b procedure + record template). Proof: docs-only PR skips suites (AC-11 second half).
- [x] 15. **Prove the kit.** Before merge: remove the TEMPORARY `[deploy-dev]`/`[regression-dev]` triggers. Verifier: code PR full run green ≤ 10 min (AC-11), docs-only PR skipped and green, dispatch evidence present, full AC → test table filled. Proof: table below completed with run URLs.

## Risks
| Risk | Impact | Mitigation |
|---|---|---|
| Magic-link session minting rejected or sends mail (step 6) | sign-in design fails | spike-first test; architect fallback (custom-JWT hook); stop rather than improvise |
| CI over 10 min (supabase start ~2–3 min per job) | slow feedback | cache Docker images + pnpm store; db/functions/web-e2e parallel; measure in step 8 |
| Maestro/emulator flakiness | false nightly failures | wait on UI state, never sleep; flaky test → quarantine only with owner approval |
| EAS free build queue | slow APK delivery | Gradle APK built in CI for e2e; EAS only for installable builds |
| Free-tier dev pauses | nightly fails | nightly itself keeps it active; failure issue tells owner |
| Secrets missing at step 12 | blocked | prerequisites table; steps 1–11 need none |
Rollback: new product; revert the branch / drop dev schema via down script.

## Proof of done (AC → test → result)
Runs (last code commit d43da2b): PR CI 46414239054 (all 9 jobs green, ~2.5 min) · Android e2e 46414239047 (4/4 flows) · dev regression 46404791684 (green, at 3dd1a8c — re-run on dev after merge) · docs-only PR #4 run 46397282507 · independent verifier: PASS on d43da2b.
| AC | Test | Result |
|---|---|---|
| 1 Member sign-in | Maestro `signin-member.yaml`; `pin-login.test.ts` (session usable) | ✅ emulator; ✅ local + hosted dev; ✅ real phone (owner, 30 Nov 17:22) |
| 2 Staff sign-in | Maestro `signin-staff.yaml`; `HomeScreen.test.tsx` | ✅ |
| 3 Lockout | `pin-login.test.ts` (5×401 then 423; expiry resets; **concurrent burst ≤5**); `SignInScreen.test.tsx` locked state | ✅ local + hosted |
| 4 Unknown phone generic | `pin-login.test.ts` same 401 body | ✅ |
| 5 Session restore / sign out | Maestro `session-restore.yaml`; `secureStorage.test.ts`; `LoadingScreen.test.tsx` | ✅ |
| 6 Web admin only, no cookie for others | `login.spec.ts`; `cookie-flags.spec.ts` | ✅ local + hosted dev |
| 7 TV placeholder | `tv.spec.ts` (@smoke) | ✅ |
| 8 Data isolation | `0001_rls.test.sql`, `0002_service_role_grants.test.sql`, `0004_no_dangerous_client_grants.test.sql` | ✅ |
| 9 Offline | Maestro `offline.yaml`; `SignInScreen.test.tsx`; `LoadingScreen.test.tsx` | ✅ |
| 10 Accessibility | `a11y.spec.ts` (axe, @smoke); `SignInScreen.test.tsx` labels/order | ✅ |
| 11 CI ≤10 min + docs-only skip | PR CI ~2.5–3.5 min; docs-only PR skipped suites (12 s) | ✅ |
| 12 Regression + evidence | `regression.yml` dev: functions + auth settings + web e2e + migration history + live-schema diff; artifact `regression-evidence-dev` | ✅ |
| 13 Smoke (read-only) | `smoke.spec.ts`, `tv.spec.ts`, `a11y.spec.ts` @smoke | ✅ hosted dev |
| 14 Production gate | `production-gate.test.sh` (30+ cases incl. fail-closed) | ✅ |
| 15 Sentry | web `/api/debug-sentry`; mobile dev-only button; `scrub.test.ts` | ✅ owner confirmed wp-web + wp-mobile (30 Nov) |
| 16 Installable APK | EAS dev APK 402a79cb on owner's Android phone | ✅ owner, 30 Nov 17:22 |
Full suite green; files outside the original list are recorded under Deviations.

## Deviations from plan
- **Role execution (orchestrator, 30 Nov):** with the owner's go-ahead to run all steps unattended, tester/builder/verifier work ran in the main session rather than as separate subagents (≈45 dispatches). Kept: tests committed and seen failing before code (`test:` commits precede `build:` commits; CI red runs 46368722699, 46369266491), role commit prefixes, write scopes. An independent read-only verifier/reviewer agent runs at Stage 4/5.
- **Step 5 (architect call):** added `auth_rate_limits` + `hit_rate_limit()` to migration 0001 — the spec required a per-IP limit but named no storage. Service-role only; covered by pgTAP.
- **Step 6:** the D-10 spike passed on the local stack (session minted via server-side magic link; mail capture unchanged; password grant rejected). Re-checked on hosted dev in step 12/13.
- **Step 6:** domain rules are copied into `supabase/functions/_shared/` by `scripts/sync-domain.sh` (Deno cannot import the pnpm package); `domain-sync.test.sh` fails on drift.
- **Step 7:** `seed.sql` not used; `scripts/seed-fixtures.ts` seeds both the local stack and hosted dev (one code path).
- **Step 8:** Next.js 16 renamed middleware to `proxy.ts`. CSP still allows `'unsafe-inline'` scripts (Next bootstrap) — debt: nonce-based CSP.
- **Step 9:** `expo install` cannot reach api.expo.dev from this workspace; versions pinned from `expo/bundledNativeModules.json` instead (same source of truth).
- **CI:** `supabase start` runs before `pnpm install` (ephemeral-port collision on 54324); CI triggers on PRs + main only.
- **Step 12 (dev):** hosted projects need explicit `service_role` grants → migration 0002 (+ pgTAP). Supabase CLI 3 needs `--remote`/`--yes`; Vercel alias via REST API; web functions pinned to `bom1` (Mumbai) for latency.
- **Per-IP limit 60/min, not spec's 10/min (architect, review C1):** web console calls arrive from Vercel and center Wi-Fi is shared; per-phone lockout (5/15 min, now atomic) is the primary control. Web forwards the browser IP to pin-login with a shared secret (`PIN_LOGIN_FORWARD_SECRET`); otherwise the right-most X-Forwarded-For entry (gateway-added) is the key. [Uncertain] that the Supabase gateway appends rather than replaces X-Forwarded-For — the "spoofed XFF" test checks it on every run.
- **Review fixes (independent sdlc-reviewer, 30 Nov):** B1 atomic `pin_attempt()` (migration 0003) · B2/B3 trusted IP + forwarding · B4 role checked before cookies, `scope: 'local'` sign-outs · B5/B6 LoadingScreen (offline/error/retry/sign out) · B9 serialised SecureStore writes · B10 15 s timeouts · S1/S2 no bypass cookie or traces in evidence · S3 E.164 scrubbing · S4 shared cookie flags · S5 hard-coded seed allowlist · S6 prod deploy only from main · S7 gate: `--db-url`, functions/secrets, `--target=production`, promote, `+main`, bare push on main, `gh pr merge`, fail-closed parse · S8 pinned vercel/eas-cli · S9/S10 · C2 hosted no-email test reports *ignored* not passed · C3 nightly `db diff`, Android on dev dispatch + failure issue · C11/C12 grants tests, anon SELECT revoked.
- **Dependency pinning:** Edge Function and Deno test imports pin exact npm versions (`supabase-js@2.119.2`, `bcryptjs@3.0.3`) after an unpinned `@2` resolved to a just-published, not-yet-downloadable 2.120.0 (CI run 46413331123). `jsr:@std/assert@1` in tests is still a major-only pin (nit).
- **Accepted / deferred (owner accepted for the pilot, 30 Nov 16:49 IST):** B7 timing gap unknown-vs-known phone (small; pilot) · B8 summary verdict ignores missing suites (fix with 13's next iteration) · S11 hosted Auth OTP-verify limits to confirm under load · S12 lockout reveals account existence and allows 15-min nuisance lockouts (accepted for pilot; members are onboarded in person) · Maestro install not version-pinned · C9 UX: locked state inline not a card, single PIN field not 6 boxes (designer accepts for 01; revisit in 03) · nightly check (c) RLS-on-Realtime and Vercel-protection: N/A until Realtime is used (06).
- **Process (review C6/C7/C8):** commit 74af3a7 (`build:`) also flipped plan Status to approved after the owner's explicit approval in chat (30 Nov 12:11 IST) and created `scripts/tests/run.sh`; some `test:` commits touched config/docs and `playwright.config.ts` has mixed authorship — **architect decision: `apps/web/playwright.config.ts`, `apps/web/e2e/global-setup.ts` and `scripts/tests/**` are test paths (tester-owned)**. Empty `chore: … [regression-dev]` commits and the TEMPORARY branch triggers in deploy.yml/regression.yml are removed before merge (step 15 checklist). Files beyond the plan list: `deploy.yml`, migrations 0002/0003/0004, `supabase/functions/ci.env`, `apps/web/vercel.json`, `apps/web/lib/cookies.ts`, `LoadingScreen.tsx`. (signup/anonymous/OTP-create disabled) supports nightly check (c); pin-login tests use random numbers + cleanup so they can run against hosted dev.

## Session log
### 2026-11-30
- Done: Stage 0 approved; intent + spec approved; repo pushed.
- In progress: plan.md draft (this file).
- Blocked / failing: none.
- Next step: owner approves plan → step 1.

### 2026-11-30 (build)
- Done: steps 1–9, 11, 14; PR #1 (draft) open; PR CI green in ~2.5 min (lint, typecheck, unit, build, db, functions, web-e2e).
- In progress: step 10 (Maestro run on PR label), steps 12–13 (workflows written; need owner secrets), step 15.
- Blocked / failing: step 12 needs owner prerequisites (GitHub environments + secrets, Vercel project, EAS project ID, Sentry DSNs).
- Next step: owner adds prerequisites → first `deploy` (dev) → `regression` dispatch dev → step 15.
- Decisions made (flag for architecture.md at merge): D-10, D-11, D-12, D-08 refined; auth_rate_limits table; CSP debt.
- Decisions made (flag for architecture.md at merge): D-10, D-11, D-12, D-08 refined (see spec.md).

#### planner · plan draft · 2026-11-30
- Read: intent.md, spec.md, architecture.md
- Produced: plan.md
- State: done
- Assumptions / open issues: [Certain] steps 1–11 need no secrets · [Likely] PR CI fits 10 min with parallel jobs · [Uncertain] magic-link minting works on hosted dev exactly as on the local stack (re-checked in step 12)
- Next: owner — approve plan; then tester — step 2 tests (step 1 is config only)

### 2026-11-30 (review fixes)
- Done: independent review (sdlc-reviewer) → fixes for B1–B6, B9, B10, S1–S10, C2, C3, C11, C12. Android e2e 4/4 on emulator (run 46396664402). Dev regression green incl. concurrent-lockout and spoofed-XFF tests on hosted, migration history + live-schema diff (run 46404791684). Drift check surfaced hosted default privileges granting TRUNCATE/TRIGGER/REFERENCES to client roles → migration 0004 + pgTAP 0004.
- Blocked / failing: PR CI `db` job — existing test `0001_rls.test.sql` line 42 expects anon to read 0 rows; after 0003 revokes anon SELECT it gets "permission denied". Changing an existing test needs owner approval (core rule 12); auto-mode correctly refused the edit.
- Next step: owner decides on the test change; Expo project ID → APK (AC-16); Sentry check (AC-15); PIN_LOGIN_FORWARD_SECRET; record schema/architecture lock = 01 on main; step 15 + merge.

### 2026-11-30 (owner decisions 16:49 IST)
- Approved: change to existing test 0001_rls line 42 (anon now expects permission denied). Accepted pilot risks (B7, S12, C9 UX, etc.). AC-15 web confirmed by owner in Sentry (wp-web). Expo project 96d102d1-… (owner `wellnesspass`) set; `PIN_LOGIN_FORWARD_SECRET` added by owner. OK to record locks on main.

### 2026-11-30 (step 15)
- Done: owner confirmed APK sign-in (AC-16) and mobile Sentry (AC-15). Temporary `[deploy-dev]`/`[regression-dev]`/`[apk-dev]` triggers removed. AC table filled.
- Next step: final verifier on this commit + Android e2e green → owner approves merge → on main: release locks, apply architecture flags (D-10..D-12, D-08 refined, grants rule, rate-limit design), roadmap 01 = shipped.

### 2026-11-30 (merged)
- Done: owner approved merge (18:07 IST); PR #1 merged as ad90072 (merge commit, role history kept). Locks released; D-10..D-15 and the grants/dependency/error-tracking rules applied to architecture.md; roadmap 01 = shipped.
- Next step: dev regression on main; then Parallel planning checkpoint for 02–04.
