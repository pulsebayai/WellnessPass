# Spec: 14 web-app (Wellness Pass in the browser, Expo web)
Status: **draft** (technical sections, architect, 23 Dec 2026) · Intent: approved (owner 23 Dec, `intent.md`) · Branch `feat/14-web-app` at 0a3a743 (main 0585d42 + intent) · Architecture lock: **held by 11** until 11-A merges, so every architecture.md change is listed under "Proposed architecture changes" only · Schema lock: not needed (no migration)

Evidence tags: **[Evidence: …]** = observed in this repo or in a probe run for this spec. **[Likely]** = from documentation or library source, not run here. **[Uncertain]** = needs the day-1 spike (A1). Owner decisions are marked **OWNER**; architect defaults (taken under the standing instruction of 22 Dec 23:09 unless the owner objects) are marked **DEFAULT**.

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
  - It also refuses if the output contains an `e2e-scan` chunk, the string `sb_secret_`, `service_role` inside a JWT payload, or `PIN_LOGIN_FORWARD_SECRET`.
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
- **AC-11 Scan on web.** `/scan` on web renders `scan.web.tsx`, which imports no `expo-camera` and requests no camera permission. Copy is the designer's.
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
  - **Bundle budget (CI gate, `scripts/tests` test of the export):** initial JS (entry + common, gzip) ≤ 900 KB. It is 780 KB today (P6).
- **`scanToSubmitMs` on web (DEFAULT):** web sends **no** `scanToSubmitMs`. There is no scan, and the column would mix web link-open times with native scan times, with no platform column to split them (no schema change). The request hash excludes the field (D-48), so this is safe. The web metric is the staging stopwatch. Alternative (a): send it measured from Confirm mount. Cost: polluted `visits.scan_to_submit_ms`.
- **Polling:** D-57 unchanged on web (AC-12). Browsers throttle timers in hidden tabs, and polling is paused there anyway. The TV rule "ignore `navigator.onLine`" stays TV-only; the web app uses `useOnline.web.ts` (§3.4).
- **Accessibility:** status uses text + icon, never colour alone (unchanged). The viewport meta allows zoom (no `user-scalable=no`; the current export is fine, P6). The layout works at 200 % browser zoom and at 320 CSS px. Focus order follows visual order, every action works with keyboard (Enter/Space), and focus is visible. Announcements go through the live-region shim (§3.5). The designer sets the copy and the desktop/tablet layout (intent O-6: phone layout, centred ≤ 600 px).
- **Supported browsers (intent O-5):** Chrome on Android (last 2), Safari on iPadOS/iOS 17+, desktop Chrome/Edge (last 2). The APIs used are all present on these: `crypto.randomUUID`, `AbortController`, `BroadcastChannel`, `navigator.locks` (Safari ≥ 15.4) and `visibilitychange`. Others are best-effort. There is no polyfill and no ES5 target.
- **Egress:** web clients poll exactly like Android, so egress per device is unchanged (release checklist egress check covers it).

## UX flows & screens
**Placeholder: designer.** Inputs the designer needs from this spec:
- web `/scan` copy (AC-11);
- the `/c/<slug>` link text (AC-9, additive; no change to the two pinned sentences, see §2.4);
- Sign out placement on every signed-in screen;
- the idle sign-out notice;
- the signed-out `/checkin/<slug>` → Sign in → Confirm path;
- the centred ≤ 600 px layout;
- keyboard and focus on desktop;
- live-region wording for announcements;
- PIN and phone fields with autofill off (§6.6);
- 14-B: whether a counter tablet keeps the screen awake (§6.8).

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
  | local / CI | `http://localhost:8081` (`supabase/functions/ci.env`); see the A1 fallback |
  | dev | dev web-app origin (OWNER, §Owner decisions OD-1) |
  | staging | staging web-app origin |
  | prod | prod web-app origin only |

  `deploy.yml` refuses to set a non-`https://` value on a hosted target.
- **Local-stack caveat [Uncertain → spike A1]:** the existing tests note that "the LOCAL stack's gateway adds `*` itself" [Evidence: `smoke.spec.ts` comment l.170, `if (!LOCAL)` guards]. If the local gateway also answers or overwrites CORS, then:
  - (a) CI cannot prove the function's CORS through the gateway. CORS logic is then proven by Deno unit tests of `cors.ts` (pure) plus the hosted dev nightly and staging regression.
  - (b) If the gateway's `*` and the function's origin produce **two** `Access-Control-Allow-Origin` values, browsers reject the response. **Fallback:** `ci.env` leaves `WEB_APP_ORIGINS` empty, so the gateway's `*` alone serves the CI browser. The function's CORS is then proven only on hosted targets.
  - The builder records the A1 result in plan.md before any other 14 step.
- **Hosted behaviour [Likely]:** the hosted gateway forwards `OPTIONS` to functions with `verify_jwt:false` (all four are deployed `--no-verify-jwt`) and adds no CORS header of its own [Evidence: hosted "no CORS header" assertions pass today].
- **PostgREST and Auth from the browser:** `/rest/v1` and `/auth/v1` already answer CORS for any origin on hosted and local Supabase [Likely: platform default]. No change; RLS is the control, as for the APK.
- **Prod smoke rows (new, read-only; existing rows unchanged):**
  - for each of the four functions: `OPTIONS` with the prod web-app `Origin` → 204 + exact ACAO;
  - `OPTIONS` with `Origin: https://example.invalid` → no ACAO (405);
  - token-less `POST member-checkin` with the prod web-app `Origin` → 401 `unauthorized` + exact ACAO (before any GoTrue/DB call, as today);
  - web app `GET /` → 200, CSP header exact (§4.4), `X-Frame-Options: DENY`;
  - `GET /_expo/static/js/web/does-not-exist.js` → 404;
  - `GET /c/<smoke slug>` on the console → link href = prod web-app origin + `/checkin/<slug>`.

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
- **Change:** add one link below the existing two sentences: `<a href={`${WEB_APP_URL}/checkin/${slug}`}>` with the designer's text.
  - `WEB_APP_URL` = `process.env.NEXT_PUBLIC_WP_WEB_APP_URL`, validated at module load as an origin (same regex as `parseOrigins`). If it is unset or invalid → **no link** (the page is exactly today's).
  - `slug` has already passed `isValidCenterSlug`, so it is `[a-z0-9-]` and safe in a path.
- The page still reads nothing (no DB, cookie, session or header), so there is no existence oracle (D-47). Visible text is identical for all valid slugs.
- **Pinned 04 test:** `checkin-landing.spec.ts` checks the two sentences (`BODY` substring, `CAMERA_NOTE`), forbidden words and "identical innerText for a known and an unknown slug". An additive link whose text is the same for every slug and avoids "credit/balance/token" keeps it **green unedited** [Evidence: test reads `innerText`, not `href`].
  - **OWNER (OD-4):** if the designer wants to *reword* either pinned sentence (e.g. "open the Wellness Pass app" is no longer the only way), that is an owner-approved edit of `checkin-landing.spec.ts` constants `BODY`/`CAMERA_NOTE`. Recommendation: keep both sentences (both stay true) and add the link. No test edit.
- `QR_HOSTS`, `centerQrUrl`, posters and the in-app scanner are unchanged (D-47).

### 5. Web routes and D-51
Every route is a public URL on web, a stronger exposure than `wellnesspass://`, so D-51 applies in full.
- No screen renders param text.
- `checkin/[slug]` checks the slug against `my_memberships.center_slug` (existing).
- `visit?notice&placed` keeps its flag/number rules.
- `+not-found`/`_sitemap` keep the fixed screen. On web, any path the server does not have is served `index.html` (§4.3), so an unknown path reaches `+not-found` [Evidence: P6 export contains `+not-found` and `_sitemap` chunks].
- **Return after sign-in:** the signed-out `/checkin/<slug>` keeps the user on that route and shows Sign in in place. The current route *is* the return target, so there is no `?next=` param and no open redirect. If a builder needs a param, it may carry only a slug, re-validated by `isValidCenterSlug`, and must route only to `/checkin/<slug>`.
- `wellnesspass://` links do nothing in a browser; nothing to do.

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
  - (b) starts the idle sign-out watcher (§6.3).
- `src/app/_layout.tsx`: add `import { installWebPlatform } from '../lib/webPlatform'` and one call next to `initSentry()`. This is the **only** edit to an existing Android source file. It is JS-only: the APK's native side and fingerprint are unaffected, and the Android bundle gains a no-op.
- Rejected alternative: wrapping every `announceForAccessibility` call site (≈ 15 files). That changes many native files for a web-only gap.

### 3.6 Camera and the scan routes on web
- `src/app/scan.web.tsx` (new route sibling): static screen with designer copy and one "Back" button. It imports nothing from `expo-camera`, `CameraPermissionScreen` or `ScannerScreen` [Likely: Expo Router supports platform-extension route files when a non-platform sibling exists; spike A1 confirms that `scan` resolves to the `.web` file in the export and that no `expo-camera` web code is in the web bundle].
- Fallback if Expo Router does not take the sibling: a Metro `resolver.resolveRequest` rule in `metro.config.js` maps `expo-camera` to an empty stub **only when `platform === 'web'`**, and `scan.tsx` branches on `Platform.OS`. This fallback edits a native file and is used only if A1 fails.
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
- **`metro.config.js`:** unchanged. The `blockList` is platform-independent and already excludes `e2e-scan` (P6).
- **`apps/mobile/package.json`:**
  - add `"react-dom": "19.3.0"` and `"react-native-web": "~0.21.4"` to `dependencies` (Expo 58 bundled versions; P2);
  - **add no `scripts` entry**, because `packageJson:scripts` is a fingerprint source [Evidence: fingerprint fixture sources]. The web scripts go in the root `package.json` (§4.2).
- **Lockfile:** updated by `pnpm install`. Expected effect: one cold E2E APK build (fingerprint input, D-52 cache miss), not a failure.

### 3.10 Proof that the APK is unchanged
- **Guard:** `mobile-native-unchanged.test.sh` checks app version and runtime policy (untouched), native dependencies + `app.json` plugins (react-dom and react-native-web have no `android/`, `expo-module.config.json` or `react-native.config.js`, so they are not native deps; plugins untouched) and the Android fingerprint (unchanged with P2 + P4 applied together). The guard stays **green, no fixture or test change**. [Evidence: P1, P2, P4]
- **Condition:** `WP_WEB` must never be set in an environment where the fingerprint or an Android/EAS build runs. Only the `build:web-app` script sets it, inline. Guard: `eas.json` profiles do not contain `WP_WEB`, and the tester adds a check (scripts test) that `WP_WEB` appears only in `app.config.ts`, the root `build:web-app` script and the `web-app e2e`/deploy web-app steps.
- **JS bundle:** the Android JS bundle changes, at least by embedded `.pnpm` asset paths (P11). It ships through the normal EAS Update at the next deploy, like any JS change. **No new APK build is needed** (runtime `appVersion` 1.1.0 unchanged).
- **Verifier checklist note:** CLAUDE.md's mobile checklist says "no native dep or app.json change (AC-28)". Removing `platforms` from `app.json` is an `app.json` change. **This spec asks the owner to approve exactly that one deletion (OD-3)**, proven fingerprint-neutral. Nothing else in `app.json` may change.

## Hosting
### 4.1 Vercel project
- One **new Vercel project per environment** (owner decision O-1 (a), approved): `wp-web-app-dev`, `wp-web-app-staging`, `wp-web-app-prod`. Framework preset: "Other" (no build on Vercel; deploys are prebuilt from CI).
- **Domains (OWNER OD-1):** proposal `wellnesspass-app-dev.vercel.app`, `wellnesspass-app-staging.vercel.app` and **`wellness-pass-app.vercel.app`** (prod). Each origin goes into that environment's `WEB_APP_ORIGINS` and `NEXT_PUBLIC_WP_WEB_APP_URL`.
- **Vercel Deployment Protection:** on for dev and staging, as for the console (hosted CI uses a bypass cookie scoped to the web-app origin, secret `VERCEL_WEB_APP_BYPASS`); off for prod. Preflights go to Supabase, not Vercel, so protection does not affect CORS.
- Vercel function region is irrelevant: static only, no server code.

### 4.2 Build and output
- **Root `package.json` scripts (new):**
  - `"build:web-app": "node scripts/web-app-build.ts"`. It sets `WP_WEB=1` and `EXPO_PUBLIC_WP_SCAN_HOOK=0`, runs `pnpm --filter @wp/mobile exec expo export -p web --output-dir dist-web --clear`, runs the AC-1 checks, then writes **`.vercel/output/`** (Build Output API v3): `static/` = the export, plus `config.json` with the routes in §4.3.
  - `"serve:web-app": "node scripts/web-app-serve.ts"`: a tiny Node `http` server on `127.0.0.1:8081` that reads `.vercel/output/config.json` and applies **the same headers and fallback** (CI and local only).
- **Script guards:** both scripts read no secrets.
  - `web-app-build.ts` takes the public `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` (publishable key on staging/prod, D-67), `EXPO_PUBLIC_SENTRY_DSN` and `EXPO_PUBLIC_WP_ENV` from the environment.
  - Refusals (AC-1): a URL that is not a Supabase/local origin, a key that starts with `sb_secret_`, or a JWT key whose payload `role` is `service_role`.
- Output is deterministic for the same commit and env. The CSP is computed from `EXPO_PUBLIC_SUPABASE_URL` at build time, so each environment gets its own exact `connect-src`.

### 4.3 Routes (`config.json`, in this order)
1. `{ src: '^/_expo/static/(.*)$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true }`
2. `{ src: '^/(.*)$', headers: <security headers §4.4>, continue: true }`
3. `{ handle: 'filesystem' }`
4. `{ src: '^/_expo/.*$', status: 404 }` (a missing hashed file never becomes HTML)
5. `{ src: '^/(.*)$', dest: '/index.html', headers: { 'Cache-Control': 'no-cache' } }` (SPA fallback; `index.html` itself also gets `no-cache` through a route `{ src: '^/(index\\.html)?$', headers: { 'Cache-Control': 'no-cache' }, continue: true }` placed before 3)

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
- **`script-src 'self'`**, with no `'unsafe-inline'` and no `'unsafe-eval'`: the export has no inline script [Evidence: P6 `index.html`], and no `eval` runs in browsers (P7). Async route chunks load as same-origin `<script src>`.
- **`style-src 'unsafe-inline'`:** needed for the inline `<style id="expo-reset">` and RNW's runtime stylesheet [Evidence: P6; RNW behaviour Likely]. Risk is low because scripts stay strict; the console uses the same. Later tightening: a `'sha256-…'` hash of `expo-reset` once A1 proves RNW needs no inline `<style>` text.
- **`connect-src`** has no `'self'`, because no same-origin fetch is needed after §3.4.
- **Sentry:** one listed ingest host family, the same as the console. Event payloads are scrubbed (§3.7).
- No Trusted Types in R1.1 (later item; RNW compatibility is unproven).

### 4.5 Deploy order (`deploy.yml`; per environment)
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

### 6.3 Shared-tablet idle timeout
- **Proposed value (OWNER OD-2):** `IDLE_SIGN_OUT_MS = 30 min` for accounts with a `staff` or `center_admin` role (from `my_role_assignments`, already read), and **no idle sign-out for member-only accounts** (own phone).
  - Reason: staff wait between peaks; 15 min would force a PIN entry at most peak starts, while 30 min still clears a tablet left unattended after a shift.
  - Option (b): 30 min for everyone (members then sign in again at nearly every visit).
  - Option (c): 15 min for staff (stricter, more PIN entries).
- **Mechanism (web only, `webPlatform.web.ts`):**
  - `pointerdown`, `keydown` and `touchstart` (passive, capture) write `wp_last_input_at` (epoch ms) to localStorage at most once per 15 s. Other tabs see it through the `storage` event, so the timer is shared across tabs of the origin.
  - A check runs every 30 s and on `visibilitychange` → visible. If a session exists, the role qualifies and `now − last_input ≥ IDLE_SIGN_OUT_MS`, it calls `signOutLocal()`.
  - Polling does not count as input.
  - A hidden tab that becomes visible after the limit signs out before any poll runs: the check runs on the visibility event first.
- **Sign out (visible):** every signed-in web screen shows Sign out (designer places it). It calls the existing `signOutLocal()` (`scope: 'local'`; architecture Auth & permissions, "Sign-outs use scope: 'local'"). This deletes this session server-side (D-34: its tokens stop working at once), clears localStorage, and other tabs drop their session [Likely: auth-js broadcasts `SIGNED_OUT` across tabs]. Offline sign-out clears locally; the server session then lives until its refresh token is used or expires (accepted; same as Android).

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

### 6.8 Screen wake (14-B, designer)
A counter tablet that sleeps hides the page, so polling pauses (correct, D-57). Keeping it awake (Screen Wake Lock API) is a 14-B design choice with no security impact.

## Existing code affected
| Area | File | Change |
|---|---|---|
| Functions | `_shared/cors.ts` (new), `_shared/http.ts` (comment only), `pin-login/index.ts`, `pin-change/index.ts`, `member-checkin/index.ts` (+ header comment "No CORS…"), `queue-action/index.ts` (+ header comment) | `Deno.serve(withCors(handler))` |
| Functions config | `supabase/functions/ci.env` | `WEB_APP_ORIGINS` per A1 |
| Mobile | `app.json` (delete `platforms` only), `app.config.ts`, `package.json` (2 deps), `src/app/_layout.tsx` (1 import + 1 call) | §3.9, §3.5 |
| Mobile new | `src/lib/secureStorage.web.ts`, `useOnline.web.ts`, `webPlatform.ts`, `webPlatform.web.ts`, `sentry.web.ts`, `src/app/scan.web.tsx` | §3 |
| Mobile (designer-dependent) | `SignInScreen.tsx`/`SetPinScreen.tsx` (web-only autofill props), Sign out placement, signed-out `/checkin/<slug>` | §2.5, §6.6 |
| Console | `apps/web/app/c/[slug]/page.tsx` | link (AC-9) |
| Scripts | `scripts/web-app-build.ts`, `scripts/web-app-serve.ts` (new), root `package.json` (2 scripts) | §4.2 |
| CI | `.github/workflows/ci.yml` (job `web-app e2e`), `deploy.yml` (secret + web-app step), `regression.yml` (hosted web-app subset) | §4.5, Test strategy |
| Lockfile | `pnpm-lock.yaml` | 2 deps |

**Existing tests that stay green unedited (checked):**
- `mobile-native-unchanged.test.sh` (P2/P4);
- `checkin-landing.spec.ts` (additive link);
- `smoke.spec.ts` and function tests "no CORS header" (no `Origin` sent);
- `eas-scan-hook.test.sh` (no eas.json change);
- jest suites (native files untouched).

**Existing tests needing owner-approved edits:** none, unless OD-4 (reword the `/c` sentences) or the A1 fallback forces otherwise.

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
   - (c) browser session in localStorage, `detectSessionInUrl:false`, CSP `script-src 'self'`, idle sign-out for staff/center_admin accounts, visible local sign-out;
   - (d) platform code only in `.web` siblings, plus the `_layout.tsx` hook;
   - (e) `WP_WEB=1` only on the web-app build, `platforms` set in `app.config.ts`, and no `apps/mobile` scripts (fingerprint);
   - (f) no camera on web in R1.1, and `/c/<slug>` links to the web app's `/checkin/<slug>`;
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
    - prod smoke rows from API §1.
12. **Sentry:** `wp-mobile` also receives web events (`dist: web`; DOM and console breadcrumbs off).
13. **Test paths:** unchanged if the web-app Playwright specs live under `apps/web/e2e/web-app/**` (recommended); a new location would need adding.

## Risks
| # | Risk | Likelihood / impact | Control |
|---|---|---|---|
| R-1 | The local gateway's CORS collides with the function's (duplicate ACAO), so CI browser tests fail | Medium / blocks 14-A CI | Spike A1 day 1; fallback = empty `WEB_APP_ORIGINS` in `ci.env`, function CORS proven by Deno unit tests + hosted nightly/staging |
| R-2 | `@sentry/react-native` misbehaves on web | Medium / low | A1; fallback `@sentry/react` in `sentry.web.ts` only |
| R-3 | Expo Router ignores `scan.web.tsx`, so camera code enters the web bundle | Low / low | A1 bundle check; Metro web-only stub fallback (§3.6) |
| R-4 | XSS on the web-app origin steals the refresh token or drives the four functions | Low / high | Owner-accepted (O-2, O-3); strict `script-src`, no HTML sinks (scripts test), D-34 revocation, per-actor limits, SQL authZ, audit |
| R-5 | Shared tablet left signed in | Medium / medium | Idle sign-out (OD-2), visible Sign out, autofill off; owner-accepted residual |
| R-6 | `WP_WEB` leaks into an Android/EAS build env, so the fingerprint changes and the APK builds with web in `platforms` | Low / medium (guard fails loudly) | Scripts test pins where `WP_WEB` may appear; guard check 3 |
| R-7 | Safari ITP 7-day storage expiry forces re-sign-in | Likely / low | Accepted UX cost; designer note |
| R-8 | Real iPad Safari differs from Playwright WebKit (Linux) | Medium / medium | Manual tablet check at the staging gate (OD-5 device still undecided) |
| R-9 | Lockfile change causes one cold E2E APK build (+~15 min once) | Certain / low | Expected; note in the PR |
| R-10 | First-load size on slow 4G pushes check-in toward 60 s | Low / medium | Bundle budget gate (≤ 900 KB gz), immutable caching, stopwatch |
| R-11 | Egress and reads grow with web staff tabs left open | Low / low | D-57 pause on hidden; idle sign-out stops polling; egress check at release |
| R-12 | CSP `style-src 'unsafe-inline'` allows CSS injection | Low / low | No HTML sinks; scripts strict; hash later |

## Out of scope
Everything in the intent's out-of-scope list (iOS native, store listings, PWA/offline/service worker, push, tablet redesign, admin features, iOS vibration fallback). Also out: camera on web, a same-origin proxy, Trusted Types and per-platform analytics columns.

## Owner decisions needed (spec gate; recommendation first)
- **OD-1 Web-app domains:** `wellnesspass-app-dev.vercel.app`, `wellnesspass-app-staging.vercel.app`, `wellness-pass-app.vercel.app` (prod), with Vercel protection on dev/staging. Needed before the first deploy (CORS lists and the `/c` link depend on it).
- **OD-2 Idle sign-out:** 30 min for staff/center_admin accounts, none for member-only accounts (recommended). Alternatives: 30 min for all, or 15 min for staff.
- **OD-3 `app.json` edit:** approve deleting exactly `"platforms": ["android"]` (moved to `app.config.ts`). Proven fingerprint-neutral (P4); needed because Expo CLI reads the raw `app.json` (P5).
- **OD-4 `/c/<slug>` copy:** add the link and keep both pinned sentences, with no test edit (recommended). A reword needs an owner-approved edit of `checkin-landing.spec.ts`.
- **OD-5 Pilot counter device** (open since the intent): until named, Playwright covers Chromium (Pixel-class) and WebKit (iPad-class) equally, and the manual staging check uses one Android tablet in Chrome and one iPad in Safari.
- **OD-6 New release checklist and prod smoke rows** (Architecture changes item 11, API §1): approve with the spec.
- **DEFAULTS (standing instruction 22 Dec 23:09):**
  - no `scanToSubmitMs` on web;
  - WebKit on every PR (moves to label + nightly only if the job breaks the 10-min target; that would be an owner call);
  - live-region shim instead of call-site edits;
  - `.web` siblings everywhere.

## Test strategy inputs (for the tester; tester owns all tests)
1. **CI job `web-app e2e` (every PR, ephemeral stack; new, single step, never batched: CI workflow change).**
   - Setup: `supabase start` + functions serve + seed, as `web e2e` does; then `pnpm build:web-app` with local `EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` and the local anon key; then `pnpm serve:web-app &`.
   - Run: Playwright projects `web-app-chromium` (Pixel 7 emulation), `web-app-webkit` (iPad (gen 7) emulation) and `web-app-desktop` (Desktop Chrome, smoke subset), with specs under `apps/web/e2e/web-app/**` and `baseURL: http://localhost:8081`.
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
   | `checkin-permission.yaml` | **no web counterpart** (no camera); web `/scan` static screen instead | 14-A |
   | `access-changed.yaml` | role revoked while signed in | 14-B |
   | `signin-staff.yaml`, `staff-center-chooser.yaml`, `staff-multi-center.yaml` | staff sign-in, chooser | 14-B |
   | `staff-queue.yaml`, `staff-counter-switch.yaml` + 11-B flows (Ready, Post-serve, FIFO, My queue/All, takeover) | staff queue R1.1 | 14-B (after 11-B; names fixed when 11-B merges) |
   | `staff-guest.yaml`, `staff-guest-cancel.yaml`, `staff-cancel-refund.yaml` | guest, cancel/refund, Not served | 14-B |
   | `staff-member-view.yaml`, `staff-checkin-member-view.yaml` | member view as staff | 14-B |
   | — (new) | idle sign-out (clock install), two-tab sign-out, autofill attributes, CSP/headers, deep-link D-51 cases, `/_sitemap` + unknown path, `/c/<slug>` link href | 14-A (idle for staff in 14-B) |

   Tap counts: the staff flows in 14-B assert the same number of clicks as `maestro-taps.test.sh` pins after 11-B (intent metric 1).
7. **Data hygiene:** pool members only for writes; the CORS and headers smoke is read-only and prod-safe; no real names or phones.

## Spike A1 (first 14-A step; builder, ≤ 0.5 day; result recorded in plan.md before anything else)
1. Local gateway + function CORS through a real browser (R-1): one preflight + POST from `http://localhost:8081` to `member-checkin` with `WEB_APP_ORIGINS` set and unset; record the headers.
2. `scan.web.tsx` picked by Expo Router and no `expo-camera` web code in the bundle (R-3).
3. `@sentry/react-native` init on web in Chromium + WebKit (R-2).
4. The app boots under the exact CSP with 0 violations (style handling, async chunks).

## 14-A / 14-B split
- **14-A: web setup + member flow (beside 11-B; merge order 11-A → 14-A → 11-B → 14-B):** A1 spike; §3 shims; CORS (§1); build/serve scripts and headers (§4.2–4.4); `/c` link; Sign out + idle sign-out infrastructure (idle active for any staff role from day one, so a staff account opening the web app early is protected); member parity tests; CI job; `deploy.yml`/`regression.yml`; architecture.md D-71 at the lock. It touches no staff screen file (`src/components/queue/**`, `StaffHome`, `StaffCenterChooser`), so it does not collide with 11-B.
  - *Files that change (hint):* `supabase/functions/_shared/cors.ts` (new), `_shared/http.ts`, `pin-login/index.ts`, `pin-change/index.ts`, `member-checkin/index.ts`, `queue-action/index.ts`, `supabase/functions/ci.env`; `apps/mobile/app.json`, `app.config.ts`, `package.json`, `src/app/_layout.tsx`, `src/app/scan.web.tsx` (new), `src/lib/{secureStorage,useOnline,sentry,webPlatform}.web.ts` (new), `src/lib/webPlatform.ts` (new), `src/components/SignInScreen.tsx`, `SetPinScreen.tsx` (web autofill props), member Sign out placement per the designer (`MemberWallet.tsx`/`HomeScreen.tsx`); `apps/web/app/c/[slug]/page.tsx`; `scripts/web-app-build.ts`, `scripts/web-app-serve.ts` (new); root `package.json`; `pnpm-lock.yaml`; `.github/workflows/{ci,deploy,regression}.yml`; tests (tester): `apps/web/e2e/web-app/**`, `apps/web/playwright.config.ts`, `supabase/tests/functions/cors.test.ts`, `scripts/tests/web-app-*.test.ts`, `apps/mobile/src/lib/*.web.test.ts`; `sdlc/product/architecture.md` (only under the lock).
- **14-B: staff flow (after 11-B merges):** staff screens on web (centred layout, keyboard/Enter on desktop, Sign out on the queue, optional wake lock per the designer), staff parity tests incl. 11-B flows and tap counts, tablet checks on staging (Android Chrome tablet + iPad Safari), the release checklist rows.
  - *Files that change (hint):* `src/components/queue/**` and `StaffHome.tsx`/`StaffCenterChooser.tsx` (web-only layout/keyboard props or `.web` siblings), `apps/web/e2e/web-app/staff-*.spec.ts` (tester), `sdlc/releases/R1.1.md` checklist rows. No functions, CI or config files beyond 14-A (if 14-B needs any, that is a spec change).
