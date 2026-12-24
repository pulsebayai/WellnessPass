# Intent: Wellness Pass in the browser (Expo web)
Author: Sid Krishnaraj (drafted by planner) · Status: **approved** (owner 23 Dec 12:1x IST) · Date: 2026-12-23 · Facts read on `feat/14-web-app` at 0585d42 (= main, after 10 and 12 merged)
Roadmap item: 14-web-app (new; roadmap row is a proposal for the orchestrator) · Release: R1.1 (owner 23 Dec 12:04 IST; owner accepts that the staging gate and go-live move) · Metric: Adoption + "Check-in → queue < 60 s" + "Staff taps per state change" (product.md)

## Owner decisions so far (23 Dec 12:04 IST)
- **Intent gate (owner 23 Dec):** approved as proposed — split 14-A (web setup + member flow, alongside 11-B) then 14-B (staff flow, after 11-B); merge order 11-A → 14-A → 11-B → 14-B; staging gate moves ≈ 1–2 weeks. **Function access:** CORS with an exact web-app origin allow-list on `pin-login`, `pin-change`, `member-checkin`, `queue-action` (owner accepts the risk). **Session:** browser localStorage + strict CSP + idle sign-out + visible Sign out for shared tablets (owner accepts the XSS and shared-tablet risk). **Counter device:** not decided — test Android Chrome and iPad Safari equally (plus desktop Chrome/Edge).
- Members **and** counter staff use the mobile flows in a browser. Main reason: **staff device choice** (tablets and laptops at the counter). Ships inside R1.1.

## Problem
- **The flows run only as a sideloaded Android APK** (D-01). A counter with a tablet, a laptop or an iPad cannot run the staff queue. A member without Android cannot check in [Certain: D-01; `app.json` `"platforms": ["android"]`].
- **The app is not web-ready today.** Evidence, not guesses:
  - Web is switched off (`platforms: ["android"]`) [Certain].
  - Sessions live in `expo-secure-store`, chunked (`src/lib/secureStorage.ts`), and the staff/member centre preferences do too. SecureStore has no browser storage [Likely: Expo docs, not tried here].
  - `member-checkin`, `queue-action` and the shared helper send **no CORS headers** ("only the native app calls it") [Certain: `_shared/http.ts` l.1–2, `member-checkin/index.ts` l.6, `queue-action/index.ts` l.11]. **Sign-in is affected as well:** the app POSTs `pin-login`/`pin-change` directly (`src/lib/auth.ts` l.6), and those functions are not CORS-enabled either. A browser therefore cannot even sign in [Likely: no CORS code found in `pin-login`/`pin-change`].
  - The scanner is `expo-camera` `CameraView` [Certain: `ScannerScreen.tsx`]. Its barcode scanning in a browser is unproven here [Uncertain].
  - Sentry is `@sentry/react-native` with `expo-updates` [Certain: `src/lib/sentry.ts`]. Its web behaviour has not been checked [Uncertain].

## Proposed outcome
The same Expo Router screens, built with `expo export -p web` (react-native-web), are served as a web app. Members sign in, see the wallet, check in and follow the visit. Staff pick a centre, run the R1.1 queue (11's Waiting → Preparing → Ready, Collect!! → Served, Post-serve, guest, cancel/refund) and use Not served. Everything works in the supported browsers (O-5) with no APK. The server contract is unchanged: same functions, same SQL authZ, same idempotency (D-22, D-48).

## Users
- Member (own phone browser).
- Counter staff (counter tablet or laptop, possibly **shared** by several staff, which matters for O-3).
- Center admins are unaffected (console unchanged).

## Success metrics (proposal; "any modern browser" and "parity" are not measurable as written)
1. **Staff on a tablet (manual, staging gate):** on the pilot centre's real tablet browser, staff complete the full R1.1 queue flow for one member token and one guest token (tea and shake, through Served and Post-serve). They use the **same tap counts as Android** (pinned by `maestro-taps.test.sh` after 11-B).
2. **Parity (CI):** every R1.1 Maestro flow on the parity list (proposal: sign-in, forced PIN change, wallet, check-in, member Done with tea, the six staff flows, FIFO, takeover, guest, cancel/refund) has a Playwright counterpart on the web build. All of them are green on the PR and on the nightly.
3. **Check-in on web:** the median from scanning the poster with the phone camera to queue entry is **< 60 s** (staging stopwatch, ≥ 10 samples, phone browser).
4. **No regression:** the full suite is green. `mobile-native-unchanged` is green, or any fixture change it needs is owner-approved before the build (see Constraints). Console and TV e2e are unchanged.

## Constraints
- **Server rules hold on web unchanged:** D-22/D-30 (SQL decides authZ), D-48 (idempotency keys; on web from `crypto.randomUUID`), D-53 (`timedFetch` bounds every request; `AbortError` exists in browsers), D-57 (polling pauses when the tab is hidden), D-27, D-32 (Sentry `scrubEvent` on web as well).
- **The Android guard pins `app.json` plugins and the Android fingerprint** [Certain: `mobile-native-unchanged.test.sh` l.5–17]. Enabling web in `app.json`, or adding `react-dom`/`react-native-web`, may change the fingerprint (a new APK and a fixture change) [Likely]. Preference: enable web only in `app.config.ts` for web builds, so the APK stays byte-for-byte the same. Architect to confirm.
- **Lockfile change = one cold E2E APK build** (fingerprint input) [Certain: 13 intent].
- **Architecture lock needed** (D-01 amended, CORS rule, browser storage, new host). **No schema lock** (no migration expected) [Likely].
- Fixtures only. No real names or phones in web screenshots or Playwright traces.

## Behaviour that must not change
- **Android APK:** native deps, plugins, fingerprint, the EAS channels and the scan hook (D-50).
- **Web console:** routes, cookies, CSP.
- **TV:** `/tv/<slug>`, D-60/D-61.
- **QR:** `centerQrUrl`, `QR_HOSTS`, printed posters (D-47).
- The `pin-login` lockout and per-phone rules (D-19, D-26, D-33).

## Out of scope
- iOS native, a Play/App Store listing, PWA install/offline/service worker, push notifications.
- A tablet-specific layout redesign.
- Admin features in the web app (they stay in the console).
- A native-style vibration fallback on iOS Safari.

## Open questions — options and recommendation
- **O-1 Hosting.** (a) A separate Vercel project and domain, e.g. `app.<domain>` (a Vercel subdomain until an own domain exists). (b) A path on the console project. **Recommend (a):** the console CSP, cookies and `proxy.ts` stay untouched, and it deploys independently. It needs a fourth Vercel project per environment and a `deploy.yml` step.
- **O-2 Browser → Edge Functions.** (a) CORS on `pin-login`, `pin-change`, `member-checkin`, `queue-action` with an exact per-environment origin allow-list (no `*`, no credentials). (b) A same-origin Next.js proxy on the web-app host. **Recommend (a):** fewer moving parts, and `cf-connecting-ip` stays the browser IP (O-8). Risk: reverses the "no CORS" rule. Any page on an allowed origin, including an XSS there, can call the functions with the user's token. **Owner must accept.**
- **O-3 Session storage.** (a) `localStorage` (supabase-js default; survives reload; readable by any script on the origin). (b) In memory plus a refresh token in `sessionStorage` (the session dies with the tab, so a re-sign-in per tab). **Recommend (a)**, with a strict CSP (no third-party scripts except Sentry), sign-out on idle for staff (e.g. 30 min, designer to set) and a visible Sign out on shared tablets. Risk: an XSS steals the refresh token, and a shared tablet stays signed in as the previous staff member until sign-out. **Owner must accept.** Centre preferences (`wp_staff_center`, `wp_member_center`) go to `localStorage`. They remain UI preferences, never authZ (D-29).
- **O-4 QR on web.** (a) Camera through getUserMedia + a JS decoder. (b) No in-app camera: the member scans the poster with the phone camera, `/c/<slug>` adds a "Check in in your browser" link to the web app's `/checkin/<slug>` (Confirm screen), and D-51 already accepts opening Confirm without a scan. **Recommend (b)** for R1.1 and (a) later. Cost: the `/c/<slug>` copy ("Scanning this code … doesn't check you in") changes. It is pinned by 04 tests, so it needs an owner-approved test change, and the page must still read nothing (D-47).
- **O-5 Supported browsers.** **Recommend:** Chrome on Android (last 2 versions), Safari on iPadOS/iOS 17+, desktop Chrome/Edge (last 2). Others are best-effort. Owner to name the pilot counter device before the spec, because the metric 1 test needs it.
- **O-6 Staff layout.** **Recommend** keeping the 48 px minimum targets and the phone layout, centred at ≤ 600 px on tablets and desktops. No two-column layout in R1.1. Designer to confirm keyboard focus and Enter on desktop.
- **O-7 Tests.** **Recommend** a Playwright project against the static web export served locally against the ephemeral stack (PR + nightly), plus the parity list in metric 2. Maestro stays for the APK, and the Maestro to Playwright mapping goes in the spec. Proposed new CI job `web-app e2e`; target: PR still ≤ 10 min.
- **O-8 PIN sign-in IP limit.** With (a) in O-2 the browser calls `pin-login` directly, so hosted `cf-connecting-ip` is the browser's IP and no forwarding secret is needed. A shared counter Wi-Fi shares one 60/min bucket, as already accepted (D-13/D-19). With a proxy (O-2 (b)) the proxy must forward the IP with `PIN_LOGIN_FORWARD_SECRET`, like the console. **Recommend** (a) and no new risk.
- **O-9 Deep links / D-51 on web.** **Recommend:** D-51 applies **in full**, more so than on Android, because every route is a URL anyone can send. Params stay ids, flags or numbers checked against a server read. `+not-found`/`_sitemap` keep the fixed screen. `e2e-scan` stays excluded by `blockList`. `wellnesspass://` does not apply on web.

## Dependencies and sequencing
- **11-B** rewrites the staff screens (Post-serve, filters, takeover). Staff web work must come after it to avoid a double rebase. Member screens change only slightly in 11 (Ready label).
- **Architecture lock:** taken after 11-A releases it (A16). **No schema lock.**
- **Merge order proposal:** 11-A → 14-A (may run beside 11-B; it touches platform files, not staff screens) → 11-B → 14-B.

## Size and split (> 2 weeks → split)
- **Whole feature:** about **13–17 working days**, size L [Uncertain: Expo web readiness of `expo-camera`, Sentry RN and NetInfo is unproven; a spike on day 1 retires most of this].
- **14-A — platform plumbing + member flow (≈ 8–10 d).**
  - Web build and hosting (O-1), storage adapter (O-3), CORS on four functions (O-2), CSP, `deploy.yml`.
  - Sign-in and PIN change, wallet, check-in by link (O-4), visit status.
  - Playwright job (O-7), architecture.md (D-01 amended, new D-entry).
- **14-B — staff flow (≈ 5–7 d, after 11-B merges).** Centre chooser, the R1.1 queue, Post-serve, guest, cancel/refund, Not served, shared-tablet sign-out, staff parity tests, tablet check on staging.
- **R1.1 schedule:** the staging gate (≈ 6 Jan [Uncertain]) moves by roughly the 14-B tail after 11-B, about 1–2 weeks [Uncertain]. The owner accepted the move.
