# Spec: Walking skeleton
Intent: ./intent.md · Status: approved · Holds: **schema lock** (first migration)
Sections: architect (technical) · designer (UX) · tester (test strategy) · planner (AC check vs intent)

## User stories & acceptance criteria
- **AC-1 Member sign-in.** Given fixture member `+91 90000 00001` with PIN set, when they enter phone + PIN in the APK, then Member home opens showing their name and "No center yet".
- **AC-2 Staff sign-in.** Given fixture staff `+91 90000 00002`, when they sign in, then Staff home opens ("No center assigned").
- **AC-3 Lockout.** Given 5 consecutive wrong PINs for one phone, when a 6th attempt is made (even with the correct PIN) within 15 min, then it is rejected with "Too many attempts. Try again in N min or ask your center admin." A correct PIN after the lock expires succeeds and resets the counter.
- **AC-4 Unknown phone.** Given a phone with no account, when sign-in is tried, then the same generic "Phone or PIN is incorrect" message is shown (no account enumeration).
- **AC-5 Session.** Given a signed-in user, when the app is killed and reopened, then they stay signed in; Sign out returns to Sign-in and clears the stored session.
- **AC-6 Web admin.** Given fixture admin `+91 90000 00003`, when they sign in at `/login`, then the empty console shell opens. A member or staff account gets "This console is for center admins." and no session cookie.
- **AC-7 TV placeholder.** `/tv/demo` renders without sign-in, shows only "Wellness Pass · Token board" and a clock, and produces no console errors.
- **AC-8 Data isolation.** A signed-in user can read only their own `profiles` row; anon reads nothing; nobody but the service role can read `auth_pins`.
- **AC-9 Offline.** With no network, the Sign-in button is disabled and a "No connection" banner is shown; no request is queued.
- **AC-10 Accessibility.** Sign-in fields have labels read by TalkBack in order (phone → PIN → Sign in); text contrast ≥ 4.5:1; touch targets ≥ 48 dp; errors are announced.
- **AC-11 CI.** A code PR runs lint, typecheck, unit, build, DB and Playwright jobs in parallel in ≤ 10 min and uploads JUnit/HTML artifacts (30 days). A PR changing only `sdlc/**` or `*.md` runs only the "what changed" job and passes.
- **AC-12 Regression.** `regression.yml` dispatched with `target=dev` runs the full suite against dev and uploads `regression-evidence-dev` with a Markdown summary (env, SHA, URL, run URL, date, Passed/Failed/Skipped per suite). `target=prod` runs smoke only. Nightly runs at 02:30 IST.
- **AC-13 Smoke.** The smoke suite checks the web app is up, `/console` redirects to `/login` when signed out, CSP + HSTS + X-Content-Type-Options headers are present, the auth health endpoint responds, and there are no console errors. It writes no data.
- **AC-14 Production gate.** The hook blocks (exit 2) `vercel --prod`, `eas build --profile production`, `eas update --channel production`, `supabase db push` / `link` against a non-dev project ref, and `git push` to `main`; everything else passes.
- **AC-15 Monitoring.** A deliberate test error from the dev APK and from the dev web app shows up in Sentry tagged with env + release.
- **AC-16 Installable APK.** `eas build -p android --profile dev` produces an APK that installs on a real Android phone (Android 10+) and passes AC-1.

## Functional requirements
- Monorepo (pnpm workspaces): `apps/mobile`, `apps/web`, `packages/domain`, `supabase/`. Root scripts `lint`, `typecheck`, `test`, `test:db`, `test:e2e`, `test:e2e:android`, `build`; each exits non-zero on failure.
- `packages/domain`: `normalizePhoneIN(input) → E.164 | error` and `isValidPin(pin)` (6 digits; rejects 000000, 123456 and all-same digits). Used by both apps and the Edge Function.
- Fixture seed (`supabase/seed.sql` + `scripts/seed-fixtures.ts`) creates the 3 fixture users and resets their lock state; dev-only; refuses to run when the target ref is not dev.

## Non-functional requirements
- Sign-in round trip ≤ 2 s p95 on 4G from Pondicherry to ap-south-1 (measured in the nightly).
- PINs are stored only as bcrypt hashes (cost 10) in `auth_pins`; never logged, never sent to Sentry (Sentry `beforeSend` scrubs `pin` and `phone`).
- Session tokens on mobile are held in `expo-secure-store`; on web in httpOnly, Secure, SameSite=Lax cookies (`@supabase/ssr`).
- Web security headers: CSP (self + Supabase + Sentry hosts), HSTS, X-Content-Type-Options, Referrer-Policy, frame-ancestors none (TV included).

## Data model changes (migration `0001_profiles_and_pins.sql`, schema lock held by 01)
- `create type app_role as enum ('member','staff','admin','platform_admin')`. **Temporary**: 02 replaces this global role with center-scoped role assignments; it only routes the shells.
- `profiles(id uuid pk references auth.users on delete cascade, display_name text not null, phone_e164 text not null unique check (phone_e164 ~ '^\+91[6-9][0-9]{9}$'), app_role app_role not null default 'member', created_at timestamptz default now())`. RLS on; policy `select using (id = auth.uid())`; no client insert/update/delete.
- `auth_pins(user_id uuid pk references auth.users on delete cascade, pin_hash text not null, failed_attempts int not null default 0, locked_until timestamptz, updated_at timestamptz default now())`. RLS on with **no policies** (service role only).
- Rollback: `0001_down.sql` drops both tables and the type (dev/staging only).

## API / interfaces
- **Edge Function `pin-login`** (POST `{ phone, pin }`, rate limited to 10 req/min per IP):
  1. Normalise the phone; look up `profiles` + `auth_pins` with the service role.
  2. If `locked_until > now()` → 423 `{ code: 'locked', retryAfterMin }`.
  3. bcrypt-compare. On failure, increment `failed_attempts`; at 5, set `locked_until = now() + 15 min`; return 401 `{ code: 'invalid' }` (same response for an unknown phone, after a dummy compare).
  4. On success, reset the counters, then mint a session: `auth.admin.generateLink({ type: 'magiclink', email: <synthetic> })` → `auth.verifyOtp({ token_hash, type: 'magiclink' })` → return `{ access_token, refresh_token }`.
  - Each auth user has a synthetic email `u-<uuid>@users.wellnesspass.invalid` and **no password**, so the Supabase password grant cannot be used to bypass the lockout.
  - [Likely] `generateLink` sends no email. **Step 1 of the plan is a spike proving this on the dev project**; fallback: a custom-JWT Auth hook (architect decision at the blocker).
- Client: `supabase.auth.setSession(tokens)` after `pin-login`; the refresh token handles renewal.
- Web: `/login` (server action calls `pin-login`, checks `app_role in ('admin','platform_admin')`), `/console` (protected), `/tv/[center]` (public).

## UX flows & screens (designer)
Visual direction from prototype v0.3 (`references/ui-reference.md`, to be written in step 2): cream `#f6f6ef` background, ink `#173b32` text, green `#245c48` primary, lime `#c8df85` accent, muted `#71847b`; calm, rounded cards; status always text + icon.
- **Sign-in (mobile):** wordmark; phone field with fixed "+91" prefix and numeric keypad; 6-box PIN with numeric keypad; primary "Sign in". States: idle (button disabled until 10 digits + 6 digits) · submitting (spinner, inputs disabled, no double submit) · invalid (inline error under PIN, PIN cleared, focus back to PIN) · locked (card with minutes remaining + "Ask your center admin") · offline (top banner, button disabled) · server error ("Something went wrong. Try again.").
- **Member home shell:** greeting with name · "No center yet — your center admin will add you" empty card · Sign out in a header menu.
- **Staff home shell:** "No center assigned — ask the center admin" · Sign out.
- **Web /login:** the same fields, desktop-centred card; error states as on mobile, plus "This console is for center admins."
- **Web /console:** left nav with disabled placeholders (Members, Credits, Queue, Settings), "Nothing here yet".
- **TV /tv/[center]:** full-screen dark ink background, large "Token board" title + clock, ≥ 48 px text.
- Mobile width only on the apps; web console ≥ 1024 px, usable at 768 px.

## Test strategy (tester)
| AC | Level | Test | Regression | Prod-smoke safe |
|---|---|---|---|---|
| 1, 2, 5, 9 | Android e2e | `apps/mobile/.maestro/signin-*.yaml` | nightly + labelled PR | no |
| 1–4 | Edge Function integration | `supabase/tests/functions/pin-login.test.ts` (Deno) | every PR | no |
| 3, 4 | unit | `apps/mobile/src/**/signin.test.tsx` (RNTL states) | every PR | — |
| 6, 7 | web e2e | `apps/web/e2e/login.spec.ts`, `tv.spec.ts` | every PR | tv: yes |
| 8 | DB | `supabase/tests/0001_rls.test.sql` (pgTAP) | every PR | no |
| 10 | unit + e2e | RNTL a11y queries; Playwright `@axe-core/playwright` on /login | every PR | /login axe: yes |
| 11, 12 | CI meta | proven by two real PRs + one dispatch (plan proof) | — | — |
| 13 | smoke | `apps/web/e2e/smoke.spec.ts` (`@smoke` tag) | every run | **yes** |
| 14 | unit | `scripts/tests/production-gate.test.sh` (bats-style cases) | every PR | — |
| 15 | manual | release checklist item | — | — |
| 16 | manual | real-phone install, logged in plan.md | — | — |
Domain functions get Vitest unit tests (`packages/domain/**/*.test.ts`). Fixtures: only `+91 90000 0000x` numbers, display names "E2E Member/Staff/Admin".

## Proposed architecture changes (approved 2026-11-30; applied to architecture.md at merge)
1. **D-10 Sign-in mechanism:** auth users have no password; Edge Function `pin-login` checks lockout + bcrypt PIN, then mints the session via server-side magic link (synthetic email). Spike first; fallback custom-JWT Auth hook.
2. **D-11 Hosting:** dev + staging on the dedicated free-tier Supabase account (dev ref `ywubiirafqprhipoihak`, ap-south-1 confirmed by owner); **prod on the Pulsebay Ai Pro org** (ap-south-1) for backups. Risk: free projects pause after ~7 days idle [Likely]; the nightly run keeps dev active, and staging is exercised at each release.
3. **D-12 Working copy and pushes:** Claude works in its cloud clone of `pulsebayai/WellnessPass` and pushes **feature branches only**. Merges to main and anything touching prod need the owner's explicit OK in chat. The owner syncs the Mac copy with `git pull`.
4. **D-08 refined:** Docker image registries are unreachable from Claude's workspace too, so `supabase start` (DB tests, Edge Function tests, web e2e against a local stack) runs only in GitHub Actions. Locally: lint, typecheck, unit, build.

## Risks & areas of concern
- The magic-link session-minting path is the riskiest assumption → spike first.
- A 6-digit PIN has only 10⁶ combinations; lockout and IP rate limit are essential; an IP limit is weak behind shared center Wi-Fi (accepted for pilot).
- Maestro on a CI emulator can be flaky; the nightly only, quarantine policy as per core rules.
- The EAS free tier build queue may be slow (minutes to an hour).

## Out of scope
Activation codes and PIN set/reset by admin (03) · centers and roles (02) · iOS · staging/prod deploys.
