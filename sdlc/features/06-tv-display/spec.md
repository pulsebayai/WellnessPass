# Spec: Center TV token board
Intent: ./intent.md · Status: draft · Date: 2026-12-11
Merged by the orchestrator from the architect's technical sections (768e9a8) and the designer's UX section; the tester adds "Test strategy". Role preambles: architect l.1–6 and designer l.1–6 of the part files (git history).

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

## UX flows & screens
### 0. Design rules for this screen
1. **One screen, no input.** Nobody touches the board after it opens. It has no button, link or focusable element. The remote's keys do nothing [Certain: owner].
2. **Read from a distance.** Sizes are set in viewport-height units (`vh`), so the board looks the same physical size on one TV, whether its browser renders at 1920×1080 or 1280×720. Both are 16:9, so the layout and the number of rows are identical at both. Pixel values below are the result at each size [Certain: arithmetic].
3. **Old-engine safe** [Likely: TV built-in browser, model unknown]:
   - system fonts only;
   - no CSS animation, transition or transform motion; state changes are instant;
   - icons are inline SVG, not font glyphs (○ ◐ ● ✓ may be missing from an old TV font and show as boxes);
   - every `vh` size has a `px` fallback declared before it (`font-size: 58px; font-size: 8vh;`), so an engine without `vh` gets the 720p layout;
   - no reliance on Tailwind v4 output for the TV page (see Open question Q1).
4. **Overscan.** All content sits inside a 5 % safe margin on every side (5vw left/right, 5vh top/bottom). The ink background runs to the screen edge [Likely: covers common TV overscan of 2.5–5 %].
5. **Never stale as current.** Tokens are shown only while the last good read is ≤ 2 × `tv_poll_interval_ms` old (`pollIsStale`). After that the token rows are removed, not dimmed [Certain: owner].
6. **No personal data, no center name, no oracle.** The board shows token numbers, counter (column), state text and icon, the clock and the connection line. Nothing else. An unknown or inactive center renders exactly like an open center with an empty queue [Certain: owner, D-47, AC-19].
7. **Status = text + icon, never colour alone** (architecture accessibility rule). Each state has its own word and its own icon shape.
8. **English only. No sound. No scrolling or paging at TV sizes** [Certain: owner].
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
  5. Check it is the right center: when the first member checks in, their token must appear under **Tea** within a few seconds, the same as on the staff phone. (A mistyped address shows an empty board, by design; see Conflict 3.)
  6. In the TV's settings, switch off auto power-off, sleep timer, screen saver and "no signal/no input" standby, so the TV does not turn off during the day.
  7. Switch the TV off at closing time.

### 2. Layout

Order top to bottom (also the reading order in the DOM):
1. **Header** (7vh): left "Wellness Pass" eyebrow (lime) + h1 "Token board" (cream); right the clock (existing `Clock`, Asia/Kolkata, HH:MM).
2. **Two columns**, equal width (43vw each, 4vw gap): **Tea** on the left, **Shake** on the right. Each column:
   - column heading h2 "Tea" / "Shake" (lime, 6.5vh band, 0.4vh lime rule under it);
   - up to **6 token rows** (10.5vh each);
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
│  │   007  ◐  Preparing                            003  ◐  Preparing                  │ 10.5vh [113] each
│  │   008  ○  Waiting                              005  ○  Waiting                    │
│  │   009  ○  Waiting                              006  ●✓ Served                     │
│  │   010  ○  Waiting                                                                 │
│  │   011  ○  Waiting                                                                 │
│  │   012  ○  Waiting                                                                 │  6 rows = 63vh
│  │   +4 more waiting                                                                 │ 5vh [54]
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
- The width check uses the longest label ("Ready – please collect", alternative A2/A3): 4-digit token box + icon + label ≈ 93 % of the column at 4vh. It fits on one line in a typical sans font; a wider TV font wraps to two lines, which the row allows.
- Rows: 90vh safe height − header, headings, overflow and connection line (34vh) leaves 63vh = 6 rows of 10.5vh.
- Alternative for a longer distance: 10vh tokens (digit ≈ 3.8 cm on 43", ≈ 4.4 m) with **5 rows** per column. This is one constant pair; the owner picks after the real-TV check (Conflict 2).
- Non-16:9 viewports (browser bars take height, or a 4:3 browser window): sizes follow height, the columns follow width. From 4:3 to wider than 16:9 nothing overflows horizontally: a 4-digit token at 8vh needs ≈ 14 % of the width at 4:3, and the status text wraps if needed [Likely].

**What the owner must check on the real TV** (release gate, O-10):
1. The browser opens `/tv/<slug>` and the board appears (not the fallback text).
2. From the farthest point of the queue line, a person reads a 3- and a 4-digit token and its status word. Record the distance in metres and the screen size.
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
| Column headings, "Wellness Pass" eyebrow, served row (token + status text + icon) | lime `#c8df85` | ink | **8.13 : 1** [Certain] |
| Reconnecting / Starting panel | ink `#173b32` | lime `#c8df85` | **8.13 : 1** [Certain] |
| Fallback text (no JS) | cream | ink | 10.96 : 1 |

Rule: every text on the board is ≥ 7 : 1. `muted`, `green` and `danger` are not used on ink (too low). The served row's lime is an extra cue only; its word and icon already differ.

#### 2e. Status icons (inline SVG, `aria-hidden="true"`, `focusable="false"`)
| State | Shape | Why |
|---|---|---|
| queued | hollow ring | "not started" (same idea as 04/05 `○`) |
| preparing | circle, left half filled | "in progress" (`◐`) |
| served | filled circle with a check cut out | "done/ready" (`●` + `✓`) |
| unknown state (defensive) | ring with "i" | matches 04 `Ask at the counter` |
| connection live | small filled dot | — |
| connection reconnecting / panel | ring with a gap (static, no spin) | — |

### 3. Components

**Reused, unchanged in behaviour:**
- `Clock` (`apps/web/app/tv/[center]/clock.tsx`, `data-testid="tv-clock"`, Asia/Kolkata, updates every 10 s). Only its size class changes to the header size [Certain].
- `@wp/domain` (import only, no change, so the Android E2E build stays warm): `formatToken`, `pollIsStale`, `normalizePollInterval`, `DEFAULT_POLL_INTERVAL_MS`, `SETTINGS_REFRESH_MS` [Certain].
- Colour tokens from `globals.css` [Certain].
- Root layout `lang="en"` [Certain: `app/layout.tsx`].

**Not reused:** 05's `ConnectionStatusLine` is React Native (Android). The TV needs a web version. 04/05 `orderStateLabel` / `staffOrderStateLabel` wording is for phones ("In queue", "Being prepared", "Served, drinking"); the TV gets its own short public words (copy table) [Certain: owner, labels in `apps/web/lib`].

**New, TV-only (not shared, so no overlap with 07/08):**
- `apps/web/lib/tv-labels.ts`: state → `{ label, icon }` for the TV, plus the copy strings below.
- Under `apps/web/app/tv/[center]/`: board, column, row, status icon, connection line, panel. Names are the builder's choice.

**No new shared component is proposed.** Nothing here touches the console, the app or `packages/**`.

### 4. Copy (every string)
Dash in the served alternative is the owner's en dash (U+2013) with spaces. "…" is U+2026. "·" is U+00B7.

| Key | Text | Where |
|---|---|---|
| tv.title | `Token board · Wellness Pass` | `<title>` (no center name, no slug) |
| tv.eyebrow | `Wellness Pass` | header |
| tv.heading | `Token board` | h1 |
| tv.column.tea | `Tea` | h2 |
| tv.column.shake | `Shake` | h2 |
| tv.state.queued | `Waiting` | row |
| tv.state.preparing | `Preparing` | row |
| tv.state.served | **Option A (default):** `Served` · **A2:** `Ready – please collect` (both columns) · **A3:** tea `Ready – please collect`, shake `Served` (Conflict 1) | row |
| tv.state.unknown | `Ask at the counter` | row, for any state value outside the contract (defensive) |
| tv.row.srPrefix | `Token ` | visually hidden, before the digits, so a screen reader reads "Token 012, Waiting" |
| tv.empty | `No tokens waiting` | column body when the column has 0 rows |
| tv.overflow | `+{n} more waiting` (n ≥ 1; `+1 more waiting` for one) | overflow line |
| tv.conn.connecting | `Connecting…` | connection line before the first good read |
| tv.conn.live | `Live · updated {time}` | connection line after a good read |
| tv.conn.reconnecting | `Reconnecting… · last updated {time}` | after a failed read (and while stale), if there was a good read |
| tv.conn.reconnectingNoTime | `Reconnecting…` | a read failed and there was never a good read |
| tv.panel.starting.title | `Starting the board…` | panel before the first good read |
| tv.panel.starting.body | `Token numbers will show here in a moment.` | same |
| tv.panel.stale.title | `Reconnecting…` | panel when stale |
| tv.panel.stale.body | `Token numbers will show again when the connection is back.` | same |
| tv.panel.stale.help | `Please ask at the counter.` | same |
| tv.fallback.title | `The live board can't run in this browser.` | static fallback (no JS, failed or too old) |
| tv.fallback.body | `Please ask at the counter for your token.` | same |
| tv.fallback.staff | `Staff: open this page in a newer browser. See the TV set-up sheet.` | same |
| tv.clock.placeholder | `--:--` | existing, before the clock starts |

`{time}` = the time of the last good read, Asia/Kolkata, 24-hour with seconds, `10:42:07` (same clock style as the existing TV clock, which is 24-hour; seconds show that the line is moving every 2 s). Not "am/pm" like 05's phone line, on purpose: the TV clock beside it is 24-hour.

No 05 "Couldn't update" / "Try again": the TV has no button and nobody to press it.

### 5. States

All states keep: header, clock, the two column headings, the connection line. The board root carries `data-state` = `starting | live | stale | fallback` for tests (§8).

| # | State | When | Columns show | Connection line |
|---|---|---|---|---|
| S1 | **First load (starting)** | page loaded, no good read yet, < 2 × interval since start, no failed read | one lime panel across both columns: "Starting the board…" / "Token numbers will show here in a moment." No rows, no "No tokens waiting" (we don't know yet) | `Connecting…` |
| S2 | **Empty queue** | good read, 0 rows for a column | that column: "No tokens waiting" (cream, 4vh, near the top of the column); overflow slot empty | `Live · updated {time}` |
| S3 | **Normal** | good read, 1–6 rows in a column | rows in the order below; overflow slot empty | `Live · updated {time}` |
| S4 | **Overflow** | > 6 rows for a column | first 6 rows; overflow line `+{n} more waiting`, n = the open (waiting/preparing) rows of that column not shown | Live |
| S5 | **Served linger** | the read returns a served row (server keeps it for `tv_served_linger_s`, default 60 s) | the row in lime with the served icon and the served word (Option A/A2/A3). It leaves at the first read after the linger. The TV does no linger filtering of its own [Certain: 05 Polling contract] | Live |
| S6 | **Reconnecting (not yet stale)** | the latest read failed, the last good read is ≤ 2 × interval old | rows from the last good read stay (still within the freshness rule) | `Reconnecting… · last updated {time}` |
| S7 | **Stale** | last good read > 2 × interval old (`pollIsStale`), for any reason: network down, server error, browser offline, timers throttled | **all token rows, empty lines and overflow lines are removed from the DOM**; one lime panel across both columns: "Reconnecting…" / "Token numbers will show again when the connection is back." / "Please ask at the counter." | `Reconnecting… · last updated {time}` (or `Reconnecting…` if never updated) |
| S8 | **Back online** | first good read after S6/S7 | panel removed at once; rows rendered from that read only (never the old rows); no fade | `Live · updated {time}` |
| S9 | **JS disabled, failed or too old (fallback)** | no script runs (`<noscript>`), or the board has not started within 20 s of load | static text only: `tv.fallback.title` (6vh), `.body` (3.5vh), `.staff` (2.8vh); header with "Token board" stays; no rows, no clock time (`--:--` or hidden) | none |
| S10 | **Unknown or inactive center** | `tv_board` returns 0 rows | **identical to S2**: both columns "No tokens waiting", Live line. Same HTTP status, same title, same DOM apart from times [Certain: owner] | Live |
| S11 | **Tab hidden / returned** | browser tab or app hidden (`visibilityState`) | polling pauses. On return: one read at once. If the last good read is older than 2 × interval at return, S7 shows until that read succeeds (normally < 1 s), then S8 | as S6–S8 |
| S12 | **Very long open** | the page runs all day, every day | see §5b | Live |
| S13 | **Mobile / narrow** | viewport width < 640 px (someone opens the link on a phone) | see §5c | Live |

**Row order inside a column.**
- Option A: exactly the order the read returns (open rows first by `queued_at`, then served rows) [Certain: AC-19 order].
- Options A2/A3: "Ready – please collect" rows move to the top of their column (otherwise the returned order is kept), so overflow never hides a "collect" call. Overflow still counts only hidden waiting/preparing rows.
- A token can be in only one column at a time (the shake joins the queue only when the tea is completed, and completed tea is not returned) [Likely: architecture Order states + AC-19].

**Rows the board does not get.** `locked`, `completed` and `cancelled` orders never arrive (AC-19), so the TV never shows "cancelled". A cancelled token simply leaves the board at the next read.

**200-row cap.** The read returns at most 200 rows. The overflow count is then a lower bound. Not reachable at one center in R1 [Likely]; no extra copy.

#### 5a. Fallback mechanics (S9)
- The server HTML contains no token data (SSR must not render tokens: with no JS they would never update, so they would be stale as current).
- The server HTML shows S1's panel by default. If no client script has started the board within 20 s (script failed, engine too old), the text becomes the fallback (S9). With JS disabled, `<noscript>` shows S9 at once.
- How the 20 s switch is done (old-engine-safe inline ES5 script, or CSS) is the architect's choice (Q1).

#### 5b. Very long open (burn-in, memory)
- **Pixel shift (proposed, cheap):** every 10 minutes the whole safe-area content moves to the next of 4 positions (offsets 0/0, 6/0, 6/6, 0/6 CSS px), instantly, no animation. It stays inside the 5 % margin. This reduces static image retention of the headings on OLED/plasma panels; LCDs barely need it [Likely]. The owner may drop it (Q3).
- The clock (every 10 s) and the connection line time (every poll) change anyway.
- **Daily reload:** see Conflict 4 (owner decides).
- Out of 06: dimming or blanking the screen on a schedule, any moving screensaver.
- Release-gate check: the TV's own auto-standby is off (set-up sheet step 6).

#### 5c. Mobile / narrow (< 640 px wide, or portrait)
- Same data, same copy, no personal data (it is the same public page).
- Columns stack: Tea above Shake. Each still shows at most 6 rows + overflow line.
- Token digits 40 px, status 18 px, headings 24 px; ≥ 7 : 1 as on the TV.
- Vertical scrolling is allowed only here; never horizontal scrolling.
- At ≥ 640 px wide in landscape, the TV layout applies.

### 6. Accessibility decisions
- **No live region.** Nobody operates the board, and screen readers are not used on a TV. A region that changes every 2 s would talk without pause for anyone who opens the link on a phone with a screen reader. Members get spoken updates in their own app (04 status screen). So no element inside the board has `aria-live`, `role="status"`, `role="alert"` or `role="log"`. (Next.js's own route announcer outside the board is not ours and is not counted.)
- **Structure instead:** `<main>`; h1 "Token board"; one `<section>` per column labelled by its h2; tokens as `<ul>`/`<li>`; each row reads "Token 012, Waiting" (visually hidden prefix, icon hidden, status text visible).
- **No focusable element** on the board: Tab and the remote's arrow/OK keys do nothing. 48 dp targets: not applicable (no targets).
- **`cursor: none`** on the board, so a TV pointer does not sit in front of tokens where the browser honours it [Uncertain per TV].
- **Contrast ≥ 7 : 1** for all text (§2d). Status never by colour alone (§2e).
- **Motion:** none (state changes are instant; the pixel shift is a jump of ≤ 6 px every 10 min).

### 7. UX acceptance criteria (Playwright unless noted)
Test approach for the tester: Playwright routes the board's poll request (`page.route`) to return chosen rows, an error or no answer, and uses `page.clock` for interval and staleness timing. A real-stack test (seeded center) covers S2/S3 and S10 end to end. Viewports: 1920×1080 and 1280×720 unless stated. "Interval" = the TV poll interval the page uses (default 2000 ms).

- **UX-AC-1 Title and language.** Given `/tv/<slug>` for any slug, when the page loads, then `document.title` is exactly `Token board · Wellness Pass` and `<html lang="en">`; the title never contains the slug or the center name.
- **UX-AC-2 Header.** Given a good read, then the h1 "Token board", the text "Wellness Pass" and `tv-clock` matching `^\d{1,2}:\d{2}$` are visible, and h2 "Tea" is left of h2 "Shake" (bounding box x).
- **UX-AC-3 Starting state.** Given the poll request never answers, when the page has loaded and < 2 × interval has passed, then `tv-board` has `data-state="starting"`, `tv-panel-starting` shows "Starting the board…" and "Token numbers will show here in a moment.", `tv-connection` reads `Connecting…`, and there is no `tv-row-*`, no `tv-empty-*` element.
- **UX-AC-4 Status text + icon per state.** Given a read with one tea row in each of `queued`, `preparing`, `served`, then each `tv-row-tea-<token>` contains `tv-token` with the formatted token, `tv-status` with exactly `Waiting` / `Preparing` / the chosen served word (Option A: `Served`), and one `tv-status-icon` that is an `svg` with `aria-hidden="true"` and `data-icon` = `queued` / `preparing` / `served` (three different values). Same for shake rows.
- **UX-AC-5 Token format.** Given rows with `token_no` 7, 12, 999, 1000, then `tv-token` texts are `007`, `012`, `999`, `1000`.
- **UX-AC-6 Unknown state value (defensive).** Given a row with a `state` outside queued/preparing/served, then its row shows `Ask at the counter` with `data-icon="unknown"` and the page shows no error.
- **UX-AC-7 Empty queue.** Given a read with 0 rows, then `tv-empty-tea` and `tv-empty-shake` each read `No tokens waiting`, `tv-connection` reads `Live · updated HH:MM:SS`, and no overflow text is shown.
- **UX-AC-8 Unknown / inactive center = empty (no oracle).** Given the real stack, when `/tv/<unknown-slug>` and `/tv/<inactive-slug>` and `/tv/<active-slug-with-empty-queue>` are opened, then all three return HTTP 200 and their `tv-board` inner text is identical after replacing times (`\d{1,2}:\d{2}(:\d{2})?`) with a placeholder.
- **UX-AC-9 Overflow.** Given 9 tea rows (all open) and 6 shake rows, then exactly 6 `tv-row-tea-*` are shown (the first 6 returned), `tv-overflow-tea` reads `+3 more waiting`, and `tv-overflow-shake` is empty. Given 7 tea rows, the text is `+1 more waiting`.
- **UX-AC-10 Overflow ignores served.** Given 6 open tea rows and 2 served tea rows (Option A), then the 6 open rows are shown and `tv-overflow-tea` is empty (served rows are not "waiting").
- **UX-AC-11 Served linger row.** Given a read with a served shake row, then the row shows the served word and icon in lime `rgb(200, 223, 133)`; given the next read without it, the row is gone after that read. (If the owner picks A2/A3: the "Ready – please collect" row is the first row of its column even with 6 open rows; then 5 open rows show and the overflow counts the rest.)
- **UX-AC-12 Order as returned.** Given a read whose tea rows come in the order 010, 008, 009, then the tea column shows 010, 008, 009 (the board does not re-sort; Option A).
- **UX-AC-13 Reconnecting, not yet stale.** Given a good read at T and a failed read after it, when the clock is at T + 1.5 × interval, then the rows from T are still shown, `tv-board` `data-state="live"`, and `tv-connection` reads `Reconnecting… · last updated <T as HH:MM:SS>`.
- **UX-AC-14 Stale hides tokens.** Given a good read at T and every later read failing (error status, network abort, or no answer), when the clock passes T + 2 × interval + 1 ms, then `tv-board` has `data-state="stale"`, there are **0** `tv-row-*`, `tv-empty-*` and `tv-overflow-*` elements in the DOM, `tv-panel-stale` shows "Reconnecting…", "Token numbers will show again when the connection is back." and "Please ask at the counter.", and `tv-connection` reads `Reconnecting… · last updated <T>`. Checked within 2 × interval + 1 s of the cut (intent metric 3).
- **UX-AC-15 Back online.** Given the stale state, when the next read succeeds with rows R, then within one interval `tv-panel-stale` is gone, exactly rows R are shown (none of the pre-cut rows that R lacks), and `tv-connection` reads `Live · updated <new time>`.
- **UX-AC-16 Hidden tab.** Given a good read, when `visibilityState` becomes `hidden` for 5 × interval, then no poll request is made while hidden; when it becomes `visible`, then one poll request is made at once; while it is in flight the board shows the stale panel (last read older than 2 × interval), and on success the rows of that read.
- **UX-AC-17 Connection line always visible.** Given each of starting, live, reconnecting and stale, then `tv-connection` is visible inside the viewport and its text is one of the four copy strings (§4).
- **UX-AC-18 Contrast.** Given a good read with queued, preparing and served rows, then computed colours are: `tv-board` background `rgb(23, 59, 50)`; `tv-token` of waiting/preparing rows `rgb(246, 246, 239)` (10.96 : 1); served row token and status `rgb(200, 223, 133)` (8.13 : 1); `tv-panel-stale` text `rgb(23, 59, 50)` on `rgb(200, 223, 133)` (8.13 : 1). The test computes the WCAG ratio from the computed values and asserts ≥ 7 : 1 for every token, status, heading, connection and panel text.
- **UX-AC-19 Token size.** Given a good read at 1920×1080 and at 1280×720, then for every `tv-token`, computed `font-size` ÷ `window.innerHeight` ≥ 0.075 (design value 0.08), `font-weight` ≥ 700, and `font-variant-numeric` includes `tabular-nums`; status text `font-size` ÷ `innerHeight` ≥ 0.037.
- **UX-AC-20 No scrollbars at TV sizes.** Given the worst case (6 rows per column with 4-digit tokens, the longest served word of the chosen option, both overflow lines visible), at 1920×1080 and 1280×720, then `documentElement.scrollWidth ≤ clientWidth` and `scrollHeight ≤ clientHeight`, and every `tv-row-*`, `tv-overflow-*`, `tv-connection` and `tv-clock` bounding box lies inside the 5 % safe area (x ≥ 0.05·W − 1, right ≤ 0.95·W + 1, y ≥ 0.05·H − 1, bottom ≤ 0.95·H + 1; pixel shift off or at offset 0).
- **UX-AC-21 No personal data in the DOM.** Given a real-stack center with fixture members who have open orders, when the board shows their tokens, then `document.documentElement.outerHTML` contains no `+91`, no run of 10 digits starting 6–9, no UUID (`[0-9a-f]{8}-[0-9a-f]{4}-…`), no fixture member display name and no center name (the fixture center's `name`); and the visible text of `tv-board` matches only: the copy strings of §4, tokens `\d{3,4}`, and times.
- **UX-AC-22 No live region, nothing focusable.** Given a good read, then no element inside `tv-board` has `aria-live`, `role="status"`, `role="alert"` or `role="log"`; pressing Tab 3 times leaves `document.activeElement` = `body`; there is no `a`, `button`, `input` or `[tabindex]` inside `tv-board`.
- **UX-AC-23 Screen reader names.** Given a good read with tea token 12 waiting, then the tea column is a region/section with accessible name `Tea`, and `tv-row-tea-012` has the accessible text `Token 012 Waiting` (whitespace normalised; icon not included).
- **UX-AC-24 No motion.** Given a good read followed by a changed read, then `document.getAnimations().length === 0` and every `tv-row-*` has computed `transition-duration` `0s`.
- **UX-AC-25 Fallback without JS.** Given a browser context with JavaScript disabled, when `/tv/<slug>` loads, then `tv-fallback` shows `The live board can't run in this browser.`, `Please ask at the counter for your token.` and `Staff: open this page in a newer browser. See the TV set-up sheet.`, and there is no token digit text on the page.
- **UX-AC-26 Fallback when the board does not start.** Given JS enabled but the board's client script blocked (`page.route` aborts it), when 20 s pass, then `tv-fallback` is visible with the same text and there are no token rows. Given the script loads normally, then `tv-fallback` is not visible at any time after the board starts.
- **UX-AC-27 No tokens in server HTML.** Given an active center with open orders, when the raw HTTP response for `/tv/<slug>` is read (no JS), then it contains none of the open tokens' formatted numbers inside any `tv-row-*` element and no `tv-row-` test id at all.
- **UX-AC-28 Narrow width.** Given a 390×844 viewport and a good read, then Tea is above Shake (bounding box y), `scrollWidth ≤ clientWidth`, `tv-token` font-size ≥ 32 px, and UX-AC-21's privacy checks pass.
- **UX-AC-29 Pixel shift (if kept, Q3).** Given a good read, when the clock advances 10 min, then the safe-area content's offset changes to the next of (0,0) (6,0) (6,6) (0,6) px, and UX-AC-20's safe-area check still passes at every offset.
- **UX-AC-30 Real TV (manual, release gate).** Given the staging board on the pilot TV, then the owner records: board starts (not fallback), farthest readable distance for a 4-digit token and its status word, nothing cut by overscan, icons render as shapes, no scrollbar, no auto-standby within 4 h; evidence in `sdlc/releases/R1/`.

### 8. Test IDs (`data-testid`) the tester will need
| ID | Element | State(s) |
|---|---|---|
| `tv-board` | board root (`main` content); carries `data-state` = `starting` / `live` / `stale` / `fallback` | all |
| `tv-clock` | clock (existing) | all |
| `tv-column-tea`, `tv-column-shake` | column section | all but fallback |
| `tv-row-tea-<token>`, `tv-row-shake-<token>` | one row; `<token>` = formatted token, e.g. `tv-row-tea-012` | live, reconnecting |
| `tv-token` | digits inside a row | live, reconnecting |
| `tv-status` | status text inside a row | live, reconnecting |
| `tv-status-icon` | SVG icon inside a row; carries `data-icon` = `queued` / `preparing` / `served` / `unknown` | live, reconnecting |
| `tv-empty-tea`, `tv-empty-shake` | "No tokens waiting" | live (0 rows in that column) |
| `tv-overflow-tea`, `tv-overflow-shake` | overflow line (present, empty text when no overflow) | live, reconnecting |
| `tv-connection` | connection line | starting, live, reconnecting, stale |
| `tv-panel-starting` | starting panel | starting |
| `tv-panel-stale` | reconnecting panel | stale |
| `tv-fallback` | static fallback text | fallback / no JS |

`data-state` and `data-icon` are test hooks, not accessibility props.

### 9. Proposed ui-reference.md addition
(For the orchestrator or a later design commit; this file is not edited here.)

> ## TV board (from 06)
> - Background ink to the screen edge; all content inside a 5 % safe margin (overscan).
> - Sizes in `vh` with a `px` fallback (720p values): token digits 8vh bold tabular (≥ 7 : 1, cream 10.96 : 1 or lime 8.13 : 1 on ink), status 4vh, headings 5vh, connection line 2.8vh.
> - Status = word + inline-SVG icon (ring = Waiting, half circle = Preparing, filled circle with check = served word); never a font glyph, never colour alone.
> - No animation, no sound, no focusable element, no live region, no scrolling at TV sizes; `cursor: none`.
> - Freshness: connection line always visible ("Live · updated HH:MM:SS" / "Reconnecting… · last updated …"); after 2 × interval the tokens are removed and a lime "Reconnecting…" panel shows.
> - Unknown or inactive center renders as an empty board. No center name, no personal data.
> - Narrow screens (< 640 px): columns stack; vertical scroll allowed there only.

### 10. Conflicts for the owner
1. **Wording for `served` (O-6).** The order states have no "ready" state: staff go queued → preparing → served, and `served` is the last state the TV ever gets (a served tea becomes completed when the member taps "Done with tea" and leaves the board; a served row stays only for the 60 s linger). "Waiting" and "Preparing" are the same in every option.
   - **A — labels only:** Waiting · Preparing · **Served**. Members see their token go Waiting → Preparing → Served, then disappear. It says exactly what staff tapped, but nobody is told to come and collect.
   - **A2 — served row reads "Ready – please collect"** in both columns, and the word "Served" never appears. Members see Waiting → Preparing → "Ready – please collect" for about a minute. If staff hand the drink over at the moment they tap "Mark served", the member is already holding it while the TV still says "please collect".
   - **A3 — like A2 for tea, "Served" for shake.** This matches what the member app already shows (04: tea served = "Ready at the tea counter / Collect your tea"; shake served = "Served"), so phone and TV agree.
   - **Recommendation: A3**, because it repeats wording members already see in the app and uses both of the owner's phrases without a new state. Choose A if staff hand every drink directly to the member. Risk (A2/A3): "please collect" is wrong for a drink already handed over, but only for the linger (≤ 60 s). In A2/A3 the "collect" rows go to the top of the column so overflow never hides them.
   - **Option B** (a real "ready" state between preparing and served, set by staff) is out of 06's scope: it changes the 05 state machine, the staff app (one more tap), the member app and the DB. It would be a later feature.
2. **Token size vs rows per column.** 8vh digits, 6 rows per column (readable to ≈ 3.5 m on 43", ≈ 4.5 m on 55") or 10vh, 5 rows (≈ 4.4 m on 43", ≈ 5.6 m on 55"). **Recommend 8vh / 6 rows**, then confirm at the real-TV check (UX-AC-30) and switch to 10vh / 5 if the queue line is further away. Risk: distance figures are a rule of thumb [Uncertain].
3. **A mistyped address looks like an empty queue.** This follows the no-oracle rule (owner). Staff could leave the wrong board running and think the queue is empty. **Recommend accepting it** with the set-up sheet's check (step 5: the first check-in of the day must appear on the TV). Alternative: show the slug as typed in the footer. That is not an oracle (shown for any slug), but it puts near-center-name text on the board, which the intent left out. Risk: a wrong board until the first check-in.
4. **Automatic page reload (O-7, left open).** A board open for weeks may slow down or miss new deploys. Options: (a) no reload; (b) one reload a day at 04:00 IST, only right after a good read; (c) reload after a stale period ends. **Recommend (b).** Risk: if the server is down at the moment of the reload, the TV browser shows its own error page and does not recover by itself; (b) lowers this by reloading only after a good read at a quiet hour. With (a), staff reopen the page if it ever freezes.

### 11. Open questions
- **Q1 (architect) Old-engine build.** Tailwind v4 output uses `@layer`, which an old engine ignores entirely (an unstyled board), and Next.js 16's client bundle targets modern browsers. Proposal: the TV page uses plain CSS with `px` + `vh` fallbacks and the architect sets the browser floor. Also, `toLocaleTimeString(…, { timeZone: 'Asia/Kolkata' })` (clock and connection line) may throw on old engines; a fixed +05:30 fallback may be needed. [Likely]
- **Q2 (architect) `navigator.onLine`.** Old TV engines may misreport it. Proposal: on the TV, keep polling at the interval even when the browser says offline (a failed poll is cheap), so the board recovers by itself. Staleness is by the last good read either way.
- **Q3 (owner) Pixel shift (§5b).** Keep the 6 px shift every 10 min, or drop it? Recommend keep if the TV is OLED or unknown; it is cheap and invisible at distance.
- **Q4 (owner) TV model.** Needed before the plan gate (owner decision O-5); it settles Q1, the cursor and the auto-standby behaviour.
- **Q5 (owner) Set-up sheet.** Who writes and prints it (designer drafts the text at the release checklist, center admin keeps it at the TV)? The final web domain (D-47 open item) must be known first.

## Test strategy
_To be written by the tester._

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
