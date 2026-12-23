# Plan: 14 web-app
Status: not written yet (planner writes steps after the spec gate). This file holds the session log only.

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
