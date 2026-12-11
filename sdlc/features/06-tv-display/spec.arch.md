# 06 tv-display: technical sections (architect, Stage 2)
Author: architect · Date: 2026-12-11 · Status: draft for the spec gate · Merged into spec.md by the orchestrator together with `spec.ux.md`.
Branch `feat/06-tv-display` at 80324f5. 06 holds the schema and architecture locks (roadmap header). architecture.md is not edited in this pass; every edit is listed under "Proposed architecture changes" for the owner's gate.
Inputs: intent.md (owner decisions 11 Dec), architecture.md, 05 spec (AC-19, AC-19a, AC-19b, Polling contract, M1/M2 platform settings and `tv_board`, Test strategy rows 19–20, Smoke), migrations `20261210000001..3` and `20261211000001`, pgTAP `0009`, `0030`, `0037`, `0038`, `apps/web/app/tv/[center]/*`, `apps/web/proxy.ts`, `apps/web/next.config.ts`, `apps/web/package.json`, `apps/web/vitest.config.ts`, `eslint.config.mjs`, `packages/domain/src/{queue,slug,checkin}.ts`, `.github/workflows/{deploy,regression}.yml`, `scripts/ci/android-e2e-fingerprint.sh`, `scripts/tests/volume-timing.test.sh` (header), `apps/web/e2e/{smoke,tv}.spec.ts`, `spec.ux.md` (designer, same day).
Labels: [Certain] = read in the repo or decided by the owner · [Likely] = strong inference · [Uncertain] = needs a probe, a real-TV check or an owner answer.

## Summary of the design
- **DB:** one migration grants anon EXECUTE on the unchanged 05 `tv_board(text)` and adds `public.tv_settings()`, a no-argument definer function that returns only `tv_poll_interval_ms`. anon still reads no table and no view.
- **Web:** `/tv/<slug>` becomes a **Route Handler** that returns one small server-built HTML document (inline plain CSS, no Tailwind, no React and no Next.js client runtime on the TV). One hand-written **ES5** script, `apps/web/public/tv-board.js`, polls PostgREST directly with `XMLHttpRequest`, renders the board and runs the freshness rules. An inline watchdog shows the fallback text if the script has not started within 20 s.
- **No Android fingerprint input changes:** no npm dependency, nothing in `packages/**`, `apps/mobile/**`, root `package.json`, lockfile or the other listed files [Certain: the file list under API below is complete]. The three `@wp/domain` rules the script needs (`normalizePollInterval`, `pollIsStale`, `formatToken`) are mirrored in ES5 and pinned to the domain originals by a parity test.

## Functional requirements (technical)
- **FR-1 Anon read path (DB).** anon may EXECUTE `public.tv_board(text)` (body, signature and result unchanged from 05) and `public.tv_settings()`. No other grant to anon changes. `authenticated` gets neither.
- **FR-2 TV page.** `GET /tv/<slug>` returns a complete HTML document built on the server. It contains no token data and no database value (UX §5a, UX-AC-27). It reads nothing from the database. A slug that fails `isValidCenterSlug` gets 404 with a plain page, as `/c/<slug>` does (D-47). Every valid slug gets the same document apart from the slug inside the client config and the server time. `HEAD /tv/<slug>` returns the same headers and no body.
- **FR-3 Poll client.** `tv-board.js` polls `tv_board` as anon every `tv_poll_interval_ms` with one request in flight, pauses while the page is hidden, reads once on return, and hides tokens once the last good read is older than 2 × interval (05 AC-19a, owner O-7).
- **FR-4 Settings.** The client reads `tv_settings()` at start, on each return to visible, and every 10 min (`SETTINGS_REFRESH_MS`). The first failure → 2000 ms. A later failure keeps the last good value. Every value goes through the mirrored `normalizePollInterval` (05 AC-19b).
- **FR-5 Rendering.** Columns, rows, overflow, states, copy, test IDs and `data-state` follow `spec.ux.md` §2–§8. Server text never goes into `innerHTML`. Rows are built with `createElement` + `textContent`, and icons are cloned from hidden SVG prototypes in the server HTML.
- **FR-6 Clock.** The clock and the "updated" times are Asia/Kolkata, computed as UTC + 05:30 by arithmetic. No `Intl` and no `toLocale*` (designer Q1). The device clock is corrected by the server time embedded in the page (TV clocks are often wrong).
- **FR-7 Fallback.** With JS disabled, `<noscript>` shows the fallback and hides the starting panel. With JS on but the script not started within 20 s, an inline ES3 watchdog sets `data-state="fallback"` and shows the fallback (UX-AC-25, UX-AC-26).
- **FR-8 Reload (only if the owner says yes, OQ-5).** The client reloads the page itself only right after a successful `HEAD /tv/<slug>` that shows a new release, or once a day at 04:00 IST. It never reloads after a failed check.
- **FR-9 Pixel shift (only if the owner keeps it, UX Q3).** Every 10 min the client moves the safe-area content to the next of four offsets by changing one class on `tv-board`. No animation.
- **FR-10 Checks.** pgTAP (grants, isolation, anon behaviour), Vitest (HTML builder, ES5 script logic, ES5 baseline, domain parity), Playwright (UX-ACs, privacy, protection), the CI visibility check, nightly T15/T16, prod smoke rows (see Test notes).

### Technical acceptance criteria (tester writes these; UX-ACs are in spec.ux.md)
- **AC-1 Grants.** anon has EXECUTE on `public.tv_board(text)` and `public.tv_settings()`. It has none on any other public SECURITY DEFINER function. PUBLIC and authenticated have EXECUTE on neither. service_role has EXECUTE on both. `tv_settings` is `language sql`, STABLE, SECURITY DEFINER, `search_path ''`, `returns integer`, no arguments. No new sequence. The anon privileges on every table and view are unchanged (`platform_settings`: none).
- **AC-2 Anon behaviour.** As anon: `tv_board('<active center with orders today>')` returns exactly the owner's result for the same call. Unknown, malformed (`'BAD_'`, 10 KB string), pattern (`'e2e-iso3-%'`) and inactive slugs → 0 rows, no error. `tv_settings()` returns the stored `tv_poll_interval_ms` (2000 by default, and e.g. 3000 after the owner changes it in the test transaction). anon SELECT on `platform_settings`, `staff_queue`, `staff_unserved_visits`, `visits`, `orders`, `centers` → 42501.
- **AC-3 HTML.** `renderTvHtml` output (Vitest): has `<!doctype html>`, `<html lang="en">`, the title from UX-AC-1, one `<script type="application/json" id="tv-config">` whose JSON has exactly the keys under "Client config", `<script src="/tv-board.js?v=<release7>">`, the inline watchdog, `<noscript>`, the test IDs of UX §8 that exist before JS runs, and no `tv-row-` id. `<` inside the JSON is written `<`. No `class="…"` value from Tailwind. No `<link rel="stylesheet">`.
- **AC-4 Headers.** `/tv/<slug>` responses carry `Cache-Control: no-store`, `Content-Type: text/html; charset=utf-8`, `X-Robots-Tag: noindex`, `x-wp-release: <release7>`, and the `next.config.ts` security headers (the CSP among them) [Likely: `headers()` applies to Route Handlers; the Playwright test proves it].
- **AC-5 Poll request.** Each board read is exactly the request under "API: board read". Each settings read is exactly the request under "API: settings read". No `Authorization` header and no cookie is sent to Supabase. Playwright checks method, URL, body and headers through `page.route`.
- **AC-6 One in flight; cadence.** With a held response, no second board request starts, however long the hold. After an answer at time t (success or failure), the next request starts at `max(t, start + interval)`, where start is the previous request's start. A request with no answer is aborted after `requestTimeoutMs(interval)` and counts as failed.
- **AC-7 Hidden.** While `document.hidden` (or `webkitHidden`) is true, no board or settings request starts. On `visibilitychange` to visible: one board read and one settings read at once.
- **AC-8 Offline flag ignored (designer Q2).** With `navigator.onLine === false` the client still polls at the interval. The `online` event triggers one immediate read if none is in flight.
- **AC-9 Errors, no backoff.** A non-200 status, a body that is not a JSON array of valid rows, a network error or a timeout is a failed read. The next read is still at the normal interval (no exponential backoff). The cadence never rises above one read per interval.
- **AC-10 ES5 baseline.** `public/tv-board.js` parses as ES5.1 script and uses no API on the deny list under "Browser floor" (Vitest AST check, no new dependency: it uses the `typescript` package `apps/web` already has).
- **AC-11 Parity.** On a fixed input table, the script's `normalizePollInterval`, `pollIsStale` and `formatToken` give the same results as `@wp/domain`'s (for `formatToken`: the same string for 1–9999; for invalid input the script returns `''` where the domain throws).
- **AC-12 CI visibility (mechanics; intent metric 1).** On the ephemeral stack, the board polls a fixture center at the real default interval (2000 ms, real clock). A staff session sends 10 `queue-action` advances at random offsets. For each, (time the TV DOM first shows the new state − time the staff call got its answer) ≤ 3000 ms at p95 and at max. Every sample is printed.
- **AC-13 Privacy on the wire.** Every board response the page receives has rows whose keys are exactly `token_no, kind, state`. Every settings response is one JSON integer. The real-stack page's network log holds no other Supabase URL.
- **AC-14 Vercel protection.** See "Vercel protection" under Non-functional requirements → Security.
- **AC-15 Timing (nightly, dev).** T15 and T16 as under Performance.

## Non-functional requirements
### Performance
- **Path:** TV browser → Supabase gateway (ap-south-1) → PostgREST → `tv_board`. No Vercel function per poll [Certain: the page calls Supabase directly].
- **DB cost per call:** a unique-index lookup on `centers.slug`, then the center's visits of the service day via `visits_token_per_day (center_id, service_day, token_no)`, then ≤ 2 orders per visit via `orders_one_per_kind`, sort, limit 200 [Likely: 05 Risk 17; no `served_at` index]. Expected ≈ 1–3 ms at pilot volume [Likely]. `tv_settings()` is one single-row read [Certain].
- **T15 (new, nightly (b), dev, gated):** 20 × the exact board request of the TV (POST `rpc/tv_board?select=token_no,kind,state`, anon key only, no sign-in) for slug `vol-a` from the runner. Every reply 200 and a JSON array. **p95 ≤ 1 s**, median reported. This is the read half of "interval + 1 s", as T14 is for staff (the US runner makes it pessimistic for an Indian TV). No preflight in the timed call (curl sends none); preflight cost is covered by the probe below and the real-TV stopwatch.
- **T16 (new, nightly (b), dev, gated):** inside T10's existing transaction (150 active visits at vol-a, built and rolled back there), 3 warm-ups + 30 × `set local role anon; explain (analyze, format json) select * from public.tv_board('vol-a'); reset role;`. Gate: "Execution Time" **p95 ≤ 50 ms** (D-43 convention). The definer function is not inlined, so the plan shows one Function Scan; Execution Time still covers the whole call [Likely]. It reuses T10's rows, so the nightly adds no seed and ≈ 5 s.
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
- **Injection:** the slug is validated by `isValidCenterSlug` (`^[a-z0-9]+(-[a-z0-9]+)*$`, 3–40 chars) before it enters the HTML [Certain: slug.ts]. The config JSON is still escaped (`<` → `<`). Server data never reaches `innerHTML`; unknown state strings map to the fixed "Ask at the counter" label and are never printed.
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
| `apps/web/lib/tv-labels.ts` | new: copy and layout constants (path as named in intent and UX §3) | builder (copy from spec.ux.md §4) |
| `apps/web/lib/tv-page.ts` | new: client config + HTML builder | builder |
| `apps/web/public/tv-board.js` | new: the ES5 client (first file in `apps/web/public/`) | builder |
| `eslint.config.mjs` | one override block for `apps/web/public/tv-board.js` (below) | builder |
| tests (tester) | `apps/web/lib/tv-page.test.ts`, `apps/web/lib/tv-board.test.ts`, `apps/web/lib/tv-board-es5.test.ts`, `apps/web/lib/tv-board-parity.test.ts`, `apps/web/e2e/tv.spec.ts` (replaced, O-11), `apps/web/e2e/tv-protection.spec.ts`, `apps/web/e2e/tv-visibility.spec.ts` (AC-12), `apps/web/e2e/smoke.spec.ts` (tv_board half changed, O-11; new rows), `supabase/tests/0040_tv_anon_06.test.sql`, changes in `0009`/`0030`/`0037` (rulings below), `scripts/tests/volume-timing.test.sh` (T15, T16) | tester |

None of these paths is an Android fingerprint input [Certain: INPUTS in `android-e2e-fingerprint.sh` = `apps/mobile packages package.json pnpm-lock.yaml pnpm-workspace.yaml .nvmrc .npmrc tsconfig.base.json patches .github/workflows/android-e2e.yml scripts/ci/android-e2e-fingerprint.sh`; `package.json` there is the root file only, since git pathspecs are relative to the repo root]. No workflow file changes.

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
export type TvCopy = { /* every key of spec.ux.md §4, as string fields; `overflow` holds '+{n} more waiting' */ };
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

### `apps/web/public/tv-board.js` (ES5, one IIFE, exports `window.WpTvBoard`)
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

### `eslint.config.mjs` override (lint scope only; not a fingerprint input)
```js
{
  files: ['apps/web/public/tv-board.js'],
  languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
  rules: { 'no-var': 'off', 'prefer-const': 'off', 'prefer-rest-params': 'off', 'prefer-spread': 'off' },
},
```
ES5 conformance is enforced by AC-10 (Vitest), not by ESLint: the flat config applies the typescript-eslint parser to every file, and switching it back to espree for one file needs a direct `espree` dependency, which would change the lockfile.

## Existing code affected
- `apps/web/app/tv/[center]/page.tsx`, `clock.tsx`: deleted. Their only test is `e2e/tv.spec.ts` (owner ruling O-11 covers its replacement).
- `/tv/demo` returns 404 from now on: `demo` is a reserved slug [Certain: `RESERVED_SLUGS`, centers CHECK]. Only the replaced `tv.spec.ts` used it.
- The root layout and `globals.css` no longer apply to `/tv/*` (Route Handlers bypass layouts) [Certain].
- Client-side Sentry does not run on the TV page (no Next client bundle). Server errors in the route still reach Sentry server-side [Likely]. Accepted: TV-side script errors are seen only through the fallback or a stale board.
- No change to `proxy.ts`, `next.config.ts`, `@wp/domain`, Edge Functions, the mobile app or any workflow.

## Existing tests contradicted
"Ruling needed" = a test assertion changes; CLAUDE.md requires an owner ruling. The owner has ruled only on `tv.spec.ts` and the `tv_board` half of the smoke test (O-11).
| # | File:line | Current assertion | Proposed assertion | Ruling needed |
|---|---|---|---|---|
| 1 | `supabase/tests/0009_grants_02.test.sql:65–72` | `is_empty`: every SECURITY DEFINER function in `public` has no EXECUTE for PUBLIC, anon or authenticated | Split into two, same strictness for every other function: (a) `is_empty`: no public definer has EXECUTE for PUBLIC or authenticated; (b) `is`: the public definers with anon EXECUTE are exactly `{public.tv_board(text), public.tv_settings()}` (sorted array equality, so a third one fails) | **yes** (not covered by O-11) |
| 2 | `supabase/tests/0037_grants_05.test.sql:410–416` (+ header comment l.38–40) | `public.tv_board(text)`: EXECUTE for service_role only; none for PUBLIC, anon, authenticated | EXECUTE for service_role **and anon**; none for PUBLIC and authenticated. The attribute check l.417–424 is unchanged | **yes** |
| 3 | `supabase/tests/0030_isolation_05.test.sql:656–684` (part 6; header l.33–36) | 12 cells: each client persona, anon included, `select count(*) from public.tv_board('e2e-iso3-a')` → 42501 | 11 authenticated personas → 42501 (unchanged); the anon cell → no error and the count equals the owner's count for the same call (the rows exist in the prelude). The guard l.661–665 is unchanged | **yes** |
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
   > The TV board `/tv/<slug>` is a Route Handler that returns one server-built HTML page (inline plain CSS, no React, no Next client runtime, no Tailwind) plus one hand-written ES5 script `public/tv-board.js` that polls Supabase directly as anon (D-60, D-61). It reads no database on the server, never puts token data in the HTML and shows a static fallback if the script has not started within 20 s.
2. **Stack → Backend, "Polling only in R1 (D-57)" sentence:** replace "the TV polls `tv_board`" with "the TV browser polls `tv_board` as anon through PostgREST (D-60)".
3. **Cross-cutting rules → TV board bullet:** replace "The TV board reads only `tv_board(slug)` (05; service role in 05, 06 picks its access path):" with
   > The TV board reads only `tv_board(slug)` and its poll interval from `tv_settings()`, both as anon through PostgREST from the TV's browser (D-60; the client requests only `token_no, kind, state`):
4. **Cross-cutting rules → Database grants**, after "SECURITY DEFINER and trigger functions: revoke EXECUTE from public/anon/authenticated.", insert:
   > Exception (D-60): anon holds EXECUTE on exactly `public.tv_board(text)` and `public.tv_settings()`; pgTAP 0009 pins that set, and no other public definer is callable by anon.
5. **Decision log, D-59**, append:
   > **Amended 2026-12-1x (06, D-60):** the TV reads only `tv_poll_interval_ms`, through `public.tv_settings()` (sql stable definer, no argument, EXECUTE anon + service_role); anon never reads the table. `tv_served_linger_s` stays server-side in `tv_board`.
6. **Decision log, D-57**, append:
   > **Amended 2026-12-1x (06):** the TV ignores `navigator.onLine` (old TV engines misreport it): it polls whenever the page is visible, with no backoff, so it recovers by itself; staleness is by the last good read as before. Request time limit `min(10 s, max(3 s, interval))`.
7. **New decision D-60** (date of the gate, feature 06):
   > D-60 TV access path: the TV's own browser calls `tv_board(slug)` and the new `tv_settings()` as anon through PostgREST with the public anon key (POST, `apikey` header only, no session). anon EXECUTE on exactly these two definer functions; no anon table or view read. | Owner O-2 (b), 11 Dec: no service key in Vercel, no Vercel call per poll, no new Edge Function. The read was designed public-safe in 05 (no ids, no oracle, cap 200). Accepted: anyone with the public key can poll any slug with no rate limit beyond the platform's (pool DoS risk shared with every anon endpoint; emergency control = revoke, TVs fail closed); an active center with orders today is visibly active (slug already public, D-47). | 06
8. **New decision D-61:**
   > D-61 TV client baseline: `/tv/<slug>` ships no React/Next client runtime and no Tailwind; one ES5 script (XHR, no fetch/Promise/Intl) and inline CSS with px fallbacks; the clock is UTC+05:30 by arithmetic, corrected by the server time in the page; `normalizePollInterval`, `pollIsStale` and `formatToken` are mirrored in the script and pinned to `@wp/domain` by a parity test (no `packages/**` change, so the Android E2E APK stays cached). | Owner O-5: the TV's own built-in browser, model unknown; Next 16 and Tailwind v4 target modern engines. Accepted: hand-written ES5 without a type-check (covered by Vitest logic, AST baseline and parity tests); old-engine behaviour is proven only on the real TV. | 06
9. **Release & regression policy:**
   - (2)(b), after the T14 sentence: "06: T15 `tv_board` anon HTTP read p95 ≤ 1 s (20 calls of the TV's exact request, median reported) and T16 `tv_board` DB p95 ≤ 50 ms as anon inside T10's transaction;".
   - (2)(d): replace "Vercel protection from 06" with "Vercel protection (06): `/tv/<slug>` without a bypass is refused on dev/staging and served with it; on prod it is served with no bypass (`tv-protection.spec.ts`)".
   - (3)(c), append: "from 06: the real-TV check (spec.ux UX-AC-30) on the pilot TV, the TV stopwatch (staff tap → TV, ≥ 20 samples, p95 ≤ interval + 1 s; access per OQ-3), and an egress check with a TV running."
   - (3) Prod smoke, replace "anon `rpc/tv_board` and `rpc/admin_set_platform_settings` → refused (4xx, 42501 or PGRST202), no rows, nothing executed" with: "anon `rpc/admin_set_platform_settings` → refused (4xx, 42501 or PGRST202), nothing executed; from 06: anon `rpc/tv_board` with an unknown slug → 200 `[]` and a non-TV column in `select` → 4xx; anon `rpc/tv_settings` → 200 integer 1000–30000; `/tv/<slug>` served with no bypass, no personal data".
10. **Core entities:** no change (no new table).

## Risks & areas of concern (ranked)
1. **The pilot TV's browser cannot run the board, or cannot open HTTPS to Vercel/Supabase** (old engine, old trust store). [Uncertain until OQ-2.] Design lowers the floor to ES5 + XHR + CSS 2.1/flexbox; nothing helps against a TLS root problem. Fallback: a cheap Android TV stick or a laptop on HDMI (owner cost, not a code change).
2. **Anon flood on a public endpoint** can starve the PostgREST pool and slow staff actions. No rate limit in R1. [Likely low for a pilot.] Control: emergency revoke; later an Edge Function with a limit.
3. **The staging real-TV stopwatch is blocked by Vercel protection.** A TV browser has no bypass cookie. Options in OQ-3; until decided, metric 1's real chain is unproven on a real TV.
4. **Logic drift between the ES5 mirror and `@wp/domain`.** Controlled by the parity test (AC-11); a domain change that breaks parity fails CI.
5. **Hand-written ES5 without a type-check.** Controlled by Vitest unit tests with injected doubles, the AST baseline (AC-10) and Playwright.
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
2. **OQ-2 TV facts before the plan gate:** brand, model, year, TV OS version, the browser's user-agent text, whether it opens the dev URL without a certificate error, screen size and queue-line distance. **Recommend** sending all of it before the plan is approved; if the UA shows Chromium ≥ 111 or Safari ≥ 16.4, the floor is not binding but the design stays (it costs little). Risk: an unsupported TV found only at the release gate.
3. **OQ-3 Real-TV access to staging (protected):** (a) a Vercel shareable link opened once on the TV (sets a cookie; the link works for anyone who sees it, for that deployment); (b) the automation bypass in the URL (`?x-vercel-protection-bypass=…&x-vercel-set-bypass-cookie=true`) typed on the TV (puts a CI secret on a shared screen and in the TV history: not recommended); (c) a laptop on HDMI signed into Vercel (does not test the TV's engine, which is the main risk); (d) the owner switches staging protection off for the test session and back on (staging holds fixtures only); (e) do the engine check on prod before go-live with an empty board and the stopwatch on staging with a laptop. **Recommend (d)**, with the off/on times in the release evidence; (a) if the dashboard toggle is not wanted. Risk (d): staging is public for the session (fixture data only).
4. **OQ-4 Served wording** (UX Conflict 1). Costs: **A / A2 / A3 (labels only):** one constant in `apps/web/lib/tv-labels.ts`; A2/A3 add "collect rows first" (already in `buildColumns`); no DB, no app, no Android change. **B (a new `ready` order state):** a new enum value and `ready_at` column (D-58), new edges in the order transition trigger and the deferred visit/order check, `queue_advance_order` and `queue_cancel_visit` edges, `close_visit`/`day_close_visit`/`close_stale_visits` open-state lists, `tv_board` and `staff_queue` state filters, the reconciliation queries, `@wp/domain` `queue.ts` and `orderLabels.ts` (+ the `supabase/functions/_shared` copy), `queue-action` validation, staff and member screens on Android (one more tap per drink at peak, against "≤ 2 taps"), an EAS update and a cold Android build, and contract changes in 0033/0035/0036/0038/0030 and the 05 Maestro flows. Roughly a 1–2 week follow-up feature with its own migration under the schema lock [Likely]. **Architect view:** A-family in 06; B only as its own later feature if the pilot shows members miss their drink. The owner picks among A, A2, A3.
5. **OQ-5 Auto-reload (FR-8; UX Conflict 4):** (a) none; (b) daily at 04:00 IST after a good `HEAD`; (c) (b) plus on a new release. **Recommend (c)**: it also delivers fixes to TVs nobody touches; ≈ 30 lines. Risk: a reload into a browser error page if the network drops at that moment; staff then reopen the bookmark.
6. **OQ-6 Prod protection:** confirm on the Vercel project that the production domain is **not** protected, or the TV cannot open the prod board. `tv-protection.spec.ts` asserts "open" on prod. Risk: a protected prod breaks go-live.
7. **OQ-7 Accept the anon exposure** (Security items 1–4, D-60). **Recommend accept for the pilot**, with the emergency revoke as the control. Risk: pool starvation under a deliberate flood.
8. **OQ-8 Invalid slug format → 404** (as `/c/<slug>`), while a valid but unknown or inactive slug shows the empty board. **Recommend yes**: the format check reveals nothing about which centers exist. Risk: none known.
9. **OQ-9 Ignore `navigator.onLine` on the TV** (D-57 amendment, designer Q2). **Recommend yes.** Risk: an offline TV keeps trying every interval (no server cost, no egress).
10. **OQ-10 T16 (DB gate) in addition to T15.** **Recommend yes**: anon makes `tv_board` a public hot path and it has no `served_at` index; reusing T10's transaction costs ≈ 5 s per night.

## Answers to the designer's questions (spec.ux.md §11)
- **Q1 Old-engine build: decided.** The TV page uses no Tailwind and no Next client bundle: `/tv/<slug>` is a Route Handler returning server-built HTML with one inline `<style>` of plain CSS (px then vh fallbacks, flexbox with prefixes, no `@layer`, custom properties, grid or flex `gap`) in `apps/web/lib/tv-page.ts`, and one ES5 script `apps/web/public/tv-board.js`. The clock never uses `Intl` or `toLocaleTimeString`: it is always UTC + 05:30 by arithmetic (IST has no DST, so this is exact, not a fallback), corrected by the server time in the page. When JS never starts: tokens are never in the server HTML; the server HTML shows the starting panel; `<noscript>` shows the fallback at once (and hides the starting panel by a `<noscript><style>`); an inline ES3 watchdog switches to `data-state="fallback"` and the fallback text after **20 s** if `window.WpTvBoardStarted` is not set.
- **Q2 `navigator.onLine`: decided, ignored.** The TV keeps polling at the interval whatever it says; the `online` event only triggers one immediate read. Staleness is by the last good read (AC-8).

## Conflicts with spec.ux.md
- **C-1 Components and clock.** UX §3 reuses the React `Clock` (`clock.tsx`) and imports `formatToken`, `pollIsStale`, `normalizePollInterval` from `@wp/domain` in the page, with React board/row/panel components under `app/tv/[center]/`. This design deletes `clock.tsx` and `page.tsx`, builds the DOM in `tv-board.js`, and mirrors the three domain helpers in ES5 (parity test). The clock keeps its look (HH:MM, `--:--` before start, `data-testid="tv-clock"`); it updates every second instead of every 10 s. UX behaviour is unchanged.
- **C-2 Clock source.** UX §4 says Asia/Kolkata; here it is fixed UTC + 05:30 (same result) and corrected by the server time, so a TV with a wrong clock still shows the right time.
- **C-3 Invalid slug format.** UX S10 / UX-AC-8 say an unknown slug returns 200 like an empty board. That holds for any **valid-format** slug. A slug that fails `isValidCenterSlug` (e.g. `BAD_`, `demo`) returns 404, as `/c/<slug>` does (OQ-8). UX-AC-8 must use valid-format slugs.
- **C-4 Copy location.** UX §3 puts state → label/icon in `apps/web/lib/tv-labels.ts`; kept. The script gets the strings through the config JSON (`labels`); icons are SVG prototypes in the server HTML, cloned by the script.
- **C-5 Test IDs.** All UX §8 IDs and `data-state` values (`starting | live | stale | fallback`) and `data-icon` values are adopted. Additions: element ids for the script (`tv-list-tea`, `tv-icon-*`, `tv-config`), which are not `data-testid`s. `tv-fallback` exists twice in the HTML (a hidden block and a `<noscript>` block); only one ever renders.
- **C-6 Overflow line when stale.** UX §5 S7 says overflow lines are "removed from the DOM"; UX §8 says the overflow element is "present, empty text when no overflow", and UX-AC-14 counts 0 `tv-overflow-*` when stale. This design **removes** the overflow element while stale and re-creates it when live, so UX-AC-14 holds. The tester should read §8 as "present while live/reconnecting".
- **C-7 "+N more waiting" and 6 rows.** Adopted as UX §5: `rowsPerColumn` = 6 (constant, 5 if the owner picks 10vh), `more` = hidden rows in `queued` or `preparing`; with A2/A3 the collect rows go first. The 200-row cap makes `more` a lower bound (UX §5 already says so).
- **C-8 Reconnecting vs starting before any good read.** UX S1 says "starting" until 2 × interval with no failed read; this design shows `starting` until 2 × interval whether or not a read failed, with the connection line switching to `Reconnecting…` after the first failure, then `stale` after 2 × interval (UX S7 "or `Reconnecting…` if never updated"). UX-AC-3 is unaffected (it holds the request without an answer).
- **C-9 Daily reload.** UX Conflict 4 recommends (b) daily 04:00 after a good read; this spec recommends (c) = (b) plus reload on a new release, both only after a successful `HEAD /tv/<slug>` (OQ-5).
- **C-10 Narrow width (UX §5c).** Supported by a `@media (max-width: 639px), (orientation: portrait)` block in the inline CSS; no conflict.
