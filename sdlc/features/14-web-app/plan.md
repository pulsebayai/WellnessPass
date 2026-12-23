# Plan: 14 web-app
Status: not written yet (planner writes steps after the spec gate). This file holds the session log only.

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
