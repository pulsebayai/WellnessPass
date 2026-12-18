# Maint: pre-staging (#69 not-found screen, #64 scan-hook guard, staging fixture allow-list)
Branch `maint/pre-staging` (from main c36ad8c, after the 08-B merge #125) · Owner request 17 Dec 2026: "we have to go to staging today" · Owner answers (17 Dec): Claude runs the staging deploy and the staging regression after telling the owner first; no staging environment exists yet; #69 and #64 are fixed now, in parallel with the staging setup · Architecture lock: held by 08 (roadmap 16 Dec, 08-B for D-66). **Proposed:** 08 lends it to this maint PR for the D-31/D-50 amendments only (owner OK needed, step S0) · Schema lock: not needed (no migration) · Status: **draft** (planner, 17 Dec)

## 1. Problem and evidence
Three items stand between main and the first staging deploy and APK. Roadmap "Must fix before the R1 release gate" lists #64, #69 and the staging allow-list.
- **#69** (issue text; 04 evidence `b11-manual-phone-check.md` l.36–39): an unknown `wellnesspass://` link lands on Expo Router's default "Unmatched Route" screen. That screen shows the full link URL, which is text the link controls (this breaks D-51). It also offers a Sitemap link that lists every route, uses developer styling and has no way back.
- **#64** (issue text; D-50): the test route `e2e-scan` is kept out of member bundles by the Metro `blockList` in `apps/mobile/metro.config.js`, which applies unless `EXPO_PUBLIC_WP_SCAN_HOOK === '1'`. EAS cloud builds also load the server-side env vars on expo.dev, and repo tests cannot see those. Today only the manual adb check (04 B11(h)) covers this.
- **Staging guard** (evidence): `scripts/assert-dev-ref.sh` hard-codes `SAFE_REFS="ywubiirafqprhipoihak"`, the dev ref only. `seed-fixtures.ts` exits 3 for any other ref. `deploy.yml` (target staging) and `regression.yml` (target staging) both run `node scripts/seed-fixtures.ts`, so both fail at "Seed fixtures" on a staging project. The roadmap says "staging gets its own allow-list, not SAFE_REFS (D-31)".
- **Inference, not yet tested:** a staging ref added to `SAFE_REFS` would also let `bootstrap-platform-admin.ts`, `seed-center-menu.ts` and `seed-volume.ts` run against staging without `--confirm-env`. The roadmap rules that out.

## 2. Design

### 2.1 #69: own not-found screen (JS only)
- New component `apps/mobile/src/components/NotFoundScreen.tsx`, `export function NotFoundScreen(): JSX.Element`.
  - Fixed copy (from the issue; owner may change it, see Q4). Title `This link doesn't open anything in Wellness Pass`. One button `Back to home`.
  - The button calls `router.replace('/')` (from `expo-router`), never `push`, never `back`. Touch target ≥ 48 dp. Status is shown as text, not colour alone.
  - It calls no `useLocalSearchParams`, `useGlobalSearchParams`, `usePathname`, `useSegments` or `Linking.*`. It reads nothing from Supabase, writes nothing to SecureStore and does not vibrate (D-51: nothing happens because of a link).
  - testIDs: `not-found-screen` (root view) and `not-found-home` (button).
  - It follows the styling of `components/LoadingScreen.tsx` / `CheckInBlocked.tsx` (existing light theme). It adds no new dependency.
- New route `apps/mobile/src/app/+not-found.tsx`: `export default function NotFound() { return <NotFoundScreen />; }`.
- New route `apps/mobile/src/app/_sitemap.tsx` with the same body. Reason: Expo Router generates a `/_sitemap` route when the app does not provide one, so `wellnesspass:///_sitemap` would still list every route [Likely; the tester's router test proves it either way].
- No change to `_layout.tsx`, `app.json`, `package.json` or native code.
- The 04 M-1 manual check ("lands on Unmatched Route") now expects this screen instead. It runs on the staging APK, see §5 and S8.

### 2.2 #64: pin the scan hook off for every member build and update (CI/config: single step)
The issue proposes three layers; all three are cheap (see Decision P-3):
1. `apps/mobile/eas.json`: `"EXPO_PUBLIC_WP_SCAN_HOOK": "0"` in `build.dev.env`, `build.staging.env` and `build.production.env`. `build.e2e` stays exactly `{"extends":"base","env":{"EXPO_PUBLIC_WP_SCAN_HOOK":"1"}}`. `base` does not set it.
2. `.github/workflows/deploy.yml`, step "Mobile JS update (EAS Update)": add the step env line `EXPO_PUBLIC_WP_SCAN_HOOK: '0'`.
3. `.github/workflows/deploy.yml`, step "Installable APK (EAS Build)": add `"EXPO_PUBLIC_WP_SCAN_HOOK=0"` to the existing `for kv in …` `env:create --force` list. Each build then overwrites any expo.dev value in that EAS environment with `0`. This holds whatever the precedence between eas.json `env` and EAS server env turns out to be.
- `metro.config.js` is unchanged: it excludes the route for any value other than `'1'`, so `"0"` is off.
- **Test change (owner approval required, Q2).** `scripts/tests/eas-scan-hook.test.sh` checks 1 and 2 currently pin that *only* `build.e2e` and the android-e2e build step name the variable. This is the same situation as the owner-approved test change #27 in 04. The new contract is stricter:
  - check 1: e2e = "1" exactly; dev, staging and production each = "0" exactly; no other occurrence; nothing extends e2e.
  - check 2: android-e2e.yml unchanged (once, = 1). In deploy.yml exactly two non-comment occurrences, both value 0: the EAS Update step env and the EAS Build `for kv` list. No other file. No `--profile e2e`.
  - Checks 3 and 4 are unchanged.

### 2.3 Staging fixture allow-list (service-key guard: single step)
- `scripts/assert-dev-ref.sh` gains an optional leading mode flag. The parser and the anchoring stay the same:
  - `assert-dev-ref.sh <target>`: allows local or `SAFE_REFS` (dev) only. Behaviour is unchanged for every existing caller.
  - `assert-dev-ref.sh --fixtures <target>`: allows local, `SAFE_REFS` or `STAGING_REFS`.
  - Any other flag, a missing target or more than 2 args → exit 3 (fail closed; never exit 0 by accident).
  - A new line `STAGING_REFS=""` goes **directly below** the `SAFE_REFS` line, which keeps its exact form. `assert-dev-db-url.test.sh` l.124 `sed`s that line.
  - The ref is inserted in step S6 once the owner gives it. Until then the line stays empty and the script behaves as today.
- `scripts/seed-fixtures.ts`: the one guard call becomes `spawnSync('bash', [path.join(here, 'assert-dev-ref.sh'), '--fixtures', url], …)`. Nothing else changes.
- **Unchanged (pinned by tests):**
  - `bootstrap-platform-admin.ts` and `seed-center-menu.ts` call without the flag, so staging still needs `--confirm-env=<staging ref>`.
  - `seed-volume.ts` and `scripts/ci/dev-growth-report.sh` call without the flag, so they stay dev-only.
  - `assert-dev-db-url.sh` stays dev-only.
  - `.claude/hooks/production-gate.sh` is unchanged. Staging is not added to its `SAFE_REFS`: Claude never runs Supabase CLI, bootstrap or menu seeding against staging from the workspace. Staging changes go only through the `deploy.yml` dispatch (D-31).
  - The dev-only test helpers (`apps/web/e2e/test-utils/admin-db.ts`, the `DEV_HOSTED` regexes in the Deno tests) are unchanged. Staging regression therefore skips their write cases by design.
- No workflow change: `deploy.yml` and `regression.yml` already call `seed-fixtures.ts`, which passes the flag itself.

### 2.4 Architecture amendments (architect, step S0)
- D-31 and the "Environments & deploy" paragraph get an amendment line: staging allow-list `STAGING_REFS` honoured only with `--fixtures` (`seed-fixtures.ts`). Bootstrap and menu seeding on staging need `--confirm-env`. Volume seeding and the dev-only test helpers stay dev-only. The production-gate hook does not list staging.
- The Environments table: the staging ref goes in at S6.
- D-31, the first platform admin on staging: see Q1. The fixture seed creates an active platform admin (`+91 90000 00004`, `seed-fixtures.ts` l.49). `bootstrap-platform-admin.ts` refuses (exit 4) once any active platform admin exists. So on staging the bootstrap can never run after the first deploy.
- D-50 amendment line: dev, staging and production profiles and deploy's EAS Update and Build steps pin `EXPO_PUBLIC_WP_SCAN_HOOK=0` (#64).
- D-51 note: an unknown route renders the fixed `NotFoundScreen`. `_sitemap` is overridden (#69).

## 3. Files that change
| Item | Source (builder) | Tests (tester) | Docs |
|---|---|---|---|
| #69 | `apps/mobile/src/components/NotFoundScreen.tsx` (new), `apps/mobile/src/app/+not-found.tsx` (new), `apps/mobile/src/app/_sitemap.tsx` (new) | `apps/mobile/src/not-found.test.tsx` (new; outside `src/app`, per eas-scan-hook check 3) | — |
| #64 | `apps/mobile/eas.json`, `.github/workflows/deploy.yml` (2 lines) | `scripts/tests/eas-scan-hook.test.sh` (checks 1–2, owner-approved change) | — |
| Staging guard | `scripts/assert-dev-ref.sh`, `scripts/seed-fixtures.ts` (1 line) | `scripts/tests/assert-dev-ref.test.sh` (new cases appended), `scripts/tests/seed-guard.test.ts` (new cases), optionally `scripts/tests/bootstrap-guard.test.ts` / `seed-center-menu-guard.test.ts` (one staging-ref case each) | `sdlc/product/architecture.md` (architect, S0/S6) |
| All | — | — | this file (planner) |
No migration and no new dependency. No change to `app.json`, `ci.yml`, `regression.yml`, `android-e2e.yml` or `.claude/hooks/`.

## 4. Steps
None is batched: #64 is a CI/config change, the guard is a script that receives service keys (D-44), and #69 is batched with neither. Loop per item: tester red → builder → verifier on a full green run. Suggested order: **C (guard) → B (#64) → A (#69)**, because the guard blocks the deploy. To save wall clock, the next item's tester may write tests locally while the previous builder works. It pushes only after the previous green run.

- [x] **S0 architect + owner gate.** The owner OKs the lock loan (08 → maint/pre-staging, architecture.md only) and answers Q1–Q4. The architect rules on §2.3 (flag form vs a separate script) and §2.2 layer 3. The architect writes the §2.4 amendments with the staging ref as `tbd (S6)`. Commit `arch:`. Proof: diff touches only architecture.md.

**Item C: staging fixture allow-list**
- [x] **S1 tester (red).** Append to `assert-dev-ref.test.sh`; existing cases are not edited.
  - (i) Every existing allowed and refused target gets the same exit code with `--fixtures` as without. Local and dev → 0. Look-alikes, prod, empty → 3.
  - (ii) A temp-copy block (as `assert-dev-db-url.test.sh` l.119ff) seds a fake 20-char ref into `STAGING_REFS` of a temp copy. That ref → exit 0 with `--fixtures` (URL, URL with `/`, bare ref). It → exit 3 without the flag. Its look-alikes (`.supabase.co.evil.com`, userinfo, `http://`) → 3 even with `--fixtures`.
  - (iii) `--fixtures` with no target → 3. `--bogus <dev>` → 3. Three args → 3.
  - (iv) Structure check on the real file: exactly one `SAFE_REFS="ywubiirafqprhipoihak"` line. One `STAGING_REFS="…"` line holding either nothing or exactly one `[a-z0-9]{20}` ref ≠ the dev ref.
  - (v) The fake staging ref in a temp `SAFE_REFS`-only setup is still refused by `assert-dev-db-url.sh`. The existing case already covers this; restate only if needed.
  - `seed-guard.test.ts`: `seed-fixtures.ts` run against a temp copy with the fake staging ref passes the guard (it fails later on missing env with exit 2, not 3). Without the copy, the fake staging ref → exit 3.
  - `bootstrap-guard.test.ts` and `seed-center-menu-guard.test.ts` (one case each): with the temp copy, the fake staging ref and no `--confirm-env` → exit 3.
  - The temp-copy mechanism is the tester's call; record it.
  - Push, confirm red in `unit`, record the run id and reasons. Commit `test:`.
- [x] **S2 builder.** §2.3 in `assert-dev-ref.sh` (flag parse first, header comment updated, `STAGING_REFS=""`) and the one line in `seed-fixtures.ts`. Run `pnpm lint`, `pnpm typecheck` and `bash scripts/tests/run.sh fast` locally. Get a full green `ci`. Commit `build:`.
- [x] **S3 verifier.** The red run failed for the stated reasons. Full green. Diff ⊆ §3 row C. Guard runs before any network use. No existing case is edited. The `SAFE_REFS` line is byte-identical. Hook untouched.

**Item B: #64 scan-hook pin**
- [x] **S4 tester (red).** Edit `eas-scan-hook.test.sh` checks 1–2 to the §2.2 contract, **only after owner approval Q2** (record it in the handoff as "owner-approved test change", with its date). Header comment updated. Checks 3–4 are untouched. Push, confirm red in `unit` (check 1: dev/staging/production lack "0"; check 2: deploy.yml lacks both occurrences). Commit `test:`.
- [x] **S5 builder.** §2.2 edits to `eas.json` and `deploy.yml` (two lines; nothing else in either file). Run locally: `bash scripts/tests/eas-scan-hook.test.sh`, `bash scripts/tests/eas-build-sentry.test.sh` and `bash scripts/tests/mobile-native-unchanged.test.sh`. Stop and log `Blocked - needs architect` if the Expo fingerprint changes. Then a full green `ci`. Commit `build:`.
- [x] **S5v verifier.** Script/CI checklist: no secret in logs, `eas-build-sentry` and `mobile-native-unchanged` green, the diff is the two deploy.yml lines and three eas.json lines only, `e2e` profile byte-identical.

**Item A: #69 not-found screen**
- [x] **S6a tester (red).** New `apps/mobile/src/not-found.test.tsx` (jest-expo + RNTL; mocks `expo-router` like `queue-routes.test.tsx`):
  - (a) `NotFoundScreen` renders the exact title and `Back to home`. testIDs `not-found-screen` and `not-found-home` are present.
  - (b) Pressing the button calls `router.replace('/')` once. No `push`, `navigate` or `back`.
  - (c) No param, pathname or segment hook is called (spies on the mocked hooks), even when they would return `{ url: 'EVIL-LINK-TEXT' }`. No supabase `from`/`rpc`/`invoke`.
  - (d) The default exports of `app/+not-found` and `app/_sitemap` render the same screen.
  - (e) If `expo-router/testing-library` `renderRouter` is available, use a tree `{ index, '+not-found', '_sitemap' }` built from the real two route modules:
    - `initialUrl '/does-not-exist?u=EVIL-LINK-TEXT'` and `'/_sitemap'` both show the title.
    - `EVIL-LINK-TEXT`, `Sitemap` and `Unmatched` appear nowhere in the rendered output.
  - Push, confirm red in `unit` (modules missing). Commit `test:`. The testID list goes in the handoff.
- [x] **S6b builder.** §2.1 (three new files and the testIDs listed). Locally: lint, typecheck, `pnpm --filter @wp/mobile test`, `bash scripts/tests/eas-scan-hook.test.sh` (check 4 index-route non-vacuity still holds) and `bash scripts/tests/mobile-native-unchanged.test.sh`. Full green `ci`. Commit `build:`.
- [x] **S6c verifier.** Mobile checklist: `mobile-native-unchanged` green, no native dependency, no app.json change, testIDs ⊆ tester list, no accessibility props added, no param read.
- [x] **S6d Maestro.** No new flow in this PR (Decision P-4). Put the `mobile-e2e` label on the PR so the full existing Android set runs once on the last commit (cold E2E APK build: eas.json and src changed the APK fingerprint), because the owner will not wait for a nightly.

**Staging ref and merge**
- [x] **S7 ref insert (when the owner gives the staging ref).** Builder (dispatched by the orchestrator): one line, `STAGING_REFS="<ref>"`. Architect: the Environments table and the D-31 line `tbd (S6)` → the ref. S1(iv) stays green, with no test edit. Full green `ci`. Verifier: the ref equals the one in the owner's message, 20 chars, ≠ dev.
- [x] **S8 merge + deploy (owner OK for the merge; orchestrator tells the owner before each dispatch).**
  1. Owner merges after a full green run of the last commit plus the green `mobile-e2e` run.
  2. `deploy.yml` on main, target dev, runs automatically.
  3. `gh workflow run deploy.yml --ref main -f target=staging -f mobile=true` (APK 1.1.0 + staging channel).
  4. `gh workflow run regression.yml --ref main -f target=staging`.
  5. Manual on the staging APK: `wellnesspass://e2e-scan?url=x` and `wellnesspass://nope?u=test` both show `This link doesn't open anything in Wellness Pass` with no URL. `wellnesspass:///_sitemap` shows the same. This is the proof for #64 + #69 on a real cloud build.

## 5. Proof per item
| Item | CI proof | Real-environment proof |
|---|---|---|
| C guard | `unit` job: `assert-dev-ref.test.sh`, `seed-guard`, `bootstrap-guard`, `seed-center-menu-guard`, `assert-dev-db-url` all green | `deploy.yml` target staging passes "Seed fixtures" (S8.3) |
| B #64 | `unit`: `eas-scan-hook` (4 checks), `eas-build-sentry`, `mobile-native-unchanged` | Staging APK: `wellnesspass://e2e-scan?...` → not-found screen, no scanner (S8.5) |
| A #69 | `unit`: `not-found.test.tsx`; `mobile-e2e` label run green | Staging APK: unknown link and `_sitemap` → fixed screen, no URL (S8.5) |

## 6. Staging readiness: what `regression.yml` / `deploy.yml` need on a fresh project
**Evidence (read from the workflows and tests on c36ad8c):**

**Skipped automatically for staging (no action):**
- volume seed, `(b)` timing (prints `N/A (dev only)`)
- `dev growth report`
- nightly tracking-issue comment (`TARGET == 'dev'` only)
- `android e2e` job (dev dispatch or schedule only; staging APK is checked manually per release policy 3(c))
- the service-key Playwright cases (the key is passed only on dev; each spec skips without it)
- the Deno write cases gated by `DEV_HOSTED` (`member-checkin`, `queue-action`, `queue-action-guest`, `console-admin-adjust`)

Staging regression is therefore a deliberately smaller write set than dev.

**Runs on staging and needs owner configuration:**

GitHub environment `staging` (the deploy and regression jobs use `environment: staging`):
- vars: `SUPABASE_PROJECT_REF`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `WEB_URL`, `WEB_ALIAS` (e.g. a staging `*.vercel.app` alias), `SENTRY_DSN_WEB`, `SENTRY_DSN_MOBILE`, `SENTRY_ORG`, `EAS_PROJECT_READY=true`
- secrets: `SUPABASE_ACCESS_TOKEN` (the same account token works, same free-tier account), `SUPABASE_DB_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY`, `FIXTURE_PIN` (6 digits), `PIN_LOGIN_FORWARD_SECRET`, `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `VERCEL_AUTOMATION_BYPASS_SECRET`, `SENTRY_AUTH_TOKEN`, `EXPO_TOKEN`
- `SENTRY_ORG`/`SENTRY_AUTH_TOKEN` are the roadmap's "before the first staging APK" item (PR #42).

Supabase staging project:
- region ap-south-1, on the free-tier account. This is the account's second active project; free projects pause after 7 days idle.
- Auth settings mirrored from dev. Nightly check (c) asserts public sign-up (email and phone) is off, anonymous sign-in is off, and OTP/magic-link cannot create users. A fresh project has sign-up **on**, so `auth-settings.test.ts` fails until changed.
- PostgREST `max_rows` = 1000 (release 3(c)).
- pg_cron is created by migration M3 (`create extension if not exists pg_cron`), so no manual step [Likely available on free tier, as on dev].

Vercel:
- A web target with Deployment Protection **on**. `tv-protection.spec.ts` expects "protected, then bypassed" on staging.
- Generate the automation bypass secret.
- **Recommend a separate Vercel project for staging** (Q3). `deploy.yml` maps staging to Vercel `preview`, the same target dev uses, and upserts `PIN_LOGIN_FORWARD_SECRET` into it. With one shared project, a staging deploy overwrites dev's preview secret, and `vercel pull --environment=preview` mixes the two environments' variables.

EAS: the staging profile uses EAS environment `preview` and channel `staging`. The deploy step creates the env vars itself. Nothing else to do once `EXPO_TOKEN`/`EAS_PROJECT_READY` are set.

**Runs on staging, no extra config:** migration drift (a) (link + `migration list` + `db diff`, runner Docker), rate-limit diagnostics, fixture seeding (after item C), functions + Auth tests, full Playwright minus the service-key cases.

**Not a blocker for staging, but for R1 prod:** the 5-nightly green streak (D-62) gates the R1 release, not a staging deploy.

## 7. Decisions (planner; architect/owner may overrule at S0)
- **P-1** Guard form = a `--fixtures` mode on the one existing parser (not a second script), so the anchoring regexes exist once. Rejected: putting the staging ref into `SAFE_REFS`, which would open bootstrap, menu and volume seeding to staging without `--confirm-env`, against the roadmap.
- **P-2** The staging-ref pin test accepts "empty or exactly one non-dev ref". The code can then merge before the ref exists, and S7 is a builder-only line with no test edit (role rule). The ref's value is checked by the verifier against the owner's message.
- **P-3** #64 uses all three cheap layers (eas.json, Update env, Build `env:create` 0). eas.json-over-server-env precedence is [Uncertain] from here. Layer 3 makes it irrelevant for builds, and layer 2 does the same for updates (the local process env is the bundle env). Rejected: a deploy step that lists EAS env vars and fails on a value, because `env:list` prints plaintext values to the log.
- **P-4** No new Maestro flow for #69. The jest router test covers rendering. A flow would need an `openLink` to an unknown route, an E2E APK rebuild and the pinned flow inventory in `android-e2e-flows.test.ts`. The real cloud APK check (S8.5) proves more for less. Possible follow-up.
- **P-5** `_sitemap` is overridden as well as `+not-found` (the issue named only the Sitemap link; the route itself is the leak).

## 8. Risks
- R1 The eas.json change alters the Expo fingerprint, which would break `mobile-native-unchanged` check 3. [Likely not; the fingerprint hashes native and app-config sources, not eas.json]. S5 runs the check locally before pushing. If it changes → architect.
- R2 `renderRouter` may not be available or may not resolve `+not-found`/`_sitemap` in jest-expo 58. Fallback: cases (a)–(d) plus the S8.5 manual check. The tester records which.
- R3 A shared Vercel project (if the owner declines Q3) can break dev web sign-in forwarding when the two `PIN_LOGIN_FORWARD_SECRET` values differ. Mitigation if declined: use the same value in both GitHub environments.
- R4 Staging regression skips the service-key and `DEV_HOSTED` write cases, so staging proves less than dev for check-in, queue and adjust writes. The manual real-phone checklist (release 3(c)) covers the flows.
- R5 The owner's staging setup (§6) is on the critical path. Code items C/B/A take about half a day and can finish before the staging ref arrives, but S7/S8 cannot.
- R6 The first staging deploy creates the fixture platform admin, which blocks `bootstrap-platform-admin.ts` on staging for good (Q1).

## 9. Estimate (wall clock, sequential loops, one CI run ≈ 10–12 min full)
- S0 ≈ 30 min. C ≈ 75 min. B ≈ 50 min. A ≈ 75 min. Label Android run ≈ 30–40 min (cold APK). S7 ≈ 20 min. S8 deploy ≈ 20 min + regression ≈ 25 min.
- Total ≈ 5–6 h from S0, about 4 h with test-writing pipelined. The owner's §6 setup (≈ 1–1.5 h) runs in parallel.
- Scope is well under the 2-week limit.

## 10. Open questions for the owner
- **Q1** First platform admin on staging. The fixture seed creates one (`+91 90000 00004`), so the bootstrap script refuses afterwards. Proposal (a): on staging the owner signs in with the fixture accounts (staging holds fixtures only, so no real phone of the owner's goes there), and bootstrap runs only on prod. D-31 is amended to say so. Option (b): keep bootstrap on staging, which needs a seed change (no fixture platform admin on staging) and breaks the hosted tests that sign in as it.
- **Q2** Approve the test change to `eas-scan-hook.test.sh` checks 1–2 (stricter: dev, staging and production must pin "0"; deploy.yml must pin it twice). This follows the #27 precedent.
- **Q3** A separate Vercel project for staging (recommended), or the shared one with an identical `PIN_LOGIN_FORWARD_SECRET`?
- **Q4** Not-found copy: `This link doesn't open anything in Wellness Pass` + `Back to home` (from the issue). Keep it, or have the designer change it?
- **Q5** Lend the architecture lock from 08 to this PR for the D-31/D-50/D-51 lines?

## Session log
#### planner · draft · 2026-12-17
- Read: CLAUDE.md, architecture.md (D-31, D-50, D-51, Environments, Release policy), roadmap.md on origin/main (locks: 08), issues #64 and #69, `sdlc/maint/t6-confirm.md` (style), `scripts/assert-dev-ref.sh`, `seed-fixtures.ts`, `bootstrap-platform-admin.ts` (guard + active-admin refusal), `seed-center-menu.ts` (guard), `.claude/hooks/production-gate.sh`, `deploy.yml`, `regression.yml`, `apps/mobile/eas.json`, `metro.config.js`, `src/app/*`, `scripts/tests/eas-scan-hook.test.sh`, `eas-build-sentry.test.sh` (header), `mobile-native-unchanged.test.sh` (header), `assert-dev-ref.test.sh`, `assert-dev-db-url.test.sh` (SAFE_REFS sed), dev-only gates in Deno tests and `apps/web/e2e/test-utils/admin-db.ts`, 04 B11 evidence.
- Produced: this plan (draft).
- State: draft. Waiting for S0 (owner Q1–Q5, architect ruling and amendments).
- Assumptions: [Certain] `seed-fixtures.ts` is the only guard caller in deploy/regression. [Certain] `eas-scan-hook.test.sh` checks 1–2 fail on any extra occurrence, so #64 needs an owner-approved test change. [Certain] bootstrap refuses once the fixture platform admin exists. [Likely] Expo Router generates `_sitemap` unless provided. [Likely] eas.json does not feed the Expo fingerprint. [Uncertain] eas.json `env` vs EAS server env precedence (made moot by P-3). [Uncertain] the exact hosted Auth settings dev uses beyond those asserted in `auth-settings.test.ts` (owner mirrors dev). The workspace has no node_modules in this worktree, so no library source was checked.
- Next: orchestrator → owner (Q1–Q5) and architect (S0). Then tester S1.

#### architect · S0 · 2026-12-17
- Read: CLAUDE.md, this plan incl. owner decisions, architecture.md (D-31, D-50, D-51, Stack, Environments), `scripts/assert-dev-ref.sh`, its callers (`seed-fixtures.ts`, `bootstrap-platform-admin.ts`, `seed-center-menu.ts`, `seed-volume.ts`, `dev-growth-report.sh`), `deploy.yml` EAS Update/Build steps, `apps/mobile/eas.json`.
- Produced: "Architect rulings (S0)" below; architecture.md amendments (header, Stack D-50/D-51 phrases, Backend staging ref, Environments table staging row, D-31 paragraph + allow-list paragraph, D-31/D-50/D-51 log amendments) under the lock lent by 08 (owner 17 Dec, Q5). Commit `arch:` local, not pushed.
- State: S0 architecture part done; box left for the orchestrator/verifier. No design call left to the builder for items B and C.
- Assumptions: [Certain] every guard caller passes the target as `$1`, so a leading flag leaves them unchanged. [Likely] eas.json `env` wins over EAS server env (layer 3 then redundant but harmless). [Uncertain] the EAS environment an `e2e`-profile cloud build loads (no `environment` field); see AR-2. [Certain] the staging-ref step is S7 in §4 (§2.4 and S0 text say S6).
- Next: tester S1 (item C).

## Owner decisions (chat, 17 Dec 2026 ~08:00 IST)
- Plan **approved** with defaults: not-found copy from issue #69 (Q4); 08 lends the architecture lock to this PR for the D-31/D-50/D-51 amendments (Q5).
- **Q1 (a):** on staging the owner signs in as the seeded fixture platform admin; `bootstrap-platform-admin.ts` is for prod only; D-31 amended accordingly.
- **Q2:** the stricter edit to `eas-scan-hook.test.sh` checks 1–2 (only the value "0", only in the named places) is **approved**.
- **Q3:** staging gets a **separate Vercel project**.
- Owner creates the staging Supabase project (ap-south-1), Vercel project and GitHub `staging` environment in parallel; the ref arrives for step S7.

## Architect rulings (S0, 17 Dec 2026)
- **AR-1 §2.3 guard form: flag form (P-1) confirmed.** One parser keeps the anchored regexes in one place; a separate script would copy them (drift risk) or extend the list from an env var (breaks "never derived from the target", review S5). Binding details for S2: the flag is recognised only as the literal first argument `--fixtures` and parsed before any target handling; `STAGING_REFS` is hard-coded on the line directly below the unchanged `SAFE_REFS` line, never read from env or derived; without the flag only local + `SAFE_REFS` pass; any other `--*` first argument, a missing target or more than 2 args → exit 3 (a `SUPABASE_URL` of `--fixtures` alone is therefore refused); header comment states that only `seed-fixtures.ts` may pass the flag. No other caller changes.
- **AR-2 §2.2 layer 3 accepted.** `"EXPO_PUBLIC_WP_SCAN_HOOK=0"` goes into the existing `for kv` list as a literal value (no expression), plaintext visibility like its neighbours. Reason: eas.json-vs-server precedence is unproven here; layer 3 makes the cloud build value `0` either way, at no cost. Known side effect, accepted: it writes `0` into the shared EAS environments (`preview` for staging, `development`, `production`); if server env ever beat eas.json, an `e2e`-profile *cloud* build loading `preview` would lose the route (fail-safe, test-only; CI Maestro builds locally with its own env and is unaffected). Rejected: a step that reads back EAS env (prints values to the log, P-3). Layers 1 and 2 as specified; `e2e` profile byte-identical.
- **AR-3 Placeholder naming.** The staging ref is inserted at step **S7** (§4); §2.4 and S0 say "S6". architecture.md therefore reads `tbd (pre-staging S7)`; at S7 the architect replaces it in the Environments table, Backend line and the allow-list paragraph.
- **AR-4 D-31 (Q1 (a)) recorded:** bootstrap on prod only; staging access via the seeded fixture platform admin (`+91 90000 00004`, `FIXTURE_PIN`); fixtures only on staging, so no real phone goes there. No code change follows from it.

#### tester · S1 red (local) · 2026-12-17
- Read: CLAUDE.md, architecture.md (Test paths, D-31, Environments), this plan incl. Owner decisions; `scripts/assert-dev-ref.sh`, `seed-fixtures.ts`, `bootstrap-platform-admin.ts`, `seed-center-menu.ts` (guard calls), `scripts/tests/assert-dev-ref.test.sh`, `assert-dev-db-url.test.sh` (SAFE_REFS sed), `seed-guard.test.ts`, `bootstrap-guard.test.ts`, `seed-center-menu-guard.test.ts`, `run.sh`.
- Produced (test paths only; existing cases unedited, only appended): `scripts/tests/assert-dev-ref.test.sh` (S1 (i)–(iv)), `seed-guard.test.ts` (3 cases), `bootstrap-guard.test.ts` (1), `seed-center-menu-guard.test.ts` (1), new helper `scripts/tests/__fixtures__/staging-mirror.ts`.
- Temp-copy mechanism (plan "tester's call"): shell = `cp` of the script to a mktemp dir + `sed` of its `STAGING_REFS="…"` line to the fake ref `stagingfaketestref01`; node = `makeStagingMirror()`: mktemp mirror with real copies of `assert-dev-ref.sh` (STAGING_REFS replaced) and the three callers, every other `scripts/` entry plus `packages`, `node_modules`, `package.json` symlinked, so each caller finds the edited guard next to itself. Mirror sanity checked by hand on the current tree (dev URL through the mirrored `seed-fixtures.ts` → exit 2; prod-like through mirrored bootstrap/menu → exit 3). (v) not restated: `assert-dev-db-url.test.sh` "SAFE_REFS-only ref refused" already covers it.
- Interpretation recorded: "any other flag" includes a 2-arg call whose first arg is not `--fixtures` (`<dev> <dev>` → 3).
- Red, local `bash scripts/tests/run.sh fast` (CI run id: none yet; orchestrator pushes and records it). Failing, one line each:
  - `assert-dev-ref.test.sh` S1 (i): 7 allowed targets with `--fixtures` → want 0 got 3 (the script reads `--fixtures` as the target).
  - S1 (ii): `FAIL (setup)`: no `STAGING_REFS="…"` line in assert-dev-ref.sh to set.
  - S1 (iii): `<dev> extra extra` and `<dev> <dev>` → want 3 got 0 (extra args ignored today). Other (iii) cases already pass (fail closed).
  - S1 (iv): no `STAGING_REFS` line; not directly below `SAFE_REFS`.
  - `seed-guard` "S1: a STAGING_REFS ref passes the seed-fixtures guard…" and "S1: in the same mirror, prod-like and look-alike…": throw `want exactly one STAGING_REFS="…" line, found 0`.
  - `bootstrap-guard` and `seed-center-menu-guard` "S1: a STAGING_REFS ref without --confirm-env is refused…": same throw (these are regression pins; they pass once the line exists and the callers stay flagless).
  - Passing already (pins): existing cases, "without the mirror … fake staging ref refused", (i) refused targets with `--fixtures`.
- `pnpm lint` green. testIDs: none.
- Assumptions: [Certain] seed-fixtures.ts checks FIXTURE_PIN (exit 2) right after the guard and before any network. [Likely] Node resolves symlinked imports to their real path, so only the copied callers see the edited guard (proved by the sanity run).
- Next: orchestrator pushes, records the `unit` red run id → builder S2.

#### orchestrator · S1 red recorded · 2026-12-17
- Red run **49959562266** (0c57749), `unit` failure: `assert-dev-ref.test.sh` S1 cases fail for the stated reasons ((i) 7 `--fixtures` targets want 0 got 3; (ii) setup: no `STAGING_REFS` line; (iii) extra args want 3 got 0; (iv) static: no `STAGING_REFS` line below `SAFE_REFS`). The scripts runner stops at the first failing file, so the 4 node guard cases were not reached in CI; the tester confirmed them red locally. Next: builder S2 (drafted in parallel).
#### tester · S4 red (local) · 2026-12-17
- Read: `scripts/tests/eas-scan-hook.test.sh`, `apps/mobile/eas.json`, `deploy.yml` (EAS Update/Build steps), `android-e2e.yml` (E2E build step), `eas-build-sentry.test.sh` (its for-kv parser tolerates an extra pair).
- Produced: **owner-approved test change, 17 Dec 2026 (plan Q2)** to `scripts/tests/eas-scan-hook.test.sh` checks 1–2 only, per §2.2; header comment updated; checks 3–4 byte-unchanged.
  - Check 1: the variable occurs exactly at `build.e2e.env` = "1" and `build.dev.env`, `build.staging.env`, `build.production.env` = "0" (string "0"); nowhere else (not `base`); e2e = `{"extends":"base","env":{…"1"}}` exactly; nothing extends e2e.
  - Check 2 (now three lines): android-e2e.yml unchanged contract (once, = 1, E2E step env next to WP_E2E); deploy.yml exactly two non-comment occurrences, both value 0: a `          EXPO_PUBLIC_WP_SCAN_HOOK: '0'` line (`'0'`, `"0"` or `0`) in the env block of step "Mobile JS update (EAS Update)", and `"EXPO_PUBLIC_WP_SCAN_HOOK=0"` inside the `for kv in …` line of step "Installable APK (EAS Build)" (and no other mention in that step); no other scanned file names it. `--profile e2e` check unchanged.
- Red, local `bash scripts/tests/eas-scan-hook.test.sh` (CI run id: none yet; orchestrator pushes and records it):
  - check 1 `eas.json: build.e2e sets … "1"; dev, staging, production set "0"`: FAIL, variable set only at build.e2e (dev/staging/production lack "0").
  - check 2 `workflows: deploy.yml pins …=0 exactly twice`: FAIL, occurrences=0 (both deploy.yml lines missing).
  - Passing: android-e2e.yml line, "no other file", `--profile e2e`, check 3, check 4 (bundle export, ≈ 2 min locally).
- Builder note: the step env line goes in the step's existing `env:` block (not inline in `run:`); the `for kv` pair is written with double quotes like its neighbours.
- testIDs: none. `pnpm lint` unaffected (shell only).
- Assumptions: [Certain] the step extraction reads the current deploy.yml steps (checked: env block of EAS Update and the one `for kv` line of EAS Build are found). [Likely] eas.json does not feed the Expo fingerprint (R1; the builder runs `mobile-native-unchanged`).
- Next: orchestrator pushes after the S2 green run, records the `unit` red run id → builder S5.

#### tester · S6a red (local) · 2026-12-17
- Read: `apps/mobile/src/queue-routes.test.tsx` (expo-router mock pattern), `components/LoadingScreen.tsx`, `src/app/*`, `apps/mobile/package.json` (jest config), `expo-router` 58 package exports.
- Produced: `apps/mobile/src/not-found.test.tsx` (new; outside `src/app`, eas-scan-hook check 3 holds). 6 cases: (a) title `This link doesn't open anything in Wellness Pass`, exactly one `Back to home` inside `not-found-home`, root `not-found-screen`; (a) button style minHeight or height ≥ 48; (b) press → `router.replace('/')` once, no push/navigate/back/dismiss; (c) with the mocked `useLocalSearchParams`/`useGlobalSearchParams`/`usePathname`/`useSegments` returning `EVIL-LINK-TEXT`: none called, no `Linking.getInitialURL`/`addEventListener`, no supabase `from`/`rpc`/`functions.invoke`, no `secureStorage.setItem`, no `Vibration.vibrate`; no `EVIL-LINK-TEXT`, `Sitemap`, `Unmatched` or `wellnesspass://` text (hidden elements included); (d) default exports of `app/+not-found` and `app/_sitemap` render the same screen with the same guarantees and the same `replace('/')`.
- **Risk R2 → fallback taken; case (e) not written.** `expo-router/testing-library` cannot load under the current jest config: `standard-navigation` (an expo-router 58 dependency) is ESM and is not in `apps/mobile/package.json` `transformIgnorePatterns`; a module stub fails with "Could not integrate a standard navigator". So the test does not prove at router level that an unknown URL or `/_sitemap` resolves to these routes; that proof is the S8.5 manual check on the staging APK. Proposal for the owner (not in this PR's "Files that change"): add `standard-navigation` to the jest `transformIgnorePatterns` allow-list, after which the tester can add (e) in a follow-up.
- Red, local `pnpm --filter @wp/mobile test` (CI run id: none yet; orchestrator pushes and records it): `src/not-found.test.tsx` suite fails to run, `Cannot find module './components/NotFoundScreen'` (all 6 cases). All other suites pass. `pnpm typecheck` is red only with TS2307 for the three modules that do not exist yet (`./components/NotFoundScreen`, `./app/+not-found`, `./app/_sitemap`); with signature-only stubs (deleted straight away) the file type-checks clean. `pnpm lint` green; `test-pitfalls` green.
- **testIDs the builder adds (same pass):**
  - `not-found-screen`: root `View` of `NotFoundScreen` (components/NotFoundScreen.tsx), shown by `+not-found` and `_sitemap`.
  - `not-found-home`: the `Pressable` "Back to home" button in `NotFoundScreen`; its child `Text` reads `Back to home`; its style carries `minHeight` (or `height`) ≥ 48.
- Builder notes: export `NotFoundScreen` (named) from `components/NotFoundScreen.tsx`; route files default-export it as in §2.1. `router.replace('/')` from `expo-router` `router` (or `useRouter()`, both mocked to the same object).
- Assumptions: [Certain] the jest config blocks `renderRouter` (probe run, scratch file deleted). [Likely] Expo Router uses an app-provided `_sitemap` instead of its generated one (unproven here; S8.5).
- Next: orchestrator pushes after the S5 green run, records the `unit` red run id → builder S6b.
#### builder · S2 · 2026-12-17
- Read: CLAUDE.md, this plan (§2.3, AR-1, S1 handoff), `scripts/assert-dev-ref.sh`, `seed-fixtures.ts`, `scripts/tests/assert-dev-ref.test.sh`.
- Produced: `scripts/assert-dev-ref.sh` (`--fixtures` recognised only as literal first arg, parsed before the target; exactly 2 args then; without it ≤ 1 arg and no `--*`; `STAGING_REFS=""` directly below the byte-identical `SAFE_REFS` line; header comment names seed-fixtures.ts as the only flag user); `seed-fixtures.ts` guard call passes `--fixtures`. Commit `build:` local, not pushed.
- State: local green: `assert-dev-ref.test.sh` (existing + S1), `assert-dev-db-url.test.sh`, node seed-guard/bootstrap-guard/seed-center-menu-guard 15/15. CI green run pending (orchestrator pushes).
- Assumptions: [Certain] other callers pass the target as the only arg, so behaviour for them is unchanged.
- Next: verifier S3 on a full green run.

#### builder · S5 · 2026-12-17
- Read: this plan (§2.2, AR-2, S4 handoff), `apps/mobile/eas.json`, `deploy.yml` EAS Update/Build steps.
- Produced: eas.json `dev`/`staging`/`production` env gain `"EXPO_PUBLIC_WP_SCAN_HOOK": "0"` (e2e byte-identical); deploy.yml EAS Update step env `EXPO_PUBLIC_WP_SCAN_HOOK: '0'`; EAS Build `for kv` list gains `"EXPO_PUBLIC_WP_SCAN_HOOK=0"`. Nothing else in either file. Commit `build:` local, not pushed.
- State: local green: `eas-scan-hook.test.sh` (4 checks), `eas-build-sentry.test.sh`, `mobile-native-unchanged.test.sh` (fingerprint unchanged, f52c692a…). CI green run pending.
- Assumptions: [Certain] eas.json does not feed the Expo fingerprint (R1 did not materialise).
- Next: verifier S5v on a full green run.

#### builder · S6b · 2026-12-17 · Blocked - needs tester
- Read: this plan (§2.1, S6a handoff incl. testIDs), `components/LoadingScreen.tsx` (style), `src/not-found.test.tsx`, `lib/theme.ts`.
- Produced: `apps/mobile/src/components/NotFoundScreen.tsx` (named export; fixed title + `Back to home`; `router.replace('/')`; testIDs `not-found-screen` (root View) and `not-found-home` (Pressable, minHeight 52) only; no accessibility props; no param/path/segment/Linking read, no Supabase, SecureStore or vibration), `src/app/+not-found.tsx`, `src/app/_sitemap.tsx` (default exports rendering it). Commit `build:` local, not pushed.
- State: **Blocked - needs tester.** `src/not-found.test.tsx` fails 3 of 6 cases when run as a file ((c), (d) +not-found, (d) _sitemap); each passes alone. Cause: RNTL 14.1 `fireEvent.press` is async (returns an `act` promise); the test calls it without `await` (l.139, 154, 166, 177; every other suite in `src/` awaits it), so the pending act overlaps the next test's `render` ("You seem to have overlapping act() calls"), which then renders null. No component change can avoid this. Proof: a scratch copy (not committed, deleted) with only `await` added before each `fireEvent.press` → 6/6 pass. Other checks green locally: `eas-scan-hook.test.sh` (check 4 holds), `mobile-native-unchanged.test.sh` (fingerprint unchanged), `pnpm lint` and `pnpm typecheck` 0 errors.
- Assumptions: [Certain] cause is the unawaited async fireEvent (overlap warning + scratch proof). [Likely] the plan's "7 cases" counts (a) twice; the file has 6.
- Next: tester adds `await` to the four `fireEvent.press` calls in `src/not-found.test.tsx` (test path; builder may not edit it); then re-run, no builder change expected; then verifier S6c.

#### tester · S6a fix · 2026-12-17 · Done (local, not pushed)
- Read: builder S6b handoff (Blocked - needs tester), `apps/mobile/src/not-found.test.tsx`.
- Produced: `apps/mobile/src/not-found.test.tsx`: `await` added before the four `fireEvent.press` calls (cases (b), (c), (d) +not-found, (d) _sitemap; test functions were already async). No assertion changed, added or removed. S6a handoff wording corrected from "7 cases" to "6 cases" (the file has 6; the earlier count was my error, (a) has two cases).
- State: `pnpm --filter @wp/mobile test` 46/46 suites, 592/592 tests green with the builder's S6b code; `pnpm lint` and `pnpm typecheck` 0 errors; `test-pitfalls` 14/14. Commit `test:` local, not pushed.
- Assumptions: [Certain] the failures were caused by the unawaited async `fireEvent.press` (RNTL 14.1); with `await` the file passes as a whole.
- Next: orchestrator pushes; verifier S6c on a full green run (red run for S6a stays the one recorded in the S6a handoff).

## Architect rulings (S0, 17 Dec 2026)
- **AR-1 §2.3 guard form: flag form (P-1) confirmed.** One parser keeps the anchored regexes in one place; a separate script would copy them (drift risk) or extend the list from an env var (breaks "never derived from the target", review S5). Binding details for S2: the flag is recognised only as the literal first argument `--fixtures` and parsed before any target handling; `STAGING_REFS` is hard-coded on the line directly below the unchanged `SAFE_REFS` line, never read from env or derived; without the flag only local + `SAFE_REFS` pass; any other `--*` first argument, a missing target or more than 2 args → exit 3 (a `SUPABASE_URL` of `--fixtures` alone is therefore refused); header comment states that only `seed-fixtures.ts` may pass the flag. No other caller changes.
- **AR-2 §2.2 layer 3 accepted.** `"EXPO_PUBLIC_WP_SCAN_HOOK=0"` goes into the existing `for kv` list as a literal value (no expression), plaintext visibility like its neighbours. Reason: eas.json-vs-server precedence is unproven here; layer 3 makes the cloud build value `0` either way, at no cost. Known side effect, accepted: it writes `0` into the shared EAS environments (`preview` for staging, `development`, `production`); if server env ever beat eas.json, an `e2e`-profile *cloud* build loading `preview` would lose the route (fail-safe, test-only; CI Maestro builds locally with its own env and is unaffected). Rejected: a step that reads back EAS env (prints values to the log, P-3). Layers 1 and 2 as specified; `e2e` profile byte-identical.
- **AR-3 Placeholder naming.** The staging ref is inserted at step **S7** (§4); §2.4 and S0 say "S6". architecture.md therefore reads `tbd (pre-staging S7)`; at S7 the architect replaces it in the Environments table, Backend line and the allow-list paragraph.
- **AR-4 D-31 (Q1 (a)) recorded:** bootstrap on prod only; staging access via the seeded fixture platform admin (`+91 90000 00004`, `FIXTURE_PIN`); fixtures only on staging, so no real phone goes there. No code change follows from it.


#### orchestrator · S2 green · 2026-12-17
- Builder S2 7821b27 (drafted as 2df5a1f): `assert-dev-ref.sh` + `seed-fixtures.ts` one line. Green run **49961699125**, attempt 1, all jobs. Next: verifier S3; tester S4 red pushed in parallel.

#### verifier · S3 · 2026-12-17 (recorded by orchestrator)
- PASS: red 49959562266 right reasons (correction: the node guard cases did run in that CI run, 4 fail `found 0`; the earlier orchestrator note was wrong); node cases red at 0c57749 / green at 7821b27 locally; green 49961699125; diff ⊆ §3 row C; `SAFE_REFS` byte-identical, `STAGING_REFS=""` directly below; flag parsing and edge cases exit 3 as ruled (AR-1); only `seed-fixtures.ts` passes `--fixtures`, guard before any network use; hook untouched; test diff additions only; no secret in logs. S0–S3 ticked (S0 architect commit 2a22daa, docs only).

#### tester · S4 red recorded by orchestrator · 2026-12-17
- Red run **49963446633** (fede096), `unit`: `eas-scan-hook.test.sh` check 1 (eas.json: dev/staging/production lack "0") and check 2 (deploy.yml occurrences=0). Owner-approved test change (Q2, 17 Dec). Next: builder S5.

#### orchestrator · S5 green · 2026-12-17
- Builder S5 718de14 (drafted 7eeff5e): eas.json 3 profiles + deploy.yml 2 lines. Green run **49963890811**, all jobs. Next: verifier S5v; tester S6a red pushed in parallel (6988c21 + its await fix 2553316, one red push).

#### verifier · S5v · 2026-12-17 (recorded by orchestrator)
- PASS: red 49963446633 right reasons; fede096 only checks 1–2 + header (3–4 byte-identical), stricter not looser; green 49963890811; 718de14 = 3 eas.json + 2 deploy.yml lines; e2e profile byte-identical; fingerprint unchanged; no secret in logs. S4–S5v ticked.

#### tester · S6a red recorded by orchestrator · 2026-12-17
- Red run **49976297611** (8c361cf), `unit`: `src/not-found.test.tsx` fails "Cannot find module './components/NotFoundScreen'"; 45 other mobile suites pass. Next: builder S6b; `mobile-e2e` label added now so the Android set runs on the final commit (S6d).

#### builder · S7 (code half) · 2026-12-17
- Read: plan.md, scripts/assert-dev-ref.sh. Produced: `STAGING_REFS="kecrjqoafhwtnucyjzdq"` (owner chat 17 Dec 10:03 IST), one line, no test edit. State: assert-dev-ref.test.sh + assert-dev-db-url.test.sh pass; node guard tests (seed/bootstrap/seed-center-menu) 15/15 after `pnpm install --frozen-lockfile`; `--fixtures <ref>` → 0, bare `<ref>` → 3. Assumptions: [Certain] ref is a staging project, not prod (owner). Next: push after the in-flight run; owner-side S7 setup.

#### architect · S7 (docs half) · 2026-12-17
- Read: plan.md, architecture.md. Produced: staging ref `kecrjqoafhwtnucyjzdq` (owner chat 17 Dec 10:03 IST) replaces the 4 staging-ref placeholders in architecture.md (Status line, Backend line, Environments staging row, D-31 `STAGING_REFS` note); "free-tier account" kept; prod tbd untouched. State: local commit, not pushed. Assumptions: [Certain] ref is staging (owner). Next: orchestrator pushes after the in-flight run.

#### orchestrator · S6b/S7 shared green run (deviation) · 2026-12-17
- S6b 4097cd6: run 49976490528 had `unit` (not-found suite now green), lint, typecheck, build, db green when S7 was pushed; the rest was cancelled by the S7 push. **Deviation (orchestrator, owner urgency "staging today"):** S6b and S7 share the full green run on the S7 head instead of one each. S7 adds no test and changes one line (`STAGING_REFS`) plus architecture.md; the verifier checks both steps on that run. Android (`mobile-e2e` label) runs once on the final head.

#### planner · close-out · 2026-12-18
- **Read:** this plan, roadmap.md, staging-regression plan, orchestrator brief; `gh run list --workflow android-e2e.yml` for the label run.
- **Produced:** S6a–S6d, S7, S8 ticked. S6a red 49976297611; S6b/S7 shared green run on the S7 head (deviation above); S6d `mobile-e2e` label run **49977849624** green; S8: merged #126 (main 8fea939, owner OK), dev deploy on merge, staging deploy **50050698257** (APK, EAS build b6490dd4-a4b7-4f15-bea9-057dceb4dcaf), staging regression first run 50051645023 red for 3 non-product reasons → maint staging-regression (#127), green re-run 50125748631. S8.5 (on-device #64/#69 check on the staging APK) moved to the owner's manual checklist in `sdlc/releases/R1.md`, still unchecked.
- **State:** done; architecture lock loan returned to 08 and released with 08's close-out.
- **Assumptions:** [Likely] S6c verifier PASS was given on the shared green run (recorded by the orchestrator in chat, not in this log). [Likely] run ids as relayed.
- **Next:** owner manual checklist on staging.

