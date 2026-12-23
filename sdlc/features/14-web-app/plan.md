# Plan: Wellness Pass in the browser (Expo web) — feature 14, milestone 14-A (web setup + member flow)
Spec: ./spec.md (approved, owner 23 Dec 2026 ~13:00 IST, incl. "Spec gate" note: L-1 edits #1 and #3 approved, OD-6 approved; C-1..C-4 and OD-1..OD-4 recorded; OD-5 open, not needed for 14-A) · UX: ./ux.md (draft f15d68f; alignment items in S2) · Intent: ./intent.md (approved 23 Dec; split 14-A / 14-B) · Release: R1.1 · Status: **draft** (planner, 23 Dec 2026)
Branch: `feat/14-web-app` at 9d8b811 (spec approved; based on main 0585d42) [Certain]. `origin/main` is now ea18c9f (10 and 12 merged, roadmap row 14 added) [Certain]; S0 merges it.
Locks [Certain: roadmap on main l.2 + fast track; 11 plan A0/A1]: **no schema lock needed** (no migration). **Architecture lock is held by 11** until 11-A merges; 14-A edits `architecture.md` only in S17, after 11-A merges **and** roadmap on main names 14 as the architecture lock holder (proposal below). Decision number **D-71** (10 D-68, 12 D-69, 11 D-70).
Merge order (intent gate, owner 23 Dec): **11-A → 14-A → 11-B → 14-B.** 14-A builds now, beside 11-A's remaining steps and then beside 11-B; it merges only after 11-A has merged and its next run is read.

**Scope (14-A).** Spike A1; `app.json`/`app.config.ts`/2 deps (OD-3); CORS on `pin-login`, `pin-change`, `member-checkin`, `queue-action` (`_shared/cors.ts`); web shims (`secureStorage`, `useOnline`, `sentry`, `webPlatform`, `webCaps`, `useWebTitle`, `useWebDialog` `.web` siblings; `scan.web.tsx`; `_layout.tsx` hook); web-only components (`WebShell`, `BrowserGate`, `IdleSignOut`, `WebRefreshButton`, `WebCheckinHint`, `CheckinSignIn`); build/serve scripts + `/wp-watchdog.js`; signed-out `/checkin/<slug>` sign-in in place; Sign out + idle sign-out (staff/admin 30 min, OD-2); member parity (sign-in, PIN change, session, wallet, offline, check-in incl. ice/refusals/recovery, Done with tea, deep links, a11y); `/c/<slug>` link (OD-4); CI job `web-app e2e`; `deploy.yml` step 0 + secret + web-app step; `regression.yml` hosted web-app run; prod smoke rows (OD-6); architecture.md D-71 (under the lock).
**Out of scope (14-A):** staff screens and their web polish (`src/components/queue/**`, `StaffHome.tsx`, `StaffCenterChooser.tsx`, `src/app/queue/**`, `queue-signout-button`, Queue idle case) = 14-B; spec "Out of scope" (camera on web, PWA/offline/service worker, push, same-origin proxy, Trusted Types, tablet redesign, iOS native, stores); any SQL; `console-admin`; `packages/domain`; TV; `eas.json`; `metro.config.js` (unless A1 forces the spec §3.6 fallback, see S1); release record `sdlc/releases/R1.1.md` (close-out proposal only).

**Hard limits (verifier checks each step's diff):**
- No `supabase/migrations/**`, no SQL, no `packages/**`, no `eas.json`, no native folders, no `tsconfig*.json`, no `.github/workflows/android-e2e.yml`, no `supabase/functions/console-admin/**`, no `supabase/functions/_shared/*` other than the new `cors.ts` and the header comment of `http.ts`.
- `apps/mobile/app.json`: exactly the deletion of `"platforms": ["android"]` (OD-3), nothing else. `apps/mobile/package.json`: exactly the two `dependencies` entries, no `scripts` change (fingerprint source). `mobile-native-unchanged.test.sh` and its fixtures unedited and green on every run.
- No staff screen file (list above): 11-B owns them; 14-B adds their web polish.
- Under `apps/web/` only `app/c/[slug]/page.tsx` (source) and test paths.
- No workflow line names `WP_WEB` or `EXPO_PUBLIC_WP_SCAN_HOOK` (`eas-scan-hook.test.sh` check 2); `WP_WEB` appears only in `apps/mobile/app.config.ts` and `scripts/web-app-build.ts` (R-6).
- No hosted apply from this branch: no `deploy.yml`/`regression.yml` dispatch, no `supabase secrets set`, no `vercel deploy` against dev/staging/prod before S20. The A1 spike runs on the ephemeral CI stack only.
- No `roadmap.md`/`product.md` edit; `architecture.md` only in S17.
- A step that needs anything else is `Blocked - needs architect` (product files) or `Blocked - needs planner` (files list).

**Step loop: D-44 fast lane** (CLAUDE.md): tester writes the named tests, pushes, confirms red in CI, records run id + failing names + one-line reason each and the testIDs the builder must add → builder (adds the listed testIDs in the same pass) → verifier once on the full green run → tick. Jobs: CI `unit`, `functions`, `web e2e`, **`web-app e2e`** (from S8). Every code step ends with `pnpm lint && pnpm typecheck && pnpm test && pnpm build` green locally (jest-expo and scripts tests run locally; Deno and Playwright only in CI, D-08). Max 3 builder fix attempts per step, then `Blocked - needs <role>`.
**Lessons applied (binding, from 10/11/12):** **L-1** exact-set sweep before each `test:` commit (`apps/web/lib/**`, `apps/web/e2e/**`, `apps/mobile/src/**/*.test.*`, `scripts/tests/**`, `supabase/tests/**`); a pin not in "Approved existing-test edits" → stop, record, owner ruling (the standing default does not cover a new test edit). **L-3** never re-run a flake into green. **L-6** merge main, never rebase or force-push; never merge while a `regression.yml` run is in flight or in 02:15–03:45 / 14:10–15:30 IST. **L-8** no docs-only push while a step's run is in flight on this PR. **L-9** CI `unit` bails at the first failing package: the tester proves mobile and scripts reds locally (`pnpm --filter @wp/mobile test`, `node --test scripts/tests/<file>`) and records the failing names. **L-10** any file outside "Files that change" is recorded in "Deviations from plan" by the role that adds it, in the same push.
**CI:** only through the draft PR (S0); one step or batch of this branch on CI at a time. 11 runs its own loop on its own PR.

## Files that change
Diff-scope boundary for the verifier. "mobile" = `apps/mobile/`, "web" = `apps/web/`. Conditional rows apply only on the named A1 outcome.

**Source (builder)**
| Path | New/Mod | Why | Step |
|---|---|---|---|
| `mobile/app.json` | mod | delete exactly `"platforms": ["android"]` (OD-3, §3.9) | S3 |
| `mobile/app.config.ts` | mod | `platforms` keyed on `WP_WEB === '1'`; web `bundler: 'metro'`, `output: 'single'` when set (§3.9) | S3 |
| `mobile/package.json` | mod | `"react-dom": "19.3.0"`, `"react-native-web": "~0.21.4"` in `dependencies` only | S3 |
| `pnpm-lock.yaml` | mod | the two deps (`pnpm install`); one cold E2E APK build (R-9) | S3 |
| `supabase/functions/_shared/cors.ts` | new | `CORS_ALLOW_HEADERS`, `parseOrigins`, `corsHeaders`, `preflight`, `withCors` (API §1) | S4 |
| `supabase/functions/_shared/http.ts` | mod (comment only) | "CORS only via `cors.ts` for the web-app origin list" | S4 |
| `supabase/functions/{pin-login,pin-change,member-checkin,queue-action}/index.ts` | mod | `Deno.serve(withCors(handler))`; header comments "No CORS…" → D-71 wording (`member-checkin`, `queue-action`) | S4 |
| `supabase/functions/ci.env` | mod | `WEB_APP_ORIGINS=http://127.0.0.1:8081` (A1-pass) **or** `WEB_APP_ORIGINS=` (A1-dup fallback) | S4 |
| `mobile/src/lib/secureStorage.web.ts` | new | localStorage adapter, same exports and `safe()` key transform, never throws (§3.1) | S5 |
| `mobile/src/lib/useOnline.web.ts` | new | `navigator.onLine` + events, no probe (§3.4) | S6 |
| `mobile/src/lib/sentry.web.ts` | new | `initSentry`, `Sentry`; web options (§3.7); A1-sentry-fail: `@sentry/react` instead (no new dep: transitively pinned version, imported by path the A1 run records) | S6 |
| `mobile/src/lib/webPlatform.ts` | new | native: `installWebPlatform()` no-op, `setIdleScope()` no-op, `takeSignOutReason(): null` | S6 (S10 adds the two idle exports) |
| `mobile/src/lib/webPlatform.web.ts` | new | `__wpBooted` + fallback removal, live region, `:focus-visible` ring stylesheet (S6); idle watcher (S10) | S6, S10 |
| `mobile/src/lib/webCaps.ts` / `webCaps.web.ts` | new | `export const IS_WEB: boolean` (false / true) | S6 |
| `mobile/src/lib/useWebTitle.ts` / `useWebTitle.web.ts` | new | `useWebTitle(title: string): void` (no-op / sets `document.title`) | S9 |
| `mobile/src/lib/useWebDialog.ts` / `useWebDialog.web.ts` | new | `useWebDialog(opts: { open: boolean; titleRef: RefObject<unknown>; onEscape: () => void }): void` (no-op / focus title, trap Tab, Esc, restore focus) | S10 |
| `mobile/src/app/scan.web.tsx` | new | static "no camera in the browser" screen (AC-11, copy from S2) | S6 |
| `mobile/src/app/_layout.tsx` | mod | import + one call `installWebPlatform()` next to `initSentry()`; wrap `<Stack>` in `<WebShell>` | S6 |
| `mobile/src/components/web/WebShell.tsx` / `.web.tsx` | new | native: renders children; web: 600 px centred column + `BrowserGate` (S9) + `IdleSignOut` (S10) | S6, S9, S10 |
| `mobile/src/components/web/BrowserGate.tsx` / `.web.tsx` | new | native: children; web: storage-blocked screen (ux §3) when a localStorage probe throws | S9 |
| `mobile/src/components/web/CheckinSignIn.tsx` | new | `SignInScreen` with `signInWithPin`/`changePinAndSignIn` and info "Sign in to check in." (rendered only when `IS_WEB`) | S9 |
| `mobile/src/components/web/IdleSignOut.tsx` / `.web.tsx` | new | native: null; web: "Still there?" dialog over `BottomSheet` (ux §2) driven by `webPlatform.web` | S10 |
| `mobile/src/components/web/WebRefreshButton.tsx` / `.web.tsx` | new | native: null; web: "Refresh" text button ≥ 48 px, `testID="web-refresh-button"`, `accessibilityLabel` from prop | S11 |
| `mobile/src/components/web/WebCheckinHint.tsx` / `.web.tsx` | new | native: null; web: paper card, "i" chip, ux §5 text, `testID="web-checkin-hint"` | S11 |
| `mobile/src/components/SignInScreen.tsx` | mod | web-only (`IS_WEB`) input props: phone `autoComplete="off"`, `inputMode="numeric"`; PIN `autoComplete="new-password"` (§6.6, P-6); Enter submits (ux §0.3); `testID="signin-info"` on the info Text; `useWebTitle('Sign in · Wellness Pass')` | S9 |
| `mobile/src/components/SetPinScreen.tsx` | mod | same props on both PIN fields; Enter submits; `useWebTitle('Sign in · Wellness Pass')` | S9 |
| `mobile/src/app/index.tsx` | mod | `takeSignOutReason()` → idle info line instead of "access changed" (S10); `setIdleScope(staff|member|null)` after the account read (S10); `useWebTitle('Wellness Pass')` when signed in (S11) | S10, S11 |
| `mobile/src/app/checkin/[slug].tsx` | mod | `IS_WEB`: signed out → `CheckinSignIn` in place (no redirect, no `?next`), follow `onAuthStateChange` (S9); `scannedAt` not passed on web (P-8), `onScanAgain` not passed on web, `useWebTitle('Check in · Wellness Pass')` (S12) | S9, S12 |
| `mobile/src/components/MemberWallet.tsx` | mod | `IS_WEB`: no "Check in" button, `<WebCheckinHint/>` in its place; `<WebRefreshButton label="Refresh wallet" …/>` in the header row | S11 |
| `mobile/src/components/VisitStatusScreen.tsx` | mod | `<WebRefreshButton …/>` in the status row (one insertion; 11-B also edits this file, Risk 7) | S11 |
| `mobile/src/app/visit.tsx` | mod | `useWebTitle('Your visit · Wellness Pass')` | S11 |
| `mobile/src/components/NotFoundScreen.tsx` | mod | `useWebTitle('Not found · Wellness Pass')` | S11 |
| `mobile/src/components/checkin/CheckInBlocked.tsx`, `ConfirmCenterScreen.tsx`, `OrderScreen.tsx` | mod | "Scan again" / "Not this center? Scan again" rendered only when `onScanAgain` is given (prop becomes optional; native callers unchanged) | S12 |
| `mobile/src/components/ChoiceGroup.tsx` | mod | web-only arrow-key move+select in the radiogroup, roving `tabIndex` (ux §0.3); native unchanged | S12 |
| `mobile/src/components/BottomSheet.tsx` | mod | calls `useWebDialog` (no-op native) so every sheet is a dialog on web (W3) | S10 |
| `web/app/c/[slug]/page.tsx` | mod | one link `${NEXT_PUBLIC_WP_WEB_APP_URL}/checkin/<slug>`, text "Check in in your browser", `data-testid="c-checkin-link"`; no link if unset/invalid (§4, OD-4) | S12 |
| `scripts/web-app-build.ts` | new | `checkEnv`, `checkExport`, `cspFor`, `routesFor` exported, `main()` guarded; export, checks, watchdog insertion, `.vercel/output/` (§4.2, §4.2a, §4.3, §4.4) | S7 |
| `scripts/web-app-serve.ts` | new | Node `http`, host `127.0.0.1` fixed, `--dir`, `--port` (default 8081), same headers/fallback from `config.json` | S7 |
| `scripts/web-app/static/wp-watchdog.js` | new | ES5 classic watchdog (§4.2a), `data-testid="unsupported-browser"` fallback | S7 |
| `package.json` (root) | mod | scripts `build:web-app`, `serve:web-app` only | S7 |
| `eslint.config.mjs` | mod | ignores `**/dist-web/**`, `**/.vercel/**`, `scripts/web-app/static/**` | S7 |
| `.gitignore` | mod | `dist-web/`, `.vercel/` | S7 |
| `.github/workflows/ci.yml` | mod | job `web-app-e2e` (T2 steps 1–10), `summary.needs` + `web-app-e2e`, `web-e2e` build env `NEXT_PUBLIC_WP_WEB_APP_URL: http://127.0.0.1:8081` | S8 |
| `.github/workflows/deploy.yml` | mod | step 0 precheck (C-4), `supabase secrets set WEB_APP_ORIGINS` after functions, console env `NEXT_PUBLIC_WP_WEB_APP_URL`, web-app build + `vercel deploy --prebuilt` (prod `--prod`) after the console (§4.5) | S13 |
| `.github/workflows/regression.yml` | mod | hosted Deno list + `cors-functions.test.ts` (with `WEB_APP_ORIGIN`); second Playwright step `-c e2e/web-app/playwright.config.ts` per target (dev `@hosted` + `@dev-write`, staging `@hosted`, prod `@smoke`) with `WP_WEB_APP_URL`, `WEB_APP_ORIGIN`, `VERCEL_WEB_APP_BYPASS` (T8) | S13 |
| `sdlc/product/architecture.md` | mod | spec "Proposed architecture changes" 1–13 as D-71 (+ D-01/D-47/D-51/D-57 amendments) | S17 (`arch:`) |
| `sdlc/features/14-web-app/ux.md` | mod | alignment items (S2) | S2 (`design:`) |
| *(A1-scan-fail only)* `mobile/metro.config.js`, `mobile/src/app/scan.tsx` | mod | spec §3.6 fallback (web-only `expo-camera` stub + `Platform.OS` branch); needs a planner amendment of this table first | S6 |

**Tests (tester; all under architecture.md "Test paths")**
| Path | New/Mod | Rows | Step |
|---|---|---|---|
| `scripts/tests/__fixtures__/app-json-14.json` | new | today's `app.json` minus `expo.platforms` | S3 |
| `scripts/tests/web-app-config.test.ts` | new | T4 (app.json fixture, `app.config.ts` both modes, package.json deps/scripts, `WP_WEB` placement) | S3 |
| `supabase/tests/functions/cors.test.ts` | new | T3 pure | S4 |
| `supabase/tests/functions/cors-functions.test.ts` | new | T3 through the gateway, written for the recorded A1 outcome | S4 |
| `mobile/src/test-utils/webGlobals.ts` | new | hand-written browser stubs (T1) | S5 |
| `mobile/src/lib/secureStorage.web.test.ts` | new | T6 | S5 |
| `mobile/src/lib/useOnline.web.test.ts`, `sentry.web.test.ts`, `webPlatform.test.ts`, `webPlatform.web.test.ts` (live region + boot part), `web-contrast.test.ts`; `mobile/src/scan-web.test.tsx` | new | T4, T6 | S6 |
| `scripts/tests/web-app-source.test.ts` | new | T4 (§6.1 sinks, `.web` export parity, no native imports in `.web`, `_layout` hook) | S6 |
| `scripts/tests/web-app-build.test.ts`, `web-app-serve.test.ts`; `scripts/tests/__fixtures__/web-app-output/**` | new | T5 + watchdog/`index.html` insertions + `no-cache` route | S7 |
| `scripts/tests/web-app-wiring.test.sh` | new | T2 job/summary/origin alignment (S8); deploy step 0/secret/web-app order + regression steps (S13 adds cases) | S8, S13 |
| `web/playwright.config.ts` | mod l.41 (chromium project) | approved L-1 #3: `testIgnore: /\/web-app\//` | S8 |
| `web/e2e/web-app/playwright.config.ts`, `web/e2e/web-app/test-utils/guard.ts` | new | T1 | S8 |
| `web/e2e/web-app/headers.spec.ts` (@smoke), `build-output.spec.ts`, `csp.spec.ts` | new | T5 | S8 |
| `web/e2e/web-app/signin.spec.ts`, `pin-change.spec.ts`, `session.spec.ts`, `browser-gate.spec.ts` | new | T6, T7 (W1, W9, W12, AC-5) | S9 |
| `mobile/src/lib/webPlatform.web.test.ts` (idle part, new describe), `web/e2e/web-app/idle.spec.ts` | mod / new | T6 (AC-6, W3 idle sheet, W10) | S10 |
| `web/e2e/web-app/wallet.spec.ts`, `offline.spec.ts`, `polling.spec.ts`, `deep-links.spec.ts`, `a11y.spec.ts` | new | T7, AC-10..13, W4–W6, W13 | S11 |
| `web/e2e/web-app/checkin.spec.ts`, `done-tea.spec.ts`; `web/e2e/checkin-landing-web-app.spec.ts` (@smoke) | new | T7 (W2, W11), AC-9 | S12 |
| `web/lib/landing-no-db.test.ts` | mod l.47 | approved L-1 #1: allow exactly `process.env.NEXT_PUBLIC_WP_WEB_APP_URL` | S12 |
| `web/e2e/web-app/smoke-cors.spec.ts` (@smoke) | new | T8 prod rows (4 × OPTIONS, foreign origin, token-less POST + ACAO) | S13 |

**Docs:** this plan (every role's handoff); `spec.md` only via `Blocked - needs …`.
**Not changed (verifier checks):** Hard limits; `mobile-native-unchanged.test.sh` + `mobile-native-04.json`/`mobile-fingerprint-04.json`; `checkin-landing.spec.ts`; `smoke.spec.ts` (l.68, l.174, l.539); `member-checkin.test.ts` l.189/l.255; `queue-action.test.ts` l.212/l.269; `console-admin.test.ts` l.430–442; `eas-scan-hook.test.sh`; `regression-wiring.test.sh`; `android-e2e-fingerprint.test.ts`; `regression-summary.test.ts`; `maestro-taps.test.sh`; `android-e2e-flows.test.ts`; `test-pitfalls.test.ts`; every existing jest suite (`SignInScreen`, `SetPinScreen`, `MemberWallet`, `HomeScreen`, `VisitStatusScreen`, `CheckInBlocked`, `ConfirmCenterScreen`, `OrderScreen`, `BottomSheet`, …) — they run as native and prove the Android output unchanged.

## Migrations
**None.** No schema lock. No SQL, view, policy or grant change (spec "Data model changes"). The existing pgTAP suites run unchanged.

## Steps
**Conventions.** jt = jest-expo (CI `unit`) · st = scripts tests (CI `unit`) · dn = Deno (CI `functions`; H = also hosted) · pw-web = Playwright on the web app (CI `web-app e2e`, from S8) · pw-con = Playwright on the console (CI `web e2e`) · vt = Vitest (CI `unit`) · mae = Maestro (label run). Copy is typed from ux.md (after S2), never imported. People: fixture accounts sign in and read only; writes by pool members `+91 90000 6xxxx–9xxxx` at throwaway centres `e2e-tmp-<runId>-<n>`; PIN-change tests use deletable `+91 90000 5xxxx` accounts (T9).
**Ordering:** S0 → S1 (∥ S2) → S3 → S4 → S5 → S6 → S7 → S8 → S9 → S10 → S11 → S12 → S13 → S14 (owner, any time before S19) → S15 (reviewer first pass) → [**11-A merges + its next run read**] → S16 → S17 → S18 → S19 → S20 → S21 → S22. S4 may swap with S5–S7 (independent). S9–S12 need S8 (their reds are in `web-app e2e`). S11 and S12 may swap.

- [ ] **S0. Pre-flight** (trivial; orchestrator). (a) `git fetch origin && git merge --no-edit origin/main` (ea18c9f or later: 10, 12, roadmap row 14); record **BASE_14A**. (b) Restricted-paths diff empty: `git diff --name-only origin/main...HEAD -- packages apps supabase scripts .github pnpm-lock.yaml package.json sdlc/product` → empty. (c) Lock line on main: architecture lock with 11 (until 11-A), schema lock not needed by 14 → S17 waits. (d) Open the **draft PR** `feat/14-web-app` → `main`, title "14-A: web app setup + member flow (R1.1)"; no `mobile-e2e` label until S18. (e) Ask the owner now for the S14 prerequisites (dev ones block S20). — proof: SHAs, PR number, lock line in the handoff. Size 0.1.

- [ ] **S1. Spike A1** (builder; trivial lane: no product code merged; verifier check). Throwaway branch `spike/14-a1` from BASE_14A with a draft PR **into `feat/14-web-app`** (never merged; closed and the branch deleted after the result is recorded). Spike-only files: `.github/workflows/spike-14-a1.yml` (`on: pull_request`, one job; ephemeral stack only, no secrets), prototype copies of `cors.ts` + wrapped `member-checkin`, `secureStorage.web.ts`, `sentry.web.ts`, `webPlatform.web.ts` (sets `__wpBooted`), `scan.web.tsx`, the S3 config change, a minimal serve script that sets the exact §4.4 CSP (local variant), a Playwright script printing results. The job: (1) `supabase start` (same line + #24 retry as `web-e2e`), cron switch-off, `functions serve` with `WEB_APP_ORIGINS=http://127.0.0.1:8081`; `curl -si -X OPTIONS` and a token-less POST to `member-checkin` with `Origin: http://127.0.0.1:8081`, then again with the variable empty; print the full response header lists (local keys only). (2) `WP_WEB=1 EXPO_PUBLIC_WP_SCAN_HOOK=0 expo export -p web`; print whether the `scan` route chunk comes from `scan.web.tsx` and `grep -c` for `CameraView|getUserMedia|expo-camera` in all JS. (3)+(4) Chromium and WebKit open `/`, `/checkin/e2e-center`, `/scan`, `/nope` under the CSP: print `securitypolicyviolation` events, page errors, whether `__wpBooted` is true, whether Sentry init threw (fake DSN, Sentry requests fulfilled by `page.route`). Item (2) may also run locally first. — **Result (builder writes a "Spike A1 result" subsection under this step, before any other 14 step's `test:` commit):** per item the run id and the observed headers/counts, and the outcome codes: **A1-pass** (one ACAO = the function's, `Vary: Origin`, 204 preflight) or **A1-dup** (gateway `*` alone, or two ACAO values, or gateway answers OPTIONS itself); **A1-scan-ok** / **A1-scan-fail**; **A1-sentry-ok** / **A1-sentry-fail** (+ the `@sentry/react` import path to use); **A1-csp-ok** / the list of violations. — consequences (no further design call): A1-dup → S4 `ci.env` `WEB_APP_ORIGINS=` and cors-functions (a)–(c) hosted-only + the local fallback assertion (T3); A1-scan-fail → planner amends S6 files with the conditional row before S6's `test:` commit; A1-sentry-fail → `sentry.web.ts` uses `@sentry/react`; any CSP violation that §4.4 cannot meet → `Blocked - needs architect` before S7. — proof: spike run id(s); PR closed unmerged; `git branch -r` shows no `spike/14-a1`. — out of scope: any commit to `feat/14-web-app` other than the result text. Size 0.5.

- [ ] **S2. ux alignment** (trivial; designer, `design:`; verifier check; may run beside S1). Edit `ux.md` only: (a) §1 `/c/<slug>`: keep "Wellness Pass" h1 and **both current sentences word for word**, add only the link "Check in in your browser"; remove the "Using the Wellness Pass Android app?…" row and the "needs an owner-approved test change" line (OD-4). (b) §2 web inputs: phone `autocomplete="off"`, PIN fields `autocomplete="new-password"` (spec §6.6; P-6). (c) §3 Unsupported browser trigger: "the app has not started 20 s after the page finished loading, or a required browser feature is missing"; drop "watchdog, as the TV D-61"; state that the copy is fixed text in `/wp-watchdog.js` and `index.html`. (d) §3 Not-found row: remove "`/scan` on web"; new row **"`/scan` on web"**: static screen (C-1) with the designer's exact h1, one body line (no camera in the browser; scan the printed QR code at the counter with your phone's camera app) and primary "Back to home"; page title for it. (e) §5: replace "`/scan` shows not found" with the static screen. (f) UX-AC-W13: "`/scan` shows the static no-camera screen with Back to home (not the not-found screen)". (g) §9 Q-1 and Q-2: marked decided (OD-2, OD-4). (h) §7: add `scan-web` (screen root of `/scan` on web) if the tester asks in S6. — proof: `ux.md` is the only file in the commit; verifier reads (a)–(g) against spec C-1, C-2, OD-2, OD-4, §6.6. Size 0.2.

- [ ] **S3. App config + web deps** (**single**: `app.json`, lockfile, fingerprint inputs). — interface: `app.json` minus `expo.platforms`; `app.config.ts`: `const web = process.env.WP_WEB === '1';` returned `platforms: web ? ['android','web'] : ['android']`, and when `web`: `web: { ...(config.web ?? {}), bundler: 'metro', output: 'single' }`; `package.json` deps `react-dom` `19.3.0`, `react-native-web` `~0.21.4`; `pnpm install` lockfile. — tests first: st **new** `web-app-config.test.ts` + fixture `app-json-14.json` (T4). **Red (CI `unit`, local proof L-9):** `app.json` deep-equal fails (`platforms` present); `WP_WEB=1` config lacks `web`; deps missing. — builder: the four files. — proof: full green run; **`mobile-native-unchanged.test.sh` green unedited with the same fingerprint `f52c692a…`** (verifier reads the line); `WP_WEB=1 pnpm --filter @wp/mobile exec expo export -p web --output-dir /tmp/x` succeeds locally (record size). — verifier (*mobile*): `git diff -- apps/mobile/app.json` = exactly one removed key (OD-3 exception); package.json `scripts` unchanged; no native dep (`react-dom`/`react-native-web` have no android dir). — out of scope: any source file. Size 0.4.

- [ ] **S4. CORS on four functions** (**single, never batched**: PIN/auth functions). — interface: spec API §1 exactly (`cors.ts` signatures, origin regexes, fixed log line `cors: ignored invalid origin entry`, preflight 204 headers, `withCors` order: allowed OPTIONS → 204 before the handler; else handler, then ACAO + `Vary: Origin` for an allowed origin; handler exceptions not caught); four `Deno.serve(withCors(handler))`; `ci.env` per S1 outcome. — tests first: dn **new** `cors.test.ts` (T3 pure, every bullet) and `cors-functions.test.ts` (T3 gateway; written once for the recorded A1 outcome: A1-pass → (a)–(d) local + hosted; A1-dup → (a)–(c) `if (!LOCAL)` + local fallback assertion; preflight no-side-effect counts local/dev only; `console-admin` no ACAO; hosted without `WEB_APP_ORIGIN` → fail with a fixed message, never skip). **Red (CI `functions`):** `cors.test.ts` module not found; gateway (a) no 204/ACAO (A1-pass) or the fallback assertion (A1-dup: red only if `ci.env` still lacks the empty line; else listed green-on-arrival). Not acceptable: stack/setup errors. — builder: the seven function files + `ci.env`. — proof: full green run; existing no-`Origin` assertions (`member-checkin.test.ts` l.189/l.255, `queue-action.test.ts` l.212/l.269, `console-admin.test.ts` l.430–442, `smoke.spec.ts` l.174/l.539) green unedited; `zz-functions-log.test.ts` green (no new log values). — verifier (*any* + function): handler bodies/status/body/rate limits unchanged (diff = the serve line + comments); no `Access-Control-Allow-Credentials` anywhere; no origin value logged; `console-admin` untouched. — testIDs: none. Size 0.8.

- [ ] **S5. Session storage adapter** (**single**: PIN/auth/session). — interface: `secureStorage.web.ts` exports `secureStorage` with async `getItem(key): Promise<string|null>`, `setItem(key, value): Promise<void>`, `removeItem(key): Promise<void>` over `window.localStorage`, the same `safe()` key transform as native (import it if exported, else identical copy pinned by the test), no chunking, every storage exception swallowed (`null` / resolve). `supabase.ts` unchanged. — tests first: jt `test-utils/webGlobals.ts` + **new** `secureStorage.web.test.ts` (T6). **Red (CI `unit`, local L-9):** module not found. — builder: the one file. — proof: full green run; native `secureStorage.test.ts` green unedited. — verifier (*mobile* + session): no token logged; `detectSessionInUrl` still false; native file untouched. Size 0.4.

- [ ] **S6. Web platform shims** (batch **W-SHIM**; fast). — interfaces: `useOnline.web.ts` (same export as `useOnline.ts`); `sentry.web.ts` (`initSentry()`, `Sentry` with `wrap`; options §3.7: DSN `EXPO_PUBLIC_SENTRY_DSN`, `environment` `EXPO_PUBLIC_WP_ENV`, `release` `wellnesspass@<expo version>`, `dist: 'web'`, `sendDefaultPii: false`, `tracesSampleRate: 0`, `beforeSend: scrubEvent`, `beforeBreadcrumb` drops `ui.click`/`ui.input`/`ui.keypress`/`console` then scrubs; no `expo-updates`); `webPlatform.ts` (`installWebPlatform(): void` no-op) and `webPlatform.web.ts` (`installWebPlatform()`: first `window.__wpBooted = true`, remove `#wp-fallback` and un-hide the root; one visually hidden `aria-live="polite" aria-atomic="true"` div, `AccessibilityInfo.announceForAccessibility` replaced by clear-then-set-next-frame; one `<style>` with the `:focus-visible` ring 2 px solid `#245c48`, offset 2 px, and `cursor: pointer` on `[role=button],[role=link],[role=radio]`; idempotent); `webCaps.ts`/`.web.ts`; `scan.web.tsx` (S2 copy, "Back to home" → `router.replace('/')`, no param, no Supabase, no `expo-camera` import); `WebShell.tsx` (children) / `.web.tsx` (column `maxWidth: 600`, `width: '100%'`, `alignSelf: 'center'`, cream fill); `_layout.tsx` hook + wrap. — tests first (one `test:` commit): jt **new** `useOnline.web.test.ts`, `sentry.web.test.ts`, `webPlatform.test.ts`, `webPlatform.web.test.ts` (live region + boot only), `web-contrast.test.ts`, `scan-web.test.tsx` (T6, mocks per pitfall rule); st **new** `web-app-source.test.ts` (T4). Tester lists testIDs (expected: `scan-web` if wanted). **Red (CI `unit`, local L-9):** modules not found; `_layout` lacks the hook. — builder: the listed files. — proof: W-SHIM full green run; `mobile-native-unchanged` green; `pnpm --filter @wp/mobile test` (all native suites unedited). — verifier (*mobile*): `.web` export parity; `_layout.tsx` diff = 2 imports, 1 call, 1 wrap; no native dep; copy exact vs ux (S2); no accessibility prop beyond ux. Size 0.8.

- [ ] **S7. Build + serve scripts, watchdog** (**single**: script with key refusals and the CSP contract). — interfaces: spec §4.2–§4.4 exact: `checkEnv(env: NodeJS.ProcessEnv): string[]` (reasons; empty = ok), `checkExport(dir: string): string[]`, `cspFor(supabaseUrl: string): string`, `routesFor(supabaseUrl: string): { version: 3; routes: object[] }`; `main()` only when run directly: sets `WP_WEB=1` and `EXPO_PUBLIC_WP_SCAN_HOOK=0` for the child only, `pnpm --filter @wp/mobile exec expo export -p web --output-dir dist-web --clear`, `checkExport`, copies `wp-watchdog.js`, inserts `<script src="/wp-watchdog.js"></script>` first in `<head>` and the `<noscript>` line first in `<body>`, deletes `metadata.json`, writes `.vercel/output/{static,config.json}`; refusal exits ≠ 0 before `expo export`, stderr names the reason never the value; `web-app-serve.ts` (`127.0.0.1` fixed, `--dir` default `.vercel/output`, `--port` default 8081; applies `config.json` routes in order); `wp-watchdog.js` per §4.2a (ES5, < 2 KB, feature check, 20 s from `load`, `createElement`/`textContent` only, ux §3 copy after S2); root scripts; eslint/gitignore globs. — tests first: st **new** `web-app-build.test.ts`, `web-app-serve.test.ts` + fixture output dir (T5, incl. watchdog route `no-cache`, the two `index.html` insertions, no `<script>` without `src`). **Red (CI `unit`, local L-9):** ENOENT / missing exports. — builder: the three scripts, root `package.json`, `eslint.config.mjs`, `.gitignore`. — proof: full green run; local `pnpm build:web-app` with `EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` succeeds and `pnpm serve:web-app` answers `/` with the local CSP (record). — verifier (*script/CI*): guard (`checkEnv`) runs before any export; no key value in output; CSP string byte-equal to §4.4; `WP_WEB` placement test green. Size 0.8.

- [ ] **S8. CI job `web-app e2e`** (**single**: CI workflow change). — interface: spec T2 exactly (job key `web-app-e2e`, `needs: changes`, `if: needs.changes.outputs.code == 'true'`; steps 1–10 in order; no line names `WP_WEB`/`EXPO_PUBLIC_WP_SCAN_HOOK`; Playwright `install --with-deps chromium webkit`; artifact `results-web-app-e2e`); `summary.needs` + `web-app-e2e`; `web-e2e` build env `NEXT_PUBLIC_WP_WEB_APP_URL: http://127.0.0.1:8081`. — tests first: st **new** `web-app-wiring.test.sh` (job present, step order, cron step right after start, no `WP_WEB`, summary needs, origin alignment: `ci.env` value = pw-web default baseURL = `web-e2e` env, no `localhost`; in A1-dup the `ci.env` check is "empty and the pw-web default is 127.0.0.1:8081"); pw-con approved L-1 #3 `playwright.config.ts` `testIgnore`; pw-web **new** `e2e/web-app/playwright.config.ts` (T1 projects, webServer, reporter `junit-web-app-e2e.xml`, hosted traces off), `test-utils/guard.ts`, `headers.spec.ts`, `build-output.spec.ts` (budget ≤ 900 KB gz, no `e2e-scan`, contains `./index.tsx`, no `getUserMedia`, no inline script), `csp.spec.ts` (6 routes, 0 violations). **Red (CI `unit`):** wiring test (job missing). The pw-web specs cannot run until the job exists: their red is stood in for by S7's build/serve tests of the same values (T11); the verifier checks they assert the same strings. — builder: `ci.yml` only. — proof: full green run with `web-app e2e` green in Chromium + WebKit (+ desktop @smoke); **record the job's wall time** (target: PR ≤ 10 min overall; over → owner call per spec T2, WebKit to label + nightly); `regression-wiring.test.sh` and `eas-scan-hook.test.sh` green unedited. — verifier (*script/CI*): `git diff origin/main -- .github/workflows/ci.yml` = the new job, one `summary.needs` entry, one env line; no secret used; console `web e2e` still runs no `web-app/**` spec. Size 0.6.

- [ ] **S9. Sign-in, PIN change, session and storage-blocked on web** (**single**: PIN/auth/session). — interfaces: `SignInScreen`/`SetPinScreen` web props (P-6) + Enter submits through the same `ready` rule + `signin-info` testID + `useWebTitle('Sign in · Wellness Pass')`; `useWebTitle.ts`/`.web.ts`; `BrowserGate.web.tsx` (probe `localStorage.setItem/removeItem('wp_probe')` in try/catch once at mount; on throw render ux §3 storage screen: h1 Text `testID="storage-blocked"`, body, primary "Reload" `testID="storage-reload-button"` focused, `window.location.reload()`; else children); `WebShell.web.tsx` wraps children in `BrowserGate`; `CheckinSignIn({ onSignedIn }: { onSignedIn?: () => void })`; `checkin/[slug].tsx`: when `IS_WEB` and no session → `<CheckinSignIn/>` in place, subscribe to `supabase.auth.onAuthStateChange` to pick up the new session (native path keeps `router.replace('/')` byte-for-byte in behaviour). No `?next` param (§5). — tests first: pw-web **new** `signin.spec.ts` (sign in member, wrong PIN, lockout copy, W1 @desktop keyboard, autofill attributes, no `<form>`), `pin-change.spec.ts` (5xxxx throwaway, forced change → home), `session.spec.ts` (reload keeps session, Sign out → Sign in + auth key gone, two tabs follow, back after sign-out no flash (W9), no token in URLs via guard), `browser-gate.spec.ts` (T6: storage blocked; JS off `<noscript>`; unsupported (a) aborted entry + 20 s clock, (b) no `crypto.randomUUID`; the watchdog cases are green on arrival from S7, listed). Tester lists testIDs (`signin-info`, `storage-blocked`, `storage-reload-button`). **Red (CI `web-app e2e`):** autofill attribute and Enter cases, `signin-info`, storage-blocked screen missing (page error from auth-js on throwing storage or sign-in form shown), signed-out `/checkin/e2e-center` redirected to `/` without the info line. — builder: `SignInScreen.tsx`, `SetPinScreen.tsx`, `useWebTitle.*`, `BrowserGate.*`, `WebShell.web.tsx`, `CheckinSignIn.tsx`, `checkin/[slug].tsx` + testIDs. — proof: full green run; `SignInScreen.test.tsx`/`SetPinScreen.test.tsx` green unedited; `mobile-native-unchanged` green. — verifier (*mobile* + auth): no PIN in logs, URL or storage other than auth-js's session; return target only the current route; no param rendered (D-51); native branch unchanged (jest suites); testIDs ⊆ tester list. Size 1.2.

- [ ] **S10. Idle sign-out + dialog behaviour** (**single**: session). — interfaces (spec §6.3, ux §2, OD-2): `webPlatform.ts`/`.web.ts` add `setIdleScope(scope: 'staff' | 'member' | null): void` and `takeSignOutReason(): 'idle' | null` (returns and clears); constants `IDLE_SIGN_OUT_MS = 30 * 60_000`, `IDLE_WARN_MS = 28 * 60_000`, `INPUT_WRITE_THROTTLE_MS = 15_000`, `IDLE_CHECK_MS = 30_000`; `pointerdown`/`keydown`/`touchstart` (passive, capture) write `wp_last_input_at` ≤ once per 15 s; `storage` event resets; check every 30 s and on `visibilitychange` → visible **before** any poll listener (registered at install, capture); scope `staff` (any `staff`/`center_admin`/`platform_admin` row) only; a pending queue action defers the sign-out (`webPlatform.web` exposes `holdIdle(): () => void`… **not needed in 14-A**: no staff action screen is in scope; the jt case from T6 is written in 14-B — P-10); sign-out sets the reason then calls `signOutLocal()`; `IdleSignOut.web.tsx` subscribes to the warning state (`subscribeIdle(cb)` exported from both `webPlatform` files; native no-op returning an unsubscribe) and shows the ux §2 dialog (`idle-warning` on the title Text, `idle-stay-button`, `idle-signout-button`, `{m:ss}` countdown visual only, Esc = Stay); `useWebDialog.*`; `BottomSheet.tsx` calls `useWebDialog`; `WebShell.web.tsx` mounts `IdleSignOut`; `index.tsx`: `setIdleScope` after each account read (null when signed out), info line `IDLE_SIGNED_OUT = 'You were signed out after 30 minutes without activity.'` when `takeSignOutReason() === 'idle'` (not "Your access changed"). — tests first: jt `webPlatform.web.test.ts` idle describe (T6 bullets except the in-flight action case, P-10); pw-web **new** `idle.spec.ts` (fixture staff account on staff home, 28 min warning with focus, Esc/Stay resets, 30 min sign-out + info + auth key gone, second tab, hidden tab returning after 31 min with no `staff_queue`/`my_visits`/`my_memberships` request after the visibility event, member at 31 min still signed in). Tester lists testIDs (`idle-warning`, `idle-stay-button`, `idle-signout-button`). **Red:** CI `unit` — idle exports missing; CI `web-app e2e` — no dialog, still signed in at 30 min. — builder: `webPlatform.*`, `IdleSignOut.*`, `useWebDialog.*`, `BottomSheet.tsx`, `WebShell.web.tsx`, `index.tsx` + testIDs. — proof: full green run; `BottomSheet.test.tsx`, `HomeScreen.test.tsx` and index-related suites green unedited. — verifier (*mobile* + session): `scope: 'local'` sign-out only; polling never counts as input; member accounts never warned; native files' behaviour unchanged (jest); testIDs ⊆ list. Size 0.8.

- [ ] **S11. Wallet, visit, offline, polling, deep links, a11y** (batch **W-MEMBER-A**; fast). — interfaces: `WebCheckinHint.*` (ux §5 copy, `web-checkin-hint`), `WebRefreshButton.*` (`{ label: string; onPress: () => void }`, visible text "Refresh", `web-refresh-button`, ≥ 48 px); `MemberWallet.tsx` (`IS_WEB`: hint instead of "Check in"; Refresh in the header row calling the existing `onRefresh`); `VisitStatusScreen.tsx` (Refresh in the status row calling its existing refresh); titles: `index.tsx` signed in "Wellness Pass", `visit.tsx` "Your visit · Wellness Pass", `NotFoundScreen.tsx` "Not found · Wellness Pass", `scan.web.tsx` per S2. — tests first (one `test:` commit): pw-web **new** `wallet.spec.ts` (fixture member read, centre switch, hint, no "Check in"/"Scan again", Refresh re-reads), `offline.spec.ts` (`context.setOffline`, banner + recovery), `polling.spec.ts` (AC-12 member status: hidden → no `rest/v1` reads, visible → one read), `deep-links.spec.ts` (AC-10/11: `/scan` static screen + Back to home, `/_sitemap`, unknown path, `/visit?notice=<text>&placed=<n>` renders no param text, no `e2e-scan`), `a11y.spec.ts` (axe 0 serious/critical on sign-in, wallet, visit, not found, `/scan`; 48 px targets; one h1; §0.9 titles; 320 px / 200 % no horizontal scroll; focus ring visible). Tester lists testIDs (`web-checkin-hint`, `web-refresh-button`). **Red (CI `web-app e2e`):** hint/Refresh missing, "Check in" present, titles wrong. — builder: the listed files + testIDs. — proof: W-MEMBER-A full green run; `MemberWallet.test.tsx`, `VisitStatusScreen.test.tsx` green unedited. — verifier (*web UI/e2e* + *mobile*): copy exact vs ux; no name/phone/token/balance in titles or URLs; native branch unchanged; testIDs ⊆ list. Size 0.9.

- [ ] **S12. Check-in by link, Done with tea, `/c` link** (batch **W-MEMBER-B**; fast; the server contract is unchanged, D-22/D-48). — interfaces: `checkin/[slug].tsx` on web passes no `scannedAt` and no `onScanAgain`, title "Check in · Wellness Pass"; `CheckInBlocked`/`ConfirmCenterScreen`/`OrderScreen`: `onScanAgain?: () => void`, the Scan again control rendered only when given (native callers pass it, so Android unchanged); `ChoiceGroup.tsx` web keyboard (Left/Up previous, Right/Down next, select on move, roving `tabIndex` 0/-1, Tab leaves); `/c/[slug]/page.tsx` link (§4: `WEB_APP_URL` validated at module load with `^https://[a-z0-9-]+(\.[a-z0-9-]+)+$|^http://(localhost|127\.0\.0\.1):[0-9]{2,5}$`, else no link; text "Check in in your browser"; `data-testid="c-checkin-link"`; button style full width 52 px). — tests first: pw-web **new** `checkin.spec.ts` (pool member at a throwaway centre via `/checkin/<slug>`: signed-out → Sign in with "Sign in to check in." → Confirm (W11); order with ice at `e2e-center-ice` (pool member); refusals; recovery: `page.route` lets the first POST reach the server then aborts the response, retry carries the same `idempotencyKey`, exactly one visit (admin-db); no `scanToSubmitMs` in the body; back from visit → home, forward no resubmit (W9); W2 keyboard @desktop), `done-tea.spec.ts`; pw-con **new** `checkin-landing-web-app.spec.ts` (@smoke: href exact = `NEXT_PUBLIC_WP_WEB_APP_URL` + `/checkin/<slug>`, identical text for two slugs, no network read) + approved L-1 #1 `landing-no-db.test.ts` l.47. Tester lists testIDs (`c-checkin-link`). **Red:** CI `web-app e2e` — Scan again present, `scanToSubmitMs` sent, arrow keys do nothing; CI `web e2e` — link missing; CI `unit` — none (L-1 #1 edit is green on arrival; listed). — builder: the listed mobile files + `page.tsx` + testID. — proof: W-MEMBER-B full green run; `checkin-landing.spec.ts`, `smoke.spec.ts` l.68 green unedited; `CheckInBlocked`/`ConfirmCenterScreen`/`OrderScreen` jest suites green unedited. — verifier (*web UI/e2e* + *mobile*): copy exact; `/c` page still reads nothing (no DB, cookie, header); writes only by pool members at throwaway centres; testIDs ⊆ list. Size 0.9.

- [ ] **S13. `deploy.yml`, `regression.yml`, prod smoke rows** (**single**: CI workflow + deploy). — interfaces: `deploy.yml` step 0 first in the deploy job (dev/staging/prod): fail with `web-app config missing for <target>: <VAR>` if `vars.WEB_APP_ORIGIN` is empty or not matching the https origin regex, or `secrets.VERCEL_WEB_APP_PROJECT_ID` empty, or (dev/staging) `secrets.VERCEL_WEB_APP_BYPASS` empty; never echo values; step after the functions deploy: `supabase secrets set WEB_APP_ORIGINS="$WEB_APP_ORIGIN"` (https only); console build env `NEXT_PUBLIC_WP_WEB_APP_URL: ${{ vars.WEB_APP_ORIGIN }}`; new step after the console deploy, before EAS: `pnpm build:web-app` with the target's `EXPO_PUBLIC_SUPABASE_URL`, publishable/anon key, Sentry DSN, `EXPO_PUBLIC_WP_ENV`, then pinned `vercel deploy --prebuilt` with `VERCEL_PROJECT_ID=${{ secrets.VERCEL_WEB_APP_PROJECT_ID }}` (prod `--prod`); `regression.yml` per spec T8 (hosted Deno list + `cors-functions.test.ts` with `WEB_APP_ORIGIN`; the web-app Playwright step per target with grep `@hosted` (+ `@dev-write` on dev only), `@smoke` on prod, `--no-deps` on prod). — tests first: st `web-app-wiring.test.sh` new cases (step 0 position and refusal text, secret-set after functions and before web, web-app step after console and before EAS, `--prod` only on prod, no `WP_WEB`/`EXPO_PUBLIC_WP_SCAN_HOOK` in either workflow, regression steps and greps per target); pw-web **new** `smoke-cors.spec.ts` (@smoke; T8 rows; read-only; skips nothing); tester tags existing pw-web specs `@hosted`/`@dev-write` per T8 (tags only, new files of this branch). **Red (CI `unit`):** the new wiring cases. — builder: `deploy.yml`, `regression.yml`. — proof: full green run; `regression-wiring.test.sh`, `eas-scan-hook.test.sh` green unedited; no dispatch from the branch (hosted proof is S21). — verifier (*script/CI*): step 0 before `db push`; no secret or origin value echoed; `vercel` pinned version reused; diff = the listed additions. Size 0.8.

- [ ] **S14. Owner deploy prerequisites** (trivial; owner + Claude; see "Owner deploy prerequisites" below). Dev items done and recorded before S20 (step 0 would fail the merge deploy otherwise); staging/prod items recorded as R1.1 release-checklist prerequisites. — proof: `gh variable list --env dev` shows `WEB_APP_ORIGIN`; `gh secret list --env dev` shows `VERCEL_WEB_APP_PROJECT_ID` and `VERCEL_WEB_APP_BYPASS` (names only); owner confirms the dev Vercel project and protection. Size 0.1 (+ owner time).

- [ ] **S15. Reviewer, first pass** (read-only; right after S13, before 11-A merges, off the critical path). Whole diff vs spec + ux: CORS exactness and no I/O on preflight, no credentials, storage adapter never throws, no token in URLs/logs/Sentry, idle scope and reason handling, D-51 (no param rendered, return target only the current route), CSP and headers byte-equal, watchdog ES5 and no inline script, `WP_WEB` placement, native branch unchanged in every shared file, copy, a11y, test edits = approved list. Findings → owning role through the normal loop. Size 0.4.

- [ ] **S16. Merge main after 11-A** (single; tester + builder for conflicts). Preconditions: 11-A merged; its next run read (fast track (4): the next nightly, or the hand-dispatched dev regression if 11 uses one); no `regression.yml` run in flight. `git fetch origin && git merge --no-edit origin/main` (never rebase). Expected touch points [Likely]: `supabase/functions/queue-action/index.ts` (11 A5/A6 handler changes vs 14's serve line + header comment), `.github/workflows/ci.yml` (11 A7 `db` steps vs 14's job), `.github/workflows/regression.yml` (11 A10 hosted Deno list l.70 vs 14's `cors-functions.test.ts` entry), `pnpm-lock.yaml` (none expected from 11), `apps/mobile/src/components/VisitStatusScreen.tsx` (11 A8 ready label vs 14's Refresh insertion). Test-path conflicts → tester, source → builder; keep both sides. — proof: full green run on the merged head (attempt 1, L-3); handoff lists every conflict and its resolution. Size 0.3.

- [ ] **S17. architecture.md D-71** (trivial lane; architect, `arch:`; verifier check). Precondition: 11-A merged and roadmap on main names **14** as architecture lock holder (orchestrator proposal below); S16 merged (so D-70 text is present). Apply spec "Proposed architecture changes" 1–13: D-01 amended; D-71 row (a)–(h) incl. accepted risks O-2/O-3 and OD-2; Stack → apps/mobile and Backend lines; Auth & permissions browser-session sentence; D-47, D-51, D-57 amendments; Environments table "Web app" column (OD-1 origins, protection dev/staging); deploy order (secret after functions, web app after console, step 0); Release & regression policy (PR job `web-app e2e`, release checklist rows from 14, prod smoke rows, prod prerequisite); Sentry `dist: web`; header "Updated" line. L-8: push with the next code commit or when no run is in flight. — proof: `architecture.md` the only file in the commit; verifier reads it against spec l.413–444. — out of scope: roadmap.md, product.md. Size 0.3.

- [ ] **S18. Full suite + labelled Android run + web-app e2e** (single). On the head after S16/S17 (merge main again if it moved): add label `mobile-e2e`; full PR suite green **on attempt 1**: lint, typecheck, unit, scripts volume 1/2 + 2/2, build, db, functions, web e2e, **web-app e2e** (Chromium + WebKit + desktop), evidence summary, **android e2e (all flows, not SUBSET; one cold E2E APK build expected: lockfile, `app.json`, `package.json`, `src/**` fingerprint inputs; the verifier records `E2E APK: cache miss` as expected)**; `mobile-native-unchanged` green. Verifier: `git diff --name-only origin/main...HEAD` ⊆ Files that change (+ recorded deviations); Hard limits diffs empty; existing tests changed = the two approved L-1 edits only; `web-app e2e` job time recorded; fills Proof of done. Size 0.6.

- [ ] **S19. Reviewer delta** (read-only): S16 merge resolution, S17, and anything changed since S15. No Important finding is a merge precondition. Size 0.1.

- [ ] **S20. Merge** (single; **pre-approved per fast track (5)**, Claude merges and reports right after). Conditions, all required: S18 green on the final head (attempt 1, incl. android e2e and web-app e2e); verifier PASS; reviewer (S15 + S19) no open Important finding; no existing test edited beyond the approved list (L-1 #1, #3); 11-A merged before; **S14 dev prerequisites in place** (else step 0 fails the deploy: stop, ask the owner); no hosted apply from this branch; `gh run list --workflow regression.yml --status in_progress` empty; outside 02:15–03:45 and 14:10–15:30 IST. Any condition unmet → stop and ask the owner. PR ready with the AC → test → result table. Merge commit (no squash/rebase) → watch `deploy.yml` on dev: step 0 passes, `db push` no-op, four functions redeploy, `WEB_APP_ORIGINS` set, console deploys with the web-app URL, web app deploys to `wellnesspass-app-dev.vercel.app`, EAS `dev` update published (JS changed, no new build). Record merge SHA and deploy run id. Size 0.2.

- [ ] **S21. Post-merge proof: hand-dispatched dev regression** (trivial reading + verifier; **owner 23 Dec 12:01: do not wait for the nightly**). Right after the S20 deploy is green: `gh workflow run regression.yml -f target=dev` on main (outside 02:15–03:45 IST so it does not collide with the scheduled run). Read attempt 1: hosted `cors-functions.test.ts` green (four functions 204 + exact ACAO for `https://wellnesspass-app-dev.vercel.app`, foreign origin none, `console-admin` none); web-app `@hosted` (headers incl. HSTS, CSP for the dev Supabase URL, build-output budget, CSP routes, sign-in with a pool member, wallet read) and `@dev-write` (check-in + Done with tea at a fresh throwaway centre) green; existing hosted suites, reconciliation and timing gates unchanged vs the last green; `android e2e` green. Hosted-only failure → owning role, fix forward. The dispatch posts to the tracking issue (D-62); a red one restarts the bot's count (accepted). Size 0.3.

- [ ] **S22. 14-A close-out proposal** (trivial; planner drafts, orchestrator routes on main). roadmap row 14 → "14-A shipped (dev, <date>, #<PR>); 14-B next after 11-B"; architecture lock released by 14-A (14-B needs none unless its plan proves otherwise); R1.1 release checklist rows (OD-6): staging/prod prerequisites (S14), web check-in stopwatch ≥ 10 samples on a phone browser (metric 3), UX-AC-W7/W8 manual, Sign out + idle on a shared tablet, Safari 7-day expiry note; follow-ups: CSP `style-src` hash (R-12), Trusted Types (later), WebKit-on-label fallback if the job time is over target. Size 0.1.

## 14-B (placeholder)
Planned after 11-B merges (intent gate; merge order 11-A → 14-A → 11-B → 14-B). Inputs already fixed: spec 14-B split and files hint, tester AC map 14-B rows, ux §4, OD-5 (pilot device; Chromium + WebKit equal until named). Expected content: staff screens' web polish (`src/components/queue/**`, `StaffHome`, `StaffCenterChooser` via `IS_WEB`/`.web` siblings), Queue `WebRefreshButton` + `queue-signout-button`, idle on the Queue + `holdIdle` for in-flight actions (P-10), cancel/guest sheets as dialogs, staff parity specs incl. 11-B flows and tap counts, tablet checks on staging. Estimate (intent): 5–7 step-days [Uncertain].

## Owner deploy prerequisites
| Item | dev | staging | prod | Who | Needed by |
|---|---|---|---|---|---|
| Vercel project (Framework "Other", no build), domain per OD-1 | `wellnesspass-app-dev` → `wellnesspass-app-dev.vercel.app` | `wellnesspass-app-staging` → `wellnesspass-app-staging.vercel.app` | `wellness-pass-app` → `wellness-pass-app.vercel.app` | **Owner** (Vercel account access; Claude holds no Vercel login or token) | dev: before S20 · staging: before the R1.1 staging deploy · prod: before the first prod deploy of a main holding 14-A |
| Vercel Deployment Protection + bypass secret | on, create bypass | on, create bypass | **off** | **Owner** | as above |
| GitHub env secret `VERCEL_WEB_APP_BYPASS` | bypass value | bypass value | — | **Owner** (secret value; never pasted in chat) | as above |
| GitHub env secret `VERCEL_WEB_APP_PROJECT_ID` | project id | project id | project id | dev: **Claude** (`gh secret set --env dev`, id given by the owner; ids are not credentials) · staging/prod: **owner** | as above |
| GitHub env var `WEB_APP_ORIGIN` | `https://wellnesspass-app-dev.vercel.app` | `https://wellnesspass-app-staging.vercel.app` | `https://wellness-pass-app.vercel.app` | dev: **Claude** (`gh variable set --env dev`) · staging/prod: **owner** | as above |
| Function secret `WEB_APP_ORIGINS` | set by `deploy.yml` (S13 step) from `vars.WEB_APP_ORIGIN` | same | same | **nobody by hand** (Claude never runs `supabase secrets set` on a hosted project; owner only for an emergency rollback to empty, spec §4.6) | each deploy |
| Existing `VERCEL_TOKEN`/org id, `vars.SUPABASE_URL`, publishable/anon key, Sentry DSN | reused | reused | reused (prod Sentry vars still open from R1) | — | — |
Ask the owner at S0 for the dev items (they gate the merge deploy); staging/prod go to the R1.1 checklist (S22).

## Fast-lane batches (D-44)
- **W-SHIM = S6:** `.web` siblings for online state, Sentry, live region/boot, caps flag, shell column, `/scan` static screen, and the `_layout` hook, with jest/scripts tests. Low-risk: no session, auth, PIN, network contract or CI change; native behaviour pinned by the unedited jest suites and the guard.
- **W-MEMBER-A = S11:** web-only hint/Refresh components and titles on member read screens, with Playwright tests. UI only.
- **W-MEMBER-B = S12:** check-in by link UI (Scan again hidden, no `scanToSubmitMs`, arrow keys) and the `/c` link. UI only; the check-in contract, idempotency and authZ are unchanged and server-side.
- **Single (never batched):** S3 (lockfile/`app.json`, fingerprint), S4 (CORS on auth/PIN functions), S5 (session storage), S7 (build script with key refusals + CSP), S8 (CI workflow), S9 (sign-in/session), S10 (idle sign-out = session), S13 (`deploy.yml`/`regression.yml`), S16 (merge), S18 (full suite), S20 (merge checkpoint).
- **Trivial:** S0, S1 (spike, verifier check), S2 (designer), S14, S15/S19 (reviewer), S17 (architect), S21, S22.

## Parallelism
- With 11: separate PRs and CI loops; 14-A runs S0–S15 while 11-A finishes (A5–A14) and while 11-B builds. Shared files before S16: `queue-action/index.ts`, `ci.yml`, `regression.yml`, `VisitStatusScreen.tsx` (different regions; resolved in S16 for 11-A, and by 11-B when it merges main after 14-A).
- Within 14-A: S1 ∥ S2; the tester may draft S5–S12 tests while a step is on CI (push only in its step, L-8); the builder may draft code against the interfaces above.

## Risks
| # | Risk | Impact | Mitigation | Rollback |
|---|---|---|---|---|
| 1 | **A1-dup** (spec R-1) [Uncertain] | CORS not provable through the local gateway | S1 decides before S4; fallback `ci.env` empty + hosted-only gateway cases; pw-web proves the browser path on every PR | n/a |
| 2 | **A1 scan/Sentry/CSP surprises** (spec R-2, R-3) [Uncertain] | S6/S7 files change | conditional rows pre-listed; planner amends before the `test:` commit; architect only for a CSP change | n/a |
| 3 | **11-A slips** [Likely some slip: 11-A has A5 (2 step-days) and 7 more steps open] | S16 onward waits day for day | S0–S15 first; 14-A merge-ready ≈ 1 day after 11-A's next run is read | n/a |
| 4 | **`web-app e2e` > 10 min** (WebKit + export + stack) [Uncertain] | PR target missed | job time recorded at S8; owner call: WebKit to label `web-app-webkit` + nightly (spec T2) | revert to Chromium-only on PR |
| 5 | **Shared screens edited for web** (P-3; `SignInScreen`, `SetPinScreen`, `index.tsx`, `[slug].tsx`, `MemberWallet`, `VisitStatusScreen`, `CheckInBlocked`, `ConfirmCenterScreen`, `OrderScreen`, `ChoiceGroup`, `BottomSheet`, `NotFoundScreen`, `visit.tsx`) [Certain: needed by ux] | an Android behaviour change slips in | every change behind `IS_WEB` or a native-null sibling; existing jest suites unedited; full Maestro at S18 | EAS Update rollback on dev |
| 6 | **Dev prerequisites missing at merge** (C-4) | merge deploy fails at step 0 (nothing changed) | S0 asks; S20 condition | re-dispatch deploy after the owner sets them |
| 7 | **Merge conflicts with 11** (`queue-action/index.ts`, `ci.yml`, `regression.yml`, `VisitStatusScreen.tsx`) [Certain overlap, different regions] | rework at S16 and at 11-B's merge | merge, never rebase; one-line insertions; full re-run | n/a |
| 8 | **Hosted dev check-in writes** (`@dev-write`) | dev data growth | pool members, throwaway centres, global teardown deactivates; never staging/prod | n/a |
| 9 | **Real iPad Safari ≠ Playwright WebKit** (spec R-8) | staging finding late | manual tablet/phone checks in the R1.1 checklist (S22) | fix forward |
| 10 | **Cold E2E APK build** (spec R-9) [Certain] | +~15 min once at S18 | expected; not a failure | n/a |
| 11 | **Docs push cancels a running step** (L-8) | lost run | hold plan.md commits while a run is in flight | re-run on the code head |
| 12 | **Dispatch posts a red to the tracking issue** (S21) | bot count restarts | accepted (owner: no nightly wait); authoritative streak is by hand (D-62) | n/a |

## Proof of done (AC → test → result)
Runs: PR CI (S18) — · hosted dev dispatch (S21) — · verifier — · reviewer (S15/S19) —
Result is filled by the verifier (run id + pass/fail), never by the author.
| AC | Level | Test file(s) | Step | Result |
|---|---|---|---|---|
| AC-1 build + refusals | st; pw-web | `web-app-build.test.ts`; `build-output.spec.ts` | S7, S8 | |
| AC-2 native unchanged | st; mae | `mobile-native-unchanged.test.sh` (unedited), `web-app-config.test.ts`; label run | S3, S18 | |
| AC-3 CORS | dn (H); pw-web | `cors.test.ts`, `cors-functions.test.ts`; every pw-web sign-in/check-in | S4, S9, S12, S21 | |
| AC-4 no-Origin unchanged | pw-con; dn | `smoke.spec.ts` l.174/l.539, `member-checkin.test.ts`, `queue-action.test.ts` (unedited) | S4 | |
| AC-5 session storage | jt; pw-web | `secureStorage.web.test.ts`; `session.spec.ts` + guard | S5, S9 | |
| AC-6 idle sign-out | jt; pw-web | `webPlatform.web.test.ts`; `idle.spec.ts` | S10 | |
| AC-7 headers | st; pw-web | `web-app-serve.test.ts`, `web-app-build.test.ts`; `headers.spec.ts` | S7, S8, S21 | |
| AC-8 no CSP violations | pw-web | guard fixture; `csp.spec.ts` | S8–S12 | |
| AC-9 `/c` link | pw-con; vt | `checkin-landing-web-app.spec.ts`; `landing-no-db.test.ts` | S12 | |
| AC-10 D-51 on web | pw-web | `deep-links.spec.ts`, `checkin.spec.ts` | S11, S12 | |
| AC-11 `/scan` on web | jt; pw-web | `scan-web.test.tsx`; `deep-links.spec.ts`, `build-output.spec.ts` | S6, S11 | |
| AC-12 polling pauses | pw-web | `polling.spec.ts` (member case) | S11 | |
| AC-13 accessibility | jt; pw-web | `webPlatform.web.test.ts`; `a11y.spec.ts` | S6, S11 | |
| AC-14 start-up fallback | st; pw-web | `web-app-build.test.ts`; `browser-gate.spec.ts` | S7, S9 | |
| R-6 / §6.1 / `.web` parity | st | `web-app-config.test.ts`, `web-app-source.test.ts` | S3, S6 | |
| CI wiring | st | `web-app-wiring.test.sh` | S8, S13 | |
| Prod smoke rows (OD-6) | pw-web; pw-con | `smoke-cors.spec.ts`, `headers.spec.ts`, `checkin-landing-web-app.spec.ts` (@smoke) | S13 | release |
| UX-AC-W1, W2 keyboard | pw-web @desktop | `signin.spec.ts`, `checkin.spec.ts` | S9, S12 | |
| UX-AC-W3 dialogs (idle) | pw-web | `idle.spec.ts` | S10 | |
| UX-AC-W4, W5, W6 | jt; pw-web | `web-contrast.test.ts`; `a11y.spec.ts` | S6, S11 | |
| UX-AC-W7, W8 | manual | staging checklist | release | |
| UX-AC-W9 back/forward, reload | pw-web | `session.spec.ts`, `checkin.spec.ts` | S9, S12 | |
| UX-AC-W10 idle | pw-web | `idle.spec.ts` | S10 | |
| UX-AC-W11 `/c` → sign-in → Confirm | pw-con; pw-web | `checkin-landing-web-app.spec.ts`; `checkin.spec.ts` | S12 | |
| UX-AC-W12 storage/unsupported | pw-web | `browser-gate.spec.ts` | S9 | |
| UX-AC-W13 no camera | pw-web | `wallet.spec.ts`, `deep-links.spec.ts` | S11 | |
| Metric 2 parity (member half) | pw-web | the 14-A specs above | S18 | |
| Metric 3 check-in < 60 s | manual | staging stopwatch ≥ 10 samples | release | |

## Approved existing-test edits (owner, spec gate 23 Dec)
1. `apps/web/lib/landing-no-db.test.ts:47` — allow exactly `process.env.NEXT_PUBLIC_WP_WEB_APP_URL`; every other `process.env` stays forbidden — S12.
2. `apps/web/playwright.config.ts` chromium project (l.41 today; spec says l.44) — add `testIgnore: /\/web-app\//` (additive) — S8.
No other existing test may change. L-1 #2 (`checkin-landing.spec.ts`, `smoke.spec.ts:68`) is withdrawn (OD-4).

## Estimate
**23 checkboxes** = 3 batch loops (S6, S11, S12) + 8 single loops (S3, S4, S5, S7, S8, S9, S10, S13) + merge-main (S16) + full suite (S18) + merge (S20) + 9 trivial/reading (S0, S1, S2, S14, S15, S17, S19, S21, S22). Sizes: S0 0.1 · S1 0.5 · S2 0.2 · S3 0.4 · S4 0.8 · S5 0.4 · S6 0.8 · S7 0.8 · S8 0.6 · S9 1.2 · S10 0.8 · S11 0.9 · S12 0.9 · S13 0.8 · S14 0.1 · S15 0.4 · S16 0.3 · S17 0.3 · S18 0.6 · S19 0.1 · S20 0.2 · S21 0.3 · S22 0.1 = **11.6 step-days** [Likely] (intent: 14-A ≈ 8–10 d; the extra is the spike, the alignment step and the merge-time steps). At the 10/12 pace (≈ 0.6 working days per step-day) **own work ≈ 7 working days**; **calendar bound by 11-A's merge** and by sharing CI and review with 11-B.
Calendar from **Thu 24 Dec** [Uncertain: weekdays incl. 25 Dec and 1 Jan worked, as 10/11/12 planned; weekends 26–27 Dec and 2–3 Jan off]:
- **Day 1 Thu 24 Dec:** S0 · S1 spike (+ result) ∥ S2 · S3 tests.
- **Day 2 Fri 25 Dec:** S3 green · S4.
- **Day 3 Mon 28 Dec:** S5 · S6 (W-SHIM).
- **Day 4 Tue 29 Dec:** S7 · S8 (job time recorded).
- **Day 5 Wed 30 Dec:** S9.
- **Day 6 Thu 31 Dec:** S10 · S11 tests.
- **Day 7 Fri 1 Jan:** S11 · S12.
- **Day 8 Mon 4 Jan:** S13 · S15 reviewer first pass + fixes. (11-A expected merged ≈ Tue 29 – Thu 31 Dec [Uncertain: 11 plan, A5–A14 open], next run read ≈ 1 day later.)
- **Day 9 Tue 5 Jan:** S16 · S17 · S18 (cold APK) · S19 · **S20 merge** after 15:30 IST if all conditions hold, else Wed 6 Jan after 03:45 · S21 dispatch right after the deploy.
- **Day 10 Wed 6 Jan:** S21 read · S22.
- **14-A merge ≈ Tue 5 Jan** (range Mon 4 – Thu 7 Jan) [Uncertain]. 11-B merges after 14-A (merge order), so 11-B's own merge must not land first; if 11-B is ready earlier the owner may swap 14-A and 11-B (roadmap change, owner call).
- **Tripwire:** if S12 is not green by end of Mon 4 Jan, the planner proposes cuts.

### What could be cut if it slips (each needs an owner ruling)
1. `web-app-desktop` project (keyboard @desktop W1/W2) → manual keyboard check on staging.
2. WebKit on every PR → label `web-app-webkit` + nightly (spec T2 fallback).
3. `offline.spec.ts` and `polling.spec.ts` → covered by the jest shims + manual.
Not recommended to cut: CORS tests, storage/idle/session tests, CSP guard, `/c` link test, the S18 label run.

## Decisions (planner judgment calls)
- **P-1 Steps lettered S** (as 10/12).
- **P-2 Spike as a throwaway PR into `feat/14-web-app` with its own `pull_request` workflow** (never merged): the local stack exists only in CI (D-08), so items 1, 3, 4 need CI; a spike workflow on the feature branch would be a CI change landing before S8 and outside the files list. Accepted cost: the spike PR also triggers the full `ci` workflow once (noise, ignored).
- **P-3 Web differences in shared screens via `IS_WEB` (`webCaps.ts`/`.web.ts`) and native-null `.web` component siblings**, not whole-screen `.web` copies (drift) and not `Platform.OS` scattered inline (untestable in native jest). The spec's "only `_layout.tsx` changes" holds for the platform shims; the designer-dependent screens it lists ("Existing code affected" → Mobile (designer-dependent)) plus the ux-required ones (`index.tsx`, `[slug].tsx`, `CheckInBlocked`, `ConfirmCenterScreen`, `OrderScreen`, `ChoiceGroup`, `BottomSheet`, `NotFoundScreen`, `visit.tsx`, `VisitStatusScreen`) are edited only behind those guards; the unedited native jest suites and the S18 Maestro run prove Android unchanged. **Architect to confirm at plan review** (no spec text changes).
- **P-4 `_layout.tsx` gets the hook and one `<WebShell>` wrap** (native `WebShell` renders its children): one mount point for the column, the storage gate and the idle dialog instead of edits in every route.
- **P-5 Titles by a `useWebTitle` hook called per screen**, not a pathname map: `/` is both Sign in and home.
- **P-6 PIN autofill = `new-password`, phone = `off`** (spec §6.6, the approved technical contract; ux §2 said `off` for all three). S2 aligns ux.
- **P-7 Idle sign-out notice via `takeSignOutReason()`** so `index.tsx` shows the idle line, not "Your access changed" (its unsolicited-`SIGNED_OUT` rule would fire otherwise).
- **P-8 Web sends no `scanToSubmitMs`** (spec DEFAULT): `[slug].tsx` passes no `scannedAt` on web; `checkin.spec.ts` asserts the key is absent.
- **P-9 `/c` link and check-in UI in one batch (S12)** although they run in different CI jobs: both are additive UI over unchanged contracts.
- **P-10 The "in-flight queue action defers idle sign-out" case moves to 14-B**: 14-A has no staff action screen; the T6 jest bullet is written with `holdIdle()` in 14-B.
- **P-11 Reviewer split S15/S19** (first pass before 11-A merges, delta after) — as 12 P-6.
- **P-12 Post-merge proof by a hand-dispatched dev regression (S21)**, not the nightly (owner 23 Dec 12:01).
- **P-13 Dev GitHub vars/secrets: Claude sets the non-secret ones (`WEB_APP_ORIGIN`, project id) on `dev` only; the owner sets every bypass secret and all staging/prod config** (CLAUDE.md: staging changes only through dispatches; prod owner-only).

## Deviations from plan
(none yet; L-10: the role that adds a file outside "Files that change" records it here in the same push)

## Proposals for the orchestrator (roadmap, on main; not edited here)
- Roadmap line 2 / row 14: "Architecture lock: 11 → **14 at 11-A's merge** (14-A S17 applies D-71); schema lock not needed by 14"; row 14 status "in-progress (spec approved 23 Dec; 14-A plan draft)".
- R1.1 staging gate: + 14-A dev merge ≈ 5 Jan; 14-B after 11-B (owner accepted the 1–2 week move).


## AC → test map (tester, 23 Dec; levels per spec "Test strategy")
### 14-A
| AC | Level | File(s) |
|---|---|---|
| AC-1 Build + refusals | st · pw-web | `scripts/tests/web-app-build.test.ts`; `apps/web/e2e/web-app/build-output.spec.ts` (budget ≤ 900 KB gz, no `e2e-scan`) |
| AC-2 Native unchanged | st · Maestro (label) | `mobile-native-unchanged.test.sh` (unedited), `scripts/tests/web-app-config.test.ts`; `mobile-e2e` label run on the last 14-A commit (one cold APK build) |
| AC-3 CORS | dn · pw-web | `supabase/tests/functions/cors.test.ts`, `cors-functions.test.ts`; every pw-web sign-in/check-in (browser proof) |
| AC-4 Smoke unchanged | pw-con · dn | existing `smoke.spec.ts:174/539`, `member-checkin.test.ts:189/255`, `queue-action.test.ts:212/269` (unedited) |
| AC-5 Session storage | jt · pw-web | `apps/mobile/src/lib/secureStorage.web.test.ts`; `session.spec.ts` + guard fixture (no token in URLs) |
| AC-6 Idle sign-out | jt · pw-web | `webPlatform.web.test.ts`; `idle.spec.ts` (clock) |
| AC-7 Headers | st · pw-web | `web-app-serve.test.ts`, `web-app-build.test.ts`; `headers.spec.ts` (@smoke) |
| AC-8 No CSP violations | pw-web | guard fixture in every spec; `csp.spec.ts` |
| AC-9 `/c` link | pw-con · vt | `apps/web/e2e/checkin-landing-web-app.spec.ts` (@smoke); `landing-no-db.test.ts` (L-1 #1) |
| AC-10 D-51 on web | pw-web | `deep-links.spec.ts`, `checkin.spec.ts` (return target) |
| AC-11 Scan on web | jt · pw-web | `apps/mobile/src/scan-web.test.tsx`; `deep-links.spec.ts`, `build-output.spec.ts` (spec/ux conflict on `/scan`, T7) |
| AC-12 Polling pauses | pw-web | `polling.spec.ts` (forced `visibilityState` hidden → no `rest/v1` reads; visible → one read) |
| AC-13 Accessibility | jt · pw-web | `webPlatform.web.test.ts` (live region); `a11y.spec.ts` (axe, 48 px, focus) |
| R-6 `WP_WEB` placement, §6.1 no HTML sinks, `.web` export parity | st | `web-app-config.test.ts`, `web-app-source.test.ts` |
| CI wiring (job, summary, deploy order, origin alignment) | st | `scripts/tests/web-app-wiring.test.sh` |
| UX-AC-W1 Keyboard sign-in | pw-web (@desktop) | `signin.spec.ts` |
| UX-AC-W2 Keyboard check-in | pw-web (@desktop) | `checkin.spec.ts` |
| UX-AC-W3 Sheets are dialogs | pw-web | `idle.spec.ts` (idle sheet); 14-B cancel/guest sheets |
| UX-AC-W4 Labels / axe / titles | pw-web | `a11y.spec.ts` |
| UX-AC-W5 Contrast | jt · pw-web | `apps/mobile/src/lib/web-contrast.test.ts` (focus ring #245c48 ≥ 3:1 on cream/paper); axe |
| UX-AC-W6 Reflow 320 px / 200 % | pw-web · manual | `a11y.spec.ts` (no horizontal scroll); iPhone Dynamic Type manual |
| UX-AC-W7 VoiceOver Safari | manual | staging checklist (iPad) |
| UX-AC-W8 TalkBack Chrome (member) | manual | staging checklist (Android phone) |
| UX-AC-W9 Back/forward, reload | pw-web | `session.spec.ts`, `checkin.spec.ts` |
| UX-AC-W10 Idle sign-out | pw-web | `idle.spec.ts` |
| UX-AC-W11 `/c` link → sign-in → Confirm | pw-con · pw-web | `checkin-landing-web-app.spec.ts`; `checkin.spec.ts` |
| UX-AC-W12 Storage blocked / unsupported | pw-web | `browser-gate.spec.ts` |
| UX-AC-W13 No camera on web | pw-web | `wallet.spec.ts`, `deep-links.spec.ts` |
| Metric 3 check-in < 60 s | manual | staging stopwatch ≥ 10 samples |

### 14-B
| AC | Level | File(s) |
|---|---|---|
| Staff parity (metric 2) | pw-web | `staff-signin`, `staff-queue`, `staff-post-serve`, `staff-takeover`, `staff-guest`, `staff-cancel`, `staff-member-view`, `staff-access` `.spec.ts` (11-B names fixed at its merge) |
| Tap counts = `maestro-taps.test.sh` (metric 1) | pw-web | the staff specs (click-count helper) |
| AC-6/W10 idle on Queue, `queue-signout-button` | pw-web | `idle.spec.ts` (Queue case) |
| AC-8 on staff screens | pw-web | guard fixture |
| AC-12 queue polling pause | pw-web | `polling.spec.ts` (staff case) |
| UX-AC-W3 cancel/guest sheets, W6 Queue reflow | pw-web | `staff-cancel.spec.ts`, `staff-guest.spec.ts`, `a11y.spec.ts` |
| UX-AC-W8 TalkBack staff, metric 1 on the pilot tablet | manual | staging: Android Chrome tablet + iPad Safari |

## Session log

### 2026-12-23 — architect: spec technical draft
- **Read:** CLAUDE.md, architecture.md, roadmap.md, `intent.md` (approved 23 Dec), `apps/mobile` (config, lib, app routes), `supabase/functions` (`_shared/http.ts`, `pin-login`, `pin-change`, `member-checkin`, `queue-action`), `scripts/tests/mobile-native-unchanged.test.sh` + fingerprint fixtures, `scripts/ci/android-e2e-fingerprint.sh`, `apps/web` (`next.config.ts`, `/c/[slug]`, `checkin-landing.spec.ts`, `smoke.spec.ts`), CI/deploy workflows. Throwaway probe worktree at 0a3a743 (deleted): guard + fingerprint with web deps, `app.json`/`app.config.ts` variants, `expo export -p web` and `-p android`.
- **Produced:** `spec.md` (Status: draft): technical sections, probe results P1–P11, AC-1..AC-13, CORS design, shims, hosting/CSP, security, tests, D-71 proposal, risks, 14-A/14-B split. UX section left as a placeholder for the designer.
- **State:**
  - No code changed.
  - architecture.md not edited: the architecture lock is with 11 until 11-A merges; the changes are listed in the spec.
  - No migration (no schema lock needed).
- **Assumptions:**
  - [Certain] Adding `react-dom@19.3.0` + `react-native-web@~0.21.4` keeps `mobile-native-unchanged` green with the same fingerprint (probe P2).
  - [Certain] Moving `platforms` from `app.json` to `app.config.ts` keyed on `WP_WEB=1` keeps the fingerprint (P4), and is required (P5).
  - [Certain] On web, expo `uuid.v4()` = `crypto.randomUUID()` (P7).
  - [Certain] SecureStore has no web implementation (P8).
  - [Certain] RNW `announceForAccessibility` is a no-op (P9).
  - [Likely] Hosted gateway passes `OPTIONS` to the functions.
  - [Uncertain] The local gateway's own CORS `*` interacts with function CORS (spike A1).
  - [Uncertain] `@sentry/react-native` works on web (A1).
  - [Uncertain] Expo Router picks up `scan.web.tsx` (A1).
- **Next:**
  - Designer: UX section (see spec "UX flows & screens" inputs).
  - Owner: OD-1..OD-6 at the spec gate.
  - Planner: plan.md steps after the gate, with A1 spike first.
  - Architect: apply D-71 to architecture.md once 11-A releases the lock.

### 2026-12-23 — tester: spec Test strategy
- **Read:**
  - CLAUDE.md, architecture.md, `intent.md`, `spec.md` (e56dd32), `ux.md` (f15d68f);
  - `apps/web/playwright.config.ts`, `e2e/global-setup.ts`/`global-teardown.ts`, `checkin-landing.spec.ts`, `smoke.spec.ts`, `lib/landing-no-db.test.ts`;
  - `scripts/tests/{regression-wiring,eas-scan-hook,mobile-native-unchanged}.test.sh`, `android-e2e-fingerprint.test.ts`;
  - the function tests' no-CORS asserts and `console-admin.test.ts:430`;
  - `ci.yml` (`functions`/`web-e2e`/`summary`), `ci.env`, `pin-login` order (rate limit before body);
  - the Maestro flow list, the mobile jest config.
- **Produced:**
  - spec.md "Test strategy" T1–T11 and the one-line "see ux.md" in the UX placeholder;
  - the AC → test map above (14-A, 14-B).
  - No test files written yet (waits for the spec gate and plan steps).
- **State:** strategy complete for 14-A. 14-B rows are provisional until 11-B merges.
- **L-1 (owner approval needed before the tester commits them):**
  1. `apps/web/lib/landing-no-db.test.ts:47` forbids `process.env` in `/c/[slug]/page.tsx`, so spec §4 goes red. Proposal: allow exactly `process.env.NEXT_PUBLIC_WP_WEB_APP_URL`.
  2. `apps/web/e2e/checkin-landing.spec.ts:12–13` (+ :21–22, :35) and `smoke.spec.ts:68`, only if ux §1 copy replaces the two sentences (spec OD-4 says keep; owner decides).
  3. `apps/web/playwright.config.ts:44` gains `testIgnore: /\/web-app\//` on `chromium` (additive; zero-edit alternative `*.wa.ts`).
- **Conflicts for the spec gate:**
  - (a) `/scan` on web: spec AC-11 (static screen) vs ux §3/W13 (not found).
  - (b) ux §3 20 s watchdog vs CSP `script-src 'self'` (no inline script): the watchdog must be an external same-origin file or hashed.
  - (c) origin `http://localhost:8081` vs serve bound to `127.0.0.1:8081`.
  - (d) new prod smoke rows need `vars.WEB_APP_ORIGIN` + the prod web-app project before any prod deploy from a main holding 14-A (relevant if R1 prod deploys after 14-A merges).
- **Testability requests (builder):**
  - `scripts/web-app-build.ts` exports `checkEnv`, `checkExport`, `cspFor`, `routesFor` with `main()` guarded;
  - `scripts/web-app-serve.ts` accepts `--dir`/`--port`;
  - testIDs per ux §7: `c-checkin-link` (`/c` link, apps/web), `signin-info` (the Text of the Sign in info line), `web-checkin-hint` (wallet web hint card text), `web-refresh-button` (wallet, visit, Queue, Not served), `idle-warning` (idle sheet title Text), `idle-stay-button`, `idle-signout-button`, `storage-blocked` (storage screen h1 Text), `storage-reload-button`, `unsupported-browser` (fallback root), `queue-signout-button` [B].
- **Assumptions:**
  - [Certain] the new job is auto-covered by `regression-wiring.test.sh` §12 with no edit.
  - [Certain] `eas-scan-hook.test.sh` stays green only if no workflow or `package.json` names `EXPO_PUBLIC_WP_SCAN_HOOK`.
  - [Likely] `jest-environment-jsdom` is not resolvable from `apps/mobile` under pnpm, so hand-written stubs are used.
  - [Likely] Playwright `context.clock` drives both tabs in `idle.spec.ts`.
  - [Uncertain] job time ≤ 10 min with WebKit on every PR.
- **Next:** owner at the spec gate (OD-1..OD-6, L-1 items 1–3, conflicts a–d); planner writes the steps; tester writes tests per step after A1 is recorded.

### 2026-12-23 — architect: spec conflicts resolved, owner decisions recorded
- **Read:** CLAUDE.md, architecture.md, roadmap.md, `intent.md`, `spec.md` (12a899f), `ux.md` (f15d68f), this plan (tester handoff), `.github/workflows/deploy.yml` (prod trigger), `eslint.config.mjs`, `apps/web/playwright.config.ts`, `apps/web/lib/landing-no-db.test.ts`.
- **Produced (spec.md only):**
  - new sections "Spec gate resolutions" (C-1..C-4) and "Owner decisions" (OD-1..OD-4 decided, OD-5/OD-6/L-1 open);
  - C-1: AC-11 + §3.6 `/scan` on web = static "no camera in the browser" screen with "Back to home" (not not-found); T7 lines updated;
  - C-2: new AC-14 + §4.2a: watchdog = external classic `/wp-watchdog.js` under `script-src 'self'` (no hash), timer from window `load`, feature check, `<noscript>` line, `__wpBooted` set by `installWebPlatform()`; `no-cache` route in §4.3; T6 updated; lint/gitignore globs;
  - C-3: one host `http://127.0.0.1:8081` for serve bind, `ci.env`, pw-web baseURL/webServer, console `NEXT_PUBLIC_WP_WEB_APP_URL`; T1/T2/T3 updated;
  - C-4: no smoke skip; `deploy.yml` step 0 refuses a hosted deploy without `vars.WEB_APP_ORIGIN` / `secrets.VERCEL_WEB_APP_PROJECT_ID` (+ bypass on dev/staging) before any change; release-checklist prerequisite (§4.5, arch item 11);
  - OD-1 domains in the origin table; OD-2 30 min for staff/center_admin/platform_admin, never members (§6.3, D-71 (c)); OD-3 app.json exception; OD-4 keep sentences (L-1 #2 withdrawn).
- **State:** spec ready for the spec gate. No code, test or architecture.md change (architecture lock with 11). Each C-1..C-4 is an owner default (standing instruction 22 Dec 23:09).
- **Assumptions:**
  - [Certain] prod deploys only via owner-reviewed `deploy.yml` dispatch on `refs/heads/main`; no push-triggered prod deploy.
  - [Certain] R1 prod has not been deployed and ships with R1.1 (roadmap).
  - [Likely] Expo `output: single` `index.html` stays a blank root with `<script src>` tags (P6), so the watchdog is needed.
  - [Likely] `http://127.0.0.1` is a secure context in Chromium and WebKit (`crypto.randomUUID`, `navigator.locks` available).
- **Designer (next, ux.md only):**
  - C-1: write the web `/scan` copy (heading, one body line: no camera in the browser, scan the printed QR at the counter with the phone camera; button "Back to home"); replace "`/scan` shows not found" in ux §3 Not-found row, §5 and UX-AC-W13; add a testID for the screen root if the tester asks.
  - C-2: ux §3 "Unsupported browser" row: drop "watchdog, as the TV D-61"; describe it as "the app has not started 20 s after the page loaded, or a required feature is missing"; copy stays fixed text (it lives in `/wp-watchdog.js` and `index.html`, not RN).
  - OD-4: ux §1 keeps both current `/c` sentences and adds only the link (the "Using the Wellness Pass Android app?" reword is withdrawn).
- **Tester:** follow C-1..C-4 in T1/T2/T6/T7/T8; L-1 #2 withdrawn; L-1 #1 and #3 wait for the owner.
- **Next:** owner spec gate (OD-5 open, OD-6, L-1 #1/#3); planner writes steps (A1 spike first).

### 2026-12-23 — planner: 14-A plan draft
- **Read:** CLAUDE.md, architecture.md, roadmap.md (main ea18c9f), `intent.md`, `spec.md` (approved, gate note), `ux.md` (f15d68f), this plan (tester AC map, architect handoffs incl. designer items), 10/12 plans (format), 11 plan on `origin/feat/11-queue-workflow` (A0, A2–A4 ticked, A9 green 51205710783; A5–A8, A10–A16 open), repo: `apps/mobile` (`app.json`, `_layout.tsx`, `index.tsx`, `checkin/[slug].tsx`, components), `ci.yml`/`regression.yml` job lists, `apps/web/playwright.config.ts`, `landing-no-db.test.ts`.
- **Produced:** plan.md 14-A part (Status: draft): Files that change, Migrations (none), steps S0–S22 (spike first, ux alignment S2, merge-time S16–S22), owner deploy prerequisites, batches W-SHIM / W-MEMBER-A / W-MEMBER-B, risks, Proof of done, approved test edits, estimate, decisions P-1..P-13, 14-B placeholder, roadmap proposal.
- **State:** no code or test changed. Not yet reviewed by architect/tester.
- **Assumptions:**
  - [Certain] 10 and 12 are on main; 11-A holds the architecture lock; 14 needs no schema lock.
  - [Certain] signed-out `/checkin/<slug>` redirects to `/` today (`[slug].tsx`), so S9 must edit it; `index.tsx` would show "Your access changed" on an idle sign-out without P-7.
  - [Likely] 11-A merges ≈ 29–31 Dec; 14-A merge ≈ Tue 5 Jan.
  - [Likely] Claude's `gh` token can set dev environment variables/secrets; [Uncertain] it may lack that scope (then the owner sets them too).
  - [Uncertain] spike outcomes A1-pass/dup, scan, Sentry, CSP; `web-app e2e` ≤ 10 min with WebKit.
- **Next:**
  - Architect: confirm P-3 (shared screens behind `IS_WEB`) and P-6 (autofill) at plan review.
  - Tester: confirm the step-to-test split and the S8 red stand-in.
  - Orchestrator: roadmap lock proposal; ask the owner for the dev prerequisites now.
  - Builder: S1 spike after S0.
