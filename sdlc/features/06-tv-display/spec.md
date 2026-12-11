# Spec: Center TV token board
Intent: ./intent.md · Status: approved (owner, 11 Dec 2026, 13:53 IST) · Date: 2026-12-11
Merged by the orchestrator from the architect's technical sections (768e9a8) and the designer's UX section; the tester adds "Test strategy". Role preambles: architect l.1–6 and designer l.1–6 of the part files (git history).

## Summary of the design
- **DB:** one migration grants anon EXECUTE on the unchanged 05 `tv_board(text)` and adds `public.tv_settings()`, a no-argument definer function that returns only `tv_poll_interval_ms`. anon still reads no table and no view.
- **Web:** `/tv/<slug>` becomes a **Route Handler** that returns one small server-built HTML document (inline plain CSS, no Tailwind, no React and no Next.js client runtime on the TV). One **ES5** script, `apps/web/public/tv-board.js` (written in TypeScript under `apps/web/tv-client/` and compiled to ES5 by the already-installed `typescript`; the output is committed), polls PostgREST directly with `XMLHttpRequest`, renders the board and runs the freshness rules. An inline watchdog shows the fallback text if the script has not started within 20 s.
- **No Android fingerprint input changes:** no npm dependency, nothing in `packages/**`, `apps/mobile/**`, root `package.json`, lockfile or the other listed files [Certain: the file list under API below is complete]. The three `@wp/domain` rules the script needs (`normalizePollInterval`, `pollIsStale`, `formatToken`) are mirrored in the client and pinned to the domain originals by a parity test.
- **Two variants for the owner (see "Design variant R" under API):** this spec describes **variant E** (ES5 client, any old TV engine). **Variant R** (standard React client page, `@wp/domain` imported directly) uses the same migration, request contract, test IDs and UX. The owner picks one once the TV's user-agent is known (OQ-2, OQ-12). Planner sizing: E ≈ 8–10 days, R ≈ 6–7 days.
- **One workflow change, only if the owner approves OQ-11:** one `ci.yml` step for the down-script test `06_down.test.sh`, as 03–05 have.

## Functional requirements (technical)
- **FR-1 Anon read path (DB).** anon may EXECUTE `public.tv_board(text)` (body, signature and result unchanged from 05) and `public.tv_settings()`. No other grant to anon changes. `authenticated` gets neither.
- **FR-2 TV page.** `GET /tv/<slug>` returns a complete HTML document built on the server. It contains no token data and no database value (UX §5a, UX-AC-27). It reads nothing from the database. A slug that fails `isValidCenterSlug` gets 404 with a plain page, as `/c/<slug>` does (D-47). Every valid slug gets the same document apart from the slug inside the client config and the server time. `HEAD /tv/<slug>` returns the same headers and no body.
- **FR-3 Poll client.** `tv-board.js` polls `tv_board` as anon every `tv_poll_interval_ms` with one request in flight, pauses while the page is hidden, reads once on return, and hides tokens once the last good read is older than 2 × interval (05 AC-19a, owner O-7).
- **FR-4 Settings.** The client reads `tv_settings()` at start, on each return to visible, and every 10 min (`SETTINGS_REFRESH_MS`). The first failure → 2000 ms. A later failure keeps the last good value. Every value goes through the mirrored `normalizePollInterval` (05 AC-19b).
- **FR-5 Rendering.** Columns, rows, overflow, states, copy, test IDs and `data-state` follow the "UX flows & screens" section §2–§8. Server text never goes into `innerHTML`. Rows are built with `createElement` + `textContent`, and icons are cloned from hidden SVG prototypes in the server HTML.
- **FR-6 Clock.** The clock and the "updated" times are Asia/Kolkata, computed as UTC + 05:30 by arithmetic. No `Intl` and no `toLocale*` (designer Q1). The device clock is corrected by the server time embedded in the page (TV clocks are often wrong).
- **FR-7 Fallback.** With JS disabled, `<noscript>` shows the fallback and hides the starting panel. With JS on but the script not started within 20 s, an inline ES3 watchdog sets `data-state="fallback"` and shows the fallback (UX-AC-25, UX-AC-26).
- **FR-8 Reload (only if the owner says yes, OQ-5).** The client reloads the page itself only right after a successful `HEAD /tv/<slug>` that shows a new release, or once a day at 04:00 IST. It never reloads after a failed check.
- **FR-9 Pixel shift (only if the owner keeps it, UX Q3).** Every 10 min the client moves the safe-area content to the next of four offsets by changing one class on `tv-board`. No animation.
- **FR-10 Checks.** pgTAP (grants, isolation, anon behaviour), Vitest (HTML builder, ES5 script logic, ES5 baseline, domain parity), Playwright (UX-ACs, privacy, protection), the CI visibility check, nightly T15/T16, prod smoke rows (see "Test strategy").

### Technical acceptance criteria (tester writes these; UX-ACs are in "UX flows & screens" §7)
- **AC-1 Grants.** anon has EXECUTE on `public.tv_board(text)` and `public.tv_settings()`. It has none on any other public SECURITY DEFINER function. PUBLIC and authenticated have EXECUTE on neither. service_role has EXECUTE on both. `tv_settings` is `language sql`, STABLE, SECURITY DEFINER, `search_path ''`, `returns integer`, no arguments. No new sequence. anon holds no table, view, column or sequence privilege in schemas `public` and `private` (an invariant checked by a catalog sweep in 0040: `has_table_privilege` for SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on every relation, `has_column_privilege` on every column, `has_sequence_privilege` on every sequence) [Likely: the only anon table grant ever written, `profiles` in 20261130000001, is refused by 0001 l.43/49 today, and 0009/0013/0037 assert anon nothing on the tables, views and sequences they name; the sweep itself is not yet verified, so if it fails on the red run for a pre-06 object, that is a pre-existing finding for the architect, not a 06 change].
- **AC-2 Anon behaviour.** As anon: `tv_board('<active center with orders today>')` returns exactly the owner's result for the same call. Unknown, malformed (`'BAD_'`, 10 KB string), pattern (`'e2e-iso3-%'`) and inactive slugs → 0 rows, no error. `tv_settings()` returns the stored `tv_poll_interval_ms` (2000 by default, and e.g. 3000 after the owner changes it in the test transaction). anon SELECT on `platform_settings`, `staff_queue`, `staff_unserved_visits`, `visits`, `orders`, `centers` → 42501.
- **AC-3 HTML.** `renderTvHtml` output (Vitest): has `<!doctype html>`, `<html lang="en">`, the title from UX-AC-1, one `<script type="application/json" id="tv-config">` whose JSON has exactly the keys under "Client config", `<script src="/tv-board.js?v=<release7>">`, the inline watchdog, `<noscript>`, the test IDs of UX §8 that exist before JS runs, and no `tv-row-` id. **Escaping:** inside the config JSON every `<` is written as the six characters `\u003c` (backslash, `u`, `0`, `0`, `3`, `c`); testable: the text between `<script type="application/json" id="tv-config">` and the next `</script>` contains no `<` character, and `JSON.parse` of that text equals the config object (a test slug cannot hold `<`, so the test also calls the escaper directly on `a</script><b`). **Styles:** every class name used in the HTML is defined by a selector in the one inline `<style>`; the HTML references no `/_next/` URL and has no `<link rel="stylesheet">`.
- **AC-4 Headers.** `/tv/<slug>` responses carry `Cache-Control: no-store`, `Content-Type: text/html; charset=utf-8`, `X-Robots-Tag: noindex`, `x-wp-release: <release7>`, and the `next.config.ts` security headers (the CSP among them) [Likely: `headers()` applies to Route Handlers; the Playwright test proves it].
- **AC-4b Invalid slug and HEAD (FR-2).** `GET /tv/<s>` for a slug that fails `isValidCenterSlug` (e.g. `BAD_`, `a`, a 41-character slug) or is reserved (`demo`, `tv`, `admin`) → 404, the `renderTvNotFoundHtml()` page, no `<script src`, no `tv-config`, the AC-4 headers. `HEAD /tv/<valid slug>` → 200, the same headers as GET (incl. `x-wp-release`), empty body. `HEAD /tv/BAD_` → 404, empty body.
- **AC-5 Poll request.** Each board read is exactly the request under "API: board read". Each settings read is exactly the request under "API: settings read". No `Authorization` header and no cookie is sent to Supabase. Playwright checks method, URL, body and headers through `page.route`.
- **AC-5b Settings (FR-4).** With a settings double returning `3000`, board reads start 3000 ms apart from the next read on. The first settings read failing → reads 2000 ms apart. A later settings read failing after a good `3000` → still 3000. An out-of-range or non-integer value (`999`, `30001`, `2500.5`, `"3000"`) → 2000. Settings are read once at start, again at start + 600,000 ms (and every 600,000 ms after), and once on each `visibilitychange` to visible; never more often.
- **AC-6 One in flight; cadence.** With a held response, no second board request starts, however long the hold. After an answer at time t (success or failure), the next request starts at `max(t, start + interval)`, where start is the previous request's start. A request with no answer is aborted after `requestTimeoutMs(interval)` and counts as failed.
- **AC-7 Hidden.** While `document.hidden` (or `webkitHidden`) is true, no board or settings request starts. On `visibilitychange` to visible: one board read and one settings read at once.
- **AC-8 Offline flag ignored (designer Q2).** With `navigator.onLine === false` the client still polls at the interval. The `online` event triggers one immediate read if none is in flight.
- **AC-9 Errors, no backoff.** A non-200 status, a body that is not a JSON array of valid rows, a network error or a timeout is a failed read. The next read is still at the normal interval (no exponential backoff). The cadence never rises above one read per interval.
- **AC-10 ES5 baseline.** `public/tv-board.js` parses as ES5.1 script and uses no API on the deny list under "Browser floor" (Vitest AST check, no new dependency: it uses the `typescript` package `apps/web` already has).
- **AC-11 Parity.** On a fixed input table, the script's `normalizePollInterval`, `pollIsStale` and `formatToken` give the same results as `@wp/domain`'s (for `formatToken`: the same string for 1–9999; for invalid input the script returns `''` where the domain throws).
- **AC-12 CI visibility (mechanics; intent metric 1).** On the ephemeral stack, the board polls a fixture center at the real default interval (2000 ms, real clock). A staff session sends 10 `queue-action` advances at random offsets. For each, (time the TV DOM first shows the new state − time the staff call got its answer) ≤ 3000 ms for every sample (10 samples, so the gate is **max ≤ 3000 ms**; nearest-rank p95 equals the max at n = 10). Every sample is printed.
- **AC-13 Privacy on the wire.** Every board response the page receives has rows whose keys are exactly `token_no, kind, state`. Every settings response is one JSON integer. The real-stack page's network log holds no other Supabase URL.
- **AC-14 Vercel protection.** See "Vercel protection" under Non-functional requirements → Security.
- **AC-15 Timing (nightly, dev).** T15 and T16 as under Performance.
- **AC-16 Isolation (anon).** As anon, `tv_board('<slug of center B>')` returns exactly the owner's result for B and none of center A's tokens, where A and B both have open orders today (and vice versa). New cells in 0030 part 6 (additive; no ruling needed).
- **AC-17 Staging TV stopwatch (manual, release gate; intent metric 1).** On the pilot TV (or the device the owner names under OQ-3), ≥ 20 samples of "staff tap → change visible on the TV", measured with a stopwatch or a video at the staging test center at the platform default interval (2000 ms). Pass: p95 ≤ interval + 1 s (≤ 3 s at 2000 ms). Raw samples, the interval, the device and the access method (OQ-3) go to `sdlc/releases/R1/`.
- **UX-AC-2b Clock corrected by server time (FR-6).** With the device clock 3 h behind the server (`page.clock` set to `serverNow − 3 h` while the page's `serverNow` is real), `tv-clock` shows the server's IST `HH:MM` (± 1 min), and the connection line's `updated` time is IST from the corrected clock. With `serverNow` unparsable, the device clock is used (offset 0) and nothing throws.

## Non-functional requirements
### Performance
- **Path:** TV browser → Supabase gateway (ap-south-1) → PostgREST → `tv_board`. No Vercel function per poll [Certain: the page calls Supabase directly].
- **DB cost per call:** a unique-index lookup on `centers.slug`, then the center's visits of the service day via `visits_token_per_day (center_id, service_day, token_no)`, then ≤ 2 orders per visit via `orders_one_per_kind`, sort, limit 200 [Likely: 05 Risk 17; no `served_at` index]. Expected ≈ 1–3 ms at pilot volume [Likely]. `tv_settings()` is one single-row read [Certain].
- **T15 (new, nightly (b), dev, gated):** 20 × the exact board request of the TV (POST `rpc/tv_board?select=token_no,kind,state`, anon key only, no sign-in) for slug `vol-a` from the runner. Every reply 200 and a JSON array. **p95 ≤ 1 s**, median reported. This is the read half of "interval + 1 s", as T14 is for staff (the US runner makes it pessimistic for an Indian TV). No preflight in the timed call (curl sends none); preflight cost is covered by the probe below and the real-TV stopwatch.
- **T16 (new, nightly (b), dev, gated):** in its **own** rolled-back psql step `T16`, which builds the same 150-visit queue at vol-a as T10 (volume members 0032–0181) and prints `t16|<rows>` (must be 150, so the run is not vacuous); then 3 warm-ups + 30 × `set local role anon; explain (analyze, format json) select * from public.tv_board('vol-a'); reset role;`. Gate: "Execution Time" **p95 ≤ 50 ms** (D-43 convention). The definer function is not inlined, so the plan shows one Function Scan; Execution Time still covers the whole call [Likely]. T10's output contract and its stub tests stay unchanged. Cost ≈ 5–10 s per night, no seed change.
- Both live in `scripts/tests/volume-timing.test.sh --full` (tester-owned test path). regression.yml needs no change for them [Certain: step (b) runs that script].
- **Freshness budget:** visible delay ≤ interval + one read round trip. At 2000 ms: ≤ 3 s when the round trip (including a preflight if not cached) is ≤ 1 s.

### Security
- **What anon gets:** two definer functions. `tv_board(slug)` returns token number, counter (order kind), state and two times for the current service day of an active center. 06's client asks only for `token_no, kind, state`. `tv_settings()` returns one integer. Neither returns ids, labels, names, phones, balances or other setting values [Certain: 05 M2 body; FR-1].
- **Exposure, stated plainly:**
  1. Anyone with the anon key can call both functions for any slug, at any rate. The anon key is public by design (it is in every web page and APK) [Certain]. There is **no rate limit** beyond Supabase's platform limits [Likely: PostgREST has none of its own; the 01 `hit_rate_limit` covers Edge Functions only].
  2. A center's token numbers and their states and times are public for the day. This is the board itself (owner O-3: public URL).
  3. **Existence oracle:** unknown, malformed and inactive slugs return `[]` with status 200, the same as an active center with an empty queue [Certain: 05 AC-19]. An active center **with** orders today is visibly active. Slugs are already printed on public QR posters (D-47), so this adds nothing a passer-by lacks [Likely]. Timing: both paths are index probes that differ by well under 1 ms, far below internet jitter (tens of ms) [Likely; not proven]. No timing test is proposed.
  4. **DoS:** a flood of anon calls takes PostgREST pool connections. A flood could slow the staff queue and actions on the same project. This exposure already exists for every anon endpoint (an anon 42501 refusal also runs in the DB). `tv_board` makes each call a little more expensive (≈ 1–3 ms instead of ≈ 0.3 ms) [Likely]. Statement timeout for anon on hosted is 3 s [Likely: Supabase default]. Mitigation if abused: revoke anon EXECUTE in an emergency migration (TVs then show "Reconnecting…", fail closed), then move to an Edge Function with a per-IP limit (intent O-2 (c)). Accepted risk for the pilot, owner OQ-7.
  5. **Is the 200-row cap and the plan enough?** For the pilot, yes [Likely]: the cap bounds the payload (≈ 10 KB at 200 rows with three columns) and the plan is index-only up to the day's orders of one center. T16 gates DB time on every nightly.
- **No secret reaches the TV:** the page carries only the public Supabase URL and the anon key, both already `NEXT_PUBLIC_*` [Certain: deploy.yml]. No service-role key enters the Vercel runtime [Certain: not needed].
- **CSP:** unchanged. `connect-src` already lists `NEXT_PUBLIC_SUPABASE_URL` [Certain: next.config.ts]. `script-src 'self' 'unsafe-inline'` allows `/tv-board.js` and the inline watchdog [Certain]. The JSON config block is not executed and is not subject to `script-src`. Debt: if nonce-based CSP lands later, the watchdog needs the nonce.
- **Injection:** the slug is validated by `isValidCenterSlug` (`^[a-z0-9]+(-[a-z0-9]+)*$`, 3–40 chars) before it enters the HTML [Certain: slug.ts]. The config JSON is still escaped: every `<` → `\u003c` (AC-3). Server data never reaches `innerHTML`; unknown state strings map to the fixed "Ask at the counter" label and are never printed.
- **CORS:** the request carries `apikey` and `content-type: application/json`, so the browser sends a preflight (OPTIONS) [Certain: neither is CORS-safelisted with that value]. Supabase's gateway answers preflights for any origin [Likely: the browser console already calls Supabase cross-origin]. Whether it sends `Access-Control-Max-Age` (preflight caching) is [Uncertain] → probe P1 below. The TV sends no cookie and no `Authorization` to Supabase.
- **Caching:** POST responses are not cached by browsers or proxies [Certain: HTTP semantics]. This is why the board uses POST, not GET (PostgREST treats every GET query parameter as an RPC argument, so a cache-buster parameter is impossible [Certain]). The HTML is `no-store`. `tv-board.js` is loaded as `/tv-board.js?v=<release7>`, so a deploy changes its URL.
- **Vercel protection (dev, staging):** deploy.yml deploys dev and staging as **preview** (`VENV=preview`; `--prod` only for prod) [Certain: deploy.yml l.89–99]. Previews sit behind Vercel protection; CI gets in with the bypass cookie (`VERCEL_AUTOMATION_BYPASS_SECRET`, global-setup.ts) [Certain]. Whether prod (production target) is protected is [Uncertain]: Vercel's standard protection covers previews only [Likely]; the owner confirms on the project settings (OQ-6).
  - **Nightly check "Vercel protection from 06", made concrete:** a Playwright test `apps/web/e2e/tv-protection.spec.ts` (tester-owned, tag `@smoke`) opens `/tv/e2e-center` in a **fresh** request context (no storageState, so no bypass cookie, `maxRedirects: 0`).
    - Hosted with `TARGET` = `dev` or `staging` → "protected": status ≠ 200 **and** the body lacks `data-testid="tv-board"`. Then the same request with the header `x-vercel-protection-bypass: <secret>` → 200 and the body has `data-testid="tv-board"`.
    - Hosted with `TARGET` = `prod` → "open": 200 and the marker, with no cookie or header (proves a real TV can open it).
    - Local (`WP_BASE_URL` on localhost, PR CI) → "open".
    - `TARGET` is already a workflow-level env in regression.yml [Certain: l.24], so **no workflow change** is needed. The secret is never printed (Playwright request headers are not logged with `trace: 'off'` on hosted [Certain: playwright.config.ts]).
### Privacy
- The browser receives only `token_no, kind, state` rows and one integer. The HTML holds no member data, no center name and no database value. No log on our side records the TV's requests (Supabase API logs record them on the platform; they hold the slug and the client IP [Likely]).
- The anon key and the project URL in the page are public by design.
- **Test hazard for UX-AC-21 (no 10-digit run starting 6–9):** the HTML must not carry long digit runs. So the server time goes into the config as an ISO string (`2026-12-11T09:00:00.000Z`), not epoch ms, and the release as its first 7 characters. The privacy regex should use word boundaries, as `tv.spec.ts` does today [Certain: `\b[6-9]\d{9}\b`].

### Egress and load estimate (one TV, 2 s, 10 h/day, PostgREST direct)
- Polls: 10 h × 1,800/h = **18,000 board reads/day** (+ 60 settings reads, + ≤ 60 `HEAD /tv` if FR-8 is on).
- Board response: headers ≈ 0.6 KB [Likely] + body ≈ 50 B per row (`{"token_no":12,"kind":"shake","state":"preparing"},`). Empty board ≈ 0.6 KB; 20 rows ≈ 1.6 KB; 200 rows ≈ 10.6 KB. Gzip shrinks the body only [Likely].
- Preflight responses ≈ 0.4 KB each, worst case one per poll if the gateway sends no `Access-Control-Max-Age` (Chromium caches a preflight for 5 s by default when the header is absent, so at 2 s about 1 in 3 polls preflights [Likely]).
- **Per day:** empty ≈ 11–18 MB; 20 rows all day ≈ 29–36 MB. **Per 30-day month: ≈ 0.3–1.1 GB** per TV at 10 h/day. A TV left on 24 h on dev or staging: × 2.4 ≈ **0.8–2.6 GB/month**, i.e. up to half of the free 5 GB [Likely]. Prod Pro (250 GB): negligible.
- TV browsers do not hide the page while it is on screen, so pause-when-hidden rarely saves anything on a TV; switching the TV off at closing does (UX set-up sheet step 7).
- Vercel: one function call per page load, plus ≤ 60 `HEAD` calls/day if FR-8 is on, plus one static file per load. No per-poll Vercel cost [Certain].
- Supabase bills no per-request fee on these plans [Likely]; the load is ≈ 0.5 calls/s per TV.

### Browser floor (owner O-5: the TV's own browser, model unknown)
- **What our build targets today:** `apps/web` has no `browserslist` [Certain: package.json, no `.browserslistrc`]. Next.js 16's default targets are modern evergreen browsers (Chrome/Edge/Firefox ≈ 111+, Safari ≈ 16.4+) [Uncertain: from the Next.js 16 release notes as I recall them; `node_modules` is not installed here, so I could not read Next's own config]. Tailwind v4 output needs cascade layers (`@layer`) and similar features, roughly the same floor [Likely]. An engine without `@layer` drops every layered rule, so the page would be unstyled [Likely]. Next's client runtime is pre-compiled and is not lowered by a browserslist [Likely]. Many built-in TV browsers from 2017–2021 run Chromium 38–79 or old WebKit [Likely]. **So the standard React page would likely fail on an old TV.** That is why the TV page has no React, no Next client runtime and no Tailwind.
- **Floor of the 06 design** (what `tv-board.js` and the HTML may use):
  - Syntax: ES5.1, `'use strict'` inside one IIFE. No `let`/`const`, arrow functions, classes, template literals, destructuring, spread, default parameters, `for…of`, getters in literals, trailing commas in calls.
  - Allowed APIs: `XMLHttpRequest` (`open`, `setRequestHeader`, `send`, `abort`, `status`, `responseText`, `getResponseHeader`, `onreadystatechange`), `JSON.parse`/`stringify`, `Date.now`, `Date.parse` (ISO, with an `isNaN` fallback to offset 0), `Array.prototype.forEach/map/filter/join/push/slice`, `String(…)`, `Math`, `document.getElementById/createElement/createTextNode`, `cloneNode`, `appendChild/removeChild/insertBefore`, `textContent`, `setAttribute/getAttribute`, `addEventListener`, `setTimeout/clearTimeout/setInterval`, `document.hidden`/`webkitHidden`, `location.reload`.
  - Deny list (AC-10): `fetch`, `Promise`, `async`/`await`, `Map`, `Set`, `WeakMap`, `Symbol`, `Proxy`, `Reflect`, `Intl`, any `toLocale*`, `Object.assign`, `Object.entries/values`, `Array.from/of`, `.includes`, `.find`, `.findIndex`, `.padStart`, `.padEnd`, `.startsWith`, `.endsWith`, `.repeat`, `classList`, `dataset`, `URL`, `URLSearchParams`, `AbortController`, `requestAnimationFrame`, `queueMicrotask`, `structuredClone`, `XMLHttpRequest.timeout` (own timer instead).
  - CSS: CSS 2.1 + flexbox (`display:flex` with `-webkit-` prefixes), `vh`/`vw` each with a `px` fallback declared first (UX rule 3), `@media` queries. No custom properties, no `@layer`, no grid, no flex `gap`, no `calc()` without a fallback, no animations or transitions, system fonts only.
  - HTTPS: TLS 1.2 to `*.vercel.app` (or the final domain) and `*.supabase.co`. Old TV trust stores may lack the current roots (e.g. ISRG Root X1 for Let's Encrypt certificates) [Uncertain: depends on the model and its firmware]. **No code can fix that**; only the real-TV check shows it.
- **Not testable in CI:** CI runs Playwright Chromium only. The ES5 AST check stops syntax and API drift; it cannot prove an old engine's behaviour. The real-TV check is the proof.
- **What must be measured on the real TV before the plan is approved** (owner, OQ-2):
  1. Brand, model, year, and the TV OS and version (from the TV's settings).
  2. The browser's user-agent string. The dev site is protected, so read it from any public "what is my user agent" page and send the text (no personal data in it).
  3. Whether that browser opens `https://wellnesspass-dev.vercel.app/` at all (a TLS failure shows a certificate error before Vercel's login wall). A Vercel login page counts as "TLS works".
  4. Screen size in inches and the distance from the farthest point of the queue line (for UX Conflict 2).
- **At the release gate:** the full real-TV check (UX-AC-30) plus the stopwatch (OQ-3).

### Polling contract for the TV (refines 05 "Polling contract", TV column)
| Item | TV (06) |
|---|---|
| Source | POST `rpc/tv_board?select=token_no,kind,state` as anon (D-60) |
| Interval | `tv_settings()` → mirrored `normalizePollInterval`; start 2000 ms |
| Settings refresh | at start, on return to visible, every 600,000 ms; first failure → 2000, later failure → keep last good |
| Runs when | page visible (`document.hidden` false; an engine without the property counts as visible). **`navigator.onLine` is ignored** (designer Q2: old engines misreport it; a failed read is cheap and the cadence never rises) |
| In flight | one board read and one settings read at most; a settings read never blocks a board read |
| Request time limit | `requestTimeoutMs(i) = min(10000, max(3000, i))`, by own timer + `abort()` |
| Errors | no backoff; the next read follows the normal interval |
| Extra reads | on `visibilitychange` → visible; on the `online` event; never after an error |
| Stale | `pollIsStale(lastOkAt, now, interval)` true → `data-state="stale"`, all token rows removed (owner O-7). Never a good read and `now − startedAt > 2 × interval` → stale without a time |
| UI tick | every 1000 ms: recompute the state, the clock and the connection line; re-render only when the rendered text changes |
| Target | commit → visible ≤ interval + 1 s (p95) |

## Data model changes
One migration, under 06's schema lock. No table, column, index, sequence, policy or data change. `tv_board` keeps its 05 body, signature and attributes.

### `supabase/migrations/20261211000002_tv_anon_read.sql`
```sql
-- 06-M1 TV anon read path (06 spec "Data model changes"; owner O-2 (b), 11 Dec 2026; D-60 proposed).
-- The TV's own browser calls two definer functions through PostgREST as anon with the public anon key:
--   public.tv_board(text)   (05 M2, body and signature unchanged): token, kind, state and two times of the current
--                           service day of an active center; 0 rows for an unknown, malformed or inactive slug.
--   public.tv_settings()    (new): the TV poll interval only. anon never reads public.platform_settings.
-- Exception to the "no anon/authenticated EXECUTE on public definers" rule, limited to exactly these two functions
-- (pgTAP 0009 pins the set). No table, sequence (A-37: nothing to revoke) or data change.

-- tv_board: restate the full ACL so the result does not depend on earlier grants.
revoke execute on function public.tv_board(text) from public, authenticated;
grant execute on function public.tv_board(text) to anon, service_role;

-- tv_settings: the TV poll interval (D-59 as amended by D-60). coalesce is defensive only: platform_settings is a
-- guarded single row (05 M1); 2000 = DEFAULT_POLL_INTERVAL_MS. Returns no other setting value.
create function public.tv_settings()
returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.tv_poll_interval_ms from public.platform_settings s), 2000)
$$;
-- Hosted default privileges grant EXECUTE on new public functions to anon and authenticated (D-14): revoke first.
revoke execute on function public.tv_settings() from public, anon, authenticated;
grant execute on function public.tv_settings() to anon, service_role;
```
- **On a fresh DB** (CI `supabase start`, any new environment): runs after `20261210000002` (which creates `tv_board`) and `20261211000001`. Both grants succeed; `tv_settings` is created with the stated ACL [Certain: ordering by file name].
- **On dev/staging/prod:** the same; idempotent in effect (revoke/grant of an existing ACL). PostgREST picks up the new function and grants through Supabase's DDL event trigger that reloads the schema cache [Likely]; earlier migrations rely on the same and none sends `notify pgrst` [Certain: grep]. If the cache were not reloaded, the TV gets 404 `PGRST202` and shows "Reconnecting…" (fail closed) until the next reload.
- **Locks:** `GRANT`/`REVOKE` and `CREATE FUNCTION` take brief catalog locks only; no table lock [Likely].

### `supabase/migrations/down/20261211000002_tv_anon_read.down.sql`
```sql
-- Rollback for 06-M1 20261211000002_tv_anon_read (dev/staging only; never prod). Restores the 05 ACL of
-- public.tv_board (service_role only) and drops public.tv_settings. No data involved, so this down is safe at any
-- time (05 F1's one-way rule concerns downs that drop columns holding data). Effect on running TVs: every read is
-- refused, so boards show "Reconnecting…" (fail closed).
drop function public.tv_settings();
revoke execute on function public.tv_board(text) from public, anon, authenticated;
grant execute on function public.tv_board(text) to service_role;
```
**Down test (architect decision (a), owner OQ-11):** recommend `supabase/tests/migrations/06_down.test.sh` (tester) plus **one** `ci.yml` db-job step `bash supabase/tests/migrations/06_down.test.sh 2>&1 | tee test-results/db-migrations-06.tap; test ${PIPESTATUS[0]} -eq 0`, placed after the 05 downs step and followed by the same `wp-*` cron re-disable as the other migration-test steps (architecture: the `db` job re-disables cron after each migration-test step). The test applies the down, checks `tv_settings` is gone and `tv_board` is EXECUTE service_role only, re-applies the migration and checks AC-1 again. Plus a `regression-wiring.test.sh` check (exactly one db-job step runs `06_down.test.sh`), as for 04/05. Why: 03, 04 and 05 each test their downs in CI [Certain: ci.yml l.129–137]; an untested down is the one path we would run under pressure. Cost ≈ 0.5 day and ≈ 1 min of `db` job. It is a CI change: a single step, never batched (D-44); `ci.yml` is not an Android fingerprint input [Certain]. If the owner prefers "no workflow change" in 06, the alternative is to accept the down untested (grants + one function, no data), and the risk is a broken down found only in an emergency.

### Grants summary after 06-M1
| Object | PUBLIC | anon | authenticated | service_role |
|---|---|---|---|---|
| `public.tv_board(text)` | no | **EXECUTE** (was no) | no | EXECUTE |
| `public.tv_settings()` (new) | no | **EXECUTE** | no | EXECUTE |
| `public.platform_settings` | — | nothing (unchanged) | 3 value columns (unchanged) | SELECT (unchanged) |
| every other object | unchanged | unchanged | unchanged | unchanged |

### Options considered for the TV poll interval (owner asked for a comparison)
| Option | How | Cost | Verdict |
|---|---|---|---|
| (i) `tv_settings()` definer, anon EXECUTE | one more anon RPC, read at start / visible / 10 min | one tiny function; joins the anon allow-list in 0009; no 05 test touched beyond what (b) needs | **Recommended** |
| (ii) interval as a column of `tv_board` | 6th result column | changes a 05 signature and result: 0038 l.400–402 (exact column list) and its privacy guard, 0037 l.417–424 attributes stay but the result string changes; repeats the value 200 times per response; mixes config into data | Rejected |
| (iii) build-time or server-rendered value | HTML carries the interval | build time: a change needs a redeploy (breaks D-59 "no redeploy"). Server time: Vercel needs a DB read path (service key or the same anon function) and the value only refreshes on reload | Rejected |
| (iv) ignore the setting on the TV | fixed 2000 ms | no DB change for settings; D-59's TV setting becomes dead until 08 | Possible fallback if the owner wants no second function |
| (v) anon column grant + anon RLS policy on `platform_settings` | anon reads 1 column | contradicts 0037 l.253, 0030 `platform_settings` anon cells and the prod smoke at smoke.spec.ts l.134–155; exposes a table to anon | Rejected |

## API / interfaces
### API: board read (exact)
```
POST {NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/tv_board?select=token_no,kind,state
apikey: {NEXT_PUBLIC_SUPABASE_ANON_KEY}
Content-Type: application/json
Accept: application/json

{"p_center_slug":"<slug>"}
```
- No `Authorization`, no `Prefer`, no cookie. The gateway runs the call as anon when only `apikey` is sent [Certain in effect: the 05 anon smoke tests send only `apikey` and reach PostgREST as anon (42501), smoke.spec.ts l.111–131]. This works for legacy anon JWT keys and for `sb_publishable_…` keys [Likely]; never put a publishable key in `Authorization`.
- **200:** a JSON array, ≤ 200 items, open rows first (05 order), each exactly `{"token_no": <int 1–9999>, "kind": "tea"|"shake", "state": "<order_state>"}`. `[]` for an unknown, malformed or inactive slug.
- **Client validation (`parseRows`):** the body must parse to an array. An item is kept when `token_no` is an integer 1–9999 and `kind` is `tea` or `shake`. Any other `state` string is kept as "unknown" (UX-AC-6). Items failing these checks are dropped. A body that is not an array → failed read.
- **Errors** (all → failed read, no backoff): 401/42501 (grant missing), 404/`PGRST202` (function not in cache), 5xx, 0 (network, CORS or TLS failure), timeout.

### API: settings read (exact)
```
POST {NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/tv_settings
apikey: {NEXT_PUBLIC_SUPABASE_ANON_KEY}
Content-Type: application/json
Accept: application/json

{}
```
- **200:** one JSON integer, e.g. `2000` (PostgREST returns a scalar function's value bare) [Certain: PostgREST behaviour for scalar returns]. Anything else → failed settings read (FR-4).

### API: release check (only with FR-8)
`HEAD /tv/<slug>` (same origin, cookies as the browser has them). 200 with header `x-wp-release` ≠ config `release` → `location.reload()`. At 04:00 IST (first tick at or after 04:00 on a new IST date) → reload after a 200 `HEAD`. Any non-200 → no reload, retry at the next settings refresh.

### Probe P1 (trivial step, before the builder; Claude on hosted dev with the public anon key)
`curl -si -X OPTIONS "$SUPABASE_URL/rest/v1/rpc/tv_board" -H 'Origin: https://wellnesspass-dev.vercel.app' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: apikey,content-type'`, and one anon POST (any slug; before the migration it returns 401/42501, which is fine). Record: preflight status, `Access-Control-Allow-Origin`, `-Allow-Headers` (must include `apikey` and `content-type`), `-Max-Age`, and the POST's `Cache-Control`. If `apikey` or `content-type` is not allowed, stop and return to the architect (the design would need the `?apikey=` GET variant). No data is written.

### File layout (complete; nothing else changes in source)
| File | Change | Owner |
|---|---|---|
| `supabase/migrations/20261211000002_tv_anon_read.sql` | new (SQL above, verbatim) | builder |
| `supabase/migrations/down/20261211000002_tv_anon_read.down.sql` | new (SQL above, verbatim) | builder |
| `apps/web/app/tv/[center]/page.tsx` | **deleted** (a segment cannot have both `page` and `route`) [Certain: Next.js rule] | builder |
| `apps/web/app/tv/[center]/clock.tsx` | **deleted** (the clock moves into `tv-board.js`, FR-6) | builder |
| `apps/web/app/tv/[center]/route.ts` | new Route Handler | builder |
| `apps/web/lib/tv-labels.ts` | new: copy and layout constants (path as named in intent and UX §3) | builder (copy from "UX flows & screens" §4) |
| `apps/web/lib/tv-page.ts` | new: client config + HTML builder | builder |
| `apps/web/tv-client/tv-board.ts` | new: the client source in TypeScript, a script file (no `import`/`export`), one IIFE | builder |
| `apps/web/tsconfig.tv.json` | new: compiles the client to ES5 (below) | builder |
| `apps/web/public/tv-board.js` | new: **generated** by `tsc -p tsconfig.tv.json`, committed (first file in `apps/web/public/`) | builder (never edited by hand) |
| `apps/web/tsconfig.json` | `exclude` gains `"tv-client"` (the client is type-checked only under its ES5 config) | builder |
| `apps/web/package.json` | `scripts.typecheck` → `tsc --noEmit && tsc -p tsconfig.tv.json --noEmit` (scripts only; no dependency change, so `pnpm-lock.yaml` is unchanged [Likely: the lockfile records dependencies, not scripts; `pnpm install --frozen-lockfile` in CI proves it]) | builder |
| `eslint.config.mjs` | `ignores` gains `apps/web/public/tv-board.js` (generated); the TS source is linted by the existing config | builder |
| `.github/workflows/ci.yml` | **only if OQ-11 is approved:** one db-job step for `06_down.test.sh` | builder (single step) |
| tests (tester) | `apps/web/lib/tv-page.test.ts`, `apps/web/lib/tv-board.test.ts`, `apps/web/lib/tv-board-es5.test.ts`, `apps/web/lib/tv-board-parity.test.ts`, `apps/web/e2e/tv.spec.ts` (replaced, O-11), `apps/web/e2e/tv-protection.spec.ts`, `apps/web/e2e/tv-visibility.spec.ts` (AC-12), `apps/web/e2e/smoke.spec.ts` (tv_board half changed, O-11; new rows), `supabase/tests/0040_tv_anon_06.test.sql`, changes in `0009`/`0030`/`0037` (rulings below), `scripts/tests/volume-timing.test.sh` (T15, T16), `apps/web/lib/tv-board-build.test.ts` (drift: the committed `public/tv-board.js` equals the in-memory emit of `tsconfig.tv.json`; no TypeScript helper such as `__assign`/`__spreadArray`/`__extends`/`__awaiter` in the output), if OQ-11: `supabase/tests/migrations/06_down.test.sh` + `scripts/tests/regression-wiring.test.sh` | tester |

None of these paths is an Android fingerprint input [Certain: INPUTS in `android-e2e-fingerprint.sh` = `apps/mobile packages package.json pnpm-lock.yaml pnpm-workspace.yaml .nvmrc .npmrc tsconfig.base.json patches .github/workflows/android-e2e.yml scripts/ci/android-e2e-fingerprint.sh`; `package.json` there is the root file only, since git pathspecs are relative to the repo root]. No workflow file changes, except the one `ci.yml` step if OQ-11 is approved (not a fingerprint input).

### `apps/web/app/tv/[center]/route.ts`
```ts
export const dynamic = 'force-dynamic';
export async function GET(_req: Request, ctx: { params: Promise<{ center: string }> }): Promise<Response>;
export async function HEAD(_req: Request, ctx: { params: Promise<{ center: string }> }): Promise<Response>;
```
- `GET`: `isValidCenterSlug(center)` false → `new Response(renderTvNotFoundHtml(), { status: 404, headers: tvHeaders(release) })`. Otherwise `new Response(renderTvHtml(tvClientConfig({ slug, supabaseUrl, anonKey, release, now: new Date() })), { status: 200, headers: tvHeaders(release) })`.
- `HEAD`: same status and headers, `null` body.
- `supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL`, `anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY`, `release = (process.env.NEXT_PUBLIC_WP_RELEASE ?? 'dev').slice(0, 7)`. If either Supabase value is missing → 500 with fixed text "TV board is not configured" (no env value echoed).
- No database call, no cookie read, no Sentry breadcrumb with the slug.
- Does not run `proxy.ts` (its matcher is `/console/:path*`) [Certain].

### `apps/web/lib/tv-labels.ts`
```ts
export type TvServedWording = 'A' | 'A2' | 'A3';          // owner choice, OQ-4
export const TV_SERVED_WORDING: TvServedWording;           // 'A' until the owner rules
export const TV_ROWS_PER_COLUMN: number;                   // 6 (UX Conflict 2; 5 if the owner picks 10vh)
export const TV_PIXEL_SHIFT: boolean;                      // true unless the owner drops it (UX Q3)
export const TV_RELOAD: boolean;                           // FR-8, false until the owner rules (OQ-5)
export const TV_START_WATCHDOG_MS = 20_000;
export type TvCopy = { /* every key of "UX flows & screens" §4, as string fields; `overflow` holds '+{n} more waiting' */ };
export const TV_COPY: TvCopy;
export function tvServedLabel(kind: 'tea' | 'shake', wording: TvServedWording): string;
export function tvCollectFirst(kind: 'tea' | 'shake', wording: TvServedWording): boolean;  // A2: both; A3: tea only; A: none
```

### `apps/web/lib/tv-page.ts`
```ts
export const TV_SCRIPT_PATH = '/tv-board.js';
export type TvClientConfig = {
  slug: string;
  restUrl: string;              // `${supabaseUrl}/rest/v1`, no trailing slash
  apikey: string;
  release: string;              // 7 chars
  serverNow: string;            // ISO 8601 UTC, e.g. 2026-12-11T09:00:00.000Z (no epoch digits, see Privacy)
  rowsPerColumn: number;
  collectFirst: { tea: boolean; shake: boolean };
  pixelShift: boolean;
  reload: boolean;
  defaultIntervalMs: number;    // DEFAULT_POLL_INTERVAL_MS (imported from @wp/domain)
  settingsRefreshMs: number;    // SETTINGS_REFRESH_MS (imported)
  labels: {
    queued: string; preparing: string; servedTea: string; servedShake: string; unknown: string;
    empty: string; overflow: string; srPrefix: string;
    connConnecting: string; connLive: string; connReconnecting: string; connReconnectingNoTime: string;
  };
};
export function tvClientConfig(input: { slug: string; supabaseUrl: string; anonKey: string; release: string; now: Date }): TvClientConfig;
export function renderTvHtml(cfg: TvClientConfig): string;
export function renderTvNotFoundHtml(): string;
export function tvHeaders(release: string): Record<string, string>;
```
- `renderTvHtml` writes, in this order: doctype; `<html lang="en">`; `<head>` with `meta charset`, `meta viewport` (`width=device-width,initial-scale=1`), `meta name="robots" content="noindex"`, the title, one inline `<style>` (all CSS of the board, plain, per UX §2 and the CSS floor), and `<noscript><style>` hiding the starting panel and the columns; `<body>` with the board skeleton (below), the hidden SVG icon prototypes (`id="tv-icon-queued|preparing|served|unknown|live|reconnecting"`), the hidden fallback block, `<script type="application/json" id="tv-config">`, `<script src="/tv-board.js?v=<release>">`, and the inline watchdog.
- **Skeleton (server HTML; ids are for the script, `data-testid` per UX §8):** `main#tv-board[data-testid=tv-board][data-state=starting]` › header (eyebrow, h1, `#tv-clock[data-testid=tv-clock]` with `--:--`) · `section#tv-col-tea[data-testid=tv-column-tea][aria-labelledby=tv-h-tea]` › `h2#tv-h-tea`, `ul#tv-list-tea`, `p#tv-overflow-tea[data-testid=tv-overflow-tea]` (empty) · the same for shake · `div#tv-panel-starting[data-testid=tv-panel-starting]` (visible) · `div#tv-panel-stale[data-testid=tv-panel-stale]` (hidden) · `div#tv-fallback[data-testid=tv-fallback]` (hidden) · `p#tv-connection[data-testid=tv-connection]` "Connecting…". `<noscript>` holds a second fallback block with the same `data-testid=tv-fallback` (only one renders in any browser). No `tv-row-*`, `tv-empty-*` and no token digits in the server HTML.
- **Hidden vs removed:** "hidden" = `style="display:none"`. Rows and `tv-empty-*` are created and removed by the script (UX-AC-14 counts 0 in the DOM when stale). Overflow lines stay in the DOM and are emptied when stale (UX §8 says "present, empty text"); see Conflicts item C-6.
- **Watchdog (inline, ES3):** `setTimeout(function(){ if (!window.WpTvBoardStarted) { /* set data-state=fallback, hide panels and columns, show #tv-fallback */ } }, 20000);`
- `tvHeaders(release)` → `{ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'x-wp-release': release }`.
- `renderTvNotFoundHtml()` → a minimal page "Not found", same styles, no script.

### Client build: TypeScript compiled to ES5 (architect decision (b))
Feasible with what is installed, no new dependency: `typescript ~5.9.3` is already a devDependency of `apps/web` [Certain: package.json]. Decision: the client is written in TypeScript and compiled to ES5; the output is **committed**, not built in CI or on Vercel, so no build wiring changes (Vercel's build command, `next dev` and Playwright's `pnpm start` all just serve a static file).
- `apps/web/tsconfig.tv.json`, exactly:
  ```json
  {
    "compilerOptions": {
      "target": "ES5", "lib": ["es5", "dom"], "types": [], "moduleDetection": "legacy",
      "strict": true, "noEmitOnError": true, "removeComments": true, "newLine": "lf", "skipLibCheck": true,
      "rootDir": "tv-client", "outDir": "public"
    },
    "files": ["tv-client/tv-board.ts"]
  }
  ```
- The source is a **script** (no `import`/`export`), so the emit is plain ES5 with no module wrapper [Likely: `moduleDetection: legacy` treats a file without import/export as a script]. `lib: ["es5", "dom"]` makes the type-check reject ES2015+ built-ins (`Promise`, `Map`, `.includes`, `padStart`, `Object.assign` …) [Certain: not declared in the es5 lib]. The `dom` lib still declares `fetch`, `AbortController`, `classList` and `URLSearchParams`, so the AST deny list (AC-10) still runs on the **output**.
- Syntax that would need a TypeScript runtime helper (spread, `for…of` over non-arrays, classes with `extends`, object spread, `async`) is not used; the drift test fails if a helper appears in the output.
- Regenerate: `pnpm --filter @wp/web exec tsc -p tsconfig.tv.json`. The drift test makes a stale or hand-edited `public/tv-board.js` fail CI.
- Effort versus hand-written ES5: ≈ +0.5 day to set up, then type safety for the poll and render code; the planner's E estimate (8–10 days) already covers it.

### `apps/web/public/tv-board.js` (generated ES5, one IIFE, exports `window.WpTvBoard`; source `apps/web/tv-client/tv-board.ts`)
```
WpTvBoard.normalizePollInterval(n)                 → number   // mirror of @wp/domain
WpTvBoard.pollIsStale(lastOkAtMs, nowMs, intervalMs) → boolean // mirror of @wp/domain
WpTvBoard.formatToken(n)                           → string   // '007', '1000'; '' for invalid (domain throws)
WpTvBoard.requestTimeoutMs(intervalMs)             → number   // min(10000, max(3000, i))
WpTvBoard.istTime(epochMs, withSeconds)            → string   // 'HH:MM' or 'HH:MM:SS', UTC + 19,800,000 ms, zero-padded by hand
WpTvBoard.parseRows(text)                          → Array<{token:number, kind:'tea'|'shake', state:string}> | null
WpTvBoard.buildColumns(rows, opts)                 → { tea: {rows: Row[], more: number}, shake: {...} }
     // opts: { rowsPerColumn, collectFirst: {tea, shake} }. Order as returned; when collectFirst[kind], served rows
     // move to the top (stable). The first rowsPerColumn rows show; more = hidden rows whose state is queued or preparing.
WpTvBoard.displayState(s, nowMs)                   → 'starting' | 'live' | 'stale'
     // s: { startedAt, lastOkAt|null, lastAttemptFailed, intervalMs }. lastOkAt null: stale if now − startedAt > 2i,
     // else starting. Otherwise stale if pollIsStale, else live (connection text "Reconnecting…" if lastAttemptFailed).
WpTvBoard.start(config, env)                       → { stop(): void }
     // env defaults to the real globals: { now, setTimeout, clearTimeout, setInterval, clearInterval,
     // createXhr, document, location }. Tests pass doubles (Vitest, node `vm`, no jsdom needed).
```
- Auto-start on load: if `#tv-config` exists, `JSON.parse` its text and call `start`. Sets `window.WpTvBoardStarted = true` after the first render. A thrown error in auto-start leaves the watchdog to show the fallback.
- Clock offset: `offset = Date.parse(config.serverNow) − now()` at start (`NaN` → 0). Every displayed time uses `now() + offset`. Freshness uses `now()` only (differences, so the offset cancels).
- Rendering: one `render()` per tick or answer; builds a signature string of what would show and touches the DOM only when it changes. Row: `li[data-testid="tv-row-<kind>-<formatted>"]` › visually hidden `srPrefix`, `span[data-testid=tv-token]`, cloned icon (`data-testid=tv-status-icon`, `data-icon`, `aria-hidden="true"`, `focusable="false"`), `span[data-testid=tv-status]`.
- Pixel shift (if `config.pixelShift`): every 600,000 ms, `tv-board`'s class cycles `shift-0..shift-3` (offsets in the inline CSS).
- No `console` output in normal operation (a TV has no console; Playwright counts console errors).

### `eslint.config.mjs` (variant E only; lint scope only; not a fingerprint input)
Add `'apps/web/public/tv-board.js'` to the existing `ignores` list (generated file). The TS source `apps/web/tv-client/tv-board.ts` is linted by the existing typescript-eslint config like any other `.ts` file. ES5 conformance of the output is enforced by AC-10 (Vitest), not by ESLint: switching one file to espree with `ecmaVersion: 5` needs a direct `espree` dependency, which would change the lockfile.

### Design variant R (standard React client page), for the owner's choice (OQ-12)
Same as variant E: the migration and down, the board and settings requests (POST, `apikey` only, `select=token_no,kind,state`), polling rules, staleness, copy, test IDs, `data-state`/`data-icon`, all UX-ACs except where noted, the headers of AC-4 (set in `route` segment config / `headers()`), the fallback and watchdog (inline `<script>` and `<noscript>` rendered by the page), T15/T16, smoke and protection tests, OQ-1/3/4/5/6/7/8/11.
What changes:
- **Files:** keep `apps/web/app/tv/[center]/page.tsx` (server component: validates the slug with `notFound()`, renders the shell) and reuse `clock.tsx`; new `apps/web/app/tv/[center]/tv-board.tsx` (`'use client'`) and `apps/web/lib/tv-board-logic.ts` (pure functions: `parseRows`, `buildColumns`, `displayState`, `requestTimeoutMs`, `istTime`, plus a `createPoller(env)` with injected timers and fetch). `@wp/domain` (`normalizePollInterval`, `pollIsStale`, `formatToken`, `DEFAULT_POLL_INTERVAL_MS`, `SETTINGS_REFRESH_MS`) is **imported directly**, no mirror. Requests use `fetch` with an `AbortController` timeout. Tailwind and `globals.css` may be used. No `public/tv-board.js`, no `tv-client/`, no `tsconfig.tv.json`, no `tv-page.ts` HTML builder (the page renders JSX); `tv-labels.ts` stays.
- **Tests dropped:** AC-10 (ES5 baseline), AC-11 (parity), the build-drift test, the `vm`-based script tests. **Kept:** the logic tests move to `apps/web/lib/tv-board-logic.test.ts` (node env, injected doubles); AC-3 becomes a Playwright check of the served HTML (no `tv-row-` before JS, the config without `<`); every Playwright UX-AC stays. UX-AC-26 blocks the page's own client chunk (`/_next/static/chunks/app/tv/**`) instead of `/tv-board.js`.
- **Floor:** Next.js 16's default browser targets and Tailwind v4 (≈ Chrome/Edge 111+, Safari 16.4+, Firefox ≈ 111–128+) [Uncertain: to be read from the installed `next` and `tailwindcss` packages at the plan gate]. Below that the page shows the fallback after 20 s.
- **Hydration note:** the server shell must contain no token data and no time text that differs on the client (the clock renders `--:--` on the server), or React logs hydration errors that the console-error check counts.
- **Architecture text:** D-61 is replaced by "D-61 (variant R): the TV page is a standard App Router page with one client component; browser floor = Next 16 defaults; the pilot TV must meet it (owner-verified user-agent)." Proposed change 1 under "Proposed architecture changes" becomes "The TV board `/tv/<slug>` is an App Router page with one client component that polls Supabase directly as anon (D-60, D-61); it never puts token data in the server HTML and shows a static fallback if the client has not started within 20 s."

## Existing code affected
- `apps/web/app/tv/[center]/page.tsx`, `clock.tsx`: deleted. Their only test is `e2e/tv.spec.ts` (owner ruling O-11 covers its replacement).
- `/tv/demo` returns 404 from now on: `demo` is a reserved slug [Certain: `RESERVED_SLUGS`, centers CHECK]. Only the replaced `tv.spec.ts` used it.
- The root layout and `globals.css` no longer apply to `/tv/*` (Route Handlers bypass layouts) [Certain].
- Client-side Sentry does not run on the TV page (no Next client bundle). Server errors in the route still reach Sentry server-side [Likely]. Accepted: TV-side script errors are seen only through the fallback or a stale board.
- No change to `proxy.ts`, `next.config.ts`, `@wp/domain`, Edge Functions or the mobile app. No workflow change, except one `ci.yml` step if OQ-11 is approved.

## UX flows & screens
### 0. Design rules for this screen
1. **One screen, no input.** Nobody touches the board after it opens. It has no button, link or focusable element. The remote's keys do nothing [Certain: owner].
2. **Read from a distance.** Sizes are set in viewport-height units (`vh`), so the board looks the same physical size on one TV, whether its browser renders at 1920×1080 or 1280×720. Both are 16:9, so the layout and the number of rows are identical at both. Pixel values below are the result at each size [Certain: arithmetic].
3. **Plain, robust rendering** (client = variant R, owner 11 Dec; the TV's engine is still unknown):
   - the board's styles are **plain, unlayered CSS** in one `<style>` element rendered by the page, not Tailwind utilities (§3), so the server-rendered shell and the fallback text keep their layout, colours and sizes even on an engine that cannot run the client or drops Tailwind's `@layer` output;
   - system fonts only;
   - no CSS animation, transition or transform motion; state changes are instant;
   - icons are inline SVG, not font glyphs (○ ◐ ● ✓ may be missing from a TV font and show as boxes);
   - every `vh` size has a `px` fallback declared before it (`font-size: 58px; font-size: 8vh;`), so an engine without `vh` gets the 720p layout.
4. **Overscan.** All content sits inside a 5 % safe margin on every side (5vw left/right, 5vh top/bottom). The ink background runs to the screen edge [Likely: covers common TV overscan of 2.5–5 %].
5. **Never stale as current.** Tokens are shown only while the last good read is ≤ 2 × `tv_poll_interval_ms` old (`pollIsStale`). After that the token rows are removed, not dimmed [Certain: owner].
6. **No personal data, no center name, no oracle.** The board shows token numbers, counter (column), state text and icon, the clock and the connection line. Nothing else. An unknown or inactive center renders exactly like an open center with an empty queue [Certain: owner, D-47, AC-19].
7. **Status = text + icon, never colour alone** (architecture accessibility rule). Each state has its own word and its own icon shape.
8. **English only. No sound. No scrolling or paging at TV sizes** [Certain: owner]. **No pixel shift and no automatic page reload** (owner 11 Dec).
9. The board shows no times other than the clock and the connection line. `queued_at` and `state_changed_at` are not displayed (no wait times on a public screen) [Likely; not requested].

### 1. Purpose and entry

**Purpose.** Members waiting near the counters see whether their token is waiting, being prepared or served, without asking staff (PRD DSP-01). Staff see that their taps reach the TV.

**Who opens it.** Counter staff or the center admin, once, on the TV's own browser, with the remote [Certain: owner O-5].

**Entry points.**
- Typing the address `https://<web domain>/tv/<slug>` in the TV browser's address bar, with the remote's on-screen keyboard. The slug is the center's QR/TV id (the same one printed in the center QR, D-47).
- Afterwards: the TV browser's bookmark / home page / "reopen last page". Most TV browsers reopen the last page after power on [Uncertain: depends on the model].
- No link from the console or the app in 06. A TV cannot scan a QR, so a QR does not help here.

**Typing constraint.** Typing with a remote is slow (one letter per several key presses). The domain is the long part, not the path. Proposal:
- keep the path as `/tv/<slug>` (no new short route; a 1-letter saving is not worth a second URL to test and protect);
- the center admin gets a one-page **TV set-up sheet** (release doc, written with the release checklist), with the full address printed large for that center and these steps:
  1. Switch on the TV and open its web browser.
  2. Open the address bar and type the address exactly as printed.
  3. Save it as a bookmark or home page. Use the browser's full-screen option if it has one.
  4. Check the bottom line reads "Live · updated …" and the seconds change every few seconds.
  5. Check it is the right center: when the first member checks in, their token must appear under **Tea** within a few seconds, the same as on the staff phone. (A mistyped address shows an empty board, by design; owner 11 Dec, §10 D-3.)
  6. In the TV's settings, switch off auto power-off, sleep timer, screen saver and "no signal/no input" standby, so the TV does not turn off during the day.
  7. Switch the TV off at closing time.

### 2. Layout

Order top to bottom (also the reading order in the DOM):
1. **Header** (7vh): left "Wellness Pass" eyebrow (lime) + h1 "Token board" (cream); right the clock (`Clock`, IST `HH:MM`, corrected by the server time; §3).
2. **Two columns**, equal width (43vw each, 4vw gap): **Tea** on the left, **Shake** on the right. Each column:
   - column heading h2 "Tea" / "Shake" (lime, 6.5vh band, 0.4vh lime rule under it);
   - up to **6 token rows** (10.5vh each; `TV_ROWS_PER_COLUMN` = 6, owner 11 Dec; 5 rows at 10vh only if UX-AC-30 fails);
   - one reserved **overflow line** (5vh): "+N more waiting", or empty. The slot is always reserved so rows never jump.
3. **Connection line** (4vh), full width at the bottom: icon + "Live · updated 10:42:07" or "Reconnecting… · last updated 10:42:07".

**Token row** (left to right, one line):
- token digits (`formatToken`, e.g. `012`, `1000`), bold, tabular figures, right-aligned in a fixed box wide enough for 4 digits, so all status icons line up;
- status icon (inline SVG, 4.5vh square, `aria-hidden`);
- status text (4vh). The status text may wrap to a second line inside the row height; the token never wraps or is cut.

#### 2a. Wireframe, 1920×1080 (px values in brackets)
```
┌───────────────────────────── screen edge (ink to the edge) ─────────────────────────────┐
│  5vh safe margin [54]                                                                    │
│  ┌──────────────────────── safe area 90vw × 90vh [1728 × 972] ───────────────────────┐   │
│  │ WELLNESS PASS  Token board                                               10:42   │ 7vh [76]
│  │                                                                                   │ 1.5vh
│  │ Tea                                          Shake                                │ 6.5vh [70]
│  │ ═══════════════════════════════════          ════════════════════════════════════ │
│  │   004  ●✓ Ready – please collect               003  ◐  Preparing                  │ 10.5vh [113] each
│  │   007  ◐  Preparing                            005  ○  Waiting                    │
│  │   008  ○  Waiting                              006  ●✓ Served                     │
│  │   009  ○  Waiting                                                                 │
│  │   010  ○  Waiting                                                                 │
│  │   011  ○  Waiting                                                                 │  6 rows = 63vh
│  │   +5 more waiting                                                                 │ 5vh [54]
│  │ (•) Live · updated 10:42:07                                                       │ 4vh [43]
│  └───────────────────────────────────────────────────────────────────────────────────┘   │
│  5vh safe margin                                                                         │
└──────────────────────────────────────────────────────────────────────────────────────────┘
Columns: 43vw [826] each, gap 4vw [77]. Total height 97vh incl. margins (3vh slack).
```
#### 2b. Wireframe, 1280×720
Same picture, same proportions, same 6 rows per column. Pixel values: margins 64 × 36; header 50; column heading band 47; row 76; overflow line 36; connection line 29; column width 550.

#### 2c. Type sizes and how they were chosen
| Element | Size | 1920×1080 | 1280×720 | px fallback (no `vh`) |
|---|---|---|---|---|
| Token digits | 8vh, bold, tabular | 86 px (digit ≈ 62 px tall) | 58 px (digit ≈ 41 px) | 58 px |
| Status text | 4vh | 43 px | 29 px | 29 px |
| Status icon | 4.5vh square | 49 px | 32 px | 32 px |
| Column heading | 5vh, bold | 54 px | 36 px | 36 px |
| h1 "Token board" / clock | 4.5vh | 49 px | 32 px | 32 px |
| Overflow line | 3.5vh | 38 px | 25 px | 25 px |
| Connection line | 2.8vh | 30 px | 20 px | 20 px |
| Panel title ("Reconnecting…") | 6vh, bold | 65 px | 43 px | 43 px |
| Panel body | 3.5vh | 38 px | 25 px | 25 px |

How chosen:
- A digit is about 0.7 of the font size, so 8vh type gives digits about 5.6 % of the screen height. On a 43" TV (screen ≈ 54 cm tall) that is ≈ 3.0 cm; on 55" ≈ 3.8 cm; on 32" ≈ 2.2 cm [Certain: arithmetic].
- A common signage rule of thumb is ≈ 2.5 cm of letter height per 3 m of viewing distance [Uncertain: rule of thumb, not a standard]. So 8vh reads to ≈ 3.5 m on 43" and ≈ 4.5 m on 55".
- The width check uses the longest label (`Ready – please collect`, tea served, A3): 4-digit token box + icon + label ≈ 93 % of the column at 4vh. It fits on one line in a typical sans font; a wider TV font wraps to two lines, which the row allows.
- Rows: 90vh safe height − header, headings, overflow and connection line (34vh) leaves 63vh = 6 rows of 10.5vh.
- **Decided (owner 11 Dec): 8vh / 6 rows.** Fallback only if UX-AC-30 fails at the owner's measured queue-line distance: 10vh tokens (digit ≈ 3.8 cm on 43", ≈ 4.4 m) with **5 rows** per column. This is one constant pair (`TV_ROWS_PER_COLUMN` and the token size); rows and the other sizes are recomputed the same way (90vh − 34vh fixed parts ÷ 5 rows).
- Non-16:9 viewports (browser bars take height, or a 4:3 browser window): sizes follow height, the columns follow width. From 4:3 to wider than 16:9 nothing overflows horizontally: a 4-digit token at 8vh needs ≈ 14 % of the width at 4:3, and the status text wraps if needed [Likely].

**What the owner must check on the real TV** (release gate, O-10):
1. The browser opens `/tv/<slug>` and the board appears (not the fallback text).
2. From the farthest point of the queue line, a person reads a 3- and a 4-digit token and its status word (including `Ready – please collect`). Record the distance in metres and the screen size. Pass line: UX-AC-30.
3. Nothing is cut at the screen edges (overscan): the clock, the "Shake" heading and the connection line are fully visible.
4. The icons show as shapes, not empty boxes.
5. The page has no scrollbar and the browser's own bars hide or are acceptable.
6. The TV does not switch itself off or start a screen saver within 4 h with no remote input.
7. A pointer cursor, if the TV shows one, can be moved off the board area or disappears.

#### 2d. Colours (existing tokens only, `globals.css` `@theme`)
| Use | Foreground | Background | Contrast |
|---|---|---|---|
| Page and board background | — | ink `#173b32` | — |
| Token digits, waiting/preparing status, h1, clock, connection line | cream `#f6f6ef` | ink | **10.96 : 1** [Certain: computed WCAG 2.x] |
| Column headings, "Wellness Pass" eyebrow, served rows of both kinds (tea `Ready – please collect`, shake `Served`: token + status text + icon) | lime `#c8df85` | ink | **8.13 : 1** [Certain] |
| Reconnecting / Starting panel | ink `#173b32` | lime `#c8df85` | **8.13 : 1** [Certain] |
| Fallback text (no JS) | cream | ink | 10.96 : 1 |

Rule: every text on the board is ≥ 7 : 1. `muted`, `green` and `danger` are not used on ink (too low). The served row's lime is an extra cue only; its word and icon already differ. The hex values are written literally in the plain CSS (§3), not as custom properties.

#### 2e. Status icons (inline SVG, `aria-hidden="true"`, `focusable="false"`)
| State (word, A3) | Shape | `data-icon` | Why |
|---|---|---|---|
| queued (`Waiting`, both kinds) | hollow ring | `queued` | "not started" (same idea as 04/05 `○`) |
| preparing (`Preparing`, both kinds) | circle, left half filled | `preparing` | "in progress" (`◐`) |
| served (tea `Ready – please collect`, shake `Served`) | filled circle with a check cut out, **the same shape for both kinds** | `served` | "done at the counter" (`●` + `✓`); the word carries the instruction, so members learn three shapes, not four |
| unknown state (`Ask at the counter`, defensive) | ring with "i" | `unknown` | matches 04 `Ask at the counter` |
| connection live | small filled dot | — | — |
| connection reconnecting / panel | ring with a gap (static, no spin) | — | — |

### 3. Components

Client design = **variant R** (owner 11 Dec): a standard App Router page with one client component; files exactly as under "Design variant R" (API / interfaces). Variant E stays in the spec as an unbuilt fallback; this UX section applies to both unchanged.

**Page and components (TV-only, not shared, so no overlap with 07/08):**
- `apps/web/app/tv/[center]/page.tsx` (server component): checks the slug with `isValidCenterSlug` (fails, incl. reserved slugs → `notFound()`, §5 S14); sets the title (§4 `tv.title`); renders the board's `<style>` (below), the `<noscript>` fallback and the inline watchdog (§5a), and `<TvBoard>` with props only: slug, public Supabase URL, anon key, `serverNow` (ISO 8601 UTC), copy from `tv-labels.ts`. It reads no database and passes no token data.
- `apps/web/app/tv/[center]/tv-board.tsx` (`'use client'`, `TvBoard`): renders the whole `main[data-testid=tv-board]` (header with `Clock`, both columns, the two panels, the hidden fallback block, the connection line) and owns `data-state`. It runs the poller from `tv-board-logic.ts` and **one UI tick every 1000 ms** (polling contract "UI tick") that recomputes the display state, the clock and the connection line; it re-renders only when the shown text changes. Column, row, status icon (inline SVG JSX per §2e), panel and connection line are local components in this file or siblings under `app/tv/[center]/`; names are the builder's choice.
- `apps/web/app/tv/[center]/clock.tsx` **is reused as the file and the look, and changed in behaviour.** `Clock` becomes presentational: props `nowMs: number | null` (the server-corrected time from `TvBoard`'s 1 s tick); it renders `istTime(nowMs)` as `HH:MM` (UTC + 05:30 by arithmetic, `tv-board-logic.ts`), or `--:--` while `nowMs` is null (server HTML and before the first client tick, so hydration matches). It keeps `data-testid="tv-clock"`; it **loses** its own 10 s `setInterval`, `new Date()` and `toLocaleTimeString` (device clock, uncorrected: would fail UX-AC-2b), and its `text-5xl` class (replaced by the plain-CSS clock class). Effect: the minute flips within 1 s, and a TV with a wrong clock shows IST from the server.
- `apps/web/lib/tv-board-logic.ts` (pure, no React): `parseRows`, `buildColumns` (row order and overflow, §5), `displayState` (§5, C-8), `requestTimeoutMs`, `istTime`, `createPoller`.
- `apps/web/lib/tv-labels.ts`: every string of §4; state → `{ label, icon }` per kind (A3, no wording switch); `TV_ROWS_PER_COLUMN = 6`; `TV_START_WATCHDOG_MS = 20000`; `TV_CSS`, the plain-CSS string the page renders. No pixel-shift or reload constant (both cut).

**Styles: plain CSS, not Tailwind** (variant R permits Tailwind; this design does not use it for the TV page):
- one unlayered `<style>{TV_CSS}</style>` rendered by `page.tsx`; class names prefixed `tv-` (builder's choice after the prefix);
- why: a px-then-vh fallback needs two declarations of one property, which a utility class cannot express; unlayered rules beat the root layout's layered Tailwind preflight without `!important`; and on an engine below the Next 16 / Tailwind v4 floor the server shell and the fallback (§5a) still show ink background, cream/lime text and TV-size type instead of browser defaults;
- colours are the `globals.css` token hex values written literally (no custom properties); `html, body` get the ink background and margin 0 from `TV_CSS`, so ink reaches the screen edge;
- includes the `@media (max-width: 639px), (orientation: portrait)` block for §5c and the `[data-state="fallback"]` rules for §5a;
- the root layout (`<html lang="en">`, `globals.css`) stays as it is.

**Reused unchanged:** `@wp/domain`, imported directly (no change to `packages/**`, so the Android E2E build stays cached): `formatToken`, `pollIsStale`, `normalizePollInterval`, `DEFAULT_POLL_INTERVAL_MS`, `SETTINGS_REFRESH_MS`, `isValidCenterSlug` [Certain]. Colour values from `globals.css` [Certain]. Root layout `lang="en"` [Certain: `app/layout.tsx`].

**Not reused:** 05's `ConnectionStatusLine` is React Native (Android). 04/05 `orderStateLabel` / `staffOrderStateLabel` wording is for phones ("In queue", "Being prepared", "Served, drinking"); the TV has its own public words (§4) [Certain: owner].

**No new shared component is proposed.** Nothing here touches the console, the app or `packages/**`.

### 4. Copy (every string)
The dash in `Ready – please collect` is the en dash U+2013 with one space on each side, as in the owner's own words (intent O-6); see §11 Q6. "…" is U+2026. "·" is U+00B7. Served wording = **A3** (owner 11 Dec). History: options A (`Served` in both columns) and A2 (`Ready – please collect` in both) were offered at the gate and not chosen.

| Key | Text | Where |
|---|---|---|
| tv.title | `Token board · Wellness Pass` | `<title>` (no center name, no slug) |
| tv.eyebrow | `Wellness Pass` | header |
| tv.heading | `Token board` | h1 |
| tv.column.tea | `Tea` | h2 |
| tv.column.shake | `Shake` | h2 |
| tv.state.queued | `Waiting` | row, tea and shake, state `queued` |
| tv.state.preparing | `Preparing` | row, tea and shake, state `preparing` |
| tv.state.served.tea | `Ready – please collect` | tea row, state `served` (the "collect" row) |
| tv.state.served.shake | `Served` | shake row, state `served` |
| tv.state.unknown | `Ask at the counter` | row, for any state value outside the contract (defensive) |
| tv.row.srPrefix | `Token ` | visually hidden, before the digits, so a screen reader reads "Token 012, Waiting" |
| tv.empty | `No tokens waiting` | column body when the column has 0 rows |
| tv.overflow | `+{n} more waiting` (n ≥ 1; `+1 more waiting` for one) | overflow line |
| tv.conn.connecting | `Connecting…` | connection line before the first good read |
| tv.conn.live | `Live · updated {time}` | connection line after a good read |
| tv.conn.reconnecting | `Reconnecting… · last updated {time}` | after a failed read (and while stale), if there was a good read |
| tv.conn.reconnectingNoTime | `Reconnecting…` | a read failed and there was never a good read (starting after a failure, and stale without a good read; C-8) |
| tv.panel.starting.title | `Starting the board…` | panel before the first good read |
| tv.panel.starting.body | `Token numbers will show here in a moment.` | same |
| tv.panel.stale.title | `Reconnecting…` | panel when stale |
| tv.panel.stale.body | `Token numbers will show again when the connection is back.` | same |
| tv.panel.stale.help | `Please ask at the counter.` | same |
| tv.fallback.title | `The live board can't run in this browser.` | static fallback (no JS, failed or too old) |
| tv.fallback.body | `Please ask at the counter for your token.` | same |
| tv.fallback.staff | `Staff: open this page in a newer browser. See the TV set-up sheet.` | same |
| tv.clock.placeholder | `--:--` | server HTML and before the first client tick |

`{time}` = the time of the last good read, IST (UTC + 05:30 by arithmetic, corrected by the server time), 24-hour with seconds, `10:42:07` (seconds show that the line moves every 2 s). Not "am/pm" like 05's phone line, on purpose: the TV clock beside it is 24-hour. The clock itself is `HH:MM`, 24-hour, hours zero-padded (`09:05`).

The invalid-slug 404 (§5 S14) has no copy of ours: it is Next.js's default not-found page, the same one `/c/<invalid>` shows today (no app `not-found.tsx` exists).

No 05 "Couldn't update" / "Try again": the TV has no button and nobody to press it.

### 5. States

All states keep: header, clock, the two column headings, the connection line. The board root carries `data-state` = `starting | live | stale | fallback` for tests (§8).

| # | State | When | Columns show | Connection line |
|---|---|---|---|---|
| S1 | **First load (starting)** | page loaded, no good read yet, ≤ 2 × interval since the client started. **A failed read does not end it** (C-8) | one lime panel across both columns: "Starting the board…" / "Token numbers will show here in a moment." No rows, no "No tokens waiting" (we don't know yet), no overflow line | `Connecting…`; after the first failed read `Reconnecting…` (no time) |
| S2 | **Empty queue** | good read, 0 rows for a column | that column: "No tokens waiting" (cream, 4vh, near the top of the column); overflow slot empty | `Live · updated {time}` |
| S3 | **Normal** | good read, 1–6 rows in a column | rows in the order below; overflow slot empty | `Live · updated {time}` |
| S4 | **Overflow** | > 6 rows for a column | first 6 rows after the row-order rule below; overflow line `+{n} more waiting`, n = the `queued`/`preparing` rows of that column not shown | Live |
| S5 | **Served linger (A3)** | the read returns a `served` row (the server keeps it for `tv_served_linger_s`, default 60 s) | tea: `Ready – please collect`, moved to the top of the Tea column; shake: `Served`, at its returned position (end of the Shake column). Both in lime with the served icon. The row leaves at the first read that no longer returns it. The TV does no linger filtering of its own [Certain: 05 Polling contract] | Live |
| S6 | **Reconnecting (not yet stale)** | the latest read failed, the last good read is ≤ 2 × interval old | rows from the last good read stay (still within the freshness rule) | `Reconnecting… · last updated {time}` |
| S7 | **Stale** | last good read > 2 × interval old (`pollIsStale`), or never a good read and > 2 × interval since start; for any reason: network down, server error, browser offline, timers throttled | **all token rows, empty lines and overflow lines are removed from the DOM** (C-6); one lime panel across both columns: "Reconnecting…" / "Token numbers will show again when the connection is back." / "Please ask at the counter." | `Reconnecting… · last updated {time}`, or `Reconnecting…` if there was never a good read |
| S8 | **Back online** | first good read after S6/S7 | panel removed at once; rows rendered from that read only (never the old rows); no fade | `Live · updated {time}` |
| S9 | **Fallback: JS disabled, or the client never started** | JS off (`<noscript>`), or the client has not started within 20 s of load (engine below the Next 16 floor, client chunk failed, hydration threw) | static text only: `tv.fallback.title` (6vh), `.body` (3.5vh), `.staff` (2.8vh); header ("Wellness Pass", "Token board", clock `--:--`) stays; no columns, no rows, no panels. Details §5a | none (hidden) |
| S10 | **Unknown or inactive center (valid-format slug, C-3)** | `tv_board` returns 0 rows | **identical to S2**: both columns "No tokens waiting", Live line. Same HTTP status (200), same title, same DOM apart from times [Certain: owner] | Live |
| S11 | **Tab hidden / returned** | browser tab or app hidden (`visibilityState`) | polling pauses. On return: one read at once. If the last good read is older than 2 × interval at return, S7 shows until that read succeeds (normally < 1 s), then S8 | as S6–S8 |
| S12 | **Very long open** | the page runs all day, every day | see §5b | Live |
| S13 | **Mobile / narrow** | viewport width < 640 px or portrait (someone opens the link on a phone) | see §5c | Live |
| S14 | **Invalid-format or reserved slug** | the slug fails `isValidCenterSlug` (e.g. `BAD_`, `a`, 41+ characters, `demo`, `tv`, `admin`) | **HTTP 404, the same page `/c/<invalid>` shows today**: `page.tsx` calls `notFound()` before rendering anything of the board, and the app has no `not-found.tsx`, so it is Next.js's default not-found page. No board, no Supabase request. No copy of ours (owner 11 Dec, OQ-8). This is not an oracle: the format rule is public and says nothing about which centers exist | — |

**Row order inside a column (A3).**
- **What the server returns** (05 `tv_board`: `order by (o.state = 'served'), o.kind, o.queued_at, v.token_no`, limit 200) [Certain: `20261210000002_queue_functions.sql` l.676]: all open rows (queued and preparing together, by `queued_at`) **before** all served rows; within each group by kind, then `queued_at`, then token.
- **Shake column:** shown exactly in the returned order. Served shake rows (`Served`) come last, so the overflow can hide them; accepted, because `Served` asks nothing of the member.
- **Tea column:** the client makes exactly one move: every tea row whose state is `served` (`Ready – please collect`) is placed before all other tea rows. The move is stable: collect rows keep their returned order among themselves, and the other tea rows (queued, preparing, unknown state) keep their returned order. Because the server returns served rows after open rows, without this move a collect row would sit below up to 6 open rows and be hidden by the overflow. No other sorting happens (not by token, not by state).
- **Then** the first `TV_ROWS_PER_COLUMN` (6) rows of each column show.
- **Overflow** `+{n} more waiting`: n = rows of that column **not shown** whose state is `queued` or `preparing`. Hidden served rows (a hidden shake `Served`, or a 7th or later tea collect row) and hidden unknown-state rows are not counted and get no copy.
- **Only within the poll:** the reorder works on the rows of the latest good read alone. The board never keeps, adds or invents a row the latest read did not return; a collect row disappears at the first read without it. If the server's 200-row cap cut served rows (only with > 200 open rows of the day at one center, not reachable in R1 [Likely]), those collect rows are simply not shown.
- **More than 6 collect rows at once** (7+ teas served within one 60 s linger): the first 6 in returned order show, the rest wait until earlier ones leave; the open tea rows are then all hidden and counted in the overflow. Accepted [Likely rare: usually one staff member serves].
- A token can be in only one column at a time (the shake joins the queue only when the tea is completed, and completed tea is not returned) [Likely: architecture Order states + AC-19].

**Rows the board does not get.** `locked`, `completed` and `cancelled` orders never arrive (AC-19), so the TV never shows "cancelled". A cancelled token simply leaves the board at the next read.

**200-row cap.** The read returns at most 200 rows. The overflow count is then a lower bound. Not reachable at one center in R1 [Likely]; no extra copy.

#### 5a. Server shell, no-JS and never-started fallback (S9)
- **No token data on the server.** The page reads no database; `TvBoard`'s server render is the starting state. Neither the HTML markup nor the RSC payload Next embeds in the page holds a token, a row or a database value (UX-AC-27). Tokens rendered on the server would never update with JS off, so they would be stale data shown as current.
- **What the server-rendered shell shows** (before hydration, and for as long as the client does not start): header ("Wellness Pass", "Token board", clock `--:--`), the two column headings, the starting panel ("Starting the board…" / "Token numbers will show here in a moment.") and the connection line `Connecting…`; `tv-board` has `data-state="starting"`. It is styled by the plain `TV_CSS` (§3), so it looks the same on any engine that can parse the page.
- **JS disabled:** a `<noscript>` block rendered by `page.tsx` holds the fallback text (`data-testid="tv-fallback"`) and a `<noscript><style>` that hides the starting panel, the column sections and the connection line. It shows at once, with no timer. `data-state` stays `starting` in this case (nothing can change it); tests check what is visible.
- **JS on, client never starts:** the shell shows for 20 s (`TV_START_WATCHDOG_MS`). Then an inline watchdog `<script>` rendered by `page.tsx` (written in ES3 syntax, so any engine runs it) sets `data-state="fallback"` on `tv-board` if `window.WpTvBoardStarted` is not `true`. Nothing else: `TV_CSS` rules keyed on `[data-state="fallback"]` hide the panels, the column sections and the connection line and show the hidden fallback block (`tv-fallback`, rendered by `TvBoard`, `display:none` otherwise). This is what variant R can honestly offer on an engine below its floor: a styled "Starting the board…" for 20 s, then a static message for members and staff. Never tokens.
- **Started flag:** `TvBoard` sets `window.WpTvBoardStarted = true` in an effect after its first client render.
- **Late start** (the client starts after the watchdog fired, e.g. a very slow TV): the board takes over. React does not repair the attribute the watchdog changed, so `TvBoard` writes `data-state` itself when it starts (any value other than `fallback`); with the CSS rule above the fallback block hides and the board shows (UX-AC-26b). The mechanism is the builder's; the requirement is UX-AC-26b.

#### 5b. Very long open (burn-in, memory)
- **No pixel shift and no automatic reload** (owner 11 Dec). A TV keeps the page it loaded until someone reloads it or the TV restarts. After a deploy an open TV keeps running the old client until then (contract stability is under "Backward compatibility").
- The clock (minute, checked every 1 s) and the connection line time (every good read) change anyway.
- Memory: the client keeps only the latest read's rows and a few times; nothing grows with run time (no row history, no log, no console output).
- Out of 06: dimming or blanking the screen on a schedule, any moving screensaver.
- Release-gate check: the TV's own auto-standby is off (set-up sheet step 6).

#### 5c. Mobile / narrow (< 640 px wide, or portrait)
- Same data, same copy, no personal data (it is the same public page).
- Columns stack: Tea above Shake (`@media (max-width: 639px), (orientation: portrait)` in `TV_CSS`, C-10). Each still shows at most 6 rows + overflow line, with the same row-order rule.
- Token digits 40 px, status 18 px, headings 24 px; ≥ 7 : 1 as on the TV.
- Vertical scrolling is allowed only here; never horizontal scrolling.
- At ≥ 640 px wide in landscape, the TV layout applies.

### 6. Accessibility decisions
- **No live region.** Nobody operates the board, and screen readers are not used on a TV. A region that changes every 2 s would talk without pause for anyone who opens the link on a phone with a screen reader. Members get spoken updates in their own app (04 status screen). So no element inside the board has `aria-live`, `role="status"`, `role="alert"` or `role="log"`. (Next.js's own route announcer outside the board is not ours and is not counted.)
- **Structure instead:** `<main>`; h1 "Token board"; one `<section>` per column labelled by its h2; tokens as `<ul>`/`<li>`; each row reads "Token 012, Waiting" (visually hidden prefix, icon hidden, status text visible).
- **No focusable element** on the board: Tab and the remote's arrow/OK keys do nothing. 48 dp targets: not applicable (no targets).
- **`cursor: none`** on the board, so a TV pointer does not sit in front of tokens where the browser honours it [Uncertain per TV].
- **Contrast ≥ 7 : 1** for all text (§2d). Status never by colour alone (§2e).
- **Motion:** none (state changes are instant; no pixel shift).

### 7. UX acceptance criteria (Playwright unless noted)
Test approach for the tester: Playwright routes the board's poll request (`page.route`) to return chosen rows, an error or no answer, and uses `page.clock` for interval and staleness timing. A real-stack test (seeded center) covers S2/S3 and S10 end to end. Viewports: 1920×1080 and 1280×720 unless stated. "Interval" = the TV poll interval the page uses (default 2000 ms).

- **UX-AC-1 Title and language.** Given `/tv/<slug>` for any valid-format slug (C-3), when the page loads, then `document.title` is exactly `Token board · Wellness Pass` and `<html lang="en">`; the title never contains the slug or the center name.
- **UX-AC-2 Header.** Given a good read, then the h1 "Token board", the text "Wellness Pass" and `tv-clock` matching `^\d{1,2}:\d{2}$` are visible, and h2 "Tea" is left of h2 "Shake" (bounding box x). When the (server-corrected) clock passes a minute boundary, `tv-clock` shows the new minute within 1 s (1 s UI tick; `page.clock`). The raw server HTML has `tv-clock` text `--:--`.
- **UX-AC-3 Starting state.** Given the poll request never answers, when the page has loaded and less than the request time limit (`requestTimeoutMs(interval)`, 3000 ms at 2000 ms; after it the held read counts as failed, UX-AC-3b) has passed, then `tv-board` has `data-state="starting"`, `tv-panel-starting` shows "Starting the board…" and "Token numbers will show here in a moment.", `tv-connection` reads `Connecting…`, and there is no `tv-row-*`, no `tv-empty-*` and no `tv-overflow-*` element.
- **UX-AC-3b Failed reads before the first good read (C-8).** Given every board read fails from the start (HTTP 500), when the clock is at start + 1.5 × interval, then `tv-board` has `data-state="starting"`, `tv-panel-starting` still shows its two lines, `tv-connection` reads exactly `Reconnecting…`, and there is no `tv-row-*`, `tv-empty-*` or `tv-overflow-*`. When the clock passes start + 2 × interval + 1 ms (checked within 1 s), then `data-state="stale"`, `tv-panel-starting` is gone, `tv-panel-stale` shows its three lines, and `tv-connection` reads exactly `Reconnecting…` (no "last updated").
- **UX-AC-4 Status text + icon per kind and state (A3).** Given a read with one tea row and one shake row in each of `queued`, `preparing`, `served`, then each `tv-row-<kind>-<token>` contains `tv-token` with the formatted token, one `tv-status-icon` that is an `svg` with `aria-hidden="true"`, and `tv-status` with exactly (string equality, after trimming):
  | kind | `queued` | `preparing` | `served` |
  |---|---|---|---|
  | tea | `Waiting`, `data-icon="queued"` | `Preparing`, `data-icon="preparing"` | `Ready – please collect` (en dash U+2013, one space each side), `data-icon="served"` |
  | shake | `Waiting`, `data-icon="queued"` | `Preparing`, `data-icon="preparing"` | `Served`, `data-icon="served"` |

  The text `Served` never appears in the Tea column and the text `collect` never appears in the Shake column.
- **UX-AC-5 Token format.** Given rows with `token_no` 7, 12, 999, 1000, then `tv-token` texts are `007`, `012`, `999`, `1000`.
- **UX-AC-6 Unknown state value (defensive).** Given a row with a `state` outside queued/preparing/served, then its row shows `Ask at the counter` with `data-icon="unknown"` and the page shows no error.
- **UX-AC-7 Empty queue.** Given a read with 0 rows, then `tv-empty-tea` and `tv-empty-shake` each read `No tokens waiting`, `tv-connection` reads `Live · updated HH:MM:SS`, and no overflow text is shown.
- **UX-AC-8 Unknown / inactive center = empty (no oracle).** Given the real stack, when `/tv/<unknown valid-format slug>` (C-3) and `/tv/<inactive-slug>` and `/tv/<active-slug-with-empty-queue>` are opened, then all three return HTTP 200 and their `tv-board` inner text is identical after replacing times (`\d{1,2}:\d{2}(:\d{2})?`) with a placeholder.
- **UX-AC-9 Overflow.** Given 9 tea rows (all open) and 6 shake rows, then exactly 6 `tv-row-tea-*` are shown (the first 6 returned), `tv-overflow-tea` reads `+3 more waiting`, and `tv-overflow-shake` is empty. Given 7 tea rows, the text is `+1 more waiting`.
- **UX-AC-10 Overflow ignores served (Shake).** Given 6 open shake rows followed by 2 served shake rows (server order), then the 6 open rows are shown in the returned order, no `Served` row is visible, and `tv-overflow-shake` is empty (served rows are not "waiting").
- **UX-AC-11 Served linger row.** Given a read with one served shake row and ≤ 5 open shake rows, then that row shows `Served` with `data-icon="served"`, and its `tv-token` and `tv-status` have colour `rgb(200, 223, 133)`; given the next read without it, the row is gone after that read. The same for a served tea row with `Ready – please collect`.
- **UX-AC-12 No re-sorting of open rows.** Given a read whose tea rows (all open) come in the order 010, 008, 009, then the Tea column shows 010, 008, 009. Given shake rows in the order 005 (queued), 003 (preparing), 006 (served), then the Shake column shows 005, 003, 006. The board never sorts by token or state; its only move is UX-AC-31.
- **UX-AC-13 Reconnecting, not yet stale.** Given a good read at T and a failed read after it, when the clock is at T + 1.5 × interval, then the rows from T are still shown, `tv-board` `data-state="live"`, and `tv-connection` reads `Reconnecting… · last updated <T as HH:MM:SS>`.
- **UX-AC-14 Stale hides tokens.** Given a good read at T and every later read failing (error status, network abort, or no answer), when the clock passes T + 2 × interval + 1 ms, then `tv-board` has `data-state="stale"`, there are **0** `tv-row-*`, `tv-empty-*` and `tv-overflow-*` elements in the DOM, `tv-panel-stale` shows "Reconnecting…", "Token numbers will show again when the connection is back." and "Please ask at the counter.", and `tv-connection` reads `Reconnecting… · last updated <T>`. Checked within 2 × interval + 1 s of the cut (intent metric 3).
- **UX-AC-15 Back online.** Given the stale state, when the next read succeeds with rows R, then within one interval `tv-panel-stale` is gone, exactly rows R are shown (none of the pre-cut rows that R lacks), and `tv-connection` reads `Live · updated <new time>`.
- **UX-AC-16 Hidden tab.** Given a good read, when `visibilityState` becomes `hidden` for 5 × interval, then no poll request is made while hidden; when it becomes `visible`, then one poll request is made at once; while it is in flight the board shows the stale panel (last read older than 2 × interval), and on success the rows of that read.
- **UX-AC-17 Connection line always visible.** Given each of starting, live, reconnecting and stale, then `tv-connection` is visible inside the viewport and its text is one of the four copy strings (§4).
- **UX-AC-18 Contrast.** Given a good read with queued, preparing and served rows, then computed colours are: `tv-board` background `rgb(23, 59, 50)`; `tv-token` of waiting/preparing rows `rgb(246, 246, 239)` (10.96 : 1); served row token and status, tea (`Ready – please collect`) and shake (`Served`), `rgb(200, 223, 133)` (8.13 : 1); `tv-panel-stale` text `rgb(23, 59, 50)` on `rgb(200, 223, 133)` (8.13 : 1). The test computes the WCAG ratio from the computed values and asserts ≥ 7 : 1 for every token, status, heading, connection and panel text.
- **UX-AC-19 Token size.** Given a good read at 1920×1080 and at 1280×720, then for every `tv-token`, computed `font-size` ÷ `window.innerHeight` ≥ 0.075 (design value 0.08), `font-weight` ≥ 700, and `font-variant-numeric` includes `tabular-nums`; status text `font-size` ÷ `innerHeight` ≥ 0.037.
- **UX-AC-20 No scrollbars at TV sizes.** Given the worst case (6 rows per column with 4-digit tokens; the Tea column's 6 rows all `Ready – please collect`, the longest label; both overflow lines showing text), at 1920×1080 and 1280×720, then `documentElement.scrollWidth ≤ clientWidth` and `scrollHeight ≤ clientHeight`, and every `tv-row-*`, `tv-overflow-*`, `tv-connection` and `tv-clock` bounding box lies inside the 5 % safe area (x ≥ 0.05·W − 1, right ≤ 0.95·W + 1, y ≥ 0.05·H − 1, bottom ≤ 0.95·H + 1).
- **UX-AC-21 No personal data in the DOM.** Given a real-stack center with fixture members who have open orders, when the board shows their tokens, then `document.documentElement.outerHTML` contains no `+91`, no run of 10 digits starting 6–9, no UUID (`[0-9a-f]{8}-[0-9a-f]{4}-…`), no fixture member display name and no center name (the fixture center's `name`); and the visible text of `tv-board` matches only: the copy strings of §4, tokens `\d{3,4}`, and times.
- **UX-AC-22 No live region, nothing focusable.** Given a good read, then no element inside `tv-board` has `aria-live`, `role="status"`, `role="alert"` or `role="log"`; pressing Tab 3 times leaves `document.activeElement` = `body`; there is no `a`, `button`, `input` or `[tabindex]` inside `tv-board`.
- **UX-AC-23 Screen reader names.** Given a good read with tea token 12 waiting, then the tea column is a region/section with accessible name `Tea`, and `tv-row-tea-012` has the accessible text `Token 012 Waiting` (whitespace normalised; icon not included).
- **UX-AC-24 No motion.** Given a good read followed by a changed read, then `document.getAnimations().length === 0` and every `tv-row-*` has computed `transition-duration` `0s`.
- **UX-AC-25 Fallback without JS.** Given a browser context with JavaScript disabled, when `/tv/<slug>` loads, then `tv-fallback` shows `The live board can't run in this browser.`, `Please ask at the counter for your token.` and `Staff: open this page in a newer browser. See the TV set-up sheet.`, `tv-panel-starting` and `tv-connection` are not visible, and there is no token digit text on the page.
- **UX-AC-26 Fallback when the board does not start.** Given JS enabled but the TV page's client chunk(s) blocked (`page.route` aborts requests matching `/_next/static/chunks/app/tv/**`, variant R), then at load + 19 s `tv-panel-starting` is visible and no `tv-fallback` is visible; when load + 20 s has passed (checked within 1 s), then `tv-board` has `data-state="fallback"`, a `tv-fallback` is visible with the three UX-AC-25 lines, `tv-panel-starting` and `tv-connection` are not visible, and there are no token rows. Given the chunks load normally, then no `tv-fallback` is visible at any time after the board starts.
- **UX-AC-26b Late start takes over.** Given the client chunk(s) held for 25 s and then served, and good reads mocked, when the board starts (after the fallback has shown), then within 2 × interval + 1 s no `tv-fallback` is visible, `data-state` is `live` and the mocked rows show.
- **UX-AC-27 No tokens in server HTML.** Given an active center with open orders, when the raw HTTP response for `/tv/<slug>` is read (no JS; the whole body, including the RSC payload Next embeds in it), then it contains none of the open tokens' formatted numbers inside any `tv-row-*` element and no `tv-row-` test id at all.
- **UX-AC-28 Narrow width.** Given a 390×844 viewport and a good read, then Tea is above Shake (bounding box y), `scrollWidth ≤ clientWidth`, `tv-token` font-size ≥ 32 px, and UX-AC-21's privacy checks pass.
- **UX-AC-29 Withdrawn (owner 11 Dec: pixel shift cut).** Id kept so ids stay stable; no test.
- **UX-AC-30 Real TV (manual, release gate).** Given the staging board on the pilot TV at the default 8vh / 6 rows, then the owner records: the board starts (not the fallback), the screen size, the farthest point of the queue line in metres, whether a 4-digit token and its status word (`Waiting`, `Preparing`, `Ready – please collect`, `Served`) are read correctly from there, nothing cut by overscan (clock, "Shake" heading, connection line fully visible), icons render as shapes, no scrollbar, no auto-standby within 4 h; evidence in `sdlc/releases/R1/`. **Pass:** a 4-digit token and its status word are read correctly from the owner's measured farthest queue-line distance. **Otherwise** switch to 10vh tokens / 5 rows per column (§2c) and re-check; that switch is a constant change, and UX-AC-9/19/20/31/32 then run with 5 rows and token size ≥ 0.095 × `innerHeight`. The freshness stopwatch is AC-17.
- **UX-AC-31 Collect rows first in the Tea column (A3).** Given one read whose rows come in this order: tea 010 queued, tea 011 preparing, shake 005 queued, tea 004 served, tea 006 served, shake 003 served (open rows first, then served, as the server returns them), then the Tea column shows, top to bottom, exactly `tv-row-tea-004`, `tv-row-tea-006`, `tv-row-tea-010`, `tv-row-tea-011`; rows 004 and 006 each have `tv-status` exactly `Ready – please collect`, `data-icon="served"` and lime token and status; the Shake column shows exactly 005 then 003, with 003 reading `Served` (not moved). Given the next read returns the same rows without tea 004, then 004 is gone and 006 is the first Tea row. The board never shows a row that its latest good read did not return.
- **UX-AC-32 Overflow with collect rows.** Each case is one mocked read; rows listed in returned order; `O` = open (queued or preparing), `C` = served.
  - (a) Tea O1…O8 then C1, C2 → Tea shows C1, C2, O1, O2, O3, O4; `tv-overflow-tea` reads `+4 more waiting`.
  - (b) Tea O1…O6 then C1 → Tea shows C1, O1…O5; `tv-overflow-tea` reads `+1 more waiting`.
  - (c) Tea O1, O2, O3 then C1…C7 → Tea shows C1…C6; C7 is not in the DOM; `tv-overflow-tea` reads `+3 more waiting` (C7 not counted).
  - (d) Shake O1…O8 then C1 → Shake shows O1…O6; C1 is not in the DOM; `tv-overflow-shake` reads `+2 more waiting`.
  - (e) Tea O1…O5 then C1 → Tea shows C1, O1…O5; `tv-overflow-tea` is empty.
- **UX-AC-33 Invalid-format or reserved slug (S14).** Given `/tv/BAD_`, `/tv/a`, `/tv/demo`, `/tv/tv` and `/tv/admin`, then each returns HTTP 404, its visible body text equals that of `/c/BAD_` (the same Next.js default not-found page), and it has no `tv-board`, no `tv-fallback`, and the page makes no request to the Supabase URL.

### 8. Test IDs (`data-testid`) the tester will need
| ID | Element | State(s) |
|---|---|---|
| `tv-board` | board root (`main`, rendered by `TvBoard`); carries `data-state` = `starting` / `live` / `stale` / `fallback` (`fallback` is set only by the watchdog, §5a; with JS off it stays `starting`) | all |
| `tv-clock` | clock (`Clock`, driven by `TvBoard`'s 1 s tick; `--:--` in server HTML) | all |
| `tv-column-tea`, `tv-column-shake` | column section | all but fallback |
| `tv-row-tea-<token>`, `tv-row-shake-<token>` | one row; `<token>` = formatted token, e.g. `tv-row-tea-012` | live, reconnecting |
| `tv-token` | digits inside a row | live, reconnecting |
| `tv-status` | status text inside a row (A3 words, §4) | live, reconnecting |
| `tv-status-icon` | SVG icon inside a row; carries `data-icon` = `queued` / `preparing` / `served` / `unknown`; `served` for both the tea collect row and the shake served row | live, reconnecting |
| `tv-empty-tea`, `tv-empty-shake` | "No tokens waiting" | live (0 rows in that column) |
| `tv-overflow-tea`, `tv-overflow-shake` | overflow line: present while live (incl. reconnecting, not yet stale) with empty text when no overflow; absent in starting, stale and fallback (UX-AC-3, UX-AC-14, C-6) | live, reconnecting |
| `tv-connection` | connection line | starting, live, reconnecting, stale |
| `tv-panel-starting` | starting panel | starting |
| `tv-panel-stale` | reconnecting panel | stale |
| `tv-fallback` | static fallback text; in the DOM twice (the hidden block rendered by `TvBoard` and the `<noscript>` block); only one is ever visible, so tests select the visible one | fallback / no JS |

`data-state` and `data-icon` are test hooks, not accessibility props. **No ID changed with variant R or A3**: no new `data-testid`, `data-state` or `data-icon` value; the collect row is told apart by its `tv-status` text and its position (UX-AC-31). The script-level hooks of variant E (`#tv-config`, `window.WpTvBoard`, `tv-icon-*` prototypes, `tv-list-*`) do not exist in variant R; `window.WpTvBoardStarted` stays (watchdog flag, §5a).

### 9. Proposed ui-reference.md addition
(For the orchestrator or a later design commit; `ui-reference.md` is not edited in this spec.)

> ## TV board (from 06)
> - Background ink to the screen edge; all content inside a 5 % safe margin (overscan).
> - Sizes in `vh` with a `px` fallback (720p values): token digits 8vh bold tabular (≥ 7 : 1, cream 10.96 : 1 or lime 8.13 : 1 on ink), status 4vh, headings 5vh, connection line 2.8vh.
> - Status = word + inline-SVG icon (ring = `Waiting`, half circle = `Preparing`, filled circle with check = tea `Ready – please collect` / shake `Served`); never a font glyph, never colour alone. Tea "collect" rows go to the top of their column so the overflow never hides them.
> - Styles in plain, unlayered CSS (no Tailwind utilities), so the shell and fallback render on any engine; system fonts.
> - No animation, no pixel shift, no auto-reload, no sound, no focusable element, no live region, no scrolling at TV sizes; `cursor: none`.
> - Freshness: connection line always visible ("Live · updated HH:MM:SS" / "Reconnecting… · last updated …"); after 2 × interval the tokens are removed and a lime "Reconnecting…" panel shows.
> - Unknown or inactive center renders as an empty board. No center name, no personal data.
> - Narrow screens (< 640 px): columns stack; vertical scroll allowed there only.

### 10. Decided (owner 11 Dec, spec gate) and resolved conflicts
- **D-1 Served wording = A3** (was Conflict 1, O-6/OQ-4): tea `served` → `Ready – please collect`, shake `served` → `Served`; queued `Waiting`, preparing `Preparing`; tea collect rows first (§5). No new order state in 06; option B (a real "ready" state) is a possible later feature after pilot feedback. History: A and A2 were offered and not chosen.
- **D-2 Size = 8vh / 6 rows** (was Conflict 2), confirmed on the real TV by UX-AC-30's pass line; 10vh / 5 rows only if it fails.
- **D-3 Mistyped valid slug = empty board** (was Conflict 3), caught by set-up sheet step 5.
- **D-4 No automatic reload in R1** (was Conflict 4; FR-8 cut).
- **D-5 Pixel shift cut** (was Q3; FR-9 cut, UX-AC-29 withdrawn).
- **D-6 Client = variant R** (OQ-12); within it, this design uses plain CSS, not Tailwind, on the TV page (§3).
- **D-7 Invalid-format or reserved slug → 404**, the same Next.js default not-found page as `/c/<invalid>` (OQ-8; S14, UX-AC-33).
- **D-8 `navigator.onLine` ignored** on the TV (was Q2; OQ-9). Q1 (old-engine build) is closed by D-6 plus §0 rule 3 and §5a.
- **Architect conflicts C-1…C-10, all adopted:** C-1 React components per variant R, `clock.tsx` reused as file and look, driven by the board's 1 s tick (§3); C-2 clock UTC + 05:30 by arithmetic, corrected by server time (§3, §4); C-3 "valid-format slug" in S10, UX-AC-1, UX-AC-8 (S14 for the rest); C-4 copy and state → label/icon in `tv-labels.ts` (§3); C-5 test IDs as §8, `tv-fallback` twice; C-6 overflow lines removed when stale (S7, §8); C-7 6 rows, overflow counts hidden queued/preparing only, collect rows first in Tea only (§5); C-8 starting for 2 × interval even after a failed read, connection line `Reconnecting…` (S1, UX-AC-3b); C-9 moot (no reload, D-4); C-10 narrow layout by one media block (§5c).

### 11. Open questions (still open, not blocking the plan)
- **Q4 (owner) TV facts** (OQ-2): brand, model, user-agent, whether it opens the dev URL, screen size and queue-line distance. Decides whether variant R runs on it (else Android TV / Fire TV stick) and feeds UX-AC-30.
- **Q5 (owner) Set-up sheet and final domain:** who writes and prints the sheet (designer drafts the text with the release checklist; the center admin keeps it at the TV); the final web domain (D-47 open item) must be known first.
- **Q6 (owner, one word) Dash in `Ready – please collect`:** the owner's own words (intent O-6) use an en dash `–` (U+2013); the spec-gate summary writes an em dash `—` (U+2014). This section uses the owner's en dash; tests assert the exact character, so a change is a one-constant edit in `tv-labels.ts` plus the test strings.
- **Q7 (owner) Real TV on protected staging** (OQ-3; O-4 "laptop on HDMI" stands until re-ruled). Without the TV's own browser on staging, UX-AC-30 and AC-17 run on prod before go-live or on a laptop.
- **For the architect / tester (variant-E wording elsewhere in the spec, not mine to edit):** AC-4b expects `renderTvNotFoundHtml()` and "no `<script src`" on the 404, but in variant R the 404 is Next's default not-found page, which carries Next's scripts (UX-AC-33 asserts the R behaviour); AC-3, AC-10, AC-11 and Test strategy §7 (`#tv-config`, `window.WpTvBoard`) are E-only per "Design variant R"; FR-6 "no `Intl`" still holds in R by choice (`istTime`, §3).

## Test strategy
Tester draft, 11 Dec 2026. Nothing here is written yet; every test below is written red before its step's code (D-44 fast lane). "Ephemeral" = PR CI on the local stack; "hosted" = `regression.yml` against dev (nightly) or staging (release). "Mocked" = Playwright `page.route` answers the two Supabase calls, so the test needs no data and also runs on hosted dev/staging.

### 1. AC → test map
Files: **new** unless marked (append) or (change). "Regr." = joins the regression suite (runs on every PR and in `regression.yml`). "Prod" = also safe for the prod smoke (`--grep @smoke --no-deps`: read-only, no sign-in, no service key).

| AC | Type | File | Regr. | Prod |
|---|---|---|---|---|
| AC-1 Grants | pgTAP | `supabase/tests/0040_tv_anon_06.test.sql`; (change) 0009, 0037 (§2) | yes | no (DB) |
| AC-2 Anon behaviour | pgTAP + Playwright | 0040; (change) 0030 part 6; (change) `apps/web/e2e/smoke.spec.ts` (anon REST rows) | yes | smoke rows only: yes |
| AC-3 HTML | Vitest | `apps/web/lib/tv-page.test.ts` | yes | — |
| AC-4 Headers | Vitest + Playwright ephemeral | `tv-page.test.ts` (`tvHeaders`); `apps/web/e2e/tv.spec.ts` (replaced) | yes | yes |
| AC-5 Poll request | Playwright mocked + Vitest | `apps/web/e2e/tv-board.spec.ts`; `apps/web/lib/tv-board.test.ts` | yes | no |
| AC-6 One in flight, cadence | Vitest (injected timers/XHR) + Playwright mocked | `tv-board.test.ts`; `tv-board.spec.ts` | yes | no |
| AC-7 Hidden | Vitest + Playwright mocked | `tv-board.test.ts`; `tv-board.spec.ts` (with UX-AC-16) | yes | no |
| AC-8 Offline flag ignored | Vitest | `tv-board.test.ts` | yes | — |
| AC-9 Errors, no backoff | Vitest | `tv-board.test.ts` | yes | — |
| AC-10 ES5 baseline | Vitest (AST + stripped-globals run) | `apps/web/lib/tv-board-es5.test.ts` | yes | — |
| AC-11 Parity | Vitest | `apps/web/lib/tv-board-parity.test.ts` | yes | — |
| AC-12 CI visibility | Playwright ephemeral, real stack, real clock | `apps/web/e2e/tv-visibility.spec.ts` | yes (skips on hosted) | no (writes) |
| AC-13 Privacy on the wire | Playwright ephemeral, real stack | `apps/web/e2e/tv-real.spec.ts` | yes (service key: local + dev) | no |
| AC-14 Vercel protection | Playwright hosted nightly + prod smoke | `apps/web/e2e/tv-protection.spec.ts` (`@smoke`; "open" on PR CI) | yes | yes |
| AC-15 T15/T16 | timing gate (nightly, dev) + stub guards | (append) `scripts/tests/volume-timing.test.sh`; (append) `scripts/tests/seed-volume-guard.test.ts` | yes | no (dev only) |
| UX-AC-1 Title, lang | Playwright ephemeral, real page | `tv.spec.ts` `@smoke` | yes | yes |
| UX-AC-2 Header | Playwright, real page (unknown valid slug → `[]` = good read) | `tv.spec.ts` `@smoke` | yes | yes |
| UX-AC-3 Starting | Playwright mocked (held response) | `tv-board.spec.ts` | yes | no |
| UX-AC-4 Text + icon | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-5 Token format | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-6 Unknown state | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-7 Empty | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-8 No oracle | Playwright ephemeral, real stack | `tv-real.spec.ts` | yes (local + dev) | no |
| UX-AC-9 Overflow | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-10 Overflow ignores served | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-11 Served linger | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-12 Order as returned | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-13 Reconnecting | Playwright mocked + `page.clock` | `tv-board.spec.ts` | yes | no |
| UX-AC-14 Stale hides | Playwright mocked + `page.clock` (3 cut kinds) | `tv-board.spec.ts` | yes | no |
| UX-AC-15 Back online | Playwright mocked + `page.clock` | `tv-board.spec.ts` | yes | no |
| UX-AC-16 Hidden tab | Playwright mocked + `page.clock` | `tv-board.spec.ts` | yes | no |
| UX-AC-17 Connection line | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-18 Contrast | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-19 Token size | Playwright mocked, 2 viewports | `tv-board.spec.ts` | yes | no |
| UX-AC-20 No scrollbars | Playwright mocked, 2 viewports | `tv-board.spec.ts` | yes | no |
| UX-AC-21 No personal data | Playwright ephemeral, real stack; prod: same regexes on an unknown slug | `tv-real.spec.ts`; `tv.spec.ts` `@smoke` (partial) | yes | partial |
| UX-AC-22 No live region, no focus | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-23 Screen reader names | Playwright mocked (`ariaSnapshot`) | `tv-board.spec.ts` | yes | no |
| UX-AC-24 No motion | Playwright mocked | `tv-board.spec.ts` | yes | no |
| UX-AC-25 No-JS fallback | Playwright, `javaScriptEnabled: false` | `tv.spec.ts` `@smoke` | yes | yes |
| UX-AC-26 Watchdog fallback | Playwright, script aborted + `page.clock` 20 s | `tv-board.spec.ts` | yes | no |
| UX-AC-27 No tokens in server HTML | Vitest + Playwright real stack (raw GET); prod: raw GET of an unknown slug | `tv-page.test.ts`; `tv-real.spec.ts`; `tv.spec.ts` `@smoke` (partial) | yes | partial |
| UX-AC-28 Narrow | Playwright mocked, 390×844 | `tv-board.spec.ts` | yes | no |
| UX-AC-29 Pixel shift (if kept) | Playwright mocked + `page.clock` 10 min | `tv-board.spec.ts` | yes | no |
| UX-AC-30 Real TV | manual, release gate | `sdlc/releases/R1/` evidence | release | — |

**Count by primary type (45 ACs):** Vitest 7 (AC-3, 6, 7, 8, 9, 10, 11) · pgTAP 2 (AC-1, 2) · Playwright ephemeral 33 (AC-4, 5, 12, 13 + UX-AC-1–29; 24 of them mocked) · Playwright hosted/protection 1 (AC-14) · timing gate 1 (AC-15) · manual real TV 1 (UX-AC-30). Also in the prod smoke: AC-2 (anon rows), AC-4, AC-14, UX-AC-1, 2, 25, and parts of UX-AC-21 and 27.

**Test details that the ACs leave open (tester choices):**
- 0040 uses `test-utils/isolation_prelude_05.psql` + `pg_temp.seed05()` (rows at `e2e-iso3-a` today; +91 90000 030xx; rolled back). Anon = `set local role anon` + `request.jwt.claims` `{"role":"anon"}`. Every call goes through a null-safe wrapper (05 `q05` pattern), so before the migration each line is one not-ok line, never a file abort. AC-2 "same as owner" compares `array_agg(row(t.*)::text order by ordinality)`, with an owner-side guard that the result has ≥ 1 row. `tv_settings()` 3000 case: the setting is changed in the test transaction the 0039 way. Authenticated personas calling `tv_settings()` → 42501 is added to 0040 (0030 covers `tv_board`).
- AC-4: the `/tv/<slug>` response must carry every security header that `/c/<slug>` carries, with the same value (no hard-coded CSP copy), plus the four `tvHeaders` values. `HEAD` → same status and headers, empty body. Invalid slug (`/tv/BAD_`, `/tv/demo`) → 404, no `<script src`.
- AC-6/7/8/9 in Vitest: `tv-board.js` is read with `fs` and run in `node:vm` with test doubles for `env` (fake `now`, timers, `createXhr`, `document`). This pins exact cadence (`max(t, start + interval)`), the `requestTimeoutMs` abort, and FR-4 (first settings failure → 2000, later failure keeps the last good value). No jsdom (not installed; no new dependency).
- Mocked Playwright: `page.route('**/rest/v1/rpc/tv_board**')` and `'**/rest/v1/rpc/tv_settings'` fulfil with `access-control-allow-origin: *` (and answer `OPTIONS`), or hold the route (no answer), or `route.abort()`. Timing uses `page.clock.install()` before `goto`, then `runFor`/`fastForward`. The hidden tab is simulated by an init script that makes `document.hidden`/`visibilityState` settable, then dispatches `visibilitychange`.
- AC-12: one MutationObserver (init script) records `Date.now()` per `tv-status` text change and per row add/remove. The test runs 2 check-ins at a throwaway center × 5 advances (tea → preparing → served → completed (tea row leaves, shake row joins) → shake preparing → served) = 10 samples, at random 0–2000 ms offsets. Delay = DOM time − Node time when `postQueueAction` answered (same host clock). Every sample is printed. Gate: p95 (nearest rank, = max at n = 10) ≤ 3000 ms. Ephemeral only (`test.skip` unless `WP_BASE_URL` is localhost).
- Privacy regexes (UX-AC-21): `\+91`, `\b[6-9]\d{9}\b`, UUID `\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`, the throwaway center `name` and every pool member display name created by the test. The visible-text check uses a whitelist: the §4 copy strings, `\d{3,4}` tokens, `\d{2}:\d{2}(:\d{2})?` times.

### 2. Existing tests that must change
None of these is a deletion. Each replacement keeps every other assertion and pins the new state exactly. "Have" = owner ruling exists; "needed" = must be ruled before the tester commits the change.

| # | File:line | Current assertion | Proposed assertion (exact) | Why not a weakening | Ruling |
|---|---|---|---|---|---|
| 1 | `supabase/tests/0009_grants_02.test.sql:65–72` (+ section count "(3)" → "(4)", `plan(67)` → `plan(68)`) | `is_empty`: no public SECURITY DEFINER function (extension members excluded) has EXECUTE for PUBLIC, anon or authenticated | (a) the same `is_empty` with the predicate `pg_temp.public_execute(p.oid) or has_function_privilege('authenticated', p.oid, 'EXECUTE')`, label "… no EXECUTE for public, authenticated"; (b) `is(array(select format('public.%s(%s)', p.proname, oidvectortypes(p.proargtypes)) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and <same extension filter> and has_function_privilege('anon', p.oid, 'EXECUTE') order by 1), array['public.tv_board(text)', 'public.tv_settings()'], 'public definers EXECUTE for anon = exactly {tv_board(text), tv_settings()} (D-60)')` | PUBLIC and authenticated stay "none" for every definer. anon goes from "none" to an exact two-item set: a third anon definer, a missing one or an overload fails. Since (a) proves PUBLIC holds nothing, (b) counts only direct anon grants | **needed** (OQ-1) |
| 2 | `supabase/tests/0037_grants_05.test.sql:410–416` (+ header l.38–40, comment l.408) | `tv_board(text)` exists; EXECUTE service_role only; none for PUBLIC, anon, authenticated | Same `ok`, with `and has_function_privilege('anon', …, 'EXECUTE')` in place of `and not has_function_privilege('anon', …)`; label "public.tv_board(text) exists; EXECUTE for service_role and anon only (none for PUBLIC, authenticated; 06 D-60)". l.417–424 (attributes) unchanged | Exists, service_role, PUBLIC-none and authenticated-none are still asserted. The anon flip is the decided design (O-2 (b)) and is pinned exactly in #1 | **needed** (OQ-1) |
| 3 | `supabase/tests/0030_isolation_05.test.sql:656–684` (+ header l.33–36, red note l.76–77; plan "+ 13" → "+ 14") | 12 cells: every client persona, anon included, `select count(*) from tv_board('e2e-iso3-a')` → 42501 | Loop filter `p.persona not in ('service_role', 'anon')`: **11** authenticated cells → 42501 (unchanged). Plus 2 lines: (i) owner guard `ok(count(*) from tv_board('e2e-iso3-a') >= 1)` (non-vacuity); (ii) as anon, `is(<row array as anon>, <row array as owner>)`, label "anon EXECUTE tv_board(e2e-iso3-a) = owner result (D-60)". Guard l.661–665 unchanged | Every authenticated persona is still refused. The anon cell moves from "refused" to "exactly the owner's rows", a stronger check than a status. The guard makes it fail if the prelude has no rows | **needed** (OQ-1) |
| 4 | `apps/web/e2e/smoke.spec.ts:177–213` | one test: anon `rpc/tv_board` and `rpc/admin_set_platform_settings` → 4xx (< 500), no array, code 42501/PGRST202 | Split in two. (i) `@smoke anon rpc/admin_set_platform_settings → refused, no rows`: the same body, for that function only. (ii) `@smoke anon rpc/tv_board and rpc/tv_settings → TV columns only`: `tv_board` with `p_center_slug: 'zz-smoke-06'` (valid, unknown) and `?select=token_no,kind,state` → 200 and body exactly `[]`; with no `select` and slug `e2e-center` → 200, an array, every row's keys exactly `token_no, kind, queued_at, state, state_changed_at` (`[]` on prod); `?select=<c>` for each `c` of `id, visit_id, center_id, membership_id, member_name, display_name, phone, balance, label` → 4xx (< 500), no array; `tv_settings` with `{}` → 200, body one integer, 1000–30000 | The admin function's refusal is untouched. `tv_board` goes from "refused" to "only the five TV columns, never an id or personal column", proved without data, so it stays prod-safe. `tv_settings` is a new prod row | have (O-11) |
| 5 | `apps/web/e2e/tv.spec.ts:5–15` | `/tv/demo`: heading "Token board", "Wellness Pass", `tv-clock` `^\d{1,2}:\d{2}`, body has no `+91` / `\b[6-9]\d{9}\b`, no console errors | Replaced by `@smoke` tests on `/tv/zz-smoke-06`: every old assertion kept (heading, "Wellness Pass", `tv-clock` `^\d{2}:\d{2}$` once started, the same phone regex on `outerHTML`, which is stricter than body text, no console errors), plus UX-AC-1, UX-AC-2, `data-state="live"` within 2 × 2000 + 1000 ms, UX-AC-25 and the prod-safe parts of UX-AC-21/27. `/tv/demo` → 404 (reserved slug, OQ-8) | Each old assertion still holds on a valid slug. `demo` can no longer be a TV slug (`RESERVED_SLUGS`), so asserting its 404 replaces asserting its placeholder | have (O-11); the `/tv/demo` → 404 line follows OQ-8 |
| 6 | `scripts/tests/volume-timing.test.sh` (append only) | T1–T14, reconciliation | New 5j T15 and 5k T16 blocks, constants and `--self-test` verdict lines. No existing line changes. T16 runs in its own `T16` psql step (see "ACs needing a spec change" #6), so T10's stdout contract and the existing stub tests stay as they are | Additive | none needed (append) |
| 7 | `scripts/tests/seed-volume-guard.test.ts` (append only) | stub harness for T10–T14 | New stub replies for T15 (anon POST) and `T16.out`, defaulting to pass; new tests appended at the end. The defaults keep every existing test green | Additive. The new test names do not match `VOLUME_SHARD_RE` (`T1[0-4]\|catalog`), so they run in shard 2; `run.sh` is not changed | none needed |

**Checked and unchanged:** 0001 l.47; 0004 (tables only); 0009 l.73–77 (service_role on every public definer: `tv_settings` grants it), l.98–103, l.138; 0010/0011/0014/0015/0022/0028 anon checks (each names its own functions, never `tv_board`/`tv_settings`); 0037 l.235–261 (`platform_settings`, anon none) and l.417–424; 0030 part 2; 0038 l.397–413 and every row test; 0039; smoke.spec.ts l.111–175; `supabase/tests/migrations/05_down.test.sh` l.416–424 (it runs at the 05 versions; its final full `db reset` only checks 05 objects exist); Deno function tests (none calls `tv_board`; `rpc/` cases are about `private`). No test enumerates routes under `apps/web/app` or files under `apps/web/public` [Certain: grep].

### 3. Tests-first order
Plan steps are the planner's. Proposed shape, with the red each test commit must show:

| Step | Kind | Tests written first | Job read for red | Red for the expected reason |
|---|---|---|---|---|
| P1 probe | trivial, no test | — | — | — |
| M1 migration | **single, never batched** | 0040; changes #1–#3; smoke.spec #4 | `db` (~2 min); then `web e2e` for #4 | 0040: `tv_settings` lines not ok with 42883 "function public.tv_settings() does not exist"; anon `tv_board` lines not ok with 42501. 0009 (b): got `{}`, want the two names. 0037: the anon line not ok. 0030: the anon cell gets 42501, not rows. smoke #4: `tv_board` 401/42501 (not 200 `[]`), `tv_settings` 404 PGRST202. Every other line in these files stays ok |
| M1b down test (only if ruled, §8 #9) | single (CI change) | `supabase/tests/migrations/06_down.test.sh`; regression-wiring case | `db` | "no down file for 20261211000002" |
| W web | **batchable** (one red run; W1 + W2 together or split by the planner) | W1 Vitest: `tv-page.test.ts`, `tv-board.test.ts`, `tv-board-es5.test.ts`, `tv-board-parity.test.ts`. W2 Playwright: `tv.spec.ts` (replaced), `tv-board.spec.ts`, `tv-real.spec.ts`, `tv-visibility.spec.ts`, `tv-protection.spec.ts` | `unit` (~1 min) for W1; `web e2e` for W2 | W1: every test fails on its own load: `ENOENT …/apps/web/public/tv-board.js`, or "Failed to load url ./tv-page" (lazy `await import` inside each test, so it is one failure per test, not a file abort). The `typecheck` job is also red with TS2307 for `./tv-page` and `./tv-labels`; that is expected and recorded. W2: each test's **first** assertion is the guard `expect(res.headers()['x-wp-release'], '06 TV route not built').toBeTruthy()` or `getByTestId('tv-board')` attached. Today `/tv/<slug>` is the React placeholder: 200, no `x-wp-release`, no `tv-board`, and `/tv/demo` is 200, not 404. Any other first failure is a wrong-reason red |
| T timing | **single** (the script receives `DEV_DB_URL`; D-44) | seed-volume-guard tests (#7), then the volume-timing blocks (#6) | `scripts volume` shard 2 | Stub run: `timing.txt` has no `T15 …` / `T16 …` line; T15 sends no POST to `rpc/tv_board`. The T15/T16 code is itself a tester-owned test path (as T10–T14 in 05). The verifier checks it |

**ES5 check (AC-10), feasible with what is installed:** `typescript` is already a devDependency of `apps/web` (`~5.9.3`) and of the root [Certain: package.json files]. `ts.createSourceFile(path, text, ts.ScriptTarget.ES5, true, ts.ScriptKind.JS)` gives a full syntax tree with no new package. The test:
1. `parseDiagnostics` is empty, and `new vm.Script(text)` compiles (sloppy-script parse, so the file is not a module: no `import`/`export`).
2. It walks every node and fails on the deny list, with line:col: arrow functions, classes, template literals, `let`/`const` (`NodeFlags.Let|Const`), destructuring patterns, spread/rest, default parameters, `for…of`, computed or shorthand properties, method shorthand, get/set accessors in literals, `async`/`await`, generators, `**`, `?.`, `??`, BigInt, numeric separators, `0b`/`0o` literals, regex flags `u`/`y`/`s`, and trailing commas in call arguments.
3. It fails on any identifier or property access named in the "Browser floor" deny list (`fetch`, `Promise`, `Map`, …, `classList`, `dataset`, `.timeout`).
4. It runs the script in a `vm` context where those globals and prototype methods are **deleted** (`Promise`, `Map`, `Set`, `Symbol`, `Proxy`, `Reflect`, `Intl`, `fetch`, `Array.prototype.includes/find/findIndex`, `String.prototype.padStart/padEnd/startsWith/endsWith/repeat`, `Object.assign/entries/values`, `Array.from/of`, `toLocale*`). Then it calls `start()` with doubles for one full read cycle, so a use that slips past the static scan throws.
- It cannot prove how an old engine behaves (CSS, XHR quirks, TLS). Only UX-AC-30 does.

**Parity (AC-11):** a fixed table run through both `window.WpTvBoard` (from the `vm` run) and `@wp/domain` (already imported by other `apps/web/lib` tests). Inputs for `normalizePollInterval`: 999, 1000, 1500, 30000, 30001, 2000.5, `'2000'`, `null`, `undefined`, `NaN`, `Infinity`, −1. For `pollIsStale`: interval 2000 at deltas 3999, 4000, 4001, and a negative delta. For `formatToken`: every integer 1–9999 must give the same string; 0, 10000, 1.5, `NaN` and `'12'` give `''` in the script and a throw in the domain.

### 4. Fixtures and data hygiene
- **Mocked tests** use slug `e2e-center`. No request reaches Supabase (every board and settings call is routed). Row data is test-made tokens only.
- **Real-stack tests** (`tv-real`, `tv-visibility`) use only the existing helpers. `checkinCenter()` makes throwaway centers `e2e-tmp-<runId>-<n>` with the test menu, which are deactivated in `afterAll`. `freshCheckInMember()` uses pool members +91 90000 6xxxx–9xxxx (D-38, never deleted) with their own grant. `freshPoolStaff()` + `postQueueAction()` do the advances. Fixture `E2E Center` and the fixture wallets (10/5/3) are never checked in or written (04 H-1/H-3; `fixture-wallets.test.ts` still guards them). UX-AC-8 uses three throwaway centers: active with an empty queue, deactivated (`setCenterActive(false)`), and an unknown valid slug `zz-none-<runId>`.
- **Service key:** real-stack tests `test.skip(!hasServiceKey())`, so they run on the local stack and hosted dev only, never on staging or prod (admin-db `assertSafeTarget`).
- **Prod:** only `@smoke` tests in `tv.spec.ts`, `tv-protection.spec.ts` and the smoke.spec rows run there. They are GET/HEAD of `/tv/<unknown slug>` and anon RPC reads with unknown slugs or `{}`. They need no sign-in and write nothing.
- **Hosted dev lanes:** Playwright runs `workers: 1`. Each real-stack test owns its throwaway center, so the nightly and a manual dev run cannot see each other's tokens. No test reads `e2e-center`'s live board on hosted dev.
- **pgTAP:** everything runs in one transaction that is rolled back (+91 90000 030xx from the 05 prelude). T16 builds its queue in a rolled-back transaction (vol members 0032–0181, as T10).
- Pitfalls that apply here: wrap any reused postgrest builder in `Promise.resolve(builder)` once; never call `JSON.stringify` on a DOM or tree without a replacer. The RNTL and Maestro items do not apply (no mobile test).

### 5. Hosted, nightly and release
- **T15/T16** go in `volume-timing.test.sh --full`. regression.yml step (b) already runs it on dev, so no workflow change [Certain: regression.yml l.126–130]. T15: 20 × the TV's exact POST (anon key only) for `vol-a`, every reply 200 + JSON array, p95 ≤ 1000 ms, median reported. T16: its own `T16` psql step: build the 150-visit queue as T10 does, `t16|<rows>` line (must be 150, so the run is not vacuous), 3 warm-ups + 30 × `set local role anon; explain (analyze, format json) select * from public.tv_board('vol-a'); reset role;`, p95 ≤ 50 ms, then rollback.
- **Vercel protection:** `tv-protection.spec.ts` (`@smoke`) as specified under Security. Each request uses `request.newContext({ storageState: { cookies: [], origins: [] }, maxRedirects: 0 })`, so the global bypass cookie is not used. `TARGET` is unset in `ci.yml`, so a localhost base URL → "open". The bypass header goes only on the dev/staging second request. The secret is never printed or put in an assertion message.
- **Prod smoke rows (read-only):** `/tv/zz-smoke-06` → 200, the board marker, no personal data, the AC-4 headers; `/tv/BAD_` → 404; no-JS fallback (UX-AC-25); smoke.spec #4 rows (`tv_board` → `[]` and the column set, `tv_settings` → integer); `admin_set_platform_settings` still refused; `tv-protection` → "open" on prod (this also answers OQ-6 on every release smoke).
- **Manual release gate (UX-AC-30, OQ-3, O-10):** on the pilot TV, the board starts (not the fallback); the farthest distance at which a person reads a 4-digit token and its word, in metres, with the screen size; no overscan cut; icons show as shapes; no scrollbar; no auto-standby within 4 h. TV stopwatch: ≥ 20 samples of staff tap → TV change, p95 ≤ interval + 1 s (≤ 3 s at 2000 ms), raw samples in the evidence. Egress: dashboard reading before and after a run with a TV on. Protection off/on times if OQ-3 (d) is chosen. Evidence goes in `sdlc/releases/R1/`.
- **Rebase on maint `nightly-green`:** that item merges first and edits `regression.yml`, `volume-timing.test.sh` and `regression-wiring.test.sh`. 06 edits neither workflow nor `regression-wiring.test.sh` (unless #9 below is ruled in). In `volume-timing.test.sh`, 06 adds only new lines: header items 5j/5k after 5i, a constants block after the 05 block, self-test lines after the T14 lines, and the T15/T16 run blocks after the `reconcile05` step. In `seed-volume-guard.test.ts`, 06 appends at the end of the file. The tester writes T (§3) only after the maint merge, so the rebase is plain appends.

### 6. Android
- 06 test paths: `supabase/tests/0040_tv_anon_06.test.sql`, 0009/0030/0037 (changes), `apps/web/lib/tv-*.test.ts` (4), `apps/web/e2e/tv*.spec.ts` (5) + `smoke.spec.ts`, `scripts/tests/volume-timing.test.sh`, `scripts/tests/seed-volume-guard.test.ts`, and if ruled `supabase/tests/migrations/06_down.test.sh` + `scripts/tests/regression-wiring.test.sh`. **None is under `apps/mobile/.maestro/**` or `packages/**`, and none is an input of `android-e2e-fingerprint.sh`** [Certain: INPUTS list]. No fixture is added under `packages/**`.
- Under D-07 the 06 PR does **not** need the `mobile-e2e` label: no mobile code, no native change, no fingerprint input. `mobile-native-unchanged` still runs in `unit`. If the owner wants the full regression before merge anyway, add the label: the APK cache hits, so the run is warm (~17 min, not ~40).

### 7. Testability IDs
The tests need no ID beyond spec.ux.md §8 and C-5 (`tv-board` with `data-state`, `tv-clock`, `tv-column-*`, `tv-row-<kind>-<token>`, `tv-token`, `tv-status`, `tv-status-icon` with `data-icon`, `tv-empty-*`, `tv-overflow-*`, `tv-connection`, `tv-panel-starting`, `tv-panel-stale`, `tv-fallback`). The tests also read `window.WpTvBoard`, `window.WpTvBoardStarted`, `#tv-config` and the `x-wp-release` header, all part of the spec contract. If the builder names any of these differently, the tests win (they quote the spec).

### 8. ACs needing a spec change (tester cannot test them as written)
1. **AC-1 "anon privileges on every table and view are unchanged"** has no baseline that a test can compare against. Proposed: "anon holds no table, column or sequence privilege in schemas `public` and `private`". This is an invariant 0040 can assert. [Uncertain whether it holds today; if not, the red run shows it before the migration.]
2. **AC-3 "No `class` value from Tailwind"** cannot be enumerated. Proposed: "every class name used in the HTML is defined by a selector in the inline `<style>`, and the HTML references no `/_next/` URL and no `<link rel="stylesheet">`".
3. **UX-AC-8** must say "valid-format unknown slug" (C-3), or it contradicts FR-2's 404.
4. **FR-2 invalid slug → 404 and `HEAD`**, **FR-4 settings fallback** and **FR-6 clock corrected by server time** have no AC. Proposed: AC-4b (invalid slug or `demo` → 404 with no script; `HEAD` = same status and headers, empty body); AC-5b (first settings failure → 2000; a later failure keeps the last good value; every value normalised); UX-AC-2b (device clock 3 h off → the clock shows IST from `serverNow`). The tests above already cover them; the ACs make them gate items.
5. **Owner choices left open block exact copy and conditional tests:** OQ-4 served word (UX-AC-4, 11, 20), Q3 pixel shift (UX-AC-29), OQ-5 reload (**FR-8 has no AC at all**; if yes, add: `HEAD` 200 with a new `x-wp-release` → one reload; `HEAD` failed → no reload; at most one 04:00 IST reload per IST date). Tests are written only after these rulings, never against a placeholder.
6. **AC-15 / T16 "inside T10's existing transaction":** proposed "in its own rolled-back `T16` transaction that builds the same 150-visit queue". This changes neither T10's stdout contract nor the existing stub tests in `seed-volume-guard.test.ts`, at a cost of ≈ 5–10 s per night.
7. **UX-AC-14 vs §8** overflow lines: read as "present while live or reconnecting, removed when stale" (C-6). The AC text should say so.
8. **AC-12 "p95 and max"** with 10 samples: the nearest-rank p95 equals the max, so one gate is enough. The AC should say "10 samples, max ≤ 3000 ms".
9. **The down script has no AC and no CI test.** 03–05 each have a `migrations/0N_down.test.sh` step in the `db` job; adding `06_down.test.sh` needs one `ci.yml` step (a CI change, single, never batched), which "No workflow file changes" excludes. Options: (a) add the AC, the script and the ci.yml step; (b) accept the down untested (grants only, no data). The architect or owner decides.

### 9. Risks and gaps in testability
1. **Old-engine behaviour is unprovable in CI** (CSS floor, XHR quirks, TLS roots). The AST and stripped-globals checks only stop drift. [Certain] UX-AC-30 is the only proof.
2. **Wrong-reason red in the W batch:** many Playwright tests fail the same way before the route exists. Each starts with a named guard assertion, so the verifier can check one line per test. [Likely]
3. **AC-12 on a shared runner:** the real clock, a 2 s interval and max ≤ 3 s leave ≈ 1 s of headroom. A slow runner tick could flake it. Every sample is printed, so a flake is visible. [Likely low]
4. **Hosted proof comes late.** T15, T16 and the dev/staging protection branch first run on the first nightly after 06 deploys to dev (merge to main), and only once maint `nightly-green` makes the nightly reliable. Before merge, only the stubs and self-tests prove them. [Certain]
5. **Mocked CORS:** fulfilled cross-origin routes must carry `access-control-allow-origin` and answer the preflight, or Chromium blocks them. The helper sets this once. [Uncertain until the first W run]
6. **T15 times an empty board on dev** (vol-a has no open orders outside the rolled-back T10/T16 transactions). It measures the network and the gateway, not row volume; T16 covers DB cost at 150 rows. [Likely acceptable]
7. **Owner rulings pending** (OQ-1 for changes #1–#3, OQ-4, Q3, OQ-5, OQ-8): the M1 tests and the affected UX tests cannot be committed before them. [Certain]
8. **The `typecheck` job is red on the W test commit** (TS2307 for modules not built yet), as well as the step's own jobs. This is expected and recorded in the handoff. [Likely]
9. **Staging has no service key**, so the real-stack tests skip there. Staging coverage = mocked tests + `@smoke` + the manual gate. [Certain]
10. **The privacy regex vs the anon key in the HTML:** a JWT could hold a digit run. `\b` boundaries and base64 letters around it make a false hit unlikely; the local anon key is fixed, so any hit would be deterministic, not a flake. [Likely]

## Existing tests contradicted
"Ruling needed" = a test assertion changes; CLAUDE.md requires an owner ruling. The owner has ruled only on `tv.spec.ts` and the `tv_board` half of the smoke test (O-11).
| # | File:line | Current assertion | Proposed assertion | Ruling needed |
|---|---|---|---|---|
| 1 | `supabase/tests/0009_grants_02.test.sql:65–72` | `is_empty`: every SECURITY DEFINER function in `public` has no EXECUTE for PUBLIC, anon or authenticated | Split into two, same strictness for every other function: (a) `is_empty`: no public definer has EXECUTE for PUBLIC or authenticated; (b) `is`: the public definers with anon EXECUTE are exactly `{public.tv_board(text), public.tv_settings()}` (sorted array equality, so a third one fails) | **yes** (not covered by O-11) |
| 2 | `supabase/tests/0037_grants_05.test.sql:410–416` (+ header comment l.38–40) | `public.tv_board(text)`: EXECUTE for service_role only; none for PUBLIC, anon, authenticated | EXECUTE for service_role **and anon**; none for PUBLIC and authenticated. The attribute check l.417–424 is unchanged | **yes** |
| 3 | `supabase/tests/0030_isolation_05.test.sql:656–684` (part 6; header l.33–36) | 12 cells: each client persona, anon included, `select count(*) from public.tv_board('e2e-iso3-a')` → 42501 | 11 authenticated personas → 42501 (unchanged); the anon cell → no error and the count equals the owner's count for the same call (the rows exist in the prelude). The guard l.661–665 is unchanged. Added (additive, AC-16): anon `tv_board` of B's slug = owner result for B and holds none of A's tokens | **yes** (the anon flip); the added cells need none |
| 4 | `apps/web/e2e/smoke.spec.ts:177–213` (`tv_board` entry, l.188) | anon `rpc/tv_board` → 4xx, 42501/PGRST202, no rows | anon `rpc/tv_board` with an unknown slug → 200 `[]`; `select=token_no,kind,state,queued_at,state_changed_at` → 200; `select=` with any of `id`, `visit_id`, `center_id`, `membership_id`, `member_name`, `phone` → 4xx (no such column; proves the column set without data, so it is prod-safe). On dev/staging only: `e2e-center` → every row's keys ⊆ the five columns. The `admin_set_platform_settings` half stays unchanged | no (O-11) |
| 5 | `apps/web/e2e/tv.spec.ts:5–15` | `/tv/demo` shows heading "Token board", "Wellness Pass", `tv-clock`, no phone, no console errors | Replaced by the UX-ACs (title, header, `tv-clock` after the script starts, privacy) on a valid slug; still `@smoke` and prod-safe (no sign-in, no write) | no (O-11) |

**Still valid, unchanged (checked):** 0009 l.73–77 (service_role on every public definer: `tv_settings` grants it), 0009 l.98–103 (no private function for anon: none added), 0009 l.138 (anon no USAGE on `private`); 0037 l.235–261 (`platform_settings` privileges, anon none); 0030 part 2 (`platform_settings` anon 42501); 0038 l.397–413 (`tv_board` result columns, argument, privacy names) and all its row tests; smoke.spec.ts l.111–155 (anon on staff views and `platform_settings` → 42501). No Deno function test calls `tv_board` [Certain: grep].

## Backward compatibility & deploy order
- **Order per environment** (deploy.yml already does it): `db push` (06-M1) → functions (unchanged) → seeds → web → EAS (no 06 change) [Certain: deploy.yml step order]. So the new page never meets a DB without the grant on a normal deploy.
- **Web first by mistake** (e.g. a manual promote): every read gets 401/42501 or 404/PGRST202 → the board shows "Reconnecting…" and never tokens. Fail closed.
- **Old cached page:** the 01 placeholder polls nothing. A TV showing it keeps a title and a clock until someone reloads. Harmless.
- **Old 06 page after a later deploy:** the HTML is `no-store` and the script URL carries the release, so any reload gets the new pair. Without FR-8, a TV keeps the old script until someone reloads it; the contract it calls (`tv_board` as anon, `tv_settings`) must stay compatible across releases. Any future change to these two functions is a contract change for running TVs.
- **Down:** see the down script. dev/staging only. TVs fall back to "Reconnecting…".
- **05 consumers:** none of `tv_board` (06 is the first) [Certain: intent]. Staff app, member app and console are untouched.
- **Merge order:** the nightly repair maint item merges first (owner O-12 (b)); 06 rebases on it. 06 does not touch regression.yml; it overlaps the repair only if the repair edits `scripts/tests/volume-timing.test.sh` (T15/T16 go there) [Uncertain: repair scope not yet written].

## Proposed architecture changes (owner gate; 06 holds the lock; exact text)
1. **Stack → apps/web**, append after "Active center = `wp_active_center` cookie, a UI preference, never authZ.":
   > The TV board `/tv/<slug>` is a Route Handler that returns one server-built HTML page (inline plain CSS, no React, no Next client runtime, no Tailwind) plus one ES5 script `public/tv-board.js` (TypeScript source `tv-client/tv-board.ts`, compiled by the installed `typescript` and committed) that polls Supabase directly as anon (D-60, D-61). It reads no database on the server, never puts token data in the HTML and shows a static fallback if the script has not started within 20 s.
2. **Stack → Backend, "Polling only in R1 (D-57)" sentence:** replace "the TV polls `tv_board`" with "the TV browser polls `tv_board` as anon through PostgREST (D-60)".
3. **Cross-cutting rules → TV board bullet:** replace "The TV board reads only `tv_board(slug)` (05; service role in 05, 06 picks its access path):" with
   > The TV board reads only `tv_board(slug)` and its poll interval from `tv_settings()`, both as anon through PostgREST from the TV's browser (D-60; the client requests only `token_no, kind, state`):
4. **Cross-cutting rules → Database grants**, after "SECURITY DEFINER and trigger functions: revoke EXECUTE from public/anon/authenticated.", insert:
   > Exception (D-60): anon holds EXECUTE on exactly `public.tv_board(text)` and `public.tv_settings()`; pgTAP 0009 pins that set, and no other public definer is callable by anon.
5. **Decision log, D-59**, append:
   > **Amended 2026-12-11 (06, D-60):** the TV reads only `tv_poll_interval_ms`, through `public.tv_settings()` (sql stable definer, no argument, EXECUTE anon + service_role); anon never reads the table. `tv_served_linger_s` stays server-side in `tv_board`.
6. **Decision log, D-57**, append:
   > **Amended 2026-12-11 (06):** the TV ignores `navigator.onLine` (old TV engines misreport it): it polls whenever the page is visible, with no backoff, so it recovers by itself; staleness is by the last good read as before. Request time limit `min(10 s, max(3 s, interval))`.
7. **New decision D-60** (date of the gate, feature 06):
   > D-60 TV access path: the TV's own browser calls `tv_board(slug)` and the new `tv_settings()` as anon through PostgREST with the public anon key (POST, `apikey` header only, no session). anon EXECUTE on exactly these two definer functions; no anon table or view read. | Owner O-2 (b), 11 Dec: no service key in Vercel, no Vercel call per poll, no new Edge Function. The read was designed public-safe in 05 (no ids, no oracle, cap 200). Accepted: anyone with the public key can poll any slug with no rate limit beyond the platform's (pool DoS risk shared with every anon endpoint; emergency control = revoke, TVs fail closed); an active center with orders today is visibly active (slug already public, D-47). | 06
8. **New decision D-61:**
   > D-61 TV client baseline: `/tv/<slug>` ships no React/Next client runtime and no Tailwind; one ES5 script (XHR, no fetch/Promise/Intl) and inline CSS with px fallbacks; the clock is UTC+05:30 by arithmetic, corrected by the server time in the page; `normalizePollInterval`, `pollIsStale` and `formatToken` are mirrored in the script and pinned to `@wp/domain` by a parity test (no `packages/**` change, so the Android E2E APK stays cached); the script is written in TypeScript (`apps/web/tv-client/`, `tsconfig.tv.json`: target ES5, lib es5 + dom) and its compiled output is committed and pinned by a drift test. | Owner O-5: the TV's own built-in browser, model unknown; Next 16 and Tailwind v4 target modern engines. Accepted: ≈ 2–3 days more than a standard React page (planner: E 8–10 d vs R 6–7 d); a mirror of three domain rules; old-engine behaviour is proven only on the real TV. Applies only if the owner picks variant E (OQ-12); variant R text is under "Design variant R". | 06
9. **Release & regression policy:**
   - (2)(b), after the T14 sentence: "06: T15 `tv_board` anon HTTP read p95 ≤ 1 s (20 calls of the TV's exact request, median reported) and T16 `tv_board` DB p95 ≤ 50 ms as anon over a 150-visit queue built and rolled back in its own transaction;".
   - (2)(d): replace "Vercel protection from 06" with "Vercel protection (06): `/tv/<slug>` without a bypass is refused on dev/staging and served with it; on prod it is served with no bypass (`tv-protection.spec.ts`)".
   - (3)(c), append: "from 06: the real-TV check (06 spec UX-AC-30) on the pilot TV, the TV stopwatch (06 spec AC-17: staff tap → TV, ≥ 20 samples, p95 ≤ interval + 1 s; access per OQ-3), and an egress check with a TV running."
   - (3) Prod smoke, replace "anon `rpc/tv_board` and `rpc/admin_set_platform_settings` → refused (4xx, 42501 or PGRST202), no rows, nothing executed" with: "anon `rpc/admin_set_platform_settings` → refused (4xx, 42501 or PGRST202), nothing executed; from 06: anon `rpc/tv_board` with an unknown slug → 200 `[]` and a non-TV column in `select` → 4xx; anon `rpc/tv_settings` → 200 integer 1000–30000; `/tv/<slug>` served with no bypass, no personal data".
10. **Core entities:** no change (no new table).
11. **Only if OQ-11 is approved, Release & regression policy (1):** no text change needed (the down test joins the existing `db` job like 03–05).

## Risks & areas of concern (ranked)
1. **The pilot TV's browser cannot run the board, or cannot open HTTPS to Vercel/Supabase** (old engine, old trust store). [Uncertain until OQ-2.] Design lowers the floor to ES5 + XHR + CSS 2.1/flexbox; nothing helps against a TLS root problem. Fallback: a cheap Android TV stick or a laptop on HDMI (owner cost, not a code change).
2. **Anon flood on a public endpoint** can starve the PostgREST pool and slow staff actions. No rate limit in R1. [Likely low for a pilot.] Control: emergency revoke; later an Edge Function with a limit.
3. **The staging real-TV stopwatch is blocked by Vercel protection.** A TV browser has no bypass cookie. Options in OQ-3; until decided, metric 1's real chain is unproven on a real TV.
4. **Logic drift between the ES5 mirror and `@wp/domain`.** Controlled by the parity test (AC-11); a domain change that breaks parity fails CI.
5. **ES5 client quality.** Written in TypeScript and type-checked against the ES5 lib (decision (b)); the committed output is pinned by a drift test; behaviour is covered by Vitest with injected doubles, the AST baseline on the output (AC-10) and Playwright. Residual: a forgotten regeneration fails CI (drift test), never production.
6. **CORS preflight behaviour unknown** (allowed headers, max-age). [Uncertain.] Probe P1 before the builder; a missing `apikey` in the allowed headers would force a design change (GET with `?apikey=`, which brings the caching question back).
7. **A mistyped slug shows an empty board** (UX Conflict 3), by the no-oracle rule.
8. **Egress on free tiers:** a TV left on 24 h on dev uses up to ≈ half of the 5 GB monthly quota.
9. **Wrong TV clock or NTP jumps:** displayed time corrected by the server offset; a jump in the device clock during a run can cause one false "Reconnecting…" or a late stale state for one interval. [Likely rare.]
10. **Auto-reload (FR-8) landing on a browser error page** if the network drops between the `HEAD` check and the reload. The check narrows the window; the owner decides (OQ-5).
11. **Future nonce-based CSP** would block the inline watchdog until it gets the nonce.
12. **"Ready – please collect" vs "Served" mismatch** (OQ-4): wrong wording only during the linger.
13. **Hosted nightly is red** until the maint repair merges; T15/T16 and the protection check cannot be proven green on hosted dev before that.

## Open questions for the owner
1. **OQ-1 Test rulings for 0009, 0037, 0030** (contradicted tests #1–#3). Options: (a) approve the proposed assertions; (b) keep the tests and choose a design without anon definers (intent O-2 (a) or (c)). **Recommend (a)**: the change follows directly from O-2 (b) and keeps the "no other anon definer" rule exact. Risk: none beyond D-60.
2. **OQ-2 TV facts before the plan gate:** brand, model, year, TV OS version, the browser's user-agent text, whether it opens the dev URL without a certificate error, screen size and queue-line distance. **Recommend** sending all of it before the plan is approved; the UA decides the variant (OQ-12): if the engine meets the Next 16 / Tailwind v4 floor (≈ Chromium 111+ or Safari 16.4+, to be confirmed from the installed packages at the plan gate), variant R saves ≈ 2–3 days (planner: R 6–7 d, E 8–10 d) and is the better choice; if it is below the floor or unknown, variant E. (Corrects the earlier draft, which kept E "because it costs little": at 2–3 days it is not little.) Risk: an unsupported TV found only at the release gate; with R the margin is smaller if the TV is later replaced by an older one.
3. **OQ-3 Real-TV access to staging (protected):** (a) a Vercel shareable link opened once on the TV (sets a cookie; the link works for anyone who sees it, for that deployment); (b) the automation bypass in the URL (`?x-vercel-protection-bypass=…&x-vercel-set-bypass-cookie=true`) typed on the TV (puts a CI secret on a shared screen and in the TV history: not recommended); (c) a laptop on HDMI signed into Vercel (does not test the TV's engine, which is the main risk); (d) the owner switches staging protection off for the test session and back on (staging holds fixtures only); (e) do the engine check on prod before go-live with an empty board and the stopwatch on staging with a laptop. **Recommend (d)**, with the off/on times in the release evidence; (a) if the dashboard toggle is not wanted. Risk (d): staging is public for the session (fixture data only). **This reopens owner decision O-4** (intent gate, 11 Dec: "as recommended", i.e. the staging stopwatch on a laptop on HDMI, option (c)), because O-5 then chose the TV's own browser, which a laptop does not test. **Needs an explicit re-ruling.**
4. **OQ-4 Served wording** (UX Conflict 1). Costs: **A / A2 / A3 (labels only):** one constant in `apps/web/lib/tv-labels.ts`; A2/A3 add "collect rows first" (already in `buildColumns`); no DB, no app, no Android change. **B (a new `ready` order state):** a new enum value and `ready_at` column (D-58), new edges in the order transition trigger and the deferred visit/order check, `queue_advance_order` and `queue_cancel_visit` edges, `close_visit`/`day_close_visit`/`close_stale_visits` open-state lists, `tv_board` and `staff_queue` state filters, the reconciliation queries, `@wp/domain` `queue.ts` and `orderLabels.ts` (+ the `supabase/functions/_shared` copy), `queue-action` validation, staff and member screens on Android (one more tap per drink at peak, against "≤ 2 taps"), an EAS update and a cold Android build, and contract changes in 0033/0035/0036/0038/0030 and the 05 Maestro flows. Roughly a 1–2 week follow-up feature with its own migration under the schema lock [Likely]. **Architect view:** A-family in 06; B only as its own later feature if the pilot shows members miss their drink. The owner picks among A, A2, A3.
5. **OQ-5 Auto-reload (FR-8; UX Conflict 4):** (a) none; (b) daily at 04:00 IST after a good `HEAD`; (c) (b) plus on a new release. **Recommend (c)**: it also delivers fixes to TVs nobody touches; ≈ 30 lines. Risk: a reload into a browser error page if the network drops at that moment; staff then reopen the bookmark.
6. **OQ-6 Prod protection:** confirm on the Vercel project that the production domain is **not** protected, or the TV cannot open the prod board. `tv-protection.spec.ts` asserts "open" on prod. Risk: a protected prod breaks go-live.
7. **OQ-7 Accept the anon exposure** (Security items 1–4, D-60). **Recommend accept for the pilot**, with the emergency revoke as the control. Risk: pool starvation under a deliberate flood.
8. **OQ-8 Invalid slug format → 404** (as `/c/<slug>`), while a valid but unknown or inactive slug shows the empty board. **Recommend yes**: the format check reveals nothing about which centers exist. Risk: none known.
9. **OQ-9 Ignore `navigator.onLine` on the TV** (D-57 amendment, designer Q2). **Recommend yes.** Risk: an offline TV keeps trying every interval (no server cost, no egress).
10. **OQ-10 T16 (DB gate) in addition to T15.** **Recommend yes**: anon makes `tv_board` a public hot path and it has no `served_at` index; its own rolled-back transaction costs ≈ 5–10 s per night.
11. **OQ-11 Down-script test (architect decision (a)).** Options: (a) add `06_down.test.sh` + one `ci.yml` db-job step + a wiring check, as 03–05; (b) accept the down untested. **Recommend (a)**: ≈ 0.5 day, ≈ 1 min CI, and it keeps every feature's down proven. It changes this spec's "no workflow change" statement, hence the question. Risk (b): a broken down found only in an emergency.
12. **OQ-12 Client variant E (ES5) or R (standard React page).** Decide when the TV's user-agent is known (OQ-2). **Recommend R if the TV meets the Next 16 floor, else E.** Both use the same migration, request, test IDs and UX; the spec needs no new round either way. Risk (R): an older replacement TV later would need E then; (E): ≈ 2–3 more days and a three-function mirror.

## Answers to the designer's questions ("UX flows & screens" §11)
- **Q1 Old-engine build: decided.** The TV page uses no Tailwind and no Next client bundle: `/tv/<slug>` is a Route Handler returning server-built HTML with one inline `<style>` of plain CSS (px then vh fallbacks, flexbox with prefixes, no `@layer`, custom properties, grid or flex `gap`) in `apps/web/lib/tv-page.ts`, and one ES5 script `apps/web/public/tv-board.js`. The clock never uses `Intl` or `toLocaleTimeString`: it is always UTC + 05:30 by arithmetic (IST has no DST, so this is exact, not a fallback), corrected by the server time in the page. When JS never starts: tokens are never in the server HTML; the server HTML shows the starting panel; `<noscript>` shows the fallback at once (and hides the starting panel by a `<noscript><style>`); an inline ES3 watchdog switches to `data-state="fallback"` and the fallback text after **20 s** if `window.WpTvBoardStarted` is not set.
- **Q2 `navigator.onLine`: decided, ignored.** The TV keeps polling at the interval whatever it says; the `online` event only triggers one immediate read. Staleness is by the last good read (AC-8).

## Conflicts with "UX flows & screens"
- **C-1 Components and clock.** UX §3 reuses the React `Clock` (`clock.tsx`) and imports `formatToken`, `pollIsStale`, `normalizePollInterval` from `@wp/domain` in the page, with React board/row/panel components under `app/tv/[center]/`. This design deletes `clock.tsx` and `page.tsx`, builds the DOM in `tv-board.js`, and mirrors the three domain helpers in ES5 (parity test). The clock keeps its look (HH:MM, `--:--` before start, `data-testid="tv-clock"`); it updates every second instead of every 10 s. UX behaviour is unchanged.
- **C-2 Clock source.** UX §4 says Asia/Kolkata; here it is fixed UTC + 05:30 (same result) and corrected by the server time, so a TV with a wrong clock still shows the right time.
- **C-3 Invalid slug format.** UX S10 / UX-AC-8 say an unknown slug returns 200 like an empty board. That holds for any **valid-format** slug. A slug that fails `isValidCenterSlug` (e.g. `BAD_`, `demo`) returns 404, as `/c/<slug>` does (OQ-8). UX-AC-1 and UX-AC-8 now say "valid-format slug".
- **C-4 Copy location.** UX §3 puts state → label/icon in `apps/web/lib/tv-labels.ts`; kept. The script gets the strings through the config JSON (`labels`); icons are SVG prototypes in the server HTML, cloned by the script.
- **C-5 Test IDs.** All UX §8 IDs and `data-state` values (`starting | live | stale | fallback`) and `data-icon` values are adopted. Additions: element ids for the script (`tv-list-tea`, `tv-icon-*`, `tv-config`), which are not `data-testid`s. `tv-fallback` exists twice in the HTML (a hidden block and a `<noscript>` block); only one ever renders.
- **C-6 Overflow line when stale.** UX §5 S7 says overflow lines are "removed from the DOM"; UX §8 says the overflow element is "present, empty text when no overflow", and UX-AC-14 counts 0 `tv-overflow-*` when stale. This design **removes** the overflow element while stale and re-creates it when live, so UX-AC-14 holds. UX §8 now says "present while live/reconnecting, removed when stale".
- **C-7 "+N more waiting" and 6 rows.** Adopted as UX §5: `rowsPerColumn` = 6 (constant, 5 if the owner picks 10vh), `more` = hidden rows in `queued` or `preparing`; with A2/A3 the collect rows go first. The 200-row cap makes `more` a lower bound (UX §5 already says so).
- **C-8 Reconnecting vs starting before any good read.** UX S1 says "starting" until 2 × interval with no failed read; this design shows `starting` until 2 × interval whether or not a read failed, with the connection line switching to `Reconnecting…` after the first failure, then `stale` after 2 × interval (UX S7 "or `Reconnecting…` if never updated"). UX-AC-3 is unaffected (it holds the request without an answer).
- **C-9 Daily reload.** UX Conflict 4 recommends (b) daily 04:00 after a good read; this spec recommends (c) = (b) plus reload on a new release, both only after a successful `HEAD /tv/<slug>` (OQ-5).
- **C-10 Narrow width (UX §5c).** Supported by a `@media (max-width: 639px), (orientation: portrait)` block in the inline CSS; no conflict.

## Owner decisions (11 Dec 2026, 13:53 IST; spec gate)
Owner: "I approve the spec with your recommendation" (orchestrator's recommendations as presented at the gate).
1. **Client design: variant R (standard React client page), D-61 in its R form.** The owner does not know the TV brand yet ("assume it has a browser to run with a wifi connection"). Accepted risk [Likely]: an old built-in TV browser may not run the page (engine below the Next.js 16 floor, or an outdated TLS root store, which variant E would not fix either). Mitigation: the owner opens the dev URL on the real TV as soon as it is known (before the release gate at the latest); if it fails, the fallback is an Android TV / Fire TV stick with a current browser; variant E stays in this spec as a documented fallback design, not built.
2. **Served wording: A3.** Tea `served` → "Ready — please collect"; shake `served` → "Served"; queued "Waiting"; preparing "Preparing". Labels only; no new order state in 06 (option B is a possible later feature after pilot feedback).
3. **Existing tests (OQ-1): approved** as the tester specified: 0009 l.65–72 (anon EXECUTE set exactly `tv_board(text)`, `tv_settings()`; PUBLIC/authenticated none), 0037 l.410–416, 0030 l.656–684 (anon cell + AC-16 cells). O-11 already covers smoke.spec.ts and tv.spec.ts. No other existing test may change.
4. **OQ-11 down test: add** `06_down.test.sh` with one ci.yml db-job step (single step, never batched).
5. **As recommended:** no auto-reload in R1 (FR-8 cut); pixel shift cut (FR-9, UX-AC-29); T16 kept (own rolled-back transaction); invalid-format or reserved slug → 404 (OQ-8); the TV keeps polling when `navigator.onLine` is false (OQ-9); 8vh / 6 rows, confirmed on the real TV (UX-AC-30 pass line); a mistyped valid slug shows an empty board (set-up sheet step); anon exposure accepted for the pilot with revoke as the emergency control (OQ-7, D-60).
6. **Still open (not blocking the plan):** OQ-3 real TV on protected staging (O-4 "laptop on HDMI" stands until the owner re-rules); OQ-6 prod not behind Vercel protection (fact check before release); TV facts (OQ-2); set-up sheet owner and final domain (Q5).

