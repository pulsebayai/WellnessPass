# Spec: 14 web-app (Wellness Pass in the browser, Expo web)
Status: **approved** (owner 23 Dec ~13:00 IST; technical sections, architect, 23 Dec 2026; spec/ux conflicts C-1..C-4 resolved and owner decisions OD-1..OD-4 of 23 Dec 12:40 recorded, see "Spec gate resolutions" and "Owner decisions") · Intent: approved (owner 23 Dec, `intent.md`) · Branch `feat/14-web-app` at 0a3a743 (main 0585d42 + intent) · Architecture lock: **held by 11** until 11-A merges, so every architecture.md change is listed under "Proposed architecture changes" only · Schema lock: not needed (no migration)

Evidence tags: **[Evidence: …]** = observed in this repo or in a probe run for this spec. **[Likely]** = from documentation or library source, not run here. **[Uncertain]** = needs the day-1 spike (A1). Owner decisions are marked **OWNER**; architect defaults (taken under the standing instruction of 22 Dec 23:09 unless the owner objects) are marked **DEFAULT**.

> **Spec gate (owner 23 Dec):** spec approved; L-1 test edits approved: `apps/web/lib/landing-no-db.test.ts:47` allow exactly `process.env.NEXT_PUBLIC_WP_WEB_APP_URL`; `apps/web/playwright.config.ts:44` add `testIgnore: /\/web-app\//` to the console chromium project. OD-6 prod smoke + release-checklist rows approved. OD-5 counter device still open.

> **S15 reviewer rulings R31–R38 (architect 24 Dec; owner default (standing instruction 22 Dec 23:09), no new security or privacy risk; numbered R31–R38 because the 14-B draft uses R18–R30):** §1 (`CORS_ALLOW_HEADERS` note, R37), §5 (session-user changes, R31), §6.3 (other tabs, shared reason, refresh takeover, future last-input, Escape once; R31–R35), Existing code affected, Risks R-14/R-15, T6 "S15 ruling tests". **R39–R41** (S13 verifier notes): §4.5 deploy secret scoping + `checkExport` value scan (R39), prebuilt deploy / no Root Directory check (R40), T8 `build-output` PR-only note (R41); T5 "R39 tests". No existing test edit.

> **14-B rulings copied (R30, 25 Dec; wording only, no decision changed):** new §3.14 "14-B web rules" (R18–R26, R42–R47b), an R42 note in §3.12 R10, §6.3 renamed "Shared counter device" with `click` in the input list (R26), §6.8 counter laptop with no wake lock (R18), T6 bullet (R26), T10 item 6 (l.154 approved edits #1–#3), the 14-B split bullet and R-8 (OD-5 laptop). The source is `plan-14B.md`.

## Probe run for this spec (throwaway worktree, deleted; nothing committed)
A detached worktree at 0a3a743 with `pnpm install --frozen-lockfile --ignore-scripts`:
- P1. `scripts/tests/mobile-native-unchanged.test.sh` green at baseline (fingerprint `f52c692a…`). [Evidence]
- P2. Added `react-dom@19.3.0` and `react-native-web@~0.21.4` to `apps/mobile` (the versions in Expo 58's `bundledNativeModules.json`). The guard stays **green with an unchanged fingerprint**. The only fingerprint sources that change are the *paths* of `expo`, `expo-router` and `expo-camera` (the pnpm peer-suffix changes), and their hashes are content-based. [Evidence]
- P3. Setting `"platforms": ["android","web"]` in `app.json` **breaks** the fingerprint (`17e4c3e9…`), because `expoConfig` is a fingerprint source. [Evidence]
- P4. Removing `platforms` from `app.json` and setting `platforms: process.env.WP_WEB === '1' ? ['android','web'] : ['android']` in `app.config.ts` keeps the guard **green with the same fingerprint**. [Evidence]
- P5. Expo CLI refuses `expo export -p web` while the *raw* `app.json` lists `platforms` without `web` (`WebSupportProjectPrerequisite` reads `rootConfig`). An `app.config.ts`-only override therefore does not work. P4 is the minimal shape that works. [Evidence]
- P6. `WP_WEB=1 EXPO_PUBLIC_WP_SCAN_HOOK=0 expo export -p web` succeeds: a single `index.html` (no inline `<script>`, one inline `<style id="expo-reset">`), 13 hashed JS bundles, and **no `e2e-scan` bundle**, because the Metro `blockList` also applies on web. Initial JS (common + entry) is ≈ 3.1 MB raw, ≈ 0.78 MB gzip. [Evidence]
- P7. On web, `uuid.v4()` from `expo` compiles to `crypto.randomUUID()`. The `eval('require')` branch runs only when there is neither `window` nor `crypto`, so there is no `eval` in a browser. [Evidence: exported bundle]
- P8. `expo-secure-store`'s web module is `export default {}`, so `getItemAsync` is undefined on web. The app would crash at session restore without a shim. [Evidence]
- P9. react-native-web 0.21.4 behaves as follows. `AppState` follows `visibilitychange`, so D-57 pausing works unchanged. `Vibration` calls `navigator.vibrate` only if it exists, so it is a no-op on iOS Safari. **`AccessibilityInfo.announceForAccessibility` is a no-op**, so every screen-reader announcement is lost on web. [Evidence: RNW source]
- P10. NetInfo's web default probes `reachabilityUrl: '/'` (same origin) [Evidence: `defaultConfiguration.web.js`]. Under a CSP without `'self'` in `connect-src`, it would report offline.
- P11. With the deps added, the Android JS bundle (`expo export -p android`) differs in bytes. The visible difference is the embedded `.pnpm/expo-router@…_<peer-hash>` asset paths. Native code is unchanged (P2). [Evidence for the difference; Likely that paths are the only difference]

## Summary of the design
- The same Expo Router app, exported with `expo export -p web` (Metro, `output: single`), is served as static files from a **new Vercel project per environment**, through the Vercel Build Output API.
- Headers (CSP, cache, framing) are generated per environment by one script, which also serves the export locally in CI with the same headers.
- Four Edge Functions (`pin-login`, `pin-change`, `member-checkin`, `queue-action`) answer CORS for an **exact origin list** taken from a function secret. `console-admin` stays CORS-free.
- Platform differences live only in **`.web.ts(x)` sibling files**. Android source files are unchanged except one import in `_layout.tsx`.
- The APK's native side is proven unchanged by the existing guard (P2, P4). No schema, SQL, RLS or ledger change.

## User stories & acceptance criteria (technical; UX-ACs are the designer's)
- **AC-1 Build.** `pnpm build:web-app` (root script) exports the web app with `WP_WEB=1`, `EXPO_PUBLIC_WP_SCAN_HOOK=0` and the environment's `EXPO_PUBLIC_*` values.
  - It refuses (exit ≠ 0) if `EXPO_PUBLIC_SUPABASE_URL` is unset or is not `https://<20-char ref>.supabase.co`, unless the target is local (`http://127.0.0.1|localhost:<port>`).
  - It also refuses if the output contains an `e2e-scan` chunk, a **key-shaped secret token** matching `/sb_secret_[A-Za-z0-9_-]{8,}/` (architect ruling R6, 23 Dec: the bare literal `sb_secret_` is supabase-js's own key-prefix check and is in every export), `service_role` inside a JWT payload, or `PIN_LOGIN_FORWARD_SECRET`.
- **AC-2 Native unchanged.** `mobile-native-unchanged.test.sh` stays green **unedited**: fixtures `mobile-native-04.json` and `mobile-fingerprint-04.json` are unchanged.
- **AC-3 CORS.** For each of the four functions:
  - **Allowed `Origin`, preflight:** `OPTIONS` → 204, empty body. Headers: `Access-Control-Allow-Origin: <that origin>`, `Access-Control-Allow-Methods: POST`, `Access-Control-Allow-Headers: authorization, apikey, content-type, x-client-info, x-region`, `Access-Control-Max-Age: 600`, `Vary: Origin`.
  - **Allowed `Origin`, every other response** (incl. 400/401/403/405/409/413/423/429/500): the same `Access-Control-Allow-Origin` and `Vary: Origin`.
  - **Missing, `null` or foreign `Origin`:** no `Access-Control-*` header. `OPTIONS` keeps today's 405 `method_not_allowed`.
  - **Never sent:** `Access-Control-Allow-Credentials`.
  - **No side effects from preflight:** a preflight performs no rate-limit hit, no GoTrue call and no DB call.
- **AC-4 Smoke unchanged.** The existing hosted assertions "no CORS header" (`smoke.spec.ts` l.174/539, `member-checkin.test.ts` l.189/255, `queue-action.test.ts` l.212/269) stay green unedited: those requests send no `Origin`.
- **AC-5 Session storage on web.** The Supabase session lives in `window.localStorage` under supabase-js's default key. Centre preferences live there too (§3.2). `detectSessionInUrl: false` stays. No token appears in a URL, a log line or a Sentry event.
- **AC-6 Idle sign-out (web only).** After `IDLE_SIGN_OUT_MS` without user input on any tab of the origin (§6.3), the app signs out with `scope: 'local'` and shows Sign in. Native: no idle sign-out.
- **AC-7 Headers.** Every web-app response carries the CSP of §4.4 exactly, plus `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` and HSTS (§4.4).
  - `/_expo/static/**` is `public, max-age=31536000, immutable`.
  - The HTML is `no-cache`.
  - Unknown paths return `index.html`, which renders the app's own not-found screen (D-51/#69).
  - A missing `/_expo/**` file returns 404.
- **AC-8 No CSP violations.** The member flow (and the staff flow in 14-B) runs in Chromium and WebKit with **0 `securitypolicyviolation` events** and 0 page errors.
- **AC-9 `/c/<slug>`.** The page keeps its current text and adds one link whose href is exactly `${NEXT_PUBLIC_WP_WEB_APP_URL}/checkin/<slug>`. Visible text is identical for every valid slug (no DB read, no centre name; D-47).
- **AC-10 D-51 on web.** Route params stay ids, flags or numbers checked against a server read. After sign-in, the only return target honoured is `/checkin/<slug>` with `isValidCenterSlug(slug)`; anything else goes home. `e2e-scan` is absent. `/_sitemap` and unknown paths show the fixed not-found screen.
- **AC-11 Scan on web (C-1).** `/scan` on web renders `scan.web.tsx`: a **static screen, not the not-found screen**. It imports no `expo-camera`, requests no camera permission, reads no param and calls no Supabase. Content: one heading and one body line that say plainly that the browser version has no camera scanner and that the member scans the printed QR code at the counter with the phone's own camera app, plus one primary button "Back to home" (`router.replace('/')`). Exact copy is the designer's (ux.md). Nowhere on web links to `/scan` (the wallet shows the web hint card instead, ux §5); the screen exists only for a typed URL, history entry or old link.
- **AC-14 Start-up fallback (C-2).** The web app's `index.html` carries no inline script. A same-origin classic script `/wp-watchdog.js` (§4.2a) shows the ux "unsupported browser" fallback when a required browser feature is missing, or when the app has not started 20 s after the window `load` event; `<noscript>` shows the ux JavaScript-off line. 0 CSP violations in every case.
- **AC-12 Polling.** Staff queue, member status and settings polling pause while `document.visibilityState === 'hidden'` (AppState via RNW, P9) and read once on return (D-57).
- **AC-13 Accessibility.** Every web screen has axe 0 serious/critical. Every `announceForAccessibility` call reaches a polite live region on web (§3.5). Targets are ≥ 48 CSS px. Keyboard operation and visible focus are covered in §5.

## Functional requirements (technical)
- **FR-1:** member and (14-B) staff flows in the browser with the same server contract (D-22, D-30, D-48, D-53).
- **FR-2:** CORS as in AC-3.
- **FR-3:** platform shims as in §3.
- **FR-4:** hosting and headers as in §4.
- **FR-5:** idle sign-out and visible Sign out.
- **FR-6:** `/c/<slug>` link.
- **FR-7:** CI job `web-app e2e`.

## Non-functional requirements
- **Check-in < 60 s on web** (product metric, intent metric 3).
  - Budget on a mid-range Android phone over 4G (a staging stopwatch, ≥ 10 samples): first load of `/checkin/<slug>` ≤ 5 s cold and ≤ 1.5 s warm (hashed bundles cached as immutable), sign-in ≤ 3 s when needed, and the same Confirm → Order → `member-checkin` path as Android (function p95 ≤ 1.5 s, T8).
  - **Bundle budget (CI gate, `scripts/tests` test of the export):** initial JS (entry + common, gzip) ≤ 900 KB = **921,600 B** (KiB, ruling R5), gzip = Node `zlib.gzipSync` default level. A1 measured **777,221 B** (`__common` 480,958 + `entry` 296,263; run 51276935746): headroom 144,379 B (≈ 15.7 %). The gate is `build-output.spec.ts` (pw-web, every PR `web-app e2e` and hosted); the test logs the measured value on every run, so growth is visible before it fails. A breach is never fixed by raising the budget or editing the test (owner ruling + cut list).
- **`scanToSubmitMs` on web (DEFAULT):** web sends **no** `scanToSubmitMs`. There is no scan, and the column would mix web link-open times with native scan times, with no platform column to split them (no schema change). The request hash excludes the field (D-48), so this is safe. The web metric is the staging stopwatch. Alternative (a): send it measured from Confirm mount. Cost: polluted `visits.scan_to_submit_ms`.
- **Polling:** D-57 unchanged on web (AC-12). Browsers throttle timers in hidden tabs, and polling is paused there anyway. The TV rule "ignore `navigator.onLine`" stays TV-only; the web app uses `useOnline.web.ts` (§3.4).
- **Accessibility:** status uses text + icon, never colour alone (unchanged). The viewport meta allows zoom (no `user-scalable=no`; the current export is fine, P6). The layout works at 200 % browser zoom and at 320 CSS px. Focus order follows visual order, every action works with keyboard (Enter/Space), and focus is visible. Announcements go through the live-region shim (§3.5). The designer sets the copy and the desktop/tablet layout (intent O-6: phone layout, centred ≤ 600 px).
- **Supported browsers (intent O-5):** Chrome on Android (last 2), Safari on iPadOS/iOS 17+, desktop Chrome/Edge (last 2). The APIs used are all present on these: `crypto.randomUUID`, `AbortController`, `BroadcastChannel`, `navigator.locks` (Safari ≥ 15.4) and `visibilitychange`. Others are best-effort. There is no polyfill and no ES5 target.
- **Egress:** web clients poll exactly like Android, so egress per device is unchanged (release checklist egress check covers it).

## UX flows & screens
**See ux.md** (designer draft f15d68f: §0–§5 flows and states, §6 UX-AC-W1..W13, §7 testIDs); the orchestrator merges it here.
**Placeholder: designer.** Inputs the designer needs from this spec:
- web `/scan` static-screen copy (AC-11, C-1: heading, one body line, "Back to home"; replaces ux "`/scan` shows not found");
- the unsupported-browser and `<noscript>` copy is fixed text inside `/wp-watchdog.js` and `index.html` (AC-14, C-2), so ux §3 must not call it "a watchdog as the TV" (no inline script);
- the `/c/<slug>` link text (AC-9, additive; no change to the two pinned sentences, see §2.4);
- Sign out placement on every signed-in screen;
- the idle sign-out notice;
- the signed-out `/checkin/<slug>` → Sign in → Confirm path;
- the centred ≤ 600 px layout;
- keyboard and focus on desktop;
- live-region wording for announcements;
- PIN and phone fields with autofill off (§6.6);
- 14-B: whether the counter device keeps the screen awake (§6.8). Decided: no wake lock (R18, §3.14).

## Data model changes
**None.** No migration, table, column, view, function, policy or grant changes. The web app uses the same reads (`my_memberships`, `ledger_history`, `my_visits`, `menu_items`, `staff_queue`, `staff_unserved_visits`, `platform_settings`, `my_role_assignments`, `auth_pins` column) and the same functions as the APK.
- Center isolation and ledger immutability stay enforced in the database: nothing on the client is trusted more than today.
- No schema lock needed. [Evidence: no SQL in scope; FR-1 reuses existing contracts]

## API / interfaces

### 1. CORS on four Edge Functions
**Module `supabase/functions/_shared/cors.ts` (new, pure, no I/O except `Deno.env` read once at module load):**
```ts
export const CORS_ALLOW_HEADERS = 'authorization, apikey, content-type, x-client-info, x-region';
export function parseOrigins(raw: string | undefined): ReadonlySet<string>; // see rules
export function corsHeaders(req: Request, allowed: ReadonlySet<string>): Record<string, string>; // {} or {ACAO, Vary}
export function preflight(req: Request, allowed: ReadonlySet<string>): Response | null; // 204 for allowed OPTIONS, else null
export function withCors(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response>;
```
- **`CORS_ALLOW_HEADERS` (ruling R37, 24 Dec):** exactly the headers `functions.invoke` sends today (supabase-js 2.119.2, no `tracePropagation`, no `global.headers`: `authorization`, `apikey`, `x-client-info`, `content-type`) plus our `x-region`; not `SUPABASE_HEADERS` (`x-retry-count` goes only to retried `/rest/v1` GETs; `traceparent`/`tracestate`/`baggage` only with `tracePropagation`). Kept exact: no code or test change. Upgrade rule: Risks R-14.
- **Origin list:** function secret **`WEB_APP_ORIGINS`**, comma-separated. `parseOrigins` trims each entry and keeps only exact origins matching `^https://[a-z0-9-]+(\.[a-z0-9-]+)+$` or `^http://(localhost|127\.0\.0\.1):[0-9]{2,5}$`.
  - No path, trailing slash, wildcard, upper case or `null` is accepted.
  - Invalid entries are dropped, with one fixed log line `cors: ignored invalid origin entry` (no value logged, D-32).
  - Unset or empty → empty set = **no CORS at all, exactly today's behaviour** (fail closed).
- **Match:** byte-exact equality of the request `Origin` header with a set member. There is no normalisation, no suffix match and no reflection of non-members.
- **`withCors(handler)`:**
  1. If the method is `OPTIONS` and the origin is allowed → return 204 with the preflight headers (AC-3) **before** the handler runs. This means no rate limit, no `clientIp` bucket, no body read, no GoTrue and no DB.
  2. Otherwise `const res = await handler(req)`. If the origin is allowed, set `Access-Control-Allow-Origin` and `Vary: Origin` on `res.headers` (the `json()` responses are mutable). Return `res`.
  3. An exception thrown by the handler is **not** caught (unchanged runtime 500 without CORS). The browser sees a network error, which the app already treats as "no answer": same idempotency key on retry (D-48). Catching it would change the hosted-test restart classification (D-62).
- **Wiring:** each of `pin-login`, `pin-change`, `member-checkin`, `queue-action` changes its single `Deno.serve(handler)` to `Deno.serve(withCors(handler))`.
  - Handler bodies, status codes, bodies, rate limits and logs are unchanged.
  - `_shared/http.ts` keeps `json()`. Only its header comment changes ("CORS only via `cors.ts` for the web-app origin list").
  - `console-admin` is **not** wrapped (called server-side by the console).
- **Credentials:** none. Tokens travel in `Authorization`; there are no cookies, so `Access-Control-Allow-Credentials` is never set.
- **Values per environment** (set by `deploy.yml` with `supabase secrets set WEB_APP_ORIGINS=… --remote`, from GitHub environment variable `vars.WEB_APP_ORIGIN`):

  | Env | `WEB_APP_ORIGINS` |
  |---|---|
  | local / CI | **empty** (`supabase/functions/ci.env` line `WEB_APP_ORIGINS=`; A1-dup, ruling R1): the local gateway's `*` serves the CI browser at `http://127.0.0.1:8081` (C-3) |
  | dev | `https://wellnesspass-app-dev.vercel.app` (OD-1, owner 23 Dec 12:40) |
  | staging | `https://wellnesspass-app-staging.vercel.app` (OD-1) |
  | prod | `https://wellness-pass-app.vercel.app` only (OD-1) |

  `deploy.yml` refuses to set a non-`https://` value on a hosted target.
- **Local-stack caveat [Uncertain → spike A1]:** the existing tests note that "the LOCAL stack's gateway adds `*` itself" [Evidence: `smoke.spec.ts` comment l.170, `if (!LOCAL)` guards]. If the local gateway also answers or overwrites CORS, then:
  - (a) CI cannot prove the function's CORS through the gateway. CORS logic is then proven by Deno unit tests of `cors.ts` (pure) plus the hosted dev nightly and staging regression.
  - (b) If the gateway's `*` and the function's origin produce **two** `Access-Control-Allow-Origin` values, browsers reject the response. **Fallback:** `ci.env` leaves `WEB_APP_ORIGINS` empty, so the gateway's `*` alone serves the CI browser. The function's CORS is then proven only on hosted targets.
  - The builder records the A1 result in plan.md before any other 14 step.
- **Spike A1 result (run 51276935746; ruling 23 Dec, plan "Architect rulings on spike A1" R1): A1-dup.** The local Kong 2.8.1 answers every `OPTIONS` itself (200, `Access-Control-Allow-Origin: *`, its own methods list, no `Vary`, no `Access-Control-Max-Age`; the function never sees it) and overwrites the function's ACAO on every other response with `*` (one value, never two; the function's `Vary: Origin` survives). Therefore: `ci.env` `WEB_APP_ORIGINS=` (empty); `cors-functions.test.ts` (a)–(d) run hosted only; on local the test asserts the fallback (T3); the CI browser runs on Kong's `*`.
- **Hosted behaviour [Likely → Evidence, pre-merge]:** the hosted gateway forwards `OPTIONS` to functions with `verify_jwt:false` (all four are deployed `--no-verify-jwt`) and adds no CORS header of its own. Evidence: scheduled dev nightly 51218631159 (23 Dec, green) ran `console-admin.test.ts` "responses carry no permissive CORS (A-36)": an `OPTIONS` with `Origin: https://evil.example` and `Access-Control-Request-Method: POST` to a `--no-verify-jwt` function got a non-2xx answer **from the function** and no ACAO at all, and the 200/403/405 POST/GET answers carried no ACAO; `member-checkin.test.ts` l.189/255 and `queue-action.test.ts` l.212/269 assert the same on POST. The gateway cannot know `WEB_APP_ORIGINS`, so it behaves the same for an allowed origin [Likely]. **Definitive proof** is the hosted `cors-functions.test.ts` in the S21 dev dispatch (first run of the new functions on hosted), whose assertions are chosen so that only the function can satisfy them (**provenance markers**: status 204, not 200; `Access-Control-Allow-Methods` exactly `POST`; `Access-Control-Max-Age` exactly `600`; `Vary` contains `Origin`; `Access-Control-Allow-Origin` exactly equal to the origin, so a `*`, or a duplicate that `Headers.get` joins as `*, <origin>`, fails), plus (b) and (d) which fail on any gateway-added ACAO. **Stop condition:** if the hosted gateway serves `*`, two ACAO values or its own preflight, the exact-origin design (owner-accepted O-2) is not in force; 14-A stops at S21 (plan R1) and the owner decides; no test is relaxed to accept `*`.
- **PostgREST and Auth from the browser:** `/rest/v1` and `/auth/v1` already answer CORS for any origin on hosted and local Supabase [Likely: platform default]. No change; RLS is the control, as for the APK.
- **Prod smoke rows (new, read-only; existing rows unchanged):**
  - for each of the four functions: `OPTIONS` with the prod web-app `Origin` → 204 + exact ACAO;
  - `OPTIONS` with `Origin: https://example.invalid` → no ACAO (405);
  - token-less `POST member-checkin` with the prod web-app `Origin` → 401 `unauthorized` + exact ACAO (before any GoTrue/DB call, as today);
  - web app `GET /` → 200, CSP header exact (§4.4), `X-Frame-Options: DENY`;
  - `GET /_expo/static/js/web/does-not-exist.js` → 404;
  - `GET /c/<smoke slug>` on the console → link href = prod web-app origin + `/checkin/<slug>`.
  - **No skip (C-4).** These rows never skip when the prod web app or origin is missing; they fail. The prerequisite is enforced earlier, at deploy time (§4.5 step 0) and in the release checklist, so a prod deploy of a main holding 14-A cannot happen before `vars.WEB_APP_ORIGIN`, `secrets.VERCEL_WEB_APP_PROJECT_ID` and the prod web-app Vercel project exist.

### 2. PIN per-IP limit from browsers (D-19, D-13)
- The browser calls `pin-login`/`pin-change` **directly** (intent O-2 (a)). On hosted, `PIN_LOGIN_CLIENT_IP_HEADER=cf-connecting-ip` is the browser's public IP [Likely: same path as the APK today]. No forwarding secret is involved: `PIN_LOGIN_FORWARD_SECRET` stays console-only and is never in a browser bundle (AC-1 check).
- Effect: identical to the APK. Devices behind one public IP (centre Wi-Fi, mobile CGNAT) share one 60/min bucket per function, which is already accepted (D-13/D-19, A-45). The per-phone lockout (5 → 15 min, D-26/D-33) stays the primary control.
- **No new risk.** A preflight never touches the IP bucket (AC-3).
- A browser cannot spoof the IP: it cannot set `cf-connecting-ip`, and the forward header is honoured only with the secret [Evidence: D-19 design; `_shared/client-ip.ts`].

### 3. Unchanged contracts (stated so the builder adds nothing)
`member-checkin` and `queue-action` request and response bodies, codes, rate limits (30 and 120 calls / 60 s per actor) and the 4 KB body limit are unchanged.
- Invoke stays pinned with `region: ap-south-1` (`x-region` header + `forceFunctionRegion` query, both allowed by CORS).
- Idempotency keys on web come from `expo` `uuid.v4()` → `crypto.randomUUID()` (P7), so `checkin.ts`, `useQueueAction.ts` and `GuestVisitSheet.tsx` need no change. D-48 and D-53 hold as written.

### 4. `/c/<slug>` landing (console project, `apps/web/app/c/[slug]/page.tsx`)
- **Change (OD-4, owner 23 Dec 12:40: add the link, keep both sentences):** add one link below the existing two sentences, which stay word for word: `<a href={`${WEB_APP_URL}/checkin/${slug}`}>` with the designer's text.
  - `WEB_APP_URL` = `process.env.NEXT_PUBLIC_WP_WEB_APP_URL`, validated at module load as an origin (same regex as `parseOrigins`). If it is unset or invalid → **no link** (the page is exactly today's).
  - `slug` has already passed `isValidCenterSlug`, so it is `[a-z0-9-]` and safe in a path.
- The page still reads nothing (no DB, cookie, session or header), so there is no existence oracle (D-47). Visible text is identical for all valid slugs.
- **Pinned 04 test:** `checkin-landing.spec.ts` checks the two sentences (`BODY` substring, `CAMERA_NOTE`), forbidden words and "identical innerText for a known and an unknown slug". An additive link whose text is the same for every slug and avoids "credit/balance/token" keeps it **green unedited** [Evidence: test reads `innerText`, not `href`].
  - **OD-4 decided (owner 23 Dec 12:40):** keep both sentences and add the link; no edit of `checkin-landing.spec.ts` or `smoke.spec.ts:68`. The ux.md §1 reword ("Using the Wellness Pass Android app? …", replacing both sentences) is withdrawn; the designer aligns ux §1.
- `QR_HOSTS`, `centerQrUrl`, posters and the in-app scanner are unchanged (D-47).

### 5. Web routes and D-51
Every route is a public URL on web, a stronger exposure than `wellnesspass://`, so D-51 applies in full.
- No screen renders param text.
- `checkin/[slug]` checks the slug against `my_memberships.center_slug` (existing).
- `visit?notice&placed` keeps its flag/number rules.
- `+not-found`/`_sitemap` keep the fixed screen. On web, any path the server does not have is served `index.html` (§4.3), so an unknown path reaches `+not-found` [Evidence: P6 export contains `+not-found` and `_sitemap` chunks].
- **Return after sign-in:** the signed-out `/checkin/<slug>` keeps the user on that route and shows Sign in in place. The current route *is* the return target, so there is no `?next=` param and no open redirect. If a builder needs a param, it may carry only a slug, re-validated by `isValidCenterSlug`, and must route only to `/checkin/<slug>`.
- `wellnesspass://` links do nothing in a browser; nothing to do.
- **Session-user changes (ruling R31, 24 Dec; reviewer S15 I-1):** a route outside Index that shows account data calls `useWebSessionGuard(onUserChange)` (`lib/useWebSessionGuard.ts` native: one empty function, no import, no subscription; `.web.ts`: one `supabase.auth.onAuthStateChange` subscription, callback kept in a ref, unsubscribed on unmount).
  - Web contract: `known` starts `undefined`. `INITIAL_SESSION` → `known = uid`, and if `uid === null` call `cb(null)`. `SIGNED_OUT` or any event without a session → if `known !== null`, `known = null`, call `cb(null)`. Any other event with a session → if `known === undefined`, set `known = uid` without a call; else if `uid !== known`, set it and call `cb(uid)`. So `TOKEN_REFRESHED`, `USER_UPDATED` and a repeated same-user `SIGNED_IN` never call. It never reads or logs a token, never navigates, renders nothing.
  - `/visit` leaves through its existing `close` (back if there is history, else `replace('/')`), with a `gone` state that shows the spinner at once (no second Index is created).
  - `/checkin/<slug>` resets `order` and sets `userId` from the callback: sign-out → Sign in in place (S9 state, "Sign in to check in."); a different user → the flow restarts at Confirm for that user (`key={userId}` on `ConfirmCenterScreen` and `OrderScreen`, so their reads and idempotency-key state belong to the new user). The `member-checkin` body and key reuse are unchanged (D-48).
  - `index.tsx` takes a pending idle reason at mount (`if (!data.session && takeSignOutReason() === 'idle') setIdleSignedOut(true);` in the existing `getSession().then`), so `/visit` → `/` after an idle sign-out shows "You were signed out after 30 minutes without activity." On `/checkin/<slug>` the in-place line stays "Sign in to check in." and the pending reason is cleared by the next `SIGNED_IN` or taken by `/` (designer confirmation pending, ux §2).
  - Routes that need nothing: `scan.web.tsx`, `+not-found`, `_sitemap` (static), `queue/index.tsx`, `queue/not-served.tsx` (render nothing); staff screens render inside Index. **Rule for 14-B and later:** any new route outside Index that shows account data calls the guard.
  - Native: unchanged by construction (empty hook; `gone` never true; `userId` never changes within a mount; `takeSignOutReason()` always null).

## Web platform shims in `apps/mobile`
Rule: **platform code lives in `*.web.ts(x)` siblings** (Metro resolves `.web` first on web and never on Android). Android source files stay byte-identical, with one exception (§3.5, `_layout.tsx`). Each `.web` file exports exactly the same names and types as its native sibling. A unit test (tester) pins the parity of exports.

### 3.1 Session storage adapter
- `src/lib/secureStorage.web.ts` (new): exports `secureStorage` with the same async `getItem/setItem/removeItem`, backed by `window.localStorage`.
  - No chunking: localStorage has no 2 KB limit.
  - `localStorage` exceptions (Safari quota, disabled storage) → `getItem` resolves `null`, and `setItem`/`removeItem` resolve without throwing. auth-js then behaves as signed out; the user signs in again.
- `src/lib/supabase.ts` is **unchanged**. It already passes `storage: secureStorage` and `detectSessionInUrl: false`. On web, auth-js uses `navigator.locks` for refresh and syncs other tabs [Likely: auth-js browser defaults].
- Storage key: supabase-js default `sb-<ref>-auth-token`, unchanged; on native it is chunked under the same name.

### 3.2 Preference keys
`useStaffCenter.ts`/`useMemberCenter.ts` are unchanged; they call `secureStorage`, which is now localStorage on web.
- Keys stay `wp_staff_center:<userId>` / `wp_member_center:<userId>`, written as `wp_staff_center_<userId>` / `wp_member_center_<userId>`. `secureStorage.web.ts` applies the same `safe()` transform as native, so the keys are identical on both platforms.
- Keys are per user id: a shared tablet holds one UUID→centre-id pair per staff member, never a name or phone.
- They remain UI preferences, never authZ (D-29). Sign-out does not delete them, as on native.

### 3.3 `timedFetch` on web
`src/lib/timedFetch.ts` is **unchanged** and used as is.
- Browsers have `AbortController`, and the wrapper rejects with `name: 'AbortError'` exactly as on Hermes (D-53).
- `timeoutFor` does substring matching, which is fine in browsers.
- The base fetch is the browser's `fetch`. Browsers also have their own connect timeouts; ours stay the bound.
- `auth.ts` `post()` uses the global `fetch` with its own 15 s abort, unchanged.

### 3.4 Online state
- `src/lib/useOnline.web.ts` (new): `navigator.onLine` plus `online`/`offline` events.
  - **No NetInfo on web**, so there is no reachability probe (P10).
  - This avoids a request to `/` every few seconds and keeps `connect-src` minimal.
- Native `useOnline.ts` is unchanged (NetInfo).

### 3.5 Live-region announcements and web bootstrap
- `src/lib/webPlatform.ts` (new, native: exports `installWebPlatform(): void` as a no-op) and `src/lib/webPlatform.web.ts` (new).
- `installWebPlatform()` on web:
  - (a) creates one visually hidden `<div aria-live="polite" aria-atomic="true">` and replaces RNW's no-op `AccessibilityInfo.announceForAccessibility` with a function that sets the div's `textContent` (clear, then set on the next frame, so repeated identical messages are announced);
  - (b) starts the idle sign-out watcher (§6.3);
  - (c) first of all, sets `window.__wpBooted = true`; then, **only if `window.__wpUnsupported !== true`**, removes the watchdog fallback if it is showing and un-hides the root (§4.2a, C-2; ruling R7: an unsupported browser keeps the fallback even though the app boots). Everything else in `installWebPlatform()` ((a), (b), (d), the stylesheet) runs in both cases, so the hidden app raises no page error;
  - (d) **`AccessibilityInfo.sendAccessibilityEvent` shim (ruling R8).** react-native-web 0.21.4 has no `sendAccessibilityEvent` (its `AccessibilityInfo` has `announceForAccessibility` and `setAccessibilityFocus` as no-ops, and no `sendAccessibilityEvent` at all), while ≈ 28 call sites in shared screens (e.g. `ConfirmCenterScreen` l.152, `CheckInBlocked` l.81, `BottomSheet` l.31, `QueueScreen`) call it with `(ref.current, 'focus')`, so on web each throws `TypeError` (page error). On web `installWebPlatform()` sets `AccessibilityInfo.sendAccessibilityEvent = (handle, eventType) => …` with exactly this behaviour, and never throws (body in `try { … } catch { /* ignore */ }`):
    - `eventType !== 'focus'` → no-op;
    - `handle` is not an object with a `focus` function (null, a number, a native tag) → no-op;
    - otherwise `handle` is the host DOM element (RNW refs are DOM nodes): if it has **no** `tabindex` attribute **and** `handle.tabIndex < 0` (not natively focusable, e.g. an h1 `Text` or a `View`), set attribute `tabindex="-1"` (focusable by script, not added to the Tab order); a natively focusable element (`input`, `button`, `a[href]`, RNW `Pressable` with `tabindex="0"`) keeps its attribute untouched; then call `handle.focus()` (no options).
    - `setAccessibilityFocus` is not shimmed (no caller in `src/**`). Native `AccessibilityInfo` is untouched (`.web` file only). Rejected: wrapping the 28 call sites (changes many native files, same reason as (a)); a no-op shim (silences the error but drops the ux §0 focus moves into sheet titles and the Confirm/error headings).
- `src/app/_layout.tsx`: add `import { installWebPlatform } from '../lib/webPlatform'` and one call next to `initSentry()`. This is the **only** edit to an existing Android source file. It is JS-only: the APK's native side and fingerprint are unaffected, and the Android bundle gains a no-op.
- Rejected alternative: wrapping every `announceForAccessibility` call site (≈ 15 files). That changes many native files for a web-only gap.

### 3.6 Camera and the scan routes on web
- `src/app/scan.web.tsx` (new route sibling): static screen per AC-11 (C-1): designer copy (no camera in the browser; scan the printed QR at the counter with the phone camera) and one "Back to home" button (`router.replace('/')`), no param read, no Supabase call. It is **not** `NotFoundScreen`. It imports nothing from `expo-camera`, `CameraPermissionScreen` or `ScannerScreen` [Likely: Expo Router supports platform-extension route files when a non-platform sibling exists; spike A1 confirms that `scan` resolves to the `.web` file in the export and that no `expo-camera` web code is in the web bundle].
- **A1 result (run 51276935746): A1-scan-fail on the bundle condition only.** At run time both browsers load only the `.web` chunk for `/scan` (the sibling wins), but the export still emits the native `scan` chunk (36,800 B, never requested), which holds all `CameraView` (3), `getUserMedia` (2) and `expo-camera` (2) hits, because Expo Router's route context lists every file under `src/app`.
- **Ruling R2 (23 Dec, owner default under the standing instruction 22 Dec 23:09): web-only Metro stub, no `Platform.OS` branch.** `scan.tsx` is **unchanged** (A1 proves the `.web` sibling replaces it at run time; a `Platform.OS` branch would break the I-1 rule "no `Platform.OS` in non-test `src/**`" for no gain). `metro.config.js` gets exactly this block, after the existing `blockList` block and before `module.exports`:
  ```js
  // 14 A1 (R2): expo-camera never enters a web bundle. Web only; every other platform resolves exactly as before.
  const upstreamResolveRequest = c.resolver.resolveRequest;
  c.resolver.resolveRequest = (context, moduleName, platform) => {
    if (platform === 'web' && (moduleName === 'expo-camera' || moduleName.startsWith('expo-camera/'))) {
      return { type: 'empty' };
    }
    return upstreamResolveRequest
      ? upstreamResolveRequest(context, moduleName, platform)
      : context.resolveRequest(context, moduleName, platform);
  };
  ```
  Nothing else in the file changes; no new file (Metro's built-in `empty` resolution, no stub module). Exact module names only: `expo-camera-x` and relative paths are delegated.
- **Android unchanged:** for any `platform` other than `'web'` the function delegates with the same three arguments, so Android resolution and the Android bundle are byte-identical (proof S6: `expo export -p android` bundle sha256 with and without the block, same head, `WP_WEB` unset) [Likely → proven in S6]. `metro.config.js` is not an Expo fingerprint source (`mobile-fingerprint-04.json` lists no such file) [Evidence], so the native fingerprint is unchanged; `mobile-native-unchanged` stays green unedited. It is an input of `android-e2e-fingerprint.sh` (`apps/mobile`), already a cache miss in 14-A (R-9), so no new cost.
- **Effect on web:** the native `scan` chunk is still emitted (route context), but holds no `expo-camera` code: `getUserMedia` = 0 in every emitted JS file (gate: S7 `checkExport`, S8 `build-output.spec`). `CameraView` may survive as a property name in `ScannerScreen`'s own compiled code (`_x.CameraView` on an empty module), so it is **not** a gated string. Were the chunk ever loaded, it renders nothing useful and cannot reach a camera (empty module + Permissions-Policy `camera=()`).
- `e2e-scan.tsx` is excluded on web by the existing `blockList`, because the export pins `EXPO_PUBLIC_WP_SCAN_HOOK=0` [Evidence: P6]. AC-1 adds a build-time check.
- Web Permissions-Policy forbids camera (§4.4), so even a regression cannot open it.

### 3.7 Sentry on web
- `src/lib/sentry.web.ts` (new): same exports (`initSentry`, `Sentry`), using `@sentry/react-native` (its JS-only path on web [Uncertain → A1: if `@sentry/react-native` fails on web, use `@sentry/react` at the version already pinned transitively, still re-exported as `Sentry` with `wrap`]).
- Same DSN (`wp-mobile`, intent: one project), `environment` = `EXPO_PUBLIC_WP_ENV`, `release: wellnesspass@<expo version>`, `dist: 'web'`, `sendDefaultPii: false`, `tracesSampleRate: 0`, `beforeSend: scrubEvent`.
- `beforeBreadcrumb` drops categories `ui.click`, `ui.input`, `ui.keypress` and `console`, then applies `scrubEvent` to the rest. DOM breadcrumbs can carry element text such as names in the staff queue. There is no Session Replay and no tracing. Expo-updates is not imported on web.
- Native `sentry.ts` is unchanged.

### 3.8 Vibration, AppState, Linking
- `Vibration.vibrate` works on Android Chrome and is silently skipped on iOS (P9). No vibration fallback (intent out of scope).
- `AppState` maps to page visibility (P9), so every `AppState` listener (`useStaffQueue`, `useVisitStatus`, `useLiveClock`, `usePollSettings`, `index.tsx`) pauses and resumes on tab visibility with no change.
- `Linking.openSettings` sits only in `CameraPermissionScreen`, which is not in the web bundle (§3.6).

### 3.9 Bundler and app config
- **`app.json`:** delete exactly the `"platforms": ["android"]` key. **Nothing else changes** (`web.favicon` already exists).
- **`app.config.ts`:** add `const web = process.env.WP_WEB === '1';` and the returned field `platforms: web ? ['android', 'web'] : ['android']`. When `web` is true, also add `web: { ...(config.web ?? {}), bundler: 'metro', output: 'single' }`. Without `WP_WEB` the resolved config equals today's (P4).
- **`metro.config.js`:** the `blockList` is platform-independent and already excludes `e2e-scan` (P6) and stays unchanged; ruling R2 adds only the web-only `expo-camera` resolver block of §3.6 (Android resolution unchanged).
- **`apps/mobile/package.json`:**
  - add `"react-dom": "19.3.0"` and `"react-native-web": "~0.21.4"` to `dependencies` (Expo 58 bundled versions; P2);
  - **add no `scripts` entry**, because `packageJson:scripts` is a fingerprint source [Evidence: fingerprint fixture sources]. The web scripts go in the root `package.json` (§4.2).
- **Lockfile:** updated by `pnpm install`. Expected effect: one cold E2E APK build (fingerprint input, D-52 cache miss), not a failure.

### 3.10 Proof that the APK is unchanged
- **Guard:** `mobile-native-unchanged.test.sh` checks app version and runtime policy (untouched), native dependencies + `app.json` plugins (react-dom and react-native-web have no `android/`, `expo-module.config.json` or `react-native.config.js`, so they are not native deps; plugins untouched) and the Android fingerprint (unchanged with P2 + P4 applied together). The guard stays **green, no fixture or test change**. [Evidence: P1, P2, P4]
- **Condition:** `WP_WEB` must never be set in an environment where the fingerprint or an Android/EAS build runs. Only the `build:web-app` script sets it, inline. Guard: `eas.json` profiles do not contain `WP_WEB`, and the tester adds a check (scripts test) that `WP_WEB` appears only in `app.config.ts`, the root `build:web-app` script and the `web-app e2e`/deploy web-app steps.
- **JS bundle:** the Android JS bundle changes, at least by embedded `.pnpm` asset paths (P11). It ships through the normal EAS Update at the next deploy, like any JS change. **No new APK build is needed** (runtime `appVersion` 1.1.0 unchanged).
- **Verifier checklist note:** CLAUDE.md's mobile checklist says "no native dep or app.json change (AC-28)". Removing `platforms` from `app.json` is an `app.json` change. **This spec asks the owner to approve exactly that one deletion (OD-3)**, proven fingerprint-neutral. Nothing else in `app.json` may change.

### 3.11 Web refocus after a sign-in error (ruling R9; ux §2 F-3, UX-AC-W1)
- **Why:** react-native-web blurs a single-line `TextInput` on Enter when `onSubmitEditing` is set, and S6 pins `webSubmitProps` = `{ onSubmitEditing }`; ux (designer F-3) keeps that and asks the Sign in screen to move focus back to the PIN field after a wrong-PIN, locked or rate-limited error, on web only.
- **New sibling pair** `src/lib/useWebRefocus.ts` / `useWebRefocus.web.ts` (same pattern as `useWebTitle`; not added to `webProps`, whose export names and frozen-`{}` rule are pinned by S6 tests):
  - signature (both): `useWebRefocus(ref: RefObject<{ focus(): void } | null>, signal: number): void`;
  - native: an empty function body (calls no React hook, does nothing);
  - web: exactly `useEffect(() => { if (signal <= 0) return; const id = requestAnimationFrame(() => ref.current?.focus()); return () => cancelAnimationFrame(id); }, [ref, signal]);` (focus on the frame after the commit that shows the error, so the alert row is already rendered and announced once by its live region; the focus move adds no text).
- **`SignInScreen.tsx` (shared; the only edits beyond S9's spreads/testID/title):**
  - `const pinRef = useRef<TextInput>(null);` and `ref={pinRef}` on the PIN `TextInput` (`testID="pin-input"`);
  - `const [pinErrorSeq, setPinErrorSeq] = useState(0);` declared with the other state;
  - in `onPress`, in the existing `else if (!r.ok)` branch after `setError(message(r)); setPin('');`, add `if (r.code === 'invalid' || r.code === 'locked' || r.code === 'rate_limited') setPinErrorSeq((n) => n + 1);` (the PIN value is cleared as today; no other code refocuses: `error`, `network`, the local phone check and `backToSignIn` are unchanged);
  - `useWebRefocus(pinRef, pinErrorSeq);` called once, after the state hooks and **before** the `if (pending && changePin)` early return (hook order stable).
  - No `Platform.OS`, no `IS_WEB` (W-3: components may not read it), no inline web-only prop (W-2). `SetPinScreen` is unchanged by R9.
- **Native output unchanged:** the native hook is empty; a `ref` and a counter add nothing to the rendered tree, and the counter changes in the same batched update as `setError`, so no extra render. `SignInScreen.test.tsx` stays green unedited.

### 3.12 Web headings, focus-aware titles, hidden glyphs (rulings R10–R14, 24 Dec; tester S11 F-1/F-2/F-3/F-5/F-6, designer S11 ruling in ux §9 and W4/W6)
Verified against react-native-web 0.21.4: `propsToAccessibilityComponent` renders `role`/`accessibilityRole` `header`/`heading` as `h` + (`aria-level` ?? `accessibilityLevel`), else `h1`; `createDOMProps` emits `aria-hidden` only from `aria-hidden`/`accessibilityHidden` and ignores `accessibilityElementsHidden`/`importantForAccessibility`; every existing header already renders `<h1 role="heading">`. RN 0.88 honours `role`, `aria-hidden` (and `aria-level` is not an RN prop), so on native these props must never be passed: they go only through `webProps` spreads (W-2), whose native result is the shared frozen `{}`.

- **R10 Heading levels (F-1).** `lib/webProps.ts` / `webProps.web.ts` gain two exports (W-2; same file, so W-2 keeps one source):
  - `webHeadingProps(level: 1 | 2)`: native → the shared frozen `NONE`; web → `{ role: 'heading', 'aria-level': level }` (a new object per call is fine; no state).
  - Spreads (each the only change on that element): `MemberWallet.tsx` "History at …" Text (l.318, already `accessibilityRole="header"`) `{...webHeadingProps(2)}` → `<h2>`; `CenterSwitcher.tsx` sheet title "Choose a center" (l.38) `{...webHeadingProps(2)}` (a dialog title is h2, so the page keeps one h1 while the sheet is open); `NotFoundScreen.tsx` title Text `{...webHeadingProps(1)}` → `<h1>` on web only (native keeps no header role: TalkBack output unchanged).
  - `app/scan.web.tsx` (web-only file, W-5) writes `accessibilityRole="header"` inline on its title Text (inline is allowed in `.web` files) → `<h1>`.
  - Not changed: "Hello, …" (wallet h1), Sign in/Set PIN titles, `VisitStatusScreen` headers (one per state). Check-in screens are S12, staff screens 14-B; both apply R10 if their a11y specs find a second h1.
  - **Exception (R42, §3.14):** the staff Queue may have more than one h1 in R1.1. This is a named exception to UX-AC-W4, for the Queue only. The `webHeadingProps(2)` fix waits until after R1.1 (owner 25 Dec).
- **R11 Focus-aware page title (F-2).** `useWebTitle(title: string | null): void` (both siblings; `null` = "this component sets no title now"). Native: empty body (unchanged). Web, exactly:
  `useFocusEffect(useCallback(() => { if (title === null) return; const doc = (globalThis as unknown as TitleGlobal).document; if (doc) doc.title = title; }, [title]));` with `useFocusEffect` from `expo-router` and `useCallback` from `react`. It applies on mount while focused, on every focus of the enclosing route screen (Back from `/visit` to the still-mounted wallet re-applies "Wellness Pass"), and when `title` changes while focused.
  - Callers (W-4: called unconditionally; only from components rendered inside a route screen, never from `_layout.tsx`, `WebShell` or `BrowserGate`): `SignInScreen`/`SetPinScreen` `'Sign in · Wellness Pass'` (unchanged); `app/index.tsx` `useWebTitle(userId ? 'Wellness Pass' : null)` (S9 rule: signed out, the child `SignInScreen` owns the title; React runs child effects first, and the route passes `null`, so "Sign in" wins; signed in, `SignInScreen` is unmounted); `app/visit.tsx` `'Your visit · Wellness Pass'`; `NotFoundScreen.tsx` `'Not found · Wellness Pass'`; `app/scan.web.tsx` `'Check in · Wellness Pass'` (ux §3); S12 `checkin/[slug].tsx` `useWebTitle(userId ? 'Check in · Wellness Pass' : null)` (S9 rule: signed out, `CheckinSignIn` → `SignInScreen` owns it).
  - Rejected: a root `usePathname` → title map (titles leave their screens and the root cannot see the signed-in state); `useIsFocused` + `useEffect` (same context need, one more render).
- **R12 Decorative glyphs hidden on web (F-3; ux W4 restated by the designer).** `webProps` gains `webHiddenProps()`: native → `NONE`; web → one module-level frozen constant `{ 'aria-hidden': true }`. Rule: in the files below, **every** JSX element that carries `accessibilityElementsHidden` also spreads `{...webHiddenProps()}` in the same opening tag (appended after the existing props; no other prop changes; glyphs stay visible):
  - `SignInScreen.tsx` (info "i" l.95, error "!" l.114), `SetPinScreen.tsx` (error "!" l.162), `MemberWallet.tsx` (notice "i" l.197, l.209), `StatusBadge.tsx` (l.18), `OfflineBanner.tsx` (l.8), `ErrorLine.tsx` (l.23), `ActiveVisitRow.tsx` ("›" l.22), `OrderStatePill.tsx` (l.20), `CenterSwitcher.tsx` (radio View l.60), `VisitStatusScreen.tsx` (ticking "Now …" clock Text l.93–98: one new line `{...webHiddenProps()}` before `testID={clockTestID}`; "✓" l.445; "i" l.453).
  - Later steps apply the same rule to their files: S12 `ConfirmCenterScreen`, `CheckInBlocked`, `OrderScreen`, `ChoiceTile`, `BottomSheet` (where reached on web); 14-B the staff/queue files (`ConnectionStatusLine`, `HomeScreen`, `StaffCenterChooser`, `queue/**`). `CameraPermissionScreen`/`ScannerScreen` are never rendered on web.
  - `importantForAccessibility="no"` without `accessibilityElementsHidden` (Sign in "+91" prefix) is not decorative (it is read with the field label on native only); unchanged.
  - Rejected: a separate `webA11y` module (a second W-2 source; it would avoid the l.154 pin edit, but the verifier's W-2 check and the rule test would have to learn two modules); inline `aria-hidden` (RN 0.88 honours it on Android: native tree and TalkBack change); a DOM pass in `installWebPlatform()` (RNW drops the native props, so there is nothing to find).
- **R13 Hosted console `/c` origin (F-5).** `regression.yml` (S13): the two existing console Playwright steps "Smoke (prod)" and "Web e2e (full) against deployed URL" each gain one env line `WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }}` (no other change to those steps; I-2 forbids only appending to the l.70 Deno list). `checkin-landing-web-app.spec.ts` (@smoke) reads it on hosted targets; without it the spec fails loudly (T8: never skipped). PR CI is unchanged (local fallback `http://127.0.0.1:8081`, C-3).
- **R14 `/scan` title and h1 (F-6).** `app/scan.web.tsx` joins S11: `useWebTitle('Check in · Wellness Pass')` (R11) and `accessibilityRole="header"` on the title Text (R10). Nothing else in the file changes (`scan-web.test.tsx` bans only camera/scanner/Supabase/param imports).
- **Native output unchanged:** every new helper returns the shared frozen `{}` on native; `useWebTitle` native stays empty; jest suites (native) stay green unedited; `mobile-native-unchanged` green.
- **Not changed (N-1, designer open item):** Sign in overflowed by 4 px at 320 CSS px only in the tester's local system Chrome; CI Chromium and WebKit pass at 320 CSS px (the gate). No code change in S11 (an unreproduced width fix would change a shared screen's style on native too). S22 adds a manual row: Sign in at 320 CSS px on a real iPhone SE-width Safari and a narrow Android Chrome, no horizontal scroll; a reproduction there → a fix-forward step with an architect ruling (web-only, via `webTextInputProps`).

### 3.13 Web radio checked state, ChoiceTile forwarding, Back after a placed order (rulings R15–R17, 24 Dec; tester S12 F-1/F-2/F-3; owner default (standing instruction 22 Dec 23:09), no new security or privacy risk)
Verified against react-native-web 0.21.4: `createDOMProps` emits `aria-checked` only from `aria-checked`/`accessibilityChecked` and never reads `accessibilityState`, so `ChoiceTile`'s `accessibilityState={{ checked, disabled }}` gives no checked state in the DOM (R12 hides the "✓", so web screen readers get none). RNW `Pressable` sets `aria-disabled` from its own `disabled` prop (unchanged, still present) and passes `tabIndex`, `onKeyDown` and every other prop through to its `View` (an explicit `tabIndex` overrides its disabled → −1 default). RN 0.88 honours `aria-checked` and `tabIndex` on Android, so both stay out of native output (W-2).
- **R15 `aria-checked` through `webRadioProps` (F-1, option (a)).** Web `webRadioProps(o)` returns exactly four keys: `tabIndex` (unchanged rule), `'aria-checked': o.index === o.selectedIndex` (a boolean; every option `false` when `selectedIndex` is −1), `dataSet` (unchanged), `onKeyDown` (unchanged). Return type gains `'aria-checked': boolean`. Native unchanged (shared frozen `NONE`). One helper and one spread carry the whole radio contract, so W-2 keeps one source, the S6 export-name pin (`web-app-source.test.ts` l.154) is unchanged and the verifier checks one spread per tile. Cost: one aligned edit of the S6 key-set pin `webProps.web.test.ts` l.71 (T10 item 5). Rejected: (b) a separate `webCheckedProps(checked)` export (a second spread per tile, a second export-name edit at l.154 and a second web value to keep in step with `selectedIndex`); inline `aria-checked` in `ChoiceTile` (Android would honour it: native output changes, and the WEB_ONLY rule test bans `aria-*` inline in non-`.web` files).
- **R16 `ChoiceTile` takes the radio options (F-2).** Exact interface:
  - `ChoiceTile.tsx`: `Props` gains one **required** prop `radio: Parameters<typeof webRadioProps>[0]` (doc comment: "Web keyboard and checked state for this option (14 S12, R15/R16); native ignores it."). The `Pressable` opening tag gets `{...webRadioProps(radio)}` appended after `style={[…]}` (last attribute). The "✓" glyph Text gets `{...webHiddenProps()}` appended after `accessibilityElementsHidden` (R12). One import line `import { webHiddenProps, webRadioProps } from '../lib/webProps';` directly after `import { colors, radius } from '../lib/theme';`. Nothing else changes (`accessibilityRole`, `accessibilityLabel`, `accessibilityState`, `disabled`, `onPress`, styles, text). Required, not optional: `ChoiceGroup` is its only caller (checked 24 Dec), so there is no conditional spread.
  - `ChoiceGroup.tsx`: `import { useId } from 'react';` merged into the existing `react` import (`forwardRef, useId, type ComponentRef`); no other import. In the component body, after `const row = …`: `const groupId = useId();` and `const selectedIndex = options.findIndex((o) => o.id === selectedId);` (−1 when `selectedId` is null or not in `options`). Each `<ChoiceTile>` gets one prop `radio={{ groupId, index: i, selectedIndex, count: options.length, onSelect: (j) => { if (!disabled) onSelect(options[j].id); } }}` with `options.map((o, i) => …)`. The `disabled` guard mirrors `ChoiceTile`'s own `onPress` guard (arrow keys never change a selection while the group is disabled, e.g. during Place order; the focus move alone is harmless). No other change (`accessibilityRole="radiogroup"`, `accessible`, label, hint, testIDs, layout unchanged).
  - Native output: `webRadioProps`/`webHiddenProps` return the shared frozen `{}`, `useId` and `findIndex` render nothing, so every native jest suite (`ChoiceGroup` users `OrderScreen`, `GuestVisitSheet`) stays green unedited; `GuestVisitSheet` (14-B staff) gets the same web keyboard behaviour for free.
- **R12 applied to the S12 files** (spec §3.12 "later steps"; R12_FILES already appended by the tester): `ConfirmCenterScreen.tsx` "i" Text (l.188) and `Spinner` (l.241), `CheckInBlocked.tsx` "i" Text (l.95), `OrderScreen.tsx` `Spinner` (l.498): `{...webHiddenProps()}` appended after `accessibilityElementsHidden` in each opening tag; one import line `import { webHiddenProps } from '../../lib/webProps';` directly after `import { colors, radius } from '../../lib/theme';` in each of the three files. `Spinner` is `ActivityIndicator` (RNW passes `aria-hidden` through). `BottomSheet` is not reached in the member check-in flow (not in R12_FILES; 14-B).
- **R17 Back after a placed order (F-3, confirmed).** Flow: `/` → `/checkin/<slug>` (push) → Order → accepted → `router.replace('/visit', { centerId, notice })`, so Back leaves `/visit` for `/`. On an in-app Back the wallet is still mounted: its focus effect (04 UX-AC-8, P-9) re-reads and clears any pending auto-open, so the wallet shows. If the browser instead restores `/` as a fresh page load (bfcache miss, reload), that load is an app start and 04 spec §9 opens the active visit's status screen on top of the wallet (Back → wallet). Both satisfy UX-AC-W9 ("home, not Order"; the status screen opened by §9 is part of home's start behaviour). Forward returns to `/visit`, which only reads `my_visits` (no POST); a `notice` flag in the restored URL may re-show a true fact about the member's own visit, which D-51 accepts (copy from the read, `placed` only when it equals the read's token). Entering `/checkin/<slug>` directly from `/c/<slug>` (console origin): Back from `/visit` leaves the web app for the landing page — not Order/Confirm, no write; accepted, not asserted. So the tester's reading stands: the test accepts the wallet or the status screen and fails on any Order/Confirm text, a `/checkin/…` URL or a second `member-checkin` POST. No code change.

### 3.14 14-B web rules (rulings R18–R26 and R42–R47b, 24 Dec; copied from `plan-14B.md` "Architect rulings R18–R30" and the B2/B3 orchestrator entries, wording only, 25 Dec (R30); owner default (standing instruction 22 Dec 23:09) unless marked; no new security or privacy risk)
`plan-14B.md` holds the full contracts. If this section and plan-14B differ, plan-14B wins. RNW 0.21.4 facts F-a..F-g are listed there. An RNW upgrade re-checks all of them (plan-14B Risk 4).
- **R18 No Screen Wake Lock in R1.1.** A hidden or sleeping page pauses polling and reads once on return (D-57). The counter laptop's power plan is a set-up step. No code, no test (§6.8).
- **R19 Counter tab bar keyboard.** New `webTabProps(o)` in `lib/webProps` (native: the shared frozen `{}`; web: `tabIndex`, `aria-selected`, `dataSet.wpTab`, `onKeyDown`). Left/Right wrap around, select at once and move focus. Space selects. Enter is left to RNW. `CounterTabBar.tsx` spreads it on each of its three tabs. Aligned edit of `web-app-source.test.ts` l.154 (T10 item 6).
- **R20 Radio groups.** `QueueFilter` uses `webRadioProps`, and arrows select. `StaffCenterChooser` rows use `webRadioProps` with a focus-only `onSelect`: arrows move focus, and only Enter or a click commits. `aria-checked` marks the current centre.
- **R21 Refresh and Sign out in a second header row.** `components/web/WebQueueBar.tsx` (native `null`) / `.web.tsx` sits directly after the Queue header. `s.header` is unchanged (W-1). Laptop budget: at 1366 × 768 CSS px and 100 % zoom, the header, bar, status line, filter, list heading and tab bar together take ≤ 384 px. The 600 px column is centred, and the tab bar sits inside the column at the bottom of the viewport.
- **R22 Queue Sign out.** `QueueScreen` gets the optional prop `onSignOut` and passes it only to `WebQueueBar`. `StaffHome` passes `index.tsx`'s solicited `signOut`. Nothing calls `signOutLocal` from the bar.
- **R23 Hidden counter lists.** New `webInertProps(hidden)` returns web `{ inert: true }` or `{}`, and native the shared frozen `{}`. No `aria-hidden` and no MutationObserver: RNW forwards `inert` (F-d). It is spread on the two list containers with the same expression as their `accessibilityElementsHidden`. Aligned edit of l.154 (T10 item 6).
- **R24 Glyph rule for 14-B files.** `R12_FILES` is appended (QueueScreen is not added). New append-only rules: `R12B_FILES` (a string literal `importantForAccessibility="no"` → `webHiddenProps()`), `R-INERT` (QueueScreen) and no inline `aria-selected=`/`inert=` in non-`.web` files.
- **R25 Page titles, option (a).** `index.tsx` stays the only title writer (R11 unchanged): `useWebTitle(userId ? webHomeTitle : null)`. `StaffHome` reports "Queue · Wellness Pass" or "Wellness Pass" through `onWebTitle`. `QueueScreen` calls no title hook.
- **R26 No `holdIdle`; a bare `click` counts as input.** `installIdle()` listens to `['pointerdown', 'keydown', 'touchstart', 'click']`. Every queue action starts from a user activation, and that activation restarts the 30-min clock. An action settles within `QUEUE_ACTION_TIMEOUT_MS` = 10 s, so it ends long before any sign-out. `lib/queue.ts` is not edited (§6.3, T6).
- **R42 More than one h1 on the staff Queue.** Accepted for R1.1 as a named exception to UX-AC-W4 "one h1", for the Queue only (amends §3.12 R10's staff note). Follow-up after R1.1 (owner 25 Dec): `webHeadingProps(2)` on the Queue list, section and loading headings, plus an "exactly one h1" case.
- **R43 Label-in-name on the Tea/Shake tabs.** Named axe exception `label-content-name-mismatch`, nodes `queue-tab-(tea|shake)` only, logged `[14-B B2 recorded exception]`. Follow-up after R1.1 (owner 25 Dec): one shared label that starts with the visible text.
- **R44 Role-less `aria-modal` on a sheet still animating in.** Named exception limited to `aria-allowed-attr` / `aria-modal` on a node with no role. Re-check F-f on any RNW upgrade.
- **R45 Dialog name.** `BottomSheet.tsx` passes `accessibilityLabel={title}` to its `<Modal>`. On web this becomes the dialog's `aria-label`. Native does not pass it on.
- **R46 Checked state on reason chips and the refund checkbox.** `ReasonPicker` chips spread `webRadioProps`. New `webCheckboxProps({ checked, onToggle })` (web: `aria-checked` plus a Space-only `onKeyDown`; native: the shared frozen `{}`) is spread on the `CancelSheet` refund checkbox through `toggleRefund`. The request path is untouched. Approved existing-test edit #2: l.154 lists exactly the 8 names (T10 item 6).
- **R47 / R47b Focus across stacked dialogs.** `useWebDialog.web.ts` only. A module-level stack of open dialogs. On close, `before` is restored only if it is still in the page and the stack is empty, or if `before` is inside the new top dialog. While a dialog is on top, focus that escapes it (`focusin` outside, or `focusout` to the body, checked next frame) goes back to the last focused element inside it, or to the title if that element is gone (R47b). The Tab trap and R35 are unchanged. Re-check F-g on any RNW upgrade. Known gap, R1.1 follow-up (owner 24 Dec): a keyboard press within ≈ 0.3 s of opening the cancel sheet from the token menu is lost.

## Hosting
### 4.1 Vercel project
- One **new Vercel project per environment** (owner decision O-1 (a), approved): `wellnesspass-app-dev`, `wellnesspass-app-staging`, `wellness-pass-app` (named after their domains; owner 23 Dec, created with the Vercel CLI). Framework preset: "Other" (no build on Vercel; deploys are prebuilt from CI).
- **No Git integration:** the projects are CLI-created and deploy only prebuilt from CI (`deploy.yml`, `vercel deploy --prebuilt`). If a project gets linked to the repo, disconnect it or set its Ignored Build Step to `exit 0`, so Vercel never builds a commit itself.
- **Domains (OD-1, owner 23 Dec 12:40: as proposed):** `wellnesspass-app-dev.vercel.app`, `wellnesspass-app-staging.vercel.app` and **`wellness-pass-app.vercel.app`** (prod). Each origin goes into that environment's `WEB_APP_ORIGINS` and `NEXT_PUBLIC_WP_WEB_APP_URL`.
- **Vercel Deployment Protection:** on for dev and staging, as for the console (hosted CI uses a bypass cookie scoped to the web-app origin, secret `VERCEL_WEB_APP_BYPASS`); off for prod. Preflights go to Supabase, not Vercel, so protection does not affect CORS.
- Vercel function region is irrelevant: static only, no server code.

### 4.2 Build and output
- **Root `package.json` scripts (new):**
  - `"build:web-app": "node scripts/web-app-build.ts"`. It sets `WP_WEB=1` and `EXPO_PUBLIC_WP_SCAN_HOOK=0`, runs `pnpm --filter @wp/mobile exec expo export -p web --output-dir dist-web --clear`, runs the AC-1 checks, then writes **`.vercel/output/`** (Build Output API v3): `static/` = the export, plus `config.json` with the routes in §4.3.
  - `"serve:web-app": "node scripts/web-app-serve.ts"`: a tiny Node `http` server that **listens on host `127.0.0.1`, port 8081** (defaults; `--port` overrides the port, the host is fixed) and reads `.vercel/output/config.json` and applies **the same headers and fallback** (CI and local only).
  - **One host everywhere (C-3, DEFAULT):** the local/CI web-app origin is exactly `http://127.0.0.1:8081`: the serve bind, the pw-web `baseURL` default and `webServer.url`, and the console `web e2e` job's `NEXT_PUBLIC_WP_WEB_APP_URL`. `localhost` is not used: Node ≥ 17 may resolve it to `::1` first, which a `127.0.0.1` bind does not answer, and a `localhost` page would be a different origin from the CORS list. `http://127.0.0.1` is a secure context, so `crypto.randomUUID` and `navigator.locks` work; the page and the local Supabase (`127.0.0.1:54321`) differ by port, so every function call stays cross-origin and the browser still exercises CORS.
- **Lint and git hygiene:** add `'**/dist-web/**'`, `'**/.vercel/**'` and `'scripts/web-app/static/**'` to the `ignores` of `eslint.config.mjs`, and `dist-web/` and `.vercel/` to `.gitignore` (build outputs; the watchdog is browser ES5 with DOM globals).

### 4.2a Start-up watchdog and `<noscript>` (C-2, DEFAULT: external file, no hash)
Decision: keep a watchdog, as a **same-origin external classic script**, covered by `script-src 'self'` (no hash, no `'unsafe-inline'`). Dropping it was rejected: Expo's `output: single` `index.html` is an empty root plus `<script src>` bundle tags (P6), so a failed or unsupported bundle leaves a blank white page with no message (UX-AC-W12 needs one). A CSP hash was rejected: it ties the CSP to the exact inline bytes, so any copy edit silently breaks the page or the test.
- **Source:** `scripts/web-app/static/wp-watchdog.js` (new, plain ES5, no module syntax, no `eval`, no `innerHTML`; < 2 KB). `web-app-build.ts` copies it to `static/wp-watchdog.js` and post-processes the exported `index.html`:
  - inserts `<script src="/wp-watchdog.js"></script>` as the **first** element of `<head>` (classic, not `defer`/`async`/`module`, so it runs before the bundle tags);
  - **replaces Expo's own `<noscript>`** (A1: the export already carries `<noscript> You need to enable JavaScript to run this app. </noscript>` in `<body>`; ruling R4): removes every existing `<noscript>…</noscript>` element from `index.html`, then inserts `<noscript>Turn on JavaScript to use Wellness Pass.</noscript>` (ux copy) as the first child of `<body>`. Result: **exactly one** `<noscript>` in the output, with the ux text (Expo's English is not ux copy, and two messages would show together with JavaScript off);
  - nothing else in `index.html` changes; `checkExport` refuses an `index.html` with any `<script>` lacking `src`, with a `<noscript>` count other than 1, or whose `<noscript>` text is not the ux string.
- **Behaviour:**
  1. On run, feature check: `window.crypto && crypto.randomUUID`, `window.AbortController`, `window.BroadcastChannel`, `navigator.locks`, `window.localStorage` *existence* (access may throw; a throwing storage is the app's "storage blocked" screen, not this one). Any missing → **at once, synchronously when the script runs, set `window.__wpUnsupported = true`** (ruling R7), then show the fallback (on `DOMContentLoaded`; at once if the document is already past `loading`); no 20 s timer is started. When every feature is present (or the check itself throws), `__wpUnsupported` is never written. The fallback in this branch is **final**: the app may still boot (its bundle does not need these features at start; tester S9, F-1), and it then leaves the fallback in place (App side below).
  2. Otherwise, on window `load` start a 20 s timer (from `load`, not navigation start, so a slow 4G download of the bundle never triggers it). When it fires, if `window.__wpBooted !== true`, show the fallback.
  3. **Fallback:** a `<div id="wp-fallback" data-testid="unsupported-browser" role="alert">` built with `createElement`/`textContent` (inline `style` attribute only, allowed by `style-src 'unsafe-inline'`), with the ux h1 and body copy as fixed strings, appended to `<body>`; the app root is hidden (`style.display='none'`).
- **App side:** `installWebPlatform()` (§3.5) sets `window.__wpBooted = true` first. If `window.__wpUnsupported === true` it leaves `#wp-fallback` and the hidden root exactly as they are (a missing feature is final, R7); otherwise it removes `#wp-fallback` and un-hides the root if they exist (a late boot wins over the **timer** fallback only). Only the strict value `true` counts, as for `__wpBooted`.
- **Ruling R7 (23 Dec, tester S9 F-1; owner default (standing instruction 22 Dec 23:09), no new security or privacy risk).** Contract chosen: a flag the watchdog sets, honoured by the boot. Rejected: (b) stop the bundle from executing (the watchdog runs before the bundle tags but under `script-src 'self'` cannot cancel them short of DOM surgery on `<script>` elements, which is brittle); (c) drop "late boot wins" altogether (a slow but supported device that boots 21 s after `load` would then stay on the fallback). Accepted: on an unsupported browser the hidden app still runs (renders under `display:none`; with no visible control it takes no user action, so it makes no write; a stored session may still poll reads until the tab closes); the user sees only the fallback.
- **Caching:** `/wp-watchdog.js` is not hashed, so it is `Cache-Control: no-cache` (route in §4.3).
- Copy lives in this file and in `index.html`, not in RN components; the designer owns the strings (ux §3) and the builder copies them exactly.
- **Script guards:** both scripts read no secrets.
  - `web-app-build.ts` takes the public `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` (publishable key on staging/prod, D-67), `EXPO_PUBLIC_SENTRY_DSN` and `EXPO_PUBLIC_WP_ENV` from the environment.
  - Refusals (AC-1): a URL that is not a Supabase/local origin, a key that starts with `sb_secret_` (`checkEnv`: prefix rule, unchanged), or a JWT key whose payload `role` is `service_role`.
  - **Secret scan of the output (`checkExport`, ruling R6):** every text file (`.js .mjs .html .json .map .css .txt .svg`) is searched with `/sb_secret_[A-Za-z0-9_-]{8,}/`; any match refuses, with a reason naming the file and `sb_secret_`, never the match. The bare prefix literal (supabase-js `isNewApiKey`: `startsWith("sb_secret_")`, quoted with `"`, `'` or a backtick depending on the build) and doc text such as `sb_secret_…` do not match and pass. No exemption list, no dependency patch.
- Output is deterministic for the same commit and env. The CSP is computed from `EXPO_PUBLIC_SUPABASE_URL` at build time, so each environment gets its own exact `connect-src`.

### 4.3 Routes (`config.json`, in this order)
1. `{ src: '^/_expo/static/(.*)$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true }`
2. `{ src: '^/(.*)$', headers: <security headers §4.4>, continue: true }`
3. `{ handle: 'filesystem' }`
4. `{ src: '^/_expo/.*$', status: 404 }` (a missing hashed file never becomes HTML)
5. `{ src: '^/(.*)$', dest: '/index.html', headers: { 'Cache-Control': 'no-cache' } }` (SPA fallback; `index.html` itself also gets `no-cache` through a route `{ src: '^/(index\\.html)?$', headers: { 'Cache-Control': 'no-cache' }, continue: true }` placed before 3, and `/wp-watchdog.js` through `{ src: '^/wp-watchdog\\.js$', headers: { 'Cache-Control': 'no-cache' }, continue: true }` placed right after it, also before 3 (C-2))

`favicon.ico`: `public, max-age=3600`. `metadata.json` is deleted from the output (not needed).

### 4.4 Security headers (exact; `<SUPABASE>` = `EXPO_PUBLIC_SUPABASE_URL` origin)
```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src <SUPABASE> https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; worker-src 'none'; upgrade-insecure-requests
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()
Strict-Transport-Security: max-age=63072000; includeSubDomains
Cross-Origin-Opener-Policy: same-origin
```
- On the local CI server, `upgrade-insecure-requests` and HSTS are omitted (the stack is `http://127.0.0.1`). The build script emits both only for `https` Supabase URLs.
- **`script-src 'self'`**, with no `'unsafe-inline'`, no hash and no `'unsafe-eval'`: the export has no inline script [Evidence: P6 `index.html`], the watchdog is the external `/wp-watchdog.js` (§4.2a), and no `eval` runs in browsers (P7). Async route chunks load as same-origin `<script src>`.
- **`style-src 'unsafe-inline'`:** needed for the inline `<style id="expo-reset">` and RNW's runtime stylesheet [Evidence: P6; RNW behaviour Likely]. Risk is low because scripts stay strict; the console uses the same. Later tightening: a `'sha256-…'` hash of `expo-reset` once A1 proves RNW needs no inline `<style>` text.
- **`connect-src`** has no `'self'`, because no same-origin fetch is needed after §3.4.
- **Sentry:** one listed ingest host family, the same as the console. Event payloads are scrubbed (§3.7).
- No Trusted Types in R1.1 (later item; RNW compatibility is unproven).

### 4.5 Deploy order (`deploy.yml`; per environment)
0. **Web-app precheck (new, first step of the deploy job, C-4):** on every hosted target (dev, staging, prod) the job fails, before `db push` or any other change, if `vars.WEB_APP_ORIGIN` is empty or not `https://` (same regex as `parseOrigins`), or `secrets.VERCEL_WEB_APP_PROJECT_ID` is empty; for dev/staging also `secrets.VERCEL_WEB_APP_BYPASS`. Fixed message `web-app config missing for <target>` (names the missing variable, never a value). So a deploy of a main holding 14-A either has everything the web app, CORS and the smoke rows need, or changes nothing.
1. `db push` (nothing new).
2. Functions: the four wrapped functions redeploy with `--no-verify-jwt` (unchanged command lines).
3. **`supabase secrets set WEB_APP_ORIGINS="$WEB_APP_ORIGIN"`** (new; from `vars.WEB_APP_ORIGIN`, https only).
4. Seeds (non-prod).
5. Console web (Vercel, gains `NEXT_PUBLIC_WP_WEB_APP_URL` from `vars.WEB_APP_ORIGIN`).
6. **Web app (new step):** `pnpm build:web-app` with the environment's public `EXPO_PUBLIC_*` values, then `vercel deploy --prebuilt` into `secrets.VERCEL_WEB_APP_PROJECT_ID` (prod with `--prod`).
7. EAS (unchanged).

The web app deploys after functions and the secret, so a new web-app build never meets a function without its origin. Prod deploys only from main, behind the `prod` environment reviewer, as today.

**New GitHub environment config (owner sets per environment):**
- `vars.WEB_APP_ORIGIN`;
- `secrets.VERCEL_WEB_APP_PROJECT_ID`;
- for dev/staging, `secrets.VERCEL_WEB_APP_BYPASS`;
- the existing `vars.SUPABASE_URL`, the publishable/anon key and the Sentry DSN are reused.

**Prod prerequisite (C-4; release checklist and deploy order):** before the **first prod deploy of a main that holds 14-A**, the owner creates the prod web-app Vercel project (`wellness-pass-app`, protection off, OD-1) and sets, on the GitHub `prod` environment, `vars.WEB_APP_ORIGIN=https://wellness-pass-app.vercel.app` and `secrets.VERCEL_WEB_APP_PROJECT_ID`. dev must have its own set before 14-A merges (the merge deploys dev), staging before the R1.1 staging deploy. Step 0 enforces all three.
- **Timing:** R1 prod has not been deployed (roadmap: prod stays as it is until R1.1 passes its gate) and ships with R1.1, so in the planned order the first prod deploy already holds 14-A and the prerequisite sits in the R1.1 release checklist.
- **Other paths that would deploy prod earlier:** only one exists, a manual `deploy.yml` dispatch with target `prod`, which runs only on `refs/heads/main` (HEAD at dispatch) and needs the owner as the `prod` environment reviewer. There is no push-triggered prod deploy and no way to dispatch an older main SHA. So: an owner-dispatched prod deploy *before* 14-A merges deploys pre-14-A code and is unaffected (and its smoke run predates the new rows); any prod dispatch *after* 14-A merges (an R1 go-live, a hotfix) needs the prerequisite, and step 0 stops it cleanly if it is missing. `regression.yml` prod smoke is read-only and does not deploy; run against a prod that was last deployed before 14-A it would fail the new rows, which is correct (smoke follows a deploy).

**Secret scope in the deploy job (ruling R39, 24 Dec; verifier S13 N-1):** the deploy job-level `env:` holds only `TARGET` and `PROJECT_REF`. `SUPABASE_ACCESS_TOKEN` is in the step env of exactly the steps that run the `supabase` CLI ("Database migrations + Edge Functions", "Web-app origin for the functions (CORS)"); `SUPABASE_DB_PASSWORD` only in "Database migrations + Edge Functions"; `PIN_LOGIN_FORWARD_SECRET` only in that step and "Web (Vercel)". So `pnpm build:web-app` and the EAS steps never see them. Backstop in the build: `scripts/web-app-build.ts` `BUILD_FORBIDDEN_ENV = ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD', 'PIN_LOGIN_FORWARD_SECRET', 'SUPABASE_SERVICE_ROLE_KEY', 'VERCEL_TOKEN']`; `checkExport(dir, env = {})` refuses any text file holding the exact value (length ≥ 8) of a listed variable, reason `<file>: contains the value of <NAME>` (never the value); `main()` passes `process.env`, so `VERCEL_TOKEN`, which the web-app step must hold for `vercel deploy`, is covered too. Rejected: `env -u` on the build (list grows with each job secret, EAS steps keep them), splitting the web-app step (S13-pinned env, L-1). **Prebuilt deploy (R40):** `vercel deploy --prebuilt` runs from the repo root with `.vercel/output` and the env-linked project (`VERCEL_ORG_ID`/`VERCEL_PROJECT_ID`, console `project.json` removed); each web-app Vercel project must have **no Root Directory** (owner check per environment: dev before the 14-A merge, staging/prod in the R1.1 checklist); the first dev deploy log (plan S21) is the proof.

### 4.6 Rollback
- Web app: Vercel "promote previous deployment" (static, instant).
- CORS: set `WEB_APP_ORIGINS` to empty (`supabase secrets set`), which restores today's no-CORS behaviour without a redeploy [Likely: secrets reach new workers on the next cold start; a redeploy forces it].
- No data to roll back.

## Security
### 6.1 XSS surface and CSP
- **Rendering:** React Native `Text` renders text only (React escapes). The tester adds a scripts test: no `dangerouslySetInnerHTML`, `innerHTML`, `eval(` or `new Function(` in `apps/mobile/src` [Evidence: grep today finds none]. Route params are never rendered (D-51).
- **Script sources:** only same-origin hashed bundles (CSP `script-src 'self'`). No third-party script tags; Sentry is bundled. No inline scripts, so an injected `<script>` or `on*` attribute cannot run.
- **Residual vectors:** a compromised npm dependency in the bundle (lockfile pinned, reviewed on change), a browser extension, or a compromised Vercel/GitHub account. Any of them can read localStorage. This is the risk the owner accepted with O-3 (a).
- **CORS reach:** only the exact web-app origin can read function responses. Any script running on that origin can call the four functions with the user's token. This is the owner-accepted O-2 (a) risk, bounded by the per-actor limits, SQL authZ and audit (D-22).

### 6.2 Token handling
- `pin-login`/`pin-change` return tokens in the JSON body. `auth.ts` passes them straight to `setSession`; they are never logged, put in a URL or rendered.
- localStorage holds the access token (≤ 1 h) and the refresh token. D-34 makes every access token die with its session at once on sign-out, PIN reset or PIN change.
- No cookies on the web-app origin. `form-action 'none'` plus no `<form>` element means a PIN is never submitted as a GET query. RNW `TextInput` is not in a form [Likely; the tester asserts no `form` element on the sign-in screen].

### 6.3 Shared counter device idle timeout
- **Decided (OD-2, owner 23 Dec 12:40):** `IDLE_SIGN_OUT_MS = 30 min` for accounts with a `staff`, `center_admin` or `platform_admin` role (from `my_role_assignments`, already read; "staff/admins"), and **no idle sign-out for member-only accounts** (own phone). Options (b) and (c) below were not chosen.
  - Reason: staff wait between peaks; 15 min would force a PIN entry at most peak starts, while 30 min still clears a tablet left unattended after a shift.
  - Option (b): 30 min for everyone (members then sign in again at nearly every visit).
  - Option (c): 15 min for staff (stricter, more PIN entries).
- **Mechanism (web only, `webPlatform.web.ts`):**
  - `pointerdown`, `keydown`, `touchstart` and `click` (passive, capture; `click` from 14-B R26, §3.14) write `wp_last_input_at` (epoch ms) to localStorage at most once per 15 s. Other tabs see it through the `storage` event, so the timer is shared across tabs of the origin.
  - A check runs every 30 s and on `visibilitychange` → visible. If a session exists, the role qualifies and `now − last_input ≥ IDLE_SIGN_OUT_MS`, it calls `signOutLocal()`.
  - Polling does not count as input.
  - A hidden tab that becomes visible after the limit signs out before any poll runs: the check runs on the visibility event first.
- **Sign out (visible):** every signed-in web screen shows Sign out (designer places it). It calls the existing `signOutLocal()` (`scope: 'local'`; architecture Auth & permissions, "Sign-outs use scope: 'local'"). This deletes this session server-side (D-34: its tokens stop working at once), clears localStorage, and other tabs drop their session [Likely: auth-js broadcasts `SIGNED_OUT` across tabs]. Offline sign-out clears locally; the server session then lives until its refresh token is used or expires (accepted; same as Android).
- **Other tabs and routes after a sign-out (S15 rulings R31–R34, 24 Dec; owner default (standing instruction 22 Dec 23:09), no new security or privacy risk):**
  - **R31:** every route outside Index that shows account data follows a session-user change through `useWebSessionGuard` (§5).
  - **R32 shared reason:** `webPlatform.web.ts` records the reason of every app-started sign-out in localStorage key `wp_sign_out_reason` = `JSON.stringify({ r: 'idle' | 'user', at: Date.now() })`, exactly these two keys (no user id, no token). Writes in try/catch (blocked storage ignored): `noteUserSignOut()` writes `'user'`; the idle sign-out in `check()` writes `'idle'` right after `reason = 'idle'`. In the `SIGNED_OUT` branch, before the S10 heuristic: if `reason === null` and the record parses with `r ∈ {'idle','user'}` and `0 ≤ Date.now() − at ≤ 10 000`, `reason = r`; otherwise the S10 heuristic is unchanged and a malformed, stale or future record is ignored. `index.tsx` `signOut` calls `noteUserSignOut()` right before `await signOutLocal()` (wallet header, staff chooser, loading screen); the `OrderScreen` 401 sign-out is not marked (it stays "access changed"). Copy: other tabs show **no** line after a user-chosen sign-out (Index already maps `'user'` to no line).
  - **R33 refresh takeover:** auth-js 2.119.2 `startAutoRefresh()` first removes its own visibility callback, and our `onVisibility` stops the `visibilitychange` event (`stopImmediatePropagation`) when it signs out, so auth-js's ticker (stopped while hidden) never restarts. `let refreshOwned = false;` becomes true in `onVisibility` when `check()` returned true and the event was stopped. Then: `SIGNED_IN` while `document.visibilityState === 'visible'` → `void deps.supabase.auth.startAutoRefresh().catch(() => undefined)`; in `onVisibility` with `refreshOwned && sessionUserId`, hidden → `void stopAutoRefresh().catch(…)`, visible and `check()` false → `void startAutoRefresh().catch(…)` (the early return on non-visible becomes a branch; the visible sign-out path is unchanged). Without a stopped event nothing changes and auth-js stays in charge.
  - **R34 future last-input:** `storedLastInput()` returns `0` when `v > Date.now()` (besides non-finite and ≤ 0); `onStorage` ignores `v > Date.now()`; in-memory `lastInput` only takes real input times or values that pass these checks. Not clamped (a clamp re-read every 30 s defers the sign-out indefinitely). Residual: a backwards clock step briefly makes honest values look future; the watcher falls back to in-memory input, delay ≈ the step (accepted, not new).
  - **R35 Escape once:** react-native-web 0.21.4 `ModalContent` closes on keyup Escape, `useWebDialog.web.ts` on keydown; `useWebDialog.web.ts` (only) calls `e.stopPropagation?.()` and sets `swallowKeyUp = true` when it handles Escape; while open a document **capture** `keyup` listener swallows the matching Escape keyup once; on cleanup with `swallowKeyUp` still true a one-shot capture listener swallows the first Escape keyup and removes itself then or after 1000 ms; other keys and an unmatched Escape keyup pass. Native `useWebDialog.ts` and `BottomSheet.tsx` unchanged.

### 6.4 Logs and PII
- No new log lines in the functions except the fixed `cors: ignored invalid origin entry` (D-32).
- Vercel request logs hold only paths (`/checkin/<slug>`, `/visit?notice=…&placed=<n>`): no phone, name or PIN, since sign-in is a POST to Supabase.
- Sentry on web is scrubbed and drops DOM and console breadcrumbs (§3.7).
- Playwright traces and screenshots use fixtures only. The hosted web-app runs use pool members (`+91 90000 6xxxx–9xxxx`), never fixture wallets.
- `Referrer-Policy: no-referrer` keeps paths out of third-party logs.

### 6.5 Clickjacking
`frame-ancestors 'none'` plus `X-Frame-Options: DENY` (older engines). `Cross-Origin-Opener-Policy: same-origin`.

### 6.6 Autofill on shared tablets
- PIN fields render as `type=password`. On web, PIN inputs set `autoComplete="new-password"` (the value browsers respect best for "do not fill a saved password") and phone inputs set `autoComplete="off"`. Browsers would otherwise offer a staff member's saved PIN, or list earlier phones on a shared tablet.
- Residual: browsers may ignore `off` for password fields, so the designer's sign-out guidance matters.
- **Native is unchanged** (the props go in through `Platform.OS === 'web'` only in the sign-in components, a 14-A file listed below).

### 6.7 Safari storage expiry
Safari (ITP) deletes script-written storage after 7 days without a visit to the site [Likely]. Effect: a member who stays away > 7 days signs in again. This is a UX cost, not a security issue; noted for the designer.

### 6.8 Screen wake (14-B; decided R18, §3.14)
If the counter laptop (OD-5) sleeps, the page is hidden and polling pauses (correct, D-57). R1.1 uses no Screen Wake Lock (R18). The laptop's power plan is a set-up step instead (display and sleep off while plugged in). This has no security impact.

## Existing code affected
| Area | File | Change |
|---|---|---|
| Functions | `_shared/cors.ts` (new), `_shared/http.ts` (comment only), `pin-login/index.ts`, `pin-change/index.ts`, `member-checkin/index.ts` (+ header comment "No CORS…"), `queue-action/index.ts` (+ header comment) | `Deno.serve(withCors(handler))` |
| Functions config | `supabase/functions/ci.env` | `WEB_APP_ORIGINS=` (empty; A1-dup, ruling R1) |
| Mobile bundler | `apps/mobile/metro.config.js` | web-only `expo-camera` → empty resolver block (§3.6, ruling R2); `scan.tsx` unchanged |
| Mobile | `app.json` (delete `platforms` only), `app.config.ts`, `package.json` (2 deps), `src/app/_layout.tsx` (1 import + 1 call) | §3.9, §3.5 |
| Mobile new | `src/lib/secureStorage.web.ts`, `useOnline.web.ts`, `webPlatform.ts`, `webPlatform.web.ts`, `sentry.web.ts`, `useWebRefocus.ts`/`useWebRefocus.web.ts` (R9), `src/app/scan.web.tsx` | §3, §3.11 |
| Mobile (designer-dependent) | `SignInScreen.tsx`/`SetPinScreen.tsx` (web-only autofill props; `SignInScreen` also the R9 PIN ref, error counter and `useWebRefocus` call), Sign out placement, signed-out `/checkin/<slug>` | §2.5, §6.6 |
| Mobile (S11 rulings R10–R14, §3.12) | `webProps.ts`/`.web.ts` (+ `webHeadingProps`, `webHiddenProps`), `useWebTitle.ts`/`.web.ts` (`string \| null`, focus-aware), `app/index.tsx`, `app/visit.tsx`, `app/scan.web.tsx`, `NotFoundScreen.tsx`, `MemberWallet.tsx`, `CenterSwitcher.tsx`, `VisitStatusScreen.tsx`, `SignInScreen.tsx`, `SetPinScreen.tsx`, `StatusBadge.tsx`, `OfflineBanner.tsx`, `ErrorLine.tsx`, `ActiveVisitRow.tsx`, `OrderStatePill.tsx` | spreads and titles only; native output unchanged |
| Mobile (S15 rulings R31–R36, §5, §6.3) | `lib/useWebSessionGuard.ts`/`.web.ts` (new), `app/visit.tsx` (guard + `gone`), `app/checkin/[slug].tsx` (guard + two `key={userId}`), `app/index.tsx` (mount idle-reason line + `noteUserSignOut()` in `signOut`), `lib/webPlatform.web.ts` (R32 reason record, R33 refresh takeover, R34 future last-input), `lib/useWebDialog.web.ts` (R35 Escape keyup swallow), `app/scan.web.tsx` (R36 `accessibilityRole="button"`) | native output unchanged (empty hook, native no-ops, `.web` files) |
| CI + build (ruling R39) | `.github/workflows/deploy.yml` (three job-level secrets moved to their step envs), `scripts/web-app-build.ts` (`BUILD_FORBIDDEN_ENV`, `checkExport(dir, env)` value scan) | §4.5 |
| Console | `apps/web/app/c/[slug]/page.tsx` | link (AC-9) |
| Scripts | `scripts/web-app-build.ts`, `scripts/web-app-serve.ts`, `scripts/web-app/static/wp-watchdog.js` (new), root `package.json` (2 scripts) | §4.2, §4.2a |
| Repo config | `eslint.config.mjs` (3 ignore globs), `.gitignore` (`dist-web/`, `.vercel/`) | §4.2 |
| CI | `.github/workflows/ci.yml` (job `web-app e2e`), `deploy.yml` (secret + web-app step), `regression.yml` (hosted web-app subset) | §4.5, Test strategy |
| Lockfile | `pnpm-lock.yaml` | 2 deps |

**Existing tests that stay green unedited (checked):**
- `mobile-native-unchanged.test.sh` (P2/P4);
- `checkin-landing.spec.ts` (additive link);
- `smoke.spec.ts` and function tests "no CORS header" (no `Origin` sent);
- `eas-scan-hook.test.sh` (no eas.json change);
- jest suites (native files untouched).

**Existing tests needing owner-approved edits (L-1, Test strategy T10):** two, both pending owner approval at the spec gate (plus T10 item 4, the S11 ruling's aligned edit of the `web-app-source.test.ts` l.154 export-name pin, owner default 24 Dec):
1. `apps/web/lib/landing-no-db.test.ts:47`: allow exactly `process.env.NEXT_PUBLIC_WP_WEB_APP_URL` (every other `process.env` stays forbidden). Needed by §4.
2. `apps/web/playwright.config.ts:44`: add `testIgnore: /\/web-app\//` to the `chromium` project (additive), or the zero-edit alternative `*.wa.ts`.
The `/c` sentence edits are no longer needed (OD-4 keeps both sentences). The A1 fallback needs no existing-test edit.

## Backward compatibility
- **APK:**
  - Native side unchanged (guard green, same fingerprint).
  - JS bundle changes trivially (P11) and ships by EAS Update on runtime 1.1.0.
  - Function responses to requests without an `Origin` (the APK sends none) are byte-identical to today's: `Access-Control-Allow-Origin` and `Vary: Origin` are set only for an allowed origin (AC-3). Function responses are never cached (POST), so omitting `Vary` elsewhere is safe.
  - Scan hook (D-50), channels and `QR_HOSTS` unchanged.
- **Console:** unchanged except the `/c/<slug>` link: routes, cookies, CSP, `proxy.ts` and `console-admin` (no CORS) stay as they are.
- **TV:** unchanged (D-60/D-61).
- **Database:** unchanged.
- **Mixed versions:**
  - An old web-app build against new functions: fine.
  - A new web-app build deployed before its origin is in `WEB_APP_ORIGINS` fails closed (CORS error = "couldn't connect"). The deploy order prevents it.

## Proposed architecture changes (for architecture.md; applied in 14's `arch:` commit once 11-A releases the architecture lock and the owner approves; **not now**)
1. **D-01 amended:** member and staff flows also ship as a **web app**: the same Expo Router code, `expo export -p web`, a separate Vercel project per environment. The Android APK is unchanged. iOS native and stores stay out.
2. **D-71 (new) Web app:**
   - (a) hosting and headers via the Build Output API, as in §4;
   - (b) CORS only on `pin-login`, `pin-change`, `member-checkin` and `queue-action`, for the exact origins in `WEB_APP_ORIGINS` (fail closed, no credentials, preflight before any I/O); `console-admin` stays CORS-free;
   - (c) browser session in localStorage, `detectSessionInUrl:false`, CSP `script-src 'self'` (no inline script; start-up watchdog as the external `/wp-watchdog.js`), idle sign-out after 30 min for staff/center_admin/platform_admin accounts and none for member-only accounts (OD-2), visible local sign-out;
   - (d) platform code only in `.web` siblings, plus the `_layout.tsx` hook;
   - (e) `WP_WEB=1` only on the web-app build, `platforms` set in `app.config.ts`, and no `apps/mobile` scripts (fingerprint);
   - (f) no camera on web in R1.1 (`/scan` on web = a static "no camera in the browser" screen), and `/c/<slug>` links to the web app's `/checkin/<slug>`;
   - (h) `deploy.yml` step 0 refuses a hosted deploy without the web-app config (C-4); local/CI origin `http://127.0.0.1:8081` (C-3);
   - (g) tests per the D-07 analogue below.
   - Accepted risks: O-2, O-3 (owner 23 Dec) and the risks below.
3. **Stack → apps/mobile:**
   - storage per platform (SecureStore / localStorage);
   - online state on web = `navigator.onLine`;
   - announcements on web via a live region;
   - idempotency keys on web = `crypto.randomUUID` through `expo` `uuid.v4()` (D-48 unchanged);
   - `timedFetch` unchanged on web (D-53).
4. **Stack → Backend:** "no CORS" on `member-checkin`/`queue-action` becomes "CORS for `WEB_APP_ORIGINS` only (D-71)". The same note goes on `pin-login`/`pin-change`.
5. **Auth & permissions:** browser sessions are in localStorage (no cookies on the web-app origin). The "Web role is checked before any session cookie is written" sentence stays console-only.
6. **D-47 amended:** `/c/<slug>` may show one link to `<web-app origin>/checkin/<slug>`. It is still static, with no read and identical text for every slug.
7. **D-51 amended:** on web every route is a URL. The post-sign-in return target is only `/checkin/<valid slug>`. `wellnesspass://` does not apply.
8. **D-57:** applies to the web app through page visibility. The TV's ignore-`onLine` rule stays TV-only.
9. **Environments table:** a "Web app" column (dev/staging/prod origins, Vercel projects, protection on dev/staging).
10. **Deploy order** gains `WEB_APP_ORIGINS` after functions, and the web app after the console.
11. **Release & regression policy:**
    - (1) PR job `web-app e2e` (D-07 analogue below);
    - (3c) release checklist from 14: the staff queue flow on the pilot tablet's real browser (intent metric 1) and on one Android phone in Chrome, the web check-in stopwatch (≥ 10 samples), Sign out and idle sign-out on a shared tablet;
    - prod smoke rows from API §1;
    - (3) release prerequisite: the prod web-app project and `vars.WEB_APP_ORIGIN` / `secrets.VERCEL_WEB_APP_PROJECT_ID` exist before the first prod deploy of a main holding 14-A (§4.5).
12. **Sentry:** `wp-mobile` also receives web events (`dist: web`; DOM and console breadcrumbs off).
13. **Test paths:** unchanged if the web-app Playwright specs live under `apps/web/e2e/web-app/**` (recommended); a new location would need adding.

## Risks
| # | Risk | Likelihood / impact | Control |
|---|---|---|---|
| R-1 | The local gateway's CORS collides with the function's (duplicate ACAO), so CI browser tests fail | **Occurred locally (A1-dup)** / handled | `ci.env` empty; function CORS proven by Deno unit tests + hosted dispatch/nightly/staging with provenance markers (API §1). Residual: hosted gateway also forcing `*` — Low (evidence run 51218631159) / high (undoes O-2); stop condition at S21 |
| R-2 | `@sentry/react-native` misbehaves on web | Medium / low | A1; fallback `@sentry/react` in `sentry.web.ts` only |
| R-3 | Camera code enters the web bundle | **Occurred (A1-scan-fail: native chunk emitted, never loaded)** / low | Web-only Metro `expo-camera` stub (§3.6, R2); `checkExport` + `build-output.spec` refuse `getUserMedia` in any chunk |
| R-4 | XSS on the web-app origin steals the refresh token or drives the four functions | Low / high | Owner-accepted (O-2, O-3); strict `script-src`, no HTML sinks (scripts test), D-34 revocation, per-actor limits, SQL authZ, audit |
| R-5 | Shared tablet left signed in | Medium / medium | Idle sign-out (OD-2), visible Sign out, autofill off; owner-accepted residual |
| R-6 | `WP_WEB` leaks into an Android/EAS build env, so the fingerprint changes and the APK builds with web in `platforms` | Low / medium (guard fails loudly) | Scripts test pins where `WP_WEB` may appear; guard check 3 |
| R-7 | Safari ITP 7-day storage expiry forces re-sign-in | Likely / low | Accepted UX cost; designer note |
| R-8 | Real iPad Safari differs from Playwright WebKit (Linux) | Medium / medium | Manual check at the staging gate on the counter laptop plus one second browser engine (OD-5 decided 23 Dec 21:50: counter device = laptop) |
| R-9 | Lockfile change causes one cold E2E APK build (+~15 min once) | Certain / low | Expected; note in the PR |
| R-10 | First-load size on slow 4G pushes check-in toward 60 s | Low / medium | Bundle budget gate (≤ 900 KB gz), immutable caching, stopwatch |
| R-11 | Egress and reads grow with web staff tabs left open | Low / low | D-57 pause on hidden; idle sign-out stops polling; egress check at release |
| R-12 | CSP `style-src 'unsafe-inline'` allows CSS injection | Low / low | No HTML sinks; scripts strict; hash later |
| R-13 | A secret key reaches the web bundle in a form the output scan (`/sb_secret_[A-Za-z0-9_-]{8,}/`, R6) misses: split across string pieces, or a key format with a character outside `[A-Za-z0-9_-]` in its first 8 characters | Very low / high | Primary control is upstream: no secret is in the build env (deploy passes public values only) and `checkEnv` refuses any `EXPO_PUBLIC_SUPABASE_ANON_KEY` starting with `sb_secret_` before the export; a JS bundle inlines an env value as one contiguous literal; the old substring rule missed a split key too. If Supabase changes its key alphabet, widen the class (spec + test change) |
| R-14 | (R37) A supabase-js/functions-js upgrade, or setting `tracePropagation`/`global.headers` on the client, makes `invoke` send a header not in `CORS_ALLOW_HEADERS`; the browser preflight then fails, on hosted targets only (the CI Kong answers `*` itself, so PR CI cannot catch it) | Low / high (web check-in and sign-in fail closed) | `CORS_ALLOW_HEADERS` kept exact (§1); release/dependency-bump checklist row (plan S22): compare the headers `invoke` sends with `CORS_ALLOW_HEADERS` on every such change; proof = the hosted `cors-functions` run (S21) and staging |
| R-15 | (R31) A route outside Index keeps showing a previous user's account data after a sign-out or a user change in another tab | Occurred (reviewer S15 I-1) / medium (privacy on shared devices) | `useWebSessionGuard` on `/visit` and `/checkin/<slug>` (§5); rule for 14-B routes; pw `signout-routes.spec.ts` |

## Out of scope
Everything in the intent's out-of-scope list (iOS native, store listings, PWA/offline/service worker, push, tablet redesign, admin features, iOS vibration fallback). Also out: camera on web, a same-origin proxy, Trusted Types and per-platform analytics columns.

## Owner decisions
**Decided (owner 23 Dec 12:40):**
- **OD-1 Web-app domains: as proposed.** `wellnesspass-app-dev.vercel.app`, `wellnesspass-app-staging.vercel.app` (both behind Vercel protection) and `wellness-pass-app.vercel.app` (prod, no protection). Applied in §1 (origin table) and §4.1.
- **OD-2 Idle sign-out: 30 min for staff/admins, never for members.** Applied in §6.3 (roles `staff`, `center_admin`, `platform_admin`).
- **OD-3 `app.json` edit: approved.** Delete exactly `"platforms": ["android"]` (moved to `app.config.ts`, §3.9); nothing else in `app.json` may change (pinned by `app-json-14.json`, T4). The verifier's mobile checklist line "no app.json change (AC-28)" has this one approved exception for 14-A.
- **OD-4 `/c/<slug>`: add the link, keep both current sentences.** Applied in §4; no existing test edit for it.

**Open:**
- **OD-5 Pilot counter device** (open since the intent): until named, Playwright covers Chromium (Pixel-class) and WebKit (iPad-class) equally, and the manual staging check uses one Android tablet in Chrome and one iPad in Safari. Needed before the 14-B staging check, not before 14-A.
- **OD-6 New release checklist rows, release prerequisite and prod smoke rows** (Architecture changes item 11, API §1, §4.5): for the owner to approve with the spec at the gate (recommended).
- **L-1 existing-test edits** (T10 items 1 and 3; see "Existing code affected"): owner approval before the tester commits them.

## Spec gate resolutions (spec/ux/test conflicts found by the tester, 23 Dec; owner default (standing instruction 22 Dec 23:09))
- **C-1 `/scan` on web:** the spec's static screen stays (AC-11, §3.6), not the not-found screen. It states plainly that the browser version has no camera and that the member scans the printed QR with the phone camera; one "Back to home". Reason: a member who reaches `/scan` (old link, history, typed) gets a reason and the next step instead of a dead end; it still renders no param. ux.md §3/§5/W13 and T7 "`/scan` shows not found" are superseded; the designer gives the exact copy.
- **C-2 Watchdog vs CSP:** kept, as the external same-origin classic script `/wp-watchdog.js` under `script-src 'self'` (no hash, no inline script), timer from window `load`, plus a feature check; `<noscript>` line in `index.html` (§4.2a, AC-14). Rejected: dropping it (Expo's static `index.html` is a blank root, so a failed bundle shows a white page) and a CSP hash (couples the CSP to copy bytes).
- **C-3 Origin vs bind:** one host, `http://127.0.0.1:8081`, for the serve bind, `ci.env` `WEB_APP_ORIGINS`, the pw-web `baseURL`/`webServer.url` and the console job's `NEXT_PUBLIC_WP_WEB_APP_URL` (§4.2, §1, T1, T2). Rejected: `localhost` (may resolve to `::1` first under Node ≥ 17; two names for one server).
- **C-4 Prod smoke vs prod deploy timing:** no skip in the smoke rows. New `deploy.yml` step 0 refuses a hosted deploy without `vars.WEB_APP_ORIGIN` / `secrets.VERCEL_WEB_APP_PROJECT_ID` (and the bypass on dev/staging) before changing anything, plus a release-checklist prerequisite (§4.5). R1 prod has not been deployed and ships with R1.1; the only earlier path is an owner-dispatched `deploy.yml` prod run from main, which step 0 guards.
- **DEFAULTS (standing instruction 22 Dec 23:09):**
  - no `scanToSubmitMs` on web;
  - WebKit on every PR (moves to label + nightly only if the job breaks the 10-min target; that would be an owner call);
  - live-region shim instead of call-site edits;
  - `.web` siblings everywhere.

## Test strategy inputs (for the tester; tester owns all tests)
1. **CI job `web-app e2e` (every PR, ephemeral stack; new, single step, never batched: CI workflow change).**
   - Setup: `supabase start` + functions serve + seed, as `web e2e` does; then `pnpm build:web-app` with local `EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` and the local anon key; then `pnpm serve:web-app &`.
   - Run: Playwright projects `web-app-chromium` (Pixel 7 emulation), `web-app-webkit` (iPad (gen 7) emulation) and `web-app-desktop` (Desktop Chrome, smoke subset), with specs under `apps/web/e2e/web-app/**` and `baseURL: http://127.0.0.1:8081` (C-3).
   - The existing `web e2e` job excludes these projects.
   - Every web-app test listens for `securitypolicyviolation` and `pageerror` and fails on any (AC-8).
   - RNW maps `testID` → `data-testid`, so existing testIDs work [Likely].
2. **D-07 analogue:** browsers are cheap, so the web app has **no label exception**. Full parity runs on every PR in Chromium and WebKit.
   - If the job exceeds the 10-min target, the fallback (owner call) is: WebKit on label `web-app-webkit` + nightly, Chromium always.
   - Hosted (nightly against dev, staging regression): read-only smoke, the header checks (AC-7), CORS preflights (AC-3, from Playwright `request` with an explicit `Origin`), sign-in with a pool member, and wallet read.
   - Hosted write parity (check-in) runs on dev only, with pool members and a fresh throwaway centre per run (11's rule); it never writes to fixture wallets and never runs on prod.
3. **Functions (Deno, `functions` job):**
   - `supabase/tests/functions/cors.test.ts`: pure `cors.ts` cases (parse rules, exact match, preflight 204 headers, no headers for foreign/missing/`null`, error responses carry ACAO, no credentials header, preflight makes no I/O; inject a handler spy and assert it is not called).
   - Per-function cases with an allowed `Origin` only where A1 shows the local gateway does not interfere; otherwise hosted-only (`if (!LOCAL)`), like today's assertions.
4. **Scripts tests (`scripts/tests/`):**
   - `web-app-build.test.ts`: refusals of AC-1; exact `config.json` route order and header text; CSP computed from the URL; no HSTS/upgrade for local.
   - Bundle budget.
   - `WP_WEB` placement (R-6).
   - No HTML sinks in `apps/mobile/src` (§6.1).
   - `.web` export parity (§3).
5. **Jest (mobile):** `secureStorage.web.ts` (localStorage stub; exceptions → null), `useOnline.web.ts`, `webPlatform.web.ts` (live region, idle timer with fake timers, `storage` event, visibility check before polling). Native suites are untouched.
6. **Maestro → Playwright mapping (parity list, intent metric 2):**

   | Maestro flow | Playwright (web-app) | Part |
   |---|---|---|
   | `signin-member.yaml` | sign in member | 14-A |
   | `pin-change.yaml` | forced PIN change | 14-A |
   | `session-restore.yaml` | reload keeps session; Sign out clears it | 14-A |
   | `member-wallet.yaml`, `member-wallet-states.yaml` | wallet + centre switch | 14-A |
   | `member-wallet-offline.yaml`, `offline.yaml` | `context.setOffline(true)` banner + recovery | 14-A |
   | `checkin.yaml` (via `e2e-scan`) | open `/checkin/<slug>` directly (no scan on web) | 14-A |
   | `checkin-ice.yaml` | ice choice at `e2e-center-ice` | 14-A |
   | `checkin-refusals.yaml`, `checkin-recovery.yaml` | refusals; network drop during submit → same key | 14-A |
   | `member-done-tea.yaml` | Done with tea | 14-A |
   | `checkin-permission.yaml` | **no web counterpart** (no camera); web `/scan` static screen instead (C-1) | 14-A |
   | `access-changed.yaml` | role revoked while signed in | 14-B |
   | `signin-staff.yaml`, `staff-center-chooser.yaml`, `staff-multi-center.yaml` | staff sign-in, chooser | 14-B |
   | `staff-queue.yaml`, `staff-counter-switch.yaml` + 11-B flows (Ready, Post-serve, FIFO, My queue/All, takeover) | staff queue R1.1 | 14-B (after 11-B; names fixed when 11-B merges) |
   | `staff-guest.yaml`, `staff-guest-cancel.yaml`, `staff-cancel-refund.yaml` | guest, cancel/refund, Not served | 14-B |
   | `staff-member-view.yaml`, `staff-checkin-member-view.yaml` | member view as staff | 14-B |
   | — (new) | idle sign-out (clock install), two-tab sign-out, autofill attributes, CSP/headers, deep-link D-51 cases, `/_sitemap` + unknown path, `/c/<slug>` link href | 14-A (idle for staff in 14-B) |

   Tap counts: the staff flows in 14-B assert the same number of clicks as `maestro-taps.test.sh` pins after 11-B (intent metric 1).
7. **Data hygiene:** pool members only for writes; the CORS and headers smoke is read-only and prod-safe; no real names or phones.

## Test strategy
Tester, 23 Dec 2026, from the inputs above, ux.md (f15d68f) and the existing suites. Levels: **vt** Vitest (`apps/web/lib`), **jt** jest-expo (`apps/mobile/src`), **st** scripts tests (`scripts/tests`, node:test or bash, `unit` job), **dn** Deno (`functions` job; hosted in the nightly/staging regression), **pw-con** Playwright on the console (existing config, `web e2e` job), **pw-web** Playwright on the web app (new config, new `web-app e2e` job), **pg** pgTAP, **manual** staging checklist. **pg: none.** There is no SQL change, so the existing pgTAP suites run unchanged and prove the database side (RLS, ledger, D-22) still holds for browser callers.

### T1. Where the tests live (all inside architecture.md Test paths; no new path)
- **pw-web:** `apps/web/e2e/web-app/**`, with its own config `apps/web/e2e/web-app/playwright.config.ts`, so the console config and its `globalSetup` stay as they are.
  - `baseURL = WP_WEB_APP_URL ?? 'http://127.0.0.1:8081'` (C-3).
  - Local `webServer`: `pnpm serve:web-app` (repo root), `url: http://127.0.0.1:8081`, `reuseExistingServer: true`.
  - `globalTeardown: '../global-teardown.ts'` (reused unchanged: deletes this run's 5xxxx users, deactivates its `e2e-tmp-*` centres).
  - Reporter `junit-web-app-e2e.xml` (picked up by `regression-summary.ts`, which reads any `junit-*.xml`).
  - Traces `retain-on-failure` locally and `off` on hosted targets, and screenshots only on failure, as in the console config (hosted traces would record the fixture PIN and tokens).
- **Projects:**
  - `web-app-setup`: hosted only. It gets the Vercel bypass cookie for the web-app origin from `VERCEL_WEB_APP_BYPASS` into its own storage file under `RUNNER_TEMP`, never `test-results/`.
  - `web-app-chromium`: `devices['Pixel 7']`, full parity.
  - `web-app-webkit`: `devices['iPad (gen 7)']`, full parity (OD-5: both device classes count equally).
  - `web-app-desktop`: `devices['Desktop Chrome']`. Runs only `@desktop` (keyboard, focus ring, 600 px column) and `@smoke`.
- **Auto-fixture `test-utils/guard.ts`** (used by every pw-web spec):
  - an `addInitScript` that pushes every `securitypolicyviolation` event to `window.__wpCsp`;
  - `page.on('pageerror')` and console messages matching `Refused to`;
  - the test fails at teardown if any were recorded (AC-8).
  - It also fails on any request URL that contains `eyJ` (a JWT) or `access_token` (AC-5).
- **pw-con** additions are new files in `apps/web/e2e/` (console config, `web e2e` job).
- **dn:** `supabase/tests/functions/cors.test.ts` (pure) and `cors-functions.test.ts` (through the gateway). No existing function test is edited.
- **st:** `scripts/tests/web-app-*.test.ts` / `.test.sh`, plus `scripts/tests/__fixtures__/web-app-output/` and `__fixtures__/app-json-14.json`.
- **jt:** `apps/mobile/src/lib/*.web.test.ts`, `apps/mobile/src/lib/webPlatform.test.ts`, and the route test `apps/mobile/src/scan-web.test.tsx`. Route tests stay outside `src/app/` (`eas-scan-hook.test.sh` check 3). Browser globals are hand-written stubs in `apps/mobile/src/test-utils/webGlobals.ts` (`window`, `localStorage`, `document`, `navigator.onLine`, `addEventListener`). The jest environment stays the jest-expo default, so there is no new jest dependency.

### T2. CI job `web-app e2e` (builder writes it; tester pins it in `scripts/tests/web-app-wiring.test.sh`)
- **Job key `web-app-e2e`:** `needs: changes`, `if: needs.changes.outputs.code == 'true'`, ephemeral stack.
- **Steps, in this order:**
  1. `supabase start` (the same line and #24 retry as `web-e2e`).
  2. The cron switch-off step, right after the start. `regression-wiring.test.sh` §12 already checks every ci.yml job that runs `supabase start`, so the new job is covered with no edit.
  3. `pnpm install --frozen-lockfile`.
  4. Export local keys.
  5. `supabase functions serve --env-file supabase/functions/ci.env`, with the pin-login readiness loop.
  6. `FIXTURE_PIN=482915 node scripts/seed-fixtures.ts`: fixture personas, `e2e-center`, `e2e-center-ice`.
  7. `pnpm build:web-app` with `EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321`, the local anon key and `EXPO_PUBLIC_WP_ENV=ci`. **No workflow line names `WP_WEB` or `EXPO_PUBLIC_WP_SCAN_HOOK`:** the build script sets both itself. Otherwise `eas-scan-hook.test.sh` check 2 goes red, because it allows that variable only in two deploy.yml places and one android-e2e.yml place.
  8. `pnpm --filter @wp/web exec playwright install --with-deps chromium webkit`.
  9. `pnpm --filter @wp/web exec playwright test -c e2e/web-app/playwright.config.ts`. The config's `webServer` starts `serve:web-app`.
  10. Upload artifact `results-web-app-e2e`.
- `summary.needs` gains `web-app-e2e`. The wiring test checks this; the existing §19 checks stay unedited and still pass.
- **Origin alignment (resolved C-3, architect 23 Dec):** one host, `http://127.0.0.1:8081`: the server binds `127.0.0.1:8081` (§4.2) and (A1-dup, ruling R1) `ci.env` has the line `WEB_APP_ORIGINS=` with an empty value. The wiring test asserts that line, that the pw-web config's default baseURL equals the `web e2e` job's `NEXT_PUBLIC_WP_WEB_APP_URL` = `http://127.0.0.1:8081`, and that none of them names `localhost`.
- **Time:** the target is still ≤ 10 min wall clock for the PR, with this job running in parallel.
  - Expected cost: stack ≈ 2 min, export ≈ 1.5 min, Chromium + WebKit parity ≈ 4–5 min.
  - The first green run records the job time in plan.md.
  - If it is over the target, use the spec's fallback: WebKit on label `web-app-webkit` + nightly. That is an owner call, not a tester call.
- **`web e2e` (console) job:** gains `NEXT_PUBLIC_WP_WEB_APP_URL=http://127.0.0.1:8081` in its build env (builder), so the `/c` link spec can assert the exact href. The wiring test pins this too.

### T3. CORS tests (AC-3, AC-4)
- **dn pure, `cors.test.ts`** (imports `supabase/functions/_shared/cors.ts`; no stack needed, runs in the `functions` job):
  - **`parseOrigins`:**
    - keeps exact `https://a.b` and `http://localhost:8081` / `http://127.0.0.1:54321`;
    - drops a trailing slash, a path, `*`, `https://*.x.app`, upper case, `null`, `http://example.com`, an empty entry and whitespace-only entries (trims);
    - unset or `''` gives an empty set;
    - an invalid entry logs exactly `cors: ignored invalid origin entry`, once per entry, and the value never appears in the log (`console.error` spy).
  - **`corsHeaders`:**
    - an allowed origin gives exactly `{Access-Control-Allow-Origin: <origin>, Vary: Origin}`;
    - a foreign origin, `null`, a missing header, a case variant (`HTTPS://…`), a suffix look-alike (`https://a.b.evil.test`) and the origin with a trailing `/` all give `{}`.
  - **`preflight`:**
    - allowed `OPTIONS` gives 204 with an empty body and exactly the five AC-3 headers + `Vary`, and **no** `Access-Control-Allow-Credentials`;
    - a foreign or missing origin gives `null`;
    - a non-`OPTIONS` request gives `null`.
  - **`withCors`** (dynamic import after `Deno.env.set('WEB_APP_ORIGINS', …)`, cache-busted per case):
    - an allowed `OPTIONS` returns 204 and the **handler spy is never called**. Proof of "before any rate limit, `clientIp`, body read, GoTrue or DB": all of those live in the handler.
    - The handler's 400/401/403/405/409/413/423/429/500 `json()` responses come back with the same status and byte-identical body, plus ACAO and `Vary` for an allowed origin. With no `Origin` the headers are unchanged (same header list as the handler's response).
    - A handler that throws: the promise rejects (not caught, not turned into a CORS response).
    - With empty `WEB_APP_ORIGINS`, an `OPTIONS` with any origin reaches the handler (today's 405).
- **dn through the gateway, `cors-functions.test.ts`** (`gatewayTest`; runs in the PR `functions` job and hosted in the nightly and staging regression; writes nothing):
  - **Origin under test:** `WEB_APP_ORIGIN` env. On the local stack it defaults to `http://127.0.0.1:8081` (C-3; used by the local fallback assertion; `ci.env` list is empty). On a hosted target, if it is unset the test **fails** with a clear message. It never skips silently.
  - **For each of `pin-login`, `pin-change`, `member-checkin`, `queue-action`:**
    - (a) `OPTIONS` + allowed origin gives 204 + exact ACAO + methods/headers/max-age + `Vary`, and no credentials header;
    - (b) `OPTIONS` + `https://example.invalid` gives 405 `method_not_allowed` and no `Access-Control-*`;
    - (c) a token-less or empty-body POST + allowed origin gives today's status and body (`pin-login`/`pin-change` 400 `invalid_request`, `member-checkin`/`queue-action` 401 `unauthorized`) + exact ACAO (error responses carry CORS);
    - (d) the same POST with **no** `Origin` gives no ACAO (AC-4 parity, hosted).
  - **Preflight has no side effect:** the count of `auth_rate_limits` rows/hits for the runner's key is the same before and after 5 allowed preflights to `pin-login` and to `pin-change` (service role; local and dev only, never staging or prod). The idempotency and audit row counts are also unchanged after preflights to `member-checkin` and `queue-action`.
  - **`console-admin`:** `OPTIONS` + allowed origin gives no ACAO (hosted); it stays CORS-free.
- **Existing no-`Origin` assertions stay unedited** and must stay green: `smoke.spec.ts:174/539`, `member-checkin.test.ts:189/255`, `queue-action.test.ts:212/269`, `console-admin.test.ts:430–442`. None of them sends an `Origin`, so `withCors` adds nothing.
- **Spike A1 recorded A1-dup (run 51276935746; ruling R1).** The test is written once, for that outcome, with no "either/or" assertion: `ci.env` `WEB_APP_ORIGINS=` (empty), and (a)–(d) run **hosted only** (`if (!LOCAL)`, like today's assertions), with the provenance markers of API §1 (204; methods exactly `POST`; max-age exactly `600`; `Vary` contains `Origin`; ACAO exactly the origin; (b)/(d) no `Access-Control-*` / no ACAO at all).
  - **Local fallback assertion (exact, per function, `if (LOCAL)`):** `OPTIONS` with `Origin: http://127.0.0.1:8081` + `Access-Control-Request-Method: POST` → status 200, ACAO exactly `*`, no `Access-Control-Max-Age`, `Vary` absent or without `Origin` (Kong answered; `withCors` never ran); the token-less/empty POST of (c) with the same origin → today's status and body, ACAO exactly `*`, `Vary` without `Origin` (proves `ci.env` is empty: the function added nothing). A change of the CLI gateway fails this test loudly → architect (never edited to pass).
  - CORS logic is then proven by the pure tests, by pw-web in the browser (all of sign-in and check-in from `127.0.0.1:8081` to `127.0.0.1:54321` is cross-origin, the ports differ, so every pw-web test fails if the browser rejects CORS), and by the hosted dev dispatch (S21), nightly and staging regression.
  - Either way the browser-level proof on the PR is pw-web. A duplicate ACAO would fail every sign-in in Chromium and WebKit.

### T4. Native unchanged (AC-2, OD-3)
- **`mobile-native-unchanged.test.sh` and its fixtures** `__fixtures__/mobile-native-04.json`, `mobile-fingerprint-04.json`: unedited and green (P2, P4). This is a verifier check on the diff.
- **st `web-app-config.test.ts`:**
  - `apps/mobile/app.json` deep-equals the new fixture `__fixtures__/app-json-14.json` (= today's file minus exactly `expo.platforms`), so no other key can change (OD-3).
  - `app.config.ts` default export called with that config: without `WP_WEB` gives `platforms: ['android']`, and `web.bundler`/`web.output` are absent; with `WP_WEB=1` gives `['android','web']` + `bundler: 'metro'`, `output: 'single'`. `updates` and `plugins` are identical in both.
  - `apps/mobile/package.json` has exactly `react-dom: 19.3.0`, `react-native-web: ~0.21.4` and its `scripts` unchanged (fixture).
  - **`WP_WEB` placement (R-6):** across tracked files except `sdlc/**`, `*.md` and test paths, `\bWP_WEB\b` appears only in `apps/mobile/app.config.ts` and `scripts/web-app-build.ts`. `eas.json` has none.
- **st `web-app-source.test.ts`:**
  - **§6.1:** non-test files in `apps/mobile/src` contain no `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval(` or `new Function(`.
  - **Export parity:** every `X.web.ts(x)` has a sibling `X.ts(x)` with the same export names (TypeScript AST).
  - **No native imports in web files:** `.web` files import no `expo-secure-store`, `@react-native-community/netinfo`, `expo-camera` or `expo-updates`.
  - **`_layout.tsx`** imports `installWebPlatform` from `../lib/webPlatform` and calls it once.
  - Focus-ring contrast goes in jt `apps/mobile/src/lib/web-contrast.test.ts`.
- **One cold E2E APK build:** the lockfile, `app.json`, `package.json` and the new `src/**/*.web.ts(x)` files are fingerprint inputs (`android-e2e-fingerprint.sh`). The first `mobile-e2e` run is therefore a cache miss and a cold build (R-9). That is expected, not a failure, and `android-e2e-fingerprint.test.ts` needs no edit.
  - The 14-A PR carries the `mobile-e2e` label once, on its last code commit. All Maestro flows must be green there. This proves that the `_layout.tsx` hook and the no-op `installWebPlatform` do not change the APK's behaviour.
  - The verifier records `E2E APK: cache miss` in that run as expected.
- **jt `webPlatform.test.ts` (native file):** `installWebPlatform()` returns `undefined`, touches no `document`/`window` (stubs absent → no throw) and leaves `AccessibilityInfo.announceForAccessibility` the same function.
- **Existing jest suites** (`SignInScreen`, `SetPinScreen`, `MemberWallet`, `HomeScreen`, …) stay unedited and green. They run as native (jest-expo default platform), so they prove that the web-only props and the web hint do not leak into Android.

### T5. Build output, headers and CSP (AC-1, AC-7, AC-8, §4.4, §6.5)
- **Testability request (builder adds, no logic change):**
  - `scripts/web-app-build.ts` exports `checkEnv(env): string[]`, `checkExport(dir): string[]`, `cspFor(supabaseUrl): string` and `routesFor(supabaseUrl): object`, and runs `main()` only when executed directly.
  - `scripts/web-app-serve.ts` accepts `--dir <output dir>` and `--port <n>` (defaults as in §4.2).
  - Without these, AC-1/AC-7 can only be tested through a full `expo export`, which the `unit` job cannot afford.
- **st `web-app-build.test.ts`:**
  - **`checkEnv` refusals:** unset URL; `https://evil.supabase.co.example`; a 19- or 21-char ref; `http://` hosted; an `sb_secret_…` key; a JWT whose payload `role` is `service_role`. Accepted: `http://127.0.0.1:54321` and a 20-char ref URL. The CLI with a bad URL exits ≠ 0 **before** running `expo export` (stderr names the reason, never the key value).
  - **`checkExport`** on fixture dirs refuses an `e2e-scan` chunk name, a key-shaped `sb_secret_` token (`/sb_secret_[A-Za-z0-9_-]{8,}/`, R6; the fixture key `sb_secret_S7fixture…` is one), a `service_role` JWT payload or `PIN_LOGIN_FORWARD_SECRET` anywhere in the output, **`getUserMedia` in any emitted `.js` file (ruling R2)**, and an `index.html` whose `<noscript>` count ≠ 1 or whose `<noscript>` text ≠ the ux string (ruling R4). A clean fixture passes; the post-processing test checks that a fixture `index.html` carrying Expo's `<noscript>` comes out with exactly one, ours, first in `<body>`.
  - **`cspFor`** equals the §4.4 string exactly for a hosted URL. For a local URL the string is the same minus `upgrade-insecure-requests`, and the local routes have no HSTS. `connect-src` has no `'self'` and no `*`; `script-src` is exactly `'self'`.
  - **`routesFor`** equals §4.3 in order: immutable cache first, security headers, `index.html` no-cache, filesystem, `/_expo` 404, SPA fallback. `metadata.json` is absent.
- **st `web-app-serve.test.ts`:** starts the serve script on `__fixtures__/web-app-output/` on a free port and checks:
  - `/` and `/checkin/e2e-center` give 200 `index.html` + `no-cache` + every §4.4 header exactly;
  - `/_expo/static/js/web/x.js` (present) is immutable;
  - `/_expo/static/js/web/missing.js` gives 404, not HTML;
  - `/favicon.ico` is `max-age=3600`.
- **pw-web `headers.spec.ts` (@smoke, all targets):** the same header contract on the real build (`request.get`), including CSP = `cspFor(EXPO_PUBLIC_SUPABASE_URL of the target)`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, COOP, `nosniff`, `no-referrer`, the Permissions-Policy, and HSTS on https targets only.
  - **Framing:** in `web-app-chromium`, a page from another origin (`page.setContent` with `<iframe src=baseURL>`) does not render the app. The frame has no `phone-input` and Chromium reports the block.
- **pw-web `build-output.spec.ts`:**
  - **Bundle budget:** parse `index.html`; the `<script src>` files (entry + common) gzipped with `zlib.gzipSync` (default level) sum to ≤ 921,600 B; the measured sum is printed (`web-app initial JS gz: <n> B`).
  - **No scan hook:** the entry text has no `e2e-scan` and does contain `./index.tsx` (non-vacuity, as `eas-scan-hook.test.sh` check 4).
  - **No camera (ruling R2):** no `getUserMedia` in **any** emitted `_expo/static/js/web/*.js` file (lazy chunks included, since the native `scan` chunk is still emitted); non-vacuity: the scan covers ≥ 2 files and the entry contains `./index.tsx` (AC-11, R-3).
  - **No inline script:** `index.html` has no `<script>` without `src`, apart from what T6 allows.
- **AC-8 (0 CSP violations, 0 page errors; ruling R3):** A1 saw 2 `connect-src` violations per browser on `/` and `/checkin/e2e-center` (NetInfo's reachability `fetch` to `/`, P10); `useOnline.web.ts` (S6) removes NetInfo from the web bundle (it is imported only by `src/lib/useOnline.ts`), so the expected count is 0. No allow-list, no `'self'` in `connect-src`, no CSP change: any violation of any directive on any route fails the test, in Chromium and WebKit. Enforced in **every** pw-web test by the guard fixture (T1), across sign-in, wallet, check-in, visit status and later the staff flow, in Chromium and WebKit. A dedicated `csp.spec.ts` also loads every route once (`/`, `/checkin/e2e-center`, `/visit`, `/scan`, `/_sitemap`, `/nope`) and waits for network idle, so lazy route chunks are covered.
- **R39 tests (S15d; appended cases only, L-1 sweep first):** st `web-app-wiring.test.sh`: the deploy job-level env holds none of `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `PIN_LOGIN_FORWARD_SECRET`; each is in exactly the step envs of §4.5 with its `${{ secrets.… }}` expression; the "Web app (Vercel, prebuilt)" step env holds none of them; no step `run` references one of them without it in its own env. st `web-app-build.test.ts`: a fixture export holding the value of each `BUILD_FORBIDDEN_ENV` name → one reason naming the variable, the value never in any reason; a 7-character value → ignored; `checkExport(dir)` without `env` → exactly today's reasons. Red: `unit` (local, L-9).

### T6. Idle sign-out, storage blocked, unsupported browser (AC-6, UX-AC-W10, W12; §6.3)
- **jt `webPlatform.web.test.ts`** (jest modern fake timers + `jest.setSystemTime`; `webGlobals` stubs; `signOutLocal` and the role read mocked):
  - `pointerdown`/`keydown`/`touchstart` write `wp_last_input_at` at most once per 15 s;
  - the check runs every 30 s;
  - a staff/center_admin session at 28 min fires the warning callback once, and at 30 min calls `signOutLocal` **once**;
  - a member-only session never warns or signs out (OD-2 default; switches to option (b)/(c) before red if the owner picks it);
  - a `storage` event with a newer `wp_last_input_at` from another tab resets the timer;
  - `visibilitychange` to visible after 31 min signs out **before** the next poll tick: a poll spy registered on the same event is called after the sign-out spy;
  - poll requests are not input;
  - a bare `click` counts as input, so a queue action restarts the clock and settles (≤ 10 s) long before any sign-out (R26, §3.14; replaces "an in-flight queue action delays sign-out until it settles", ux §2);
  - no session gives no sign-out call.
  - **Live region:** exactly one `aria-live="polite"` `aria-atomic="true"` node; `announceForAccessibility('x')` clears it, then sets `x` on the next frame; the same text twice announces twice.
  - **R7 (boot part):** with `window.__wpUnsupported = true`, a showing `#wp-fallback` and a hidden `#root`, `installWebPlatform()` sets `__wpBooted = true`, keeps `#wp-fallback`, leaves `#root` `display:none`, and still installs the live region and the R8 shim; `__wpUnsupported = 'true'` (string) does not count (fallback removed, as today).
  - **R8 shim:** `sendAccessibilityEvent` is a function after install; `(el, 'focus')` on a `div` without `tabindex` sets `tabindex="-1"` and focuses it; on an element with `tabindex="0"` (or an `input`) leaves the attribute unchanged and focuses it; any other event type, `null`, a number or an object without `focus` → no call, no throw; a `focus()` that throws does not escape.
- **jt `useWebRefocus.test.ts` (R9):** native `./useWebRefocus` resolves to the `.ts` file and never calls `focus`; the web file (explicit `.web` path, fake rAF): signal 0 → no focus; signal 1 → `focus` once on the next frame; a re-render with the same signal → no second call; signal 2 → a second call; unmount before the frame → no call.
- **pw-web `signin.spec.ts` (R9, UX-AC-W1 amended):** after a wrong PIN (throwaway account) the error shows and `pin-input` is the focused element (`toBeFocused()`), in web-app-chromium and web-app-webkit, and in the @desktop W1 case (ring visible as today).
- **pw-web `idle.spec.ts`** (`context.clock.install()`, so both tabs share the clock):
  - a fixture staff account signs in (no wallet write);
  - fast-forward 28 min: "Still there?" (`idle-warning`) shows with focus on its title;
  - Esc or `idle-stay-button` resets the timer;
  - fast-forward 30 min: Sign in with `signin-info` "You were signed out after 30 minutes without activity.", and the auth key is gone from localStorage;
  - **second tab:** both tabs end on Sign in;
  - **hidden tab returning after 31 min:** the sign-out happens with no `staff_queue`/`my_visits` request after the visibility event (request log);
  - a member account at 31 min has no dialog and is still signed in.
  - 14-A runs it on staff home (screens unchanged); 14-B adds it on the Queue screen.
- **pw-web `browser-gate.spec.ts`:**
  - **Storage blocked:** an `addInitScript` makes `window.localStorage` throw on get and set. Result: `storage-blocked` with the exact ux §3 copy, `storage-reload-button` focused, no `phone-input`, and 0 page errors (the adapter itself never throws; spec §3.1, jt `secureStorage.web.test.ts`).
  - **JavaScript off** (`javaScriptEnabled: false`): the `<noscript>` text "Turn on JavaScript to use Wellness Pass." shows.
  - **Unsupported:**
    - (a) `page.route` aborts the entry bundle, and after 20 s on the clock `unsupported-browser` shows with the ux copy;
    - (b) an `addInitScript` deletes `crypto.randomUUID`: `unsupported-browser`, and it stays (R7: the app boots, `__wpBooted` true, yet the fallback and the hidden root remain).
    - st `web-app-build.test.ts` (R7): each missing feature sets `__wpUnsupported === true` synchronously when the script runs (before `DOMContentLoaded`); all features present, and storage that throws on access, never set it.
    - Both with 0 CSP violations.
  - **Resolved (C-2, architect 23 Dec):** the watchdog is the external classic script `/wp-watchdog.js` (§4.2a, AC-14; no inline script, no hash); its 20 s timer starts at window `load`, so case (a) fast-forwards 20 s after `load`; the app sets `window.__wpBooted`. The build/serve st tests also pin the `/wp-watchdog.js` `no-cache` route and the two `index.html` insertions; `build-output.spec.ts` "no inline script" allows no exception.
- **jt `secureStorage.web.test.ts`:** the key transform equals native `safe()`; values round-trip; getItem/setItem/removeItem that throw resolve to `null`/`undefined` without rejecting; nothing is chunked.
- **jt `useOnline.web.test.ts`:** `navigator.onLine` initial value; `offline`/`online` events flip the value; no `fetch` is called (no reachability probe, P10).
- **jt `sentry.web.test.ts`:**
  - init options: `dist: 'web'`, `sendDefaultPii: false`, `tracesSampleRate: 0`, `beforeSend === scrubEvent`;
  - `beforeBreadcrumb` drops `ui.click`, `ui.input`, `ui.keypress` and `console`, and scrubs a breadcrumb that holds `+91 90000 01234` and a PIN;
  - static: no `expo-updates` import.
- **S15 ruling tests (R31–R36, 24 Dec; L-1: new files and appended describes/cases only, no existing assertion changes; any needed edit → stop, owner ruling):**
  - **jt new `useWebSessionGuard.web.test.ts` (R31, S15a; mocked `supabase.auth.onAuthStateChange`):** (1) `INITIAL_SESSION` user A → no call; (2) then `SIGNED_OUT` → `cb(null)` once, a second `SIGNED_OUT` → no second call; (3) `INITIAL_SESSION` null → `cb(null)` once; (4) `TOKEN_REFRESHED`, `USER_UPDATED`, `SIGNED_IN` for A after A → no call; (5) `SIGNED_IN` B after A → `cb('B')`; (6) `SIGNED_IN` before any `INITIAL_SESSION` → no call, then `SIGNED_OUT` → `cb(null)`; (7) a rerender with a new callback uses it, `onAuthStateChange` still called once; (8) unmount calls `unsubscribe`, later events never call.
  - **jt new `useWebSessionGuard.test.ts` (native, S15a):** `onAuthStateChange` never called, the hook returns undefined, the callback never called.
  - **pw-web new `signout-routes.spec.ts` (R31/R32, S15a; guard fixture; pool members at a throwaway centre with an active visit, made as in `done-tea.spec.ts`/`checkin.spec.ts`; never a fixture wallet):** (a) tab A on `/visit?centerId=<id>` shows token and centre; tab B (same context) signs out on `/` → tab A: pathname `/`, phone input, centre name and token text count 0, `signin-info` count 0; (b) fresh signed-out load of `/visit?centerId=<id>` → pathname `/`, Sign in, no visit text; (c) two tabs on `/checkin/<slug>` at Order (balance visible), tab B signs out → tab A: pathname unchanged, `signin-info` = "Sign in to check in.", "CHECK IN AT", centre name and balance text count 0; then a second pool member signs in in tab A → Confirm for that member, never the first member's Order; (d) home, two tabs: tab B's visible Sign out → tab A Sign in with `signin-info` count 0 and "Your access changed. Please sign in again." count 0.
  - **pw-web `idle.spec.ts` appended describe (R31, S15a):** (e) fixture staff on `/visit?centerId=<e2e-center id>`, at 30 min → pathname `/`, `signin-info` = "You were signed out after 30 minutes without activity.", no visit-screen element (tester picks the root marker); (f) `/checkin/e2e-center` with Confirm visible, at 30 min → pathname unchanged, in-place Sign in with "Sign in to check in.", "CHECK IN AT" and centre name count 0, auth key gone.
  - **jt `webPlatform.web.test.ts` appended describe "S15 R32 shared sign-out reason" (S15a; existing mock):** (1) `noteUserSignOut()` writes `wp_sign_out_reason` with exactly `{r:'user', at}` and `takeSignOutReason()` → `'user'`; (2) the idle sign-out writes `{r:'idle', at}`; (3) another tab's `{r:'user', at: now−2 s}` then `SIGNED_OUT` → `'user'` once, then null; (4) a record at `now−11 s` is not used (staff past 30 min → S10 heuristic `'idle'`; otherwise null); (5) future `at`, unknown `r`, malformed JSON or a throwing `getItem` → null, no throw.
  - **jt new `webPlatform.web.refresh.test.ts` (R33, S15b; own `supabase`/`auth` mock, `startAutoRefresh`/`stopAutoRefresh` as resolving `jest.fn`; the S10 mock is not edited):** (1) no stopped event: `SIGNED_IN` while visible and hide/show never call start or stop; (2) staff hidden > 30 min then visible → sign-out, event stopped; a later visible `SIGNED_IN` → `startAutoRefresh` once; (3) after the takeover: hidden → `stopAutoRefresh` once, visible within the limit → start once, visible past the limit → sign-out path, no start; (4) after the takeover, `SIGNED_IN` while hidden → no call, next visible → start; (5) signed out after the takeover: hide/show call neither; (6) a rejecting start or stop is swallowed.
  - **jt `webPlatform.web.test.ts` appended describe "S15 R34 future last-input" (S15b):** (1) stored `now + 2 h` at install, staff, no input → warning at 28 min and sign-out at 30 min after install; (2) a `storage` event with `now + 1 h` → ignored, sign-out 30 min after the last real input; (3) stored exactly `now` → accepted.
  - **jt new `useWebDialog.web.test.ts` (R35, S15c; document stand-in with capture and bubble, a bubble `keyup` spy stands in for RNW):** (1) Escape keydown → `onEscape` once and the next Escape keyup never reaches the spy; (2) an Escape keyup with no keydown before it → reaches the spy; (3) a non-Escape keyup → reaches the spy; (4) close before keyup → the one-shot swallows exactly one Escape keyup, a second passes; (5) a one-shot with no keyup is gone after 1000 ms; (6) Tab trapping unchanged.
  - **pw-web `idle.spec.ts` appended case @desktop (R35, S15c):** open the idle dialog, press Escape once → dialog closes, focus returns as before, URL unchanged, still signed in after 2 more minutes.
  - **pw-web `a11y.spec.ts` appended case (R36, S15c):** on `/scan`, `getByRole('button', { name: 'Back to home' })` visible; click → pathname `/`.
  - testIDs: none new. Reds: S15a `unit` (missing module, R32 cases) + `web-app e2e`; S15b `unit`; S15c `unit` + `web-app e2e`.
- **jt `scan-web.test.tsx`:** renders `./app/scan.web`; `jest.mock('expo-camera', () => { throw new Error('camera on web') })` proves it is never imported. Mocks `./lib/useOnline` and `@react-native-community/netinfo` (pitfall rule); `await unmount()`.

### T7. Maestro → Playwright (intent metric 2)
The spec's mapping table (Test strategy inputs §6) is the parity list. Files:

| Maestro flow(s) | pw-web spec | Part |
|---|---|---|
| `signin-member` | `signin.spec.ts` | 14-A |
| `pin-change` | `pin-change.spec.ts` (throwaway `5xxxx` with a temporary PIN) | 14-A |
| `session-restore` | `session.spec.ts` (reload keeps the session, Sign out, two tabs, back after sign-out) | 14-A |
| `member-wallet`, `member-wallet-states` | `wallet.spec.ts` (+ centre switch, `web-checkin-hint`, `web-refresh-button`) | 14-A |
| `member-wallet-offline`, `offline` | `offline.spec.ts` (`context.setOffline`) | 14-A |
| `checkin`, `checkin-ice`, `checkin-refusals`, `checkin-recovery` | `checkin.spec.ts`: `/checkin/<slug>` directly; recovery = `page.route` lets the first POST reach the server, then aborts its response; the retry carries the **same** `idempotencyKey` and exactly one visit exists (admin-db) | 14-A |
| `member-done-tea` | `done-tea.spec.ts` | 14-A |
| `access-changed` | `staff-access.spec.ts` | 14-B |
| `signin-staff`, `staff-center-chooser`, `staff-multi-center` | `staff-signin.spec.ts` | 14-B |
| `staff-queue`, `staff-counter-switch` + 11-B flows (Ready, Post-serve, FIFO, My queue/All, takeover) | `staff-queue.spec.ts`, `staff-post-serve.spec.ts`, `staff-takeover.spec.ts` (names fixed when 11-B merges) | 14-B |
| `staff-guest`, `staff-guest-cancel`, `staff-cancel-refund` | `staff-guest.spec.ts`, `staff-cancel.spec.ts` (+ Not served) | 14-B |
| `staff-member-view`, `staff-checkin-member-view` | `staff-member-view.spec.ts` | 14-B |

- **Android-only (no web counterpart, stays Maestro):**
  - `checkin-permission` (camera permission): on web it is replaced by `deep-links.spec.ts`, where `/scan` shows the static no-camera screen with "Back to home" (AC-11, C-1; not the not-found screen) and the wallet has no "Check in" or "Scan again" (W13);
  - the `e2e-scan` scanned-URL path;
  - vibration;
  - `wellnesspass://` links;
  - the #44 cold-start settle;
  - TalkBack (manual).
- **Resolved (C-1, architect 23 Dec):** web `/scan` renders the static screen from `scan.web.tsx` (AC-11); ux §3/§5/W13 "not found" is superseded and the designer supplies the copy. `scan-web.test.tsx` and `deep-links.spec.ts` assert that screen.
- **Tap counts (14-B):** each staff spec counts `click`/`press` calls between the same markers as `maestro-taps.test.sh` and asserts the same totals, using a helper that wraps `click`.

### T8. Hosted coverage and prod smoke
- **`regression.yml` (builder adds a second Playwright step per target, `-c e2e/web-app/playwright.config.ts`, with `WP_WEB_APP_URL`, `WEB_APP_ORIGIN`, `VERCEL_WEB_APP_BYPASS`):**
  - **dev nightly:** `@hosted` = `headers`, `csp`, `build-output`, CORS (dn `cors-functions.test.ts` in the hosted functions run), sign-in with a pool member, wallet read, plus `@dev-write` check-in and Done with tea by a pool member at a fresh throwaway centre per run;
  - **staging regression:** `@hosted` without `@dev-write` (read-only), so there is no staging cleanup;
  - **prod:** `@smoke` only.
  - **Note (ruling R41, 24 Dec; verifier S13 F-1):** `build-output.spec.ts` stays **PR-only** (`web-app e2e` job): it reads the local export (`apps/mobile/dist-web`), which hosted runs do not have, so it is not part of `@hosted` despite the list above; the hosted runs cover the deployed bundle through `headers`/`csp` only. The bundle budget and the `getUserMedia`/secret scans are therefore proven per PR (S8) and by `checkExport` in every deploy build (§4.2), not against the deployed URL.
- **Prod smoke rows (read-only, `--grep @smoke --no-deps`, all new files; existing rows unchanged):**
  - web-app `GET /`: 200, exact CSP, `X-Frame-Options: DENY`, no personal data;
  - `GET /_expo/static/js/web/does-not-exist.js`: 404;
  - for each of the four functions, `OPTIONS` with the prod origin: 204 + exact ACAO;
  - `OPTIONS` with `https://example.invalid`: no ACAO (405);
  - token-less `POST member-checkin` with the prod origin: 401 `unauthorized` + exact ACAO;
  - console `GET /c/smoke-check`: link href = prod origin + `/checkin/smoke-check` (`checkin-landing-web-app.spec.ts` @smoke). The console Playwright steps ("Smoke (prod)", "Web e2e (full)") carry `WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }}` (ruling R13, §3.12; S13).
  - The first prod deploy after 14-A merges needs `vars.WEB_APP_ORIGIN` + the prod web-app project, or these rows fail. They fail loudly, never skip. **Resolved (C-4):** `deploy.yml` step 0 refuses such a deploy before any change, and the R1.1 release checklist carries the prerequisite (§4.5). R1 prod has not been deployed and ships with R1.1.

### T9. Test-data hygiene (docs/test-data.md)
- Writes (check-in, Done with tea, later the 14-B queue actions, guests, cancel/refund) go only through pool members `+91 90000 6xxxx–9xxxx`, via the existing `admin-db` `attachPoolMember` and `test-utils/checkin.ts` (H-1), at throwaway centres `e2e-tmp-<runId>-<n>`, which global-teardown deactivates.
- `e2e-center-ice` is used by pool members only (10 O-6).
- **Never a fixture wallet:** `fixture-wallets.test.ts` stays the guard.
- Fixture accounts are used only to sign in and read: the fixture member's wallet read, and the fixture staff account for idle and staff home.
- PIN-change tests use deletable `+91 90000 5xxxx` accounts with no membership.
- No real names or phones in specs, screenshots or traces. Hosted traces are off (T1).
- Smoke is read-only.

### T10. L-1 sweep: existing tests that would need an edit (each needs owner approval before the tester commits it)
1. **`apps/web/lib/landing-no-db.test.ts:47`** `[/process\.env\b/, 'an environment read']` forbids any `process.env` in `app/c/[slug]/page.tsx` and its one-level local imports. Spec §4 reads `process.env.NEXT_PUBLIC_WP_WEB_APP_URL` in the page, so the test goes **red**, and moving the read into an imported module is caught too.
   - Proposed edit: allow exactly that one public, build-time-inlined variable, and keep every other `process.env` forbidden. The test's intent (no request-time data read, no oracle) is kept.
   - Alternative: the architect finds a design without `process.env` in the page.
2. **Withdrawn (OD-4, owner 23 Dec 12:40: keep both sentences).** `apps/web/e2e/checkin-landing.spec.ts:12–13` (`BODY`, `CAMERA_NOTE`; used at :21–22, test title :35) and **`apps/web/e2e/smoke.spec.ts:68`** stay unedited. Was needed **only if** ux.md §1/Q-2 won, i.e. the two sentences were replaced.
   - Spec OD-4 recommends keeping both sentences and adding the link, which needs no edit. ux.md and spec disagree, so the owner picks at the spec gate.
   - If the ux copy wins: `BODY` becomes "Using the Wellness Pass Android app? Open it and tap Check in.", the `CAMERA_NOTE` assertion becomes `toHaveCount(0)` (the sentence must be gone), and smoke :68 takes the new `BODY`.
3. **`apps/web/playwright.config.ts:44`**: add `testIgnore: /\/web-app\//` to the `chromium` project, so the console run does not pick up `e2e/web-app/**`. This is additive: no existing spec lives there and no assertion changes.
   - Zero-edit alternative: name web-app specs `*.wa.ts` (not matched by the default `testMatch`) and set `testMatch` in the new config.
- **Checked, no edit needed:**
  - `mobile-native-unchanged.test.sh` + fixtures (P2/P4);
  - `regression-wiring.test.sh` (§12 auto-covers the new job if it has one start + one cron step right after; §19 only requires `scripts-volume` and `unit` in summary needs);
  - `eas-scan-hook.test.sh`, provided no workflow or `package.json` names `EXPO_PUBLIC_WP_SCAN_HOOK` (T2);
  - `android-e2e-fingerprint.test.ts` (inputs unchanged; cache miss expected);
  - `regression-summary.test.ts`;
  - the no-`Origin` CORS assertions in `smoke.spec.ts` and the function tests, and `console-admin.test.ts:430` (console-admin not wrapped);
  - `maestro-taps.test.sh` and `android-e2e-flows.test.ts` (no flow changes);
  - `test-pitfalls.test.ts` (new mobile tests follow it).
4. **S11 rulings (R10/R12, §3.12; 24 Dec, owner default (standing instruction 22 Dec 23:09): a stricter exact list, nothing weakened):** `scripts/tests/web-app-source.test.ts` l.154, the S6 export-name pin of `lib/webProps.web.ts`, becomes exactly `['webHeadingProps', 'webHiddenProps', 'webRadioProps', 'webSubmitProps', 'webTextInputProps']`. This is the only change to an existing assertion; every other S11-ruling test is a new case appended to an existing file or a new file (below).
5. **S12 ruling R15 (§3.13; 24 Dec, owner default (standing instruction 22 Dec 23:09): aligned edit that only adds the key):** `apps/mobile/src/lib/webProps.web.test.ts` l.71 (S6 key-set pin of `webRadioProps`) becomes `expect(Object.keys(p).sort()).toEqual(['aria-checked', 'dataSet', 'onKeyDown', 'tabIndex']);`, with the matching non-assertion lines: the l.6–8 contract comment gains `'aria-checked': index === selectedIndex` and the test-local type `RadioProps` (l.21) gains `'aria-checked': boolean`; the case title (l.69) may read "has exactly aria-checked, tabIndex, dataSet and onKeyDown". The pin stays an exact-set equality (any other extra or missing key still fails), so nothing is loosened; with the appended value case below the file is stricter overall. No other existing assertion changes: `webProps.test.ts` (native `{}`) and `web-app-source.test.ts` l.154 (export names) are untouched.
6. **14-B (R19, R23, R46; §3.14; owner default (standing instruction 22 Dec 23:09), aligned and stricter):** `scripts/tests/web-app-source.test.ts` l.154, the export-name pin. Approved edit #1 (B2, R19/R23) added `webInertProps` and `webTabProps`. Approved edit #2 (B3, R46) added `webCheckboxProps`. The list is now exactly `['webCheckboxProps', 'webHeadingProps', 'webHiddenProps', 'webInertProps', 'webRadioProps', 'webSubmitProps', 'webTabProps', 'webTextInputProps']`. Approved edit #3 (B4) puts `await` before the four `fireEvent.press` calls in `WebQueueBar.web.test.tsx`. No assertion changed. Every other 14-B test change appends cases or new rules (R24). `plan-14B.md` "Approved existing-test edits" and PR #152 list all three edits.

**S12 ruling tests (tester addendum, one `test:` commit + red run before the builder):**
- jt `webProps.web.test.ts`: the l.71 edit above + one appended case: `aria-checked` is `true` exactly for `index === selectedIndex` (`[0,1,2]` with `selectedIndex` 1 → `[false, true, false]`) and `false` for every option when `selectedIndex` is −1; the value is a boolean (`toBe(true|false)`).
- pw-web `checkin.spec.ts` (new file of this branch, not an L-1 item): the soft `aria-checked (F-1)` checks become hard: exactly one `[role="radio"][aria-checked="true"]` per group with a selection, and it is the clicked/arrowed option; every other radio `aria-checked="false"`.
- **Red:** CI `unit` (l.71 key set, appended value case); CI `web-app e2e` (hard `aria-checked`) — together with the S12 reds already in ci 51464881908.

**S11 rulings tests (tester addendum, one `test:` commit + red run before the builder):**
- jt `webProps.test.ts` (appended case): `webHeadingProps(1)`, `webHeadingProps(2)` and `webHiddenProps()` each return the very object `webTextInputProps('pin')` returns (`toBe`), frozen, no keys; spreading them adds no prop.
- jt `webProps.web.test.ts` (appended cases): `webHeadingProps(1)` `toStrictEqual({ role: 'heading', 'aria-level': 1 })`, `(2)` likewise; `webHiddenProps()` `toStrictEqual({ 'aria-hidden': true })`, frozen, the same object on every call.
- jt **new** `useWebTitle.web.test.ts` (loads `./useWebTitle.web` by explicit path; mocks `expo-router` `useFocusEffect` to record the callback and run it as a focus would): string → `document.title` set on focus; a second focus after another title was written re-applies it; `null` → `document.title` never written; title change while focused → new title; native `./useWebTitle` accepts `null` and returns `undefined` without calling any hook.
- st `web-app-source.test.ts` (appended cases): (a) no `aria-level=` or `aria-hidden=` written inline in non-`.web` `components/**`/`app/**` files (a separate list; `WEB_ONLY_PROPS` unchanged); (b) in each R12 file, every JSX opening element with `accessibilityElementsHidden` also contains the spread `webHiddenProps()` (TypeScript AST, per element; the R12 file list is a constant that S12 and 14-B extend by appending).
- pw-web `a11y.spec.ts` / `offline.spec.ts` / `polling.spec.ts` (appended cases or assertions inside new cases): every decorative glyph reached by the S11 screens (`StatusBadge` "●", `ActiveVisitRow` "›", `OrderStatePill` glyph, the visit clock "Now …", notice "i"/"✓" where the state is reachable, `OfflineBanner` "!" offline, the Sign in error "!" on a path that sends no `pin-login` request, e.g. a malformed phone, if one exists) has `aria-hidden="true"` on itself or an ancestor (`el.closest('[aria-hidden="true"]')`) and is visible; wallet with the centre switcher open: exactly one h1 (and the sheet title is h2); "History at …" is h2. The existing F-1/F-2 cases (wallet one h1, not found one h1, `/scan` h1 + title, Back to wallet title) are already in the S11 red and stay as they are.
- **Red:** CI `unit` (missing exports, l.154 list, `useWebTitle.web` focus cases, source-rule (b)); CI `web-app e2e` (glyphs not hidden, sheet h1). Read job by job (CLAUDE.md fast lane).

### T11. Red proof per step (fast lane)
- **CI-job step (never batched):**
  - Red = `web-app-wiring.test.sh`, `web-app-build.test.ts` and `web-app-serve.test.ts` in the `unit` job: missing job, missing scripts or exports (ENOENT / no export).
  - `headers.spec.ts` and `build-output.spec.ts` ship in the same commit but cannot run until the builder creates the job. Their red is stood in for by the unit-level serve/build tests of the same contract, and the verifier checks that they assert the same values.
- **Later 14-A steps:** red in the existing `web-app-e2e` job (read as soon as it finishes) for the stated reason: missing shim, testID or copy.
- **CORS step (never batched):** red in `functions` (`cors.ts` missing; no ACAO).
- **Storage/session and idle (PIN/auth/session: never batched):** each its own red run.

## Spike A1 (first 14-A step; builder, ≤ 0.5 day; result recorded in plan.md before anything else)
1. Local gateway + function CORS through a real browser (R-1): one preflight + POST from `http://127.0.0.1:8081` (C-3) to `member-checkin` with `WEB_APP_ORIGINS` set and unset; record the headers.
2. `scan.web.tsx` picked by Expo Router and no `expo-camera` web code in the bundle (R-3).
3. `@sentry/react-native` init on web in Chromium + WebKit (R-2).
4. The app boots under the exact CSP with 0 violations (style handling, async chunks, `/wp-watchdog.js` + `__wpBooted`, C-2).

## 14-A / 14-B split
- **14-A: web setup + member flow (beside 11-B; merge order 11-A → 14-A → 11-B → 14-B):** A1 spike; §3 shims; CORS (§1); build/serve scripts and headers (§4.2–4.4); `/c` link; Sign out + idle sign-out infrastructure (idle active for any staff role from day one, so a staff account opening the web app early is protected); member parity tests; CI job; `deploy.yml`/`regression.yml`; architecture.md D-71 at the lock. It touches no staff screen file (`src/components/queue/**`, `StaffHome`, `StaffCenterChooser`), so it does not collide with 11-B.
  - *Files that change (hint):* `supabase/functions/_shared/cors.ts` (new), `_shared/http.ts`, `pin-login/index.ts`, `pin-change/index.ts`, `member-checkin/index.ts`, `queue-action/index.ts`, `supabase/functions/ci.env`; `apps/mobile/app.json`, `app.config.ts`, `package.json`, `src/app/_layout.tsx`, `src/app/scan.web.tsx` (new), `src/lib/{secureStorage,useOnline,sentry,webPlatform}.web.ts` (new), `src/lib/webPlatform.ts` (new), `src/components/SignInScreen.tsx`, `SetPinScreen.tsx` (web autofill props), member Sign out placement per the designer (`MemberWallet.tsx`/`HomeScreen.tsx`); `apps/web/app/c/[slug]/page.tsx`; `scripts/web-app-build.ts`, `scripts/web-app-serve.ts`, `scripts/web-app/static/wp-watchdog.js` (new); root `package.json`, `eslint.config.mjs`, `.gitignore`; `pnpm-lock.yaml`; `.github/workflows/{ci,deploy,regression}.yml`; tests (tester): `apps/web/e2e/web-app/**`, `apps/web/playwright.config.ts`, `supabase/tests/functions/cors.test.ts`, `scripts/tests/web-app-*.test.ts`, `apps/mobile/src/lib/*.web.test.ts`; `sdlc/product/architecture.md` (only under the lock).
- **14-B: staff flow (after 11-B merges):** staff screens on web (centred layout, keyboard/Enter on desktop, Sign out on the queue, optional wake lock per the designer), staff parity tests incl. 11-B flows and tap counts, checks on staging on the counter laptop (OD-5, decided 23 Dec 21:50) plus one second browser engine, the release checklist rows.
  - *Files that change (hint):* `src/components/queue/**` and `StaffHome.tsx`/`StaffCenterChooser.tsx` (web-only layout/keyboard props or `.web` siblings), `apps/web/e2e/web-app/staff-*.spec.ts` (tester), `sdlc/releases/R1.1.md` checklist rows. No functions, CI or config files beyond 14-A (if 14-B needs any, that is a spec change).
