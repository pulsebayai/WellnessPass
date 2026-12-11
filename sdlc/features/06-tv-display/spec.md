# Spec: Center TV token board
Intent: ./intent.md · Status: approved (owner, 11 Dec 2026, 13:53 IST) · Date: 2026-12-11 · Technical sections revised for variant R after the gate (architect, 11 Dec 2026)
Merged by the orchestrator from the architect's technical sections (768e9a8) and the designer's UX section; the tester adds "Test strategy". Role preambles: architect l.1–6 and designer l.1–6 of the part files (git history). After the gate the architect made variant R normative and moved variant E to "Appendix: variant E (fallback design, not built)" at the end of this file.

## Summary of the design
- **DB:** one migration grants anon EXECUTE on the unchanged 05 `tv_board(text)` and adds `public.tv_settings()`, a no-argument definer function that returns only `tv_poll_interval_ms`. anon still reads no table and no view.
- **Web (variant R, owner decision 1; D-61):** `/tv/<slug>` stays an App Router page. `page.tsx` (server component, rendered per request) checks the slug (`notFound()` otherwise), renders the board's plain CSS, the `<noscript>` fallback, an inline ES3 watchdog and one client component, `TvBoard`, with four props (slug, REST URL, public key, server time). `TvBoard` polls PostgREST directly with the browser's `fetch` as anon (no supabase-js), renders the board and owns `data-state`. Pure logic is in `apps/web/lib/tv-board-logic.ts`; copy, state → label/icon, CSS and the watchdog text are in `apps/web/lib/tv-labels.ts`. `@wp/domain` is imported directly. No token data in the server HTML or in the RSC payload.
- **No Android fingerprint input changes:** no npm dependency, nothing in `packages/**`, `apps/mobile/**`, root `package.json`, lockfile or the other listed files [Certain: file list under "API / interfaces" is complete].
- **Variant E** (ES5 client for any old TV engine) is not built. It stays at the end of this spec as a documented fallback design, with its own files and ACs, for the case where the real TV cannot run variant R and a streaming stick is not wanted.
- **One workflow change (owner decision 4):** in the `ci.yml` `db` job, one step runs `06_down.test.sh` and is followed by a cron re-disable step, and the TAP to JUnit step gets one line. This is a single step and is never batched.

## Functional requirements (technical)
- **FR-1 Anon read path (DB).** anon may EXECUTE `public.tv_board(text)` (body, signature and result unchanged from 05) and `public.tv_settings()`. No other grant to anon changes. `authenticated` gets neither.
- **FR-2 TV page.** `GET /tv/<slug>` is served by `apps/web/app/tv/[center]/page.tsx`, rendered per request (`dynamic = 'force-dynamic'`, so the server time is fresh on every load and no copy of the page is cached). The page first checks the slug. If the slug fails `isValidCenterSlug` (wrong format or reserved, e.g. `demo`, `tv`, `admin`), it calls `notFound()` before rendering anything of the board. The result is HTTP 404 with Next.js's default not-found page, the same as `/c/<slug>` (D-47; UX S14). Any other slug gets 200 and the server shell in the starting state (UX §5a). The server reads no database, cookie or request header. The HTML and the RSC payload carry no token, row or database value. The only per-request values are the checked slug and `serverNow`. Every valid slug gets the same document apart from those two.
- **FR-3 Poll client.** `TvBoard` runs `createPoller` (`tv-board-logic.ts`). It polls `tv_board` as anon every `tv_poll_interval_ms`, with one request in flight. It pauses while the page is hidden and reads once on return. It hides tokens once the last good read is older than 2 × interval (05 AC-19a, owner O-7). The state machine is under "API / interfaces → Poller".
- **FR-4 Settings.** The poller reads `tv_settings()` at start, on each return to visible, and every 10 min (`SETTINGS_REFRESH_MS`). Every 200 answer goes through `normalizePollInterval` from `@wp/domain`. A failed read keeps the current interval, which is `DEFAULT_POLL_INTERVAL_MS` (2000) until a first good read (05 AC-19b).
- **FR-5 Rendering.** Columns, rows, overflow, states, copy, test IDs, `data-state` and `data-icon` follow "UX flows & screens" §2–§8. Server values reach the DOM only as React text children. The only `dangerouslySetInnerHTML` uses are the three constants `TV_CSS`, `TV_NOSCRIPT_CSS` and `TV_WATCHDOG_JS`, which hold no request data. An unknown `state` string maps to the fixed `Ask at the counter` label and is never printed.
- **FR-6 Clock.** The clock and the "updated" times are IST, computed as UTC + 05:30 by arithmetic (`istTime`). No `Intl` and no `toLocale*`. The device clock is corrected by `serverNow` (offset computed once at start), because TV clocks are often wrong.
- **FR-7 Fallback.** With JS disabled, `<noscript>` shows the fallback and hides the starting panel, the columns and the connection line. With JS on, if the client has not started within 20 s (`TV_START_WATCHDOG_MS`), the inline ES3 watchdog sets `data-state="fallback"` on `tv-board`, and CSS shows the fallback (UX-AC-25, UX-AC-26). If the client starts later, it takes over: `TvBoard` writes `data-state` itself and does not rely on React to undo the watchdog's change (UX-AC-26b).
- **FR-8 Withdrawn** (owner 11 Dec: no automatic reload in R1). Id kept.
- **FR-9 Withdrawn** (owner 11 Dec: pixel shift cut). Id kept.
- **FR-10 Checks.** These checks cover the feature: pgTAP for grants, isolation and anon behaviour; Vitest for `tv-board-logic.ts` and `tv-labels.ts`; Playwright for the UX-ACs, privacy and protection; the CI visibility check; nightly T15/T16; the prod smoke rows; and the down test with its CI wiring (see "Test strategy").

### Technical acceptance criteria (tester writes these; UX-ACs are in "UX flows & screens" §7)
- **AC-1 Grants.** anon has EXECUTE on `public.tv_board(text)` and `public.tv_settings()`. It has none on any other public SECURITY DEFINER function. PUBLIC and authenticated have EXECUTE on neither. service_role has EXECUTE on both. `tv_settings` is `language sql`, STABLE, SECURITY DEFINER, `search_path ''`, `returns integer`, no arguments. No new sequence. anon holds no table, view, column or sequence privilege in schemas `public` and `private`. A catalog sweep in 0040 checks this invariant: `has_table_privilege` for SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on every relation, `has_column_privilege` on every column, `has_sequence_privilege` on every sequence [Likely: the only anon table grant ever written, `profiles` in 20261130000001, is refused by 0001 l.43/49 today. 0009/0013/0037 assert that anon has nothing on the tables, views and sequences they name. The sweep itself is not yet verified, so if it fails on the red run for a pre-06 object, that is a pre-existing finding for the architect, not a 06 change].
- **AC-2 Anon behaviour.** As anon, `tv_board('<active center with orders today>')` returns exactly the owner's result for the same call. Unknown, malformed (`'BAD_'`, 10 KB string), pattern (`'e2e-iso3-%'`) and inactive slugs → 0 rows, no error. `tv_settings()` returns the stored `tv_poll_interval_ms`: 2000 by default, and e.g. 3000 after the owner changes it in the test transaction. anon SELECT on `platform_settings`, `staff_queue`, `staff_unserved_visits`, `visits`, `orders`, `centers` → 42501.
- **AC-3 Server HTML (variant R; Playwright raw GET, no JS).** The body of `GET /tv/<valid slug>` has:
  - `<!doctype html>` (any case), `<html lang="en">` and `<title>Token board · Wellness Pass</title>`;
  - `<meta name="robots" content="noindex, nofollow">`;
  - a `<style>` element whose text equals `TV_CSS`;
  - `tv-board` with `id="tv-board"` and `data-state="starting"`;
  - `tv-clock` with text `--:--`;
  - `tv-column-tea`, `tv-column-shake` and `tv-panel-starting`;
  - `tv-connection` with text `Connecting…`;
  - exactly two `tv-fallback` elements, one of them inside `<noscript>`;
  - one inline `<script>` whose text equals `TV_WATCHDOG_JS`.

  The body has none of these:
  - a `tv-row-`, `tv-empty-` or `tv-overflow-` test id;
  - the slug in any visible text node or in `<title>` (the slug may appear only in the URL-bound parts of Next's markup and in `TvBoard`'s props in the RSC payload);
  - `+91`, a match of `\b[6-9]\d{9}\b`, or a UUID.

  Every `class` value inside `tv-board` and inside the `<noscript>` block starts with `tv-` and has a selector in `TV_CSS` or `TV_NOSCRIPT_CSS`. This is a Vitest check on the constants plus a Playwright check on the served HTML. No JSON escape rule applies: 06 embeds no JSON of its own. The props travel in Next's RSC payload, which Next writes with `<` escaped [Likely: Next's `htmlEscapeJsonString` on the inline flight data], and a valid slug cannot hold `<`.
- **AC-4 Headers (variant R).** `GET /tv/<valid slug>` → 200 with:
  - `Content-Type: text/html; charset=utf-8`;
  - a `Cache-Control` that contains `no-store` [Likely: Next's default for a dynamic page is `private, no-cache, no-store, max-age=0, must-revalidate`; the test pins only `no-store`];
  - every security header that `/c/<slug>` carries, with the same value (the CSP among them; `next.config.ts` unchanged);
  - no `Set-Cookie`.

  There is no `x-wp-release` header (it existed only for FR-8) and no `X-Robots-Tag` header (noindex is the meta tag of AC-3).
- **AC-4b Invalid-format or reserved slug (FR-2; same as UX-AC-33).** `GET /tv/<s>` for `BAD_`, `a`, a 41-character slug, `demo`, `tv` and `admin` → 404. The visible body text equals that of `GET /c/BAD_`. The page has no `tv-board` and no `tv-fallback`, and makes no request to the Supabase URL. The response body does not contain the value of `NEXT_PUBLIC_SUPABASE_ANON_KEY` (`notFound()` runs before `TvBoard`'s props exist). No HEAD requirement (it was only for FR-8).
- **AC-5 Poll request.** Each board read is exactly the request under "API: board read". Each settings read is exactly the request under "API: settings read". No `Authorization`, `Prefer`, `sentry-trace` or `baggage` header and no cookie is sent to Supabase. Vitest checks the `url` and `init` that `createPoller` passes to the injected `fetch`. Playwright checks method, URL, body and headers through `page.route`.
- **AC-5b Settings (FR-4).** With a settings double returning `3000`, board reads start 3000 ms apart from the next read on. If the first settings read fails, reads are 2000 ms apart. If a later settings read fails after a good `3000`, reads stay 3000 ms apart. An out-of-range or non-integer value (`999`, `30001`, `2500.5`, `"3000"`) → 2000. Settings are read once at start, again at start + 600,000 ms (and every 600,000 ms after), and once on each `visibilitychange` to visible; never more often.
- **AC-6 One in flight; cadence.** While a board response is held, no second board request starts, however long the hold. After an answer at time t (success or failure), the next request starts at `max(t, start + interval)`, where start is the previous request's start. A request with no answer is aborted after `requestTimeoutMs(interval)` and counts as failed.
- **AC-7 Hidden.** While `document.hidden` is true, no board or settings request starts. On `visibilitychange` to visible, one board read and one settings read start at once (each only if none of its kind is in flight).
- **AC-8 Offline flag ignored (designer Q2).** With `navigator.onLine === false` the poller still polls at the interval. The `online` event triggers one immediate board read if none is in flight and the page is visible.
- **AC-9 Errors, no backoff.** These are failed reads: a non-200 status, a body that is not a JSON array, a network error, or a timeout. The next read is still at the normal interval (no exponential backoff). Apart from the extra reads of AC-7 and AC-8, the cadence never rises above one read per interval.
- **AC-10 Withdrawn (variant E only).** Id kept. The ES5 baseline check is in the appendix.
- **AC-11 Withdrawn (variant E only).** Id kept. Variant R imports `@wp/domain` directly, so there is no mirror and no parity test.
- **AC-12 CI visibility (mechanics; intent metric 1).** On the ephemeral stack, the board polls a fixture center at the real default interval (2000 ms, real clock). A staff session sends 10 `queue-action` advances at random offsets. For each one, measure the time the TV DOM first shows the new state minus the time the staff call got its answer. Every sample must be ≤ 3000 ms. With 10 samples the gate is **max ≤ 3000 ms** (nearest-rank p95 equals the max at n = 10). Every sample is printed.
- **AC-13 Privacy on the wire.** Every board response the page receives has rows whose keys are exactly `token_no, kind, state`. Every settings response is one JSON integer. The real-stack page's network log holds no other Supabase URL.
- **AC-14 Vercel protection.** See "Vercel protection" under Non-functional requirements → Security.
- **AC-15 Timing (nightly, dev).** T15 and T16 as under Performance.
- **AC-16 Isolation (anon).** Centers A and B both have open orders today. As anon, `tv_board('<slug of center B>')` returns exactly the owner's result for B and none of A's tokens, and the same holds the other way round. New cells in 0030 part 6 (additive; no ruling needed).
- **AC-17 Staging TV stopwatch (manual, release gate; intent metric 1).** Take ≥ 20 samples of "staff tap → change visible on the TV" on the pilot TV (or the device the owner names under OQ-3), with a stopwatch or a video, at the staging test center at the platform default interval (2000 ms). Pass: p95 ≤ interval + 1 s (≤ 3 s at 2000 ms). Raw samples, the interval, the device and the access method (OQ-3) go to `sdlc/releases/R1/`.
- **AC-18 Down migration (CI; owner decision 4).** `supabase/tests/migrations/06_down.test.sh` passes on the ephemeral stack as specified under "Data model changes → Down test". In summary: the down restores the exact 05 state of `tv_board` and the whole `public` + `private` catalog, and the re-up restores the 06 state exactly.
- **AC-19 Down test wiring (CI).** `scripts/tests/regression-wiring.test.sh` pins the `ci.yml` steps exactly as under "Data model changes → CI wiring". This is case #12 with an updated count (existing-test change #6) and new cases for the 06 step and its JUnit line.
- **UX-AC-2b Clock corrected by server time (FR-6).** Set the device clock 3 h behind the server (`page.clock` set to real time − 3 h, while `serverNow` in the page comes from the real server). Then `tv-clock` shows the server's IST `HH:MM` (± 1 min), and the connection line's `updated` time is IST from the corrected clock. In Vitest, `clockOffsetMs('not a date', anyNow)` returns 0 and nothing throws.

## Non-functional requirements
### Performance
- **Path:** TV browser → Supabase gateway (ap-south-1) → PostgREST → `tv_board`. Polls make no Vercel function call. The page load is one function call [Certain: the client calls Supabase directly].
- **DB cost per call:** a unique-index lookup on `centers.slug`, then the center's visits of the service day via `visits_token_per_day (center_id, service_day, token_no)`, then ≤ 2 orders per visit via `orders_one_per_kind`, then sort and limit 200 [Likely: 05 Risk 17; no `served_at` index]. Expected ≈ 1–3 ms at pilot volume [Likely]. `tv_settings()` is one single-row read [Certain].
- **T15 (new, nightly (b), dev, gated):** 20 × the TV's exact board request from the runner: POST `rpc/tv_board?select=token_no,kind,state`, anon key only, no sign-in, slug `vol-a`. Every reply must be 200 and a JSON array. Gate **p95 ≤ 1 s**, median reported. This is the read half of "interval + 1 s", as T14 is for staff; the US runner makes it pessimistic for an Indian TV. The timed call has no preflight (curl sends none). Preflight cost is covered by P1 and the real-TV stopwatch.
- **T16 (new, nightly (b), dev, gated):** runs in its **own** rolled-back psql step `T16`:
  1. Build the same 150-visit queue at vol-a as T10 (volume members 0032–0181).
  2. Print `t16|<active visits>` (the count of active visits built), which must be `t16|150` so the run is not vacuous.
  3. Run 3 warm-ups, then 30 × `set local role anon; explain (analyze, format json) select * from public.tv_board('vol-a'); reset role;`.

  Gate: "Execution Time" **p95 ≤ 50 ms** (D-43 convention). The definer function is not inlined, so the plan shows one Function Scan; Execution Time still covers the whole call [Likely]. T10's output contract and its stub tests stay unchanged. Cost ≈ 5–10 s per night, no seed change.
- Both live in `scripts/tests/volume-timing.test.sh --full` (tester-owned test path). regression.yml needs no change for them [Certain: step (b) runs that script].
- **Freshness budget:** visible delay ≤ interval + one read round trip + up to 1 s of UI tick. At 2000 ms that is ≤ 3 s when the round trip, including a preflight if not cached, is ≤ 1 s. A good read re-renders at once (the poller's `onChange`), so the 1 s tick only adds delay to staleness and clock changes, not to new rows.

### Security
- **What anon gets:** two definer functions. `tv_board(slug)` returns token number, counter (order kind), state and two times for the current service day of an active center. 06's client asks only for `token_no, kind, state`. `tv_settings()` returns one integer. Neither returns ids, labels, names, phones, balances or other setting values [Certain: 05 M2 body; FR-1].
- **Exposure, stated plainly (accepted by the owner for the pilot, decision 5, D-60):**
  1. Anyone with the anon key can call both functions for any slug, at any rate. The anon key is public by design (it is in every web page and APK) [Certain]. There is **no rate limit** beyond Supabase's platform limits [Likely: PostgREST has none of its own; the 01 `hit_rate_limit` covers Edge Functions only].
  2. A center's token numbers, with their states and times, are public for the day. This is the board itself (owner O-3: public URL).
  3. **Existence oracle:** unknown, malformed and inactive slugs return `[]` with status 200, the same as an active center with an empty queue [Certain: 05 AC-19]. An active center **with** orders today is visibly active. Slugs are already printed on public QR posters (D-47), so this adds nothing a passer-by lacks [Likely]. Timing: both paths are index probes that differ by well under 1 ms, far below internet jitter (tens of ms) [Likely; not proven]. No timing test is proposed. The page's own 404 for an invalid format says nothing about which centers exist (the format rule is public).
  4. **DoS:** a flood of anon calls takes PostgREST pool connections and could slow the staff queue and actions on the same project. This exposure already exists for every anon endpoint (an anon 42501 refusal also runs in the DB). `tv_board` makes each call a little more expensive (≈ 1–3 ms instead of ≈ 0.3 ms) [Likely]. The statement timeout for anon on hosted is 3 s [Likely: Supabase default]. **Emergency control:** a migration that revokes anon EXECUTE on both functions (the down script's two grant lines, as a forward migration on prod). TVs then show "Reconnecting…" and fail closed. Later: an Edge Function with a per-IP limit (intent O-2 (c)).
  5. **Is the 200-row cap and the plan enough?** For the pilot, yes [Likely]. The cap bounds the payload (≈ 10 KB at 200 rows with three columns), and the plan is index-only up to the day's orders of one center. T16 gates DB time on every nightly.
- **No secret reaches the TV:** the page carries only the public Supabase URL and the anon key, both already `NEXT_PUBLIC_*` [Certain: deploy.yml l.76–77; ci.yml l.105–106, l.228–229]. No service-role key enters the Vercel runtime [Certain: not needed].
- **CSP: unchanged** (`next.config.ts` is not edited). `connect-src` already lists `NEXT_PUBLIC_SUPABASE_URL` [Certain: next.config.ts]. `script-src 'self' 'unsafe-inline'` allows Next's chunks and the inline watchdog. `style-src 'self' 'unsafe-inline'` allows the inline `<style>` [Certain]. Debt: if nonce-based CSP lands later, the watchdog and the inline style need the nonce.
- **Injection:** `isValidCenterSlug` (`^[a-z0-9]+(-[a-z0-9]+)*$`, 3–40 chars, not reserved) checks the slug before it reaches `TvBoard` [Certain: slug.ts]. The slug is never rendered as text; it is only sent in the board request body (`JSON.stringify`). Server data reaches the DOM only as React text (FR-5).
- **Sentry on the TV page:** the root `instrumentation-client.ts` runs on every page, so the TV page loads the Sentry browser SDK when `NEXT_PUBLIC_SENTRY_DSN` is set (hosted only; unset in CI). Events and breadcrumbs pass `scrubEvent`; the board request's URL holds no personal data and its body (the slug) is not recorded in fetch breadcrumbs [Likely]. Sentry adds `sentry-trace`/`baggage` only to requests that match `tracePropagationTargets`, whose default covers same-origin URLs only, so the Supabase call gets no extra header and no extra preflight header [Likely; AC-5 proves it in CI only, where Sentry is off]. If hosted dev shows those headers on the board request (P2 below), set `tracePropagationTargets` to exclude the Supabase URL in `sentry.shared.ts`. That is a one-line change, which the builder must not make without an architect ruling.
- **CORS:** the request carries `apikey` and `content-type: application/json`, so the browser sends a preflight (OPTIONS) [Certain: neither is CORS-safelisted with that value]. Supabase's gateway answers preflights for any origin [Likely: the console already calls Supabase cross-origin from the browser for sign-in]. Whether it sends `Access-Control-Max-Age` (preflight caching) is [Uncertain] → probe P1. The TV sends no cookie (`credentials: 'omit'`) and no `Authorization` to Supabase.
- **Caching:** browsers and proxies do not cache POST responses [Certain: HTTP semantics], and the poller also sets `cache: 'no-store'`. That is why the board uses POST, not GET: PostgREST treats every GET query parameter as an RPC argument, so a cache-buster parameter is impossible [Certain]. The page is dynamic with `no-store` (AC-4). Next's chunks are content-hashed, so a deploy changes their URLs.
- **Vercel protection (dev, staging):** deploy.yml deploys dev and staging as **preview** (`VENV=preview`; `--prod` only for prod) [Certain: deploy.yml l.89–99]. Previews sit behind Vercel protection; CI gets in with the bypass cookie (`VERCEL_AUTOMATION_BYPASS_SECRET`, global-setup.ts) [Certain]. Whether prod (production target) is protected is [Uncertain]: Vercel's standard protection covers previews only [Likely]; the owner confirms on the project settings (OQ-6).
  - **The nightly check "Vercel protection from 06", made concrete:** a Playwright test `apps/web/e2e/tv-protection.spec.ts` (tester-owned, tag `@smoke`) opens `/tv/e2e-center` in a **fresh** request context (no storageState, so no bypass cookie, `maxRedirects: 0`):
    - Hosted with `TARGET` = `dev` or `staging` → "protected": status ≠ 200 **and** the body lacks `data-testid="tv-board"`. Then the same request with the header `x-vercel-protection-bypass: <secret>` → 200 and the body has `data-testid="tv-board"`.
    - Hosted with `TARGET` = `prod` → "open": 200 and the marker, with no cookie or header (proves a real TV can open it).
    - Local (`WP_BASE_URL` on localhost, PR CI) → "open".
    - `TARGET` is already a workflow-level env in regression.yml [Certain: l.24], so **no workflow change** is needed. The secret is never printed (Playwright request headers are not logged with `trace: 'off'` on hosted [Certain: playwright.config.ts]).

### Privacy
- The browser receives only `token_no, kind, state` rows and one integer. The HTML and the RSC payload hold no member data, no center name and no database value. No log on our side records the TV's requests. Supabase API logs record them on the platform, with the slug and the client IP [Likely].
- The anon key and the project URL in the page are public by design.
- **Test hazard for UX-AC-21 (no 10-digit run starting 6–9):** the HTML must not carry long digit runs. So `serverNow` is an ISO string (`2026-12-11T09:00:00.000Z`), not epoch ms. The privacy regex uses word boundaries, as `tv.spec.ts` does today [Certain: `\b[6-9]\d{9}\b`]. Next's chunk names and build ids are hex/base64 strings; a false hit would be deterministic per build, not a flake [Likely].

### Egress and load estimate (one TV, 2 s, 10 h/day, PostgREST direct)
- Polls: 10 h × 1,800/h = **18,000 board reads/day**, plus 60 settings reads.
- Board response: headers ≈ 0.6 KB [Likely] plus ≈ 50 B of body per row (`{"token_no":12,"kind":"shake","state":"preparing"},`). Empty board ≈ 0.6 KB; 20 rows ≈ 1.6 KB; 200 rows ≈ 10.6 KB. Gzip shrinks the body only [Likely].
- Preflight responses ≈ 0.4 KB each. Worst case is one per poll, if the gateway sends no `Access-Control-Max-Age`: Chromium then caches a preflight for 5 s, so at 2 s about 1 in 3 polls preflights [Likely].
- **Per day:** empty ≈ 11–18 MB; 20 rows all day ≈ 29–36 MB. **Per 30-day month: ≈ 0.3–1.1 GB** per TV at 10 h/day. A TV left on 24 h on dev or staging uses × 2.4 ≈ **0.8–2.6 GB/month**, up to half of the free 5 GB [Likely]. On prod Pro (250 GB) this is negligible.
- TV browsers do not hide the page while it is on screen, so pause-when-hidden rarely saves anything on a TV. Switching the TV off at closing does (UX set-up sheet step 7).
- Vercel: one function call per page load, plus Next's static chunks (cached by the browser). No per-poll Vercel cost [Certain].
- Supabase bills no per-request fee on these plans [Likely]. The load is ≈ 0.5 calls/s per TV.

### Browser floor (variant R; owner decision 1)
- **What our build targets:** `apps/web` has no `browserslist` [Certain: package.json, no `.browserslistrc`]. Next.js 16's default targets are modern evergreen browsers (Chrome/Edge ≈ 111+, Firefox ≈ 111+, Safari ≈ 16.4+) [Uncertain: from the Next.js 16 release notes as I recall them; `node_modules` is not installed in this workspace]. **The plan's first web step reads the real floor** from the installed `next` package and records it in the plan (no code change). Next's client runtime is pre-compiled and is not lowered by a browserslist [Likely].
- **Below the floor:** the server shell still renders styled (plain unlayered CSS with px fallbacks, UX §0 rule 3). The client does not start, and after 20 s the watchdog shows the fallback text (UX §5a). Tokens never show there.
- **Accepted risk (owner decision 1, D-61):** many built-in TV browsers from 2017–2021 run Chromium 38–79 or old WebKit [Likely]. The pilot TV may be one of them. The owner opens the dev URL on the real TV as soon as it is known, before the release gate at the latest (OQ-2). If it fails, the fallback is an Android TV / Fire TV stick with a current browser. Variant E (appendix) is the documented alternative and is not planned.
- **HTTPS:** the TV needs TLS 1.2 to `*.vercel.app` (or the final domain) and `*.supabase.co`. Old TV trust stores may lack the current roots, e.g. ISRG Root X1 for Let's Encrypt certificates [Uncertain: depends on the model and its firmware]. **No code can fix that**, and variant E would not either. Only the real-TV check shows it.
- **Not testable in CI:** CI runs Playwright Chromium only. The real-TV check (UX-AC-30) is the proof.
- **What the owner measures on the real TV** (OQ-2; not blocking the plan):
  1. Brand, model, year, and the TV OS and version (from the TV's settings).
  2. The browser's user-agent string. The dev site is protected, so read it from any public "what is my user agent" page and send the text (it holds no personal data).
  3. Whether that browser opens `https://wellnesspass-dev.vercel.app/` at all. A TLS failure shows a certificate error before Vercel's login wall; a Vercel login page counts as "TLS works".
  4. Screen size in inches and the distance from the farthest point of the queue line (UX-AC-30).

### Polling contract for the TV (refines 05 "Polling contract", TV column)
| Item | TV (06) |
|---|---|
| Source | POST `rpc/tv_board?select=token_no,kind,state` as anon (D-60), browser `fetch` |
| Interval | `tv_settings()` → `normalizePollInterval` (`@wp/domain`); start `DEFAULT_POLL_INTERVAL_MS` (2000) |
| Settings refresh | at start, on return to visible, every `SETTINGS_REFRESH_MS` (600,000 ms); a failure keeps the current interval (2000 until a first good read) |
| Runs when | page visible (`document.hidden !== true`). **`navigator.onLine` is ignored** (designer Q2: old engines misreport it; a failed read is cheap and the cadence never rises) |
| In flight | at most one board read and one settings read; a settings read never blocks a board read |
| Request time limit | `requestTimeoutMs(i) = min(10000, max(3000, i))`, by an `AbortController` and a timer |
| Errors | no backoff; the next read follows the normal interval |
| Extra reads | on `visibilitychange` → visible (board + settings); on the `online` event (board); never after an error |
| Stale | `pollIsStale(lastOkAt, now, interval)` true → `data-state="stale"`, all token rows removed (owner O-7). Never a good read and `now − startedAt > 2 × interval` → stale without a time |
| UI tick | every 1000 ms: recompute the display state, the clock and the connection line; React state is set only when the shown text or `data-state` changes |
| Target | commit → visible ≤ interval + 1 s (p95) |

## Data model changes
One migration, under 06's schema lock. No table, column, index, sequence, policy or data change. `tv_board` keeps its 05 body, signature and attributes.

### `supabase/migrations/20261211000002_tv_anon_read.sql`
```sql
-- 06-M1 TV anon read path (06 spec "Data model changes"; owner O-2 (b), 11 Dec 2026; D-60).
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
- **On a fresh DB** (CI `supabase start`, any new environment): runs after `20261210000002` (which creates `tv_board`) and `20261211000001`. Both grants succeed, and `tv_settings` is created with the stated ACL [Certain: ordering by file name].
- **On dev/staging/prod:** the same; idempotent in effect (revoke/grant of an existing ACL). PostgREST picks up the new function and grants through Supabase's DDL event trigger that reloads the schema cache [Likely]. Earlier migrations rely on the same, and none sends `notify pgrst` [Certain: grep]. If the cache were not reloaded, the TV would get 404 `PGRST202` and show "Reconnecting…" (fail closed) until the next reload.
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

### Down test (owner decision 4; AC-18): `supabase/tests/migrations/06_down.test.sh` (tester)
Mirrors `05_down.test.sh` (same helpers `pass`/`fail`/`q`, same `fingerprint()` query over `public` + `private` with extension members excluded, same cleanup trap that runs `supabase db reset --local` on failure). Exact sequence:
1. **Guard first:** `DB_URL` from `supabase status -o env`, default `postgresql://postgres:postgres@127.0.0.1:54322/postgres`. If it is not `*@127.0.0.1:*` or `*@localhost:*`, print the FAIL line and `exit 1` before any `psql` call. Constants: `LAST05=20261211000001`, `V06=20261211000002`.
2. **05 state:** `supabase db reset --local --version "$LAST05"`. Snapshot `tv_board(text)` with the 05 `snap_fn` format (md5 of `prosrc`, `prosecdef`, `proconfig`, `provolatile`, result type, language, EXECUTE for `public`, `anon`, `authenticated`, `service_role`) and the whole-catalog fingerprint `F05`. Non-vacuity: both are non-empty; `to_regprocedure('public.tv_settings()')` is null; anon EXECUTE on `tv_board` is false.
3. **Up:** `psql -X -v ON_ERROR_STOP=1 -1 -f supabase/migrations/20261211000002_tv_anon_read.sql`, then `supabase migration repair --local --status applied "$V06"`. Assert:
   - `tv_board`'s snapshot equals the 05 snapshot except the anon EXECUTE flag (now true);
   - `tv_settings()` exists with `language sql`, STABLE, SECURITY DEFINER, `proconfig = {search_path=""}`, result `integer`, no arguments, and EXECUTE for exactly `anon` and `service_role`;
   - in one rolled-back transaction, `set local role anon; select public.tv_settings()` returns 2000;
   - the fingerprint differs from `F05` (non-vacuity). Record it as `F06`.
4. **Down:** `psql -X -v ON_ERROR_STOP=1 -1 -f supabase/migrations/down/20261211000002_tv_anon_read.down.sql`. Assert:
   - `to_regprocedure('public.tv_settings()')` is null;
   - `tv_board`'s snapshot equals the 05 snapshot exactly;
   - the fingerprint equals `F05`;
   - in a rolled-back transaction, `set local role anon; select count(*) from public.tv_board('zz-down-06')` fails with SQLSTATE 42501.
5. **Re-up:** `supabase migration repair --local --status reverted "$V06"`, then `supabase db reset --local --version "$V06"`. The fingerprint equals `F06`, compared at this version so that later features' migrations do not break it (05 #27 pattern).
6. **Full reset:** a plain `supabase db reset --local`. `tv_settings()` exists, and anon EXECUTE on `tv_board` is true.

The test writes no rows and uses no phone number. Each reset re-creates the 05 M3 cron job, so the CI step after it switches the job off again (below).

### CI wiring (owner decision 4; AC-19): `.github/workflows/ci.yml`, job `db` (builder; a CI change, single step, never batched)
Insert these two steps right after the step "Re-disable wp-* cron jobs after Migration test 05 downs (local stack only; 05 A21b)" and before the `TAP to JUnit` step. The cron step is a copy of the existing re-disable steps; only its name differs:
```yaml
      - name: Migration test 06 downs
        run: bash supabase/tests/migrations/06_down.test.sh 2>&1 | tee test-results/db-migrations-06.tap; test ${PIPESTATUS[0]} -eq 0
      - name: Re-disable wp-* cron jobs after Migration test 06 downs (local stack only; 05 A21b)
        run: psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -c "do \$\$ begin if to_regclass('cron.job') is not null then perform cron.alter_job(jobid, active := false) from cron.job where jobname like 'wp-%'; end if; end \$\$;"
```
In the `TAP to JUnit` step's `run:` block, append after the `db-migrations-05.tap` line:
```
          if [ -f test-results/db-migrations-06.tap ]; then npx --yes tap-junit@5 -i test-results/db-migrations-06.tap -o test-results -n junit-db-migrations-06.xml || true; fi
```
No other workflow line changes. `ci.yml` is not an Android fingerprint input [Certain].

**`scripts/tests/regression-wiring.test.sh` (tester):**
- Case #12, `ci.yml` job `db` (existing-test change #6 below): the migration-test list becomes `02_app_role 03_down 04_down 05_down 06_down` with count 5, and the switch-off count becomes 1 + 5 = 6. Every other line of #12 stays as it is.
- New case "06 downs step", a copy of #13 with `05` → `06`:
  - exactly one db-job step is named `Migration test 06 downs`;
  - exactly one step in the whole workflow runs `bash supabase/tests/migrations/06_down.test.sh`, and it is that named step;
  - it tees into `test-results/db-migrations-06.tap` and checks `${PIPESTATUS[0]}`;
  - it swallows no failure (`LOOSE_RE`) and has no `if:`;
  - it comes after the 05 downs step.
- New case "06 downs JUnit", a copy of #14: the `TAP to JUnit` step (`if: always()`) converts `db-migrations-06.tap` to `junit-db-migrations-06.xml`.
- The new cases take the next free numbers after the rebase on maint `nightly-green` (22 and 23 if that item adds none).

### Grants summary after 06-M1
| Object | PUBLIC | anon | authenticated | service_role |
|---|---|---|---|---|
| `public.tv_board(text)` | no | **EXECUTE** (was no) | no | EXECUTE |
| `public.tv_settings()` (new) | no | **EXECUTE** | no | EXECUTE |
| `public.platform_settings` | — | nothing (unchanged) | 3 value columns (unchanged) | SELECT (unchanged) |
| every other object | unchanged | unchanged | unchanged | unchanged |

### Options considered for the TV poll interval (owner asked for a comparison; (i) adopted)
| Option | How | Cost | Verdict |
|---|---|---|---|
| (i) `tv_settings()` definer, anon EXECUTE | one more anon RPC, read at start / visible / 10 min | one tiny function; joins the anon allow-list in 0009; no 05 test touched beyond what (b) needs | **Adopted** |
| (ii) interval as a column of `tv_board` | 6th result column | changes a 05 signature and result: 0038 l.400–402 (exact column list) and its privacy guard; 0037 l.417–424 attributes stay but the result string changes; repeats the value 200 times per response; mixes config into data | Rejected |
| (iii) build-time or server-rendered value | HTML carries the interval | build time: a change needs a redeploy (breaks D-59 "no redeploy"). Server time: Vercel needs a DB read path (service key or the same anon function), and the value only refreshes on reload | Rejected |
| (iv) ignore the setting on the TV | fixed 2000 ms | no DB change for settings; D-59's TV setting becomes dead until 08 | Rejected |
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
- `fetch` options (exact): `{ method: 'POST', headers: { apikey, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ p_center_slug: slug }), signal, cache: 'no-store', credentials: 'omit' }`. No `mode` (the default `cors` applies), no `keepalive`, no `referrerPolicy` (the page's default sends the origin only).
- No `Authorization`, no `Prefer`, no cookie. The gateway runs the call as anon when only `apikey` is sent [Certain in effect: the 05 anon smoke tests send only `apikey` and reach PostgREST as anon (42501), smoke.spec.ts l.111–131]. This works for legacy anon JWT keys and for `sb_publishable_…` keys [Likely]. CI's local stack may hand out either (`ANON_KEY:-$PUBLISHABLE_KEY`, ci.yml l.229). Never put a publishable key in `Authorization`.
- **Why no supabase-js (decided):** `@supabase/supabase-js` is already a dependency, so it would add no dependency. But in the browser it starts an Auth client with storage and timers, adds an `Authorization: Bearer <key>` header on legacy keys (which AC-5 forbids), and hides the `fetch` options the poller must pin (`signal`, `cache`, `credentials`). Plain `fetch` is ≈ 20 lines and is exactly testable.
- **200:** a JSON array, ≤ 200 items, open rows first (05 order). Each item is exactly `{"token_no": <int 1–9999>, "kind": "tea"|"shake", "state": "<order_state>"}`. The body is `[]` for an unknown, malformed or inactive slug.
- **Client validation (`parseRows`):** the parsed body must be an array, else the read failed. An item is kept when `token_no` is an integer 1–9999 and `kind` is `tea` or `shake`. A `state` that is not a string becomes `''`, which renders as "unknown" (UX-AC-6). Items failing these checks are dropped.
- **Errors** (all → failed read, no backoff): 401/42501 (grant missing), 404/`PGRST202` (function not in cache), 5xx, a rejected `fetch` (network, CORS or TLS failure), a timeout (abort), a body that fails `res.json()` or `parseRows`.

### API: settings read (exact)
```
POST {NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/tv_settings
apikey: {NEXT_PUBLIC_SUPABASE_ANON_KEY}
Content-Type: application/json
Accept: application/json

{}
```
- `fetch` options: as the board read, with `body: '{}'`.
- **200:** one JSON integer, e.g. `2000` (PostgREST returns a scalar function's value bare) [Certain: PostgREST behaviour for scalar returns]. The interval becomes `normalizePollInterval(<parsed value>)`. Any other outcome (non-200, rejected `fetch`, timeout, `res.json()` failure) is a failed settings read, and the interval is unchanged (FR-4).

### Probe P1 (first plan step; trivial, no product code, no test; Claude on hosted dev, read-only)
**What is run.** Two commands with the public dev anon key (the value of `vars.SUPABASE_ANON_KEY`, i.e. what the web build ships; no service key, no sign-in). `$SUPABASE_URL` = `https://ywubiirafqprhipoihak.supabase.co`.
1. Preflight, as the TV's browser would send it from the dev web origin:
   `curl -si -X OPTIONS "$SUPABASE_URL/rest/v1/rpc/tv_board?select=token_no,kind,state" -H 'Origin: https://wellnesspass-dev.vercel.app' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: apikey,content-type'`
2. The real POST from that origin:
   `curl -si -X POST "$SUPABASE_URL/rest/v1/rpc/tv_board?select=token_no,kind,state" -H 'Origin: https://wellnesspass-dev.vercel.app' -H "apikey: $ANON" -H 'Content-Type: application/json' -H 'Accept: application/json' -d '{"p_center_slug":"zz-probe-06"}'`

**What is recorded in the plan:**
- the preflight status;
- `Access-Control-Allow-Origin` (expect `*` or the echoed origin);
- `Access-Control-Allow-Methods` (must include POST);
- `Access-Control-Allow-Headers` (must include `apikey` and `content-type`, or be `*`);
- `Access-Control-Max-Age` (present or not, value);
- the POST's status, body `code`, `Access-Control-Allow-Origin` and `Cache-Control`.

No data is written. The slug is a valid-format unknown one.

**What P1 can prove before merge.** Until the migration is pushed at merge, dev has no anon EXECUTE on `tv_board` and no `tv_settings` [Certain]. The POST is therefore refused (expected 401 with `code` 42501). The gateway answers the preflight before PostgREST, and the 42501 comes from PostgREST behind the same gateway. So before merge P1 proves:
- that the gateway allows this origin, method and these headers;
- whether preflights are cached (Max-Age);
- that an error answer still carries the CORS header, so the browser sees a failed read and not an opaque network error. Either way it is a failed read.

It cannot prove:
- a 200 answer, its body shape or its headers;
- that the schema cache reloads with the grant;
- the real read latency from India.

Those are proven after merge: by the first hosted run of `tv-real.spec.ts`/smoke on dev, by T15 on the first nightly, and by the real TV (AC-17, UX-AC-30).

**What changes the design (stop and return to the architect):**
- `Access-Control-Allow-Headers` lacks `apikey` or `content-type` (and is not `*`);
- `Access-Control-Allow-Origin` neither is `*` nor echoes the origin;
- the preflight is not 2xx;
- `Access-Control-Allow-Methods` lacks POST.

Any of these means a browser cannot make this call. The candidate redesigns (a GET form, or a same-origin proxy through a Vercel route) each need their own probe and an owner look at egress and caching.

**What does not change the design:**
- no `Max-Age`: the egress estimate already uses the worst case; record it;
- no CORS header on the 401 answer: the result is the same failed read;
- any `Cache-Control` value on the POST: POST is not cached.

**P2 (after merge, on the first dev deploy; record only):** open `/tv/<a dev slug>` in a browser with the bypass and check that the board request carries only `apikey`, `content-type` and `accept` beyond the browser's own headers (no `sentry-trace`/`baggage`, see Security → Sentry). P2 is a release-evidence item, not a plan step that blocks the build.

### File layout (complete; nothing else changes in source)
| File | Change | Why | Owner |
|---|---|---|---|
| `supabase/migrations/20261211000002_tv_anon_read.sql` | new | anon read path (SQL above, verbatim) | builder |
| `supabase/migrations/down/20261211000002_tv_anon_read.down.sql` | new | rollback (SQL above, verbatim) | builder |
| `apps/web/app/tv/[center]/page.tsx` | changed | slug check + `notFound()`, metadata, CSS, `<noscript>`, watchdog, `TvBoard` props | builder |
| `apps/web/app/tv/[center]/tv-board.tsx` | new | `'use client'` board: poller, 1 s tick, render, `data-state` | builder |
| `apps/web/app/tv/[center]/clock.tsx` | changed | presentational, `nowMs` prop, no own timer, no `toLocaleTimeString` | builder |
| `apps/web/lib/tv-board-logic.ts` | new | pure logic + poller (no React) | builder |
| `apps/web/lib/tv-labels.ts` | new | copy (UX §4), state → label/icon, rows constant, CSS, watchdog text | builder (copy and CSS from "UX flows & screens" §2, §4) |
| `.github/workflows/ci.yml` | changed | one 06 downs step + its cron re-disable step + one JUnit line (above) | builder (single step) |

**Deleted:** none. **Unchanged** (listed because variant E changed them): `apps/web/package.json`, `apps/web/tsconfig.json`, `eslint.config.mjs`, `apps/web/next.config.ts`, `apps/web/proxy.ts`, `apps/web/app/layout.tsx`, `apps/web/app/globals.css`, `apps/web/sentry.shared.ts`, `apps/web/instrumentation-client.ts`. No `apps/web/public/` directory is created. Local React components (column, row, status icon, panel, connection line) live **inside `tv-board.tsx`** and are not exported. No other new file.

**Tests (tester-owned paths):**
- new: `apps/web/lib/tv-board-logic.test.ts`, `apps/web/lib/tv-labels.test.ts`;
- `apps/web/e2e/tv.spec.ts` (replaced, O-11);
- new e2e: `apps/web/e2e/tv-board.spec.ts`, `apps/web/e2e/tv-real.spec.ts`, `apps/web/e2e/tv-visibility.spec.ts` (AC-12), `apps/web/e2e/tv-protection.spec.ts`;
- `apps/web/e2e/smoke.spec.ts` (tv_board half changed, O-11; new rows);
- `supabase/tests/0040_tv_anon_06.test.sql`, plus the changes in `0009`/`0030`/`0037` (approved, owner decision 3);
- `scripts/tests/volume-timing.test.sh` (T15, T16) and `scripts/tests/seed-volume-guard.test.ts` (appends);
- `supabase/tests/migrations/06_down.test.sh`;
- `scripts/tests/regression-wiring.test.sh` (#12 count + two new cases).

Vitest collects only `apps/web/lib/**/*.test.ts` (node environment) [Certain: vitest.config.ts], so the logic tests live next to the logic.

**Android fingerprint, re-verified for this list** [Certain: `INPUTS` in `scripts/ci/android-e2e-fingerprint.sh` = `apps/mobile packages package.json pnpm-lock.yaml pnpm-workspace.yaml .nvmrc .npmrc tsconfig.base.json patches .github/workflows/android-e2e.yml scripts/ci/android-e2e-fingerprint.sh`; `package.json` there is the root file only, because git pathspecs are relative to the repo root]. Every path above is under `supabase/`, `apps/web/`, `scripts/tests/` or is `.github/workflows/ci.yml`; none is an input. No dependency changes anywhere, and `apps/web/package.json` is not edited (not even its scripts), so `pnpm-lock.yaml` is unchanged. No `@wp/domain` change: every import below already exists.

### `@wp/domain` imports (verified in `packages/domain/src`, unchanged)
| Export | Signature / value | File |
|---|---|---|
| `isValidCenterSlug` | `(s: string) => boolean` (3–40 chars, `^[a-z0-9]+(-[a-z0-9]+)*$`, not in `RESERVED_SLUGS` = demo, admin, api, console, login, tv, new) | `slug.ts` l.7 |
| `formatToken` | `(n: number) => string`; integer 1–9999, else **throws** `RangeError` | `checkin.ts` l.27 |
| `normalizePollInterval` | `(n: unknown) => number`; integer 1000–30000 kept, else 2000 | `queue.ts` l.42 |
| `pollIsStale` | `(lastOkAtMs: number, nowMs: number, intervalMs: number) => boolean`; `now − lastOk > 2 × interval` | `queue.ts` l.49 |
| `DEFAULT_POLL_INTERVAL_MS` | `2_000` | `queue.ts` l.37 |
| `SETTINGS_REFRESH_MS` | `600_000` | `queue.ts` l.54 |

`formatToken` throws, so it is called only on rows that `parseRows` accepted (integer 1–9999). `transpilePackages: ['@wp/domain']` is already set [Certain: next.config.ts].

### Environment variables (verified; no new variable)
- `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`: read in `page.tsx` on the server and passed as props. Next inlines `NEXT_PUBLIC_*` at build time [Likely]. Hosted builds get them in deploy.yml l.76–77. CI's e2e job builds after exporting the local stack's values (ci.yml l.228–229, then `pnpm --filter @wp/web build`). CI's `build` job uses placeholders (l.105–106), which is fine because nothing runs there.
- `NEXT_PUBLIC_WP_RELEASE` is **not** used by 06 (it served FR-8 only).

### `apps/web/app/tv/[center]/page.tsx` (server component)
```tsx
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isValidCenterSlug } from '@wp/domain';
import { TV_COPY, TV_CSS, TV_NOSCRIPT_CSS, TV_WATCHDOG_JS } from '@/lib/tv-labels';
import { TvBoard } from './tv-board';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: TV_COPY.title, robots: { index: false, follow: false } };
export default async function TvPage({ params }: { params: Promise<{ center: string }> }): Promise<React.JSX.Element>;
```
In this order:
1. `const { center } = await params; if (!isValidCenterSlug(center)) notFound();`
2. `const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;` If either is empty, `throw new Error('TV board is not configured')`. That gives a 500 with Next's error page, the text is fixed and no env value is echoed.
3. Return a fragment with, in this order:
   - `<style dangerouslySetInnerHTML={{ __html: TV_CSS }} />`;
   - `<TvBoard slug={center} restUrl={url.replace(/\/+$/, '') + '/rest/v1'} apikey={key} serverNow={new Date().toISOString()} />`;
   - `<noscript>` holding `<style dangerouslySetInnerHTML={{ __html: TV_NOSCRIPT_CSS }} />` and the static fallback block (`data-testid="tv-fallback"`, the three `TV_COPY.fallback*` lines);
   - `<script dangerouslySetInnerHTML={{ __html: TV_WATCHDOG_JS }} />`.
- No database call, no `cookies()`, no `headers()`, no Sentry call with the slug. `proxy.ts` does not run here (its matcher is `/console/:path*`) [Certain].
- The root layout stays (`<html lang="en">`, `globals.css`). `TV_CSS` is unlayered, so it wins over Tailwind's layered preflight without `!important` [Likely: cascade layers rule; UX §3].
- The inline `<script>` runs when the HTML is parsed, so its 20 s count starts at load, before and independent of Next's chunks. React does not run it again on hydration [Likely: React 19 does not execute hydrated inline scripts]. UX-AC-26 proves the behaviour in Chromium.

### `apps/web/app/tv/[center]/tv-board.tsx` (`'use client'`)
```tsx
'use client';
declare global { interface Window { WpTvBoardStarted?: boolean } }
export type TvBoardProps = { slug: string; restUrl: string; apikey: string; serverNow: string };
export function TvBoard(props: TvBoardProps): React.JSX.Element;
```
- **Copy** comes from importing `tv-labels.ts` directly (a plain module, bundled into the client), not from props. The props stay four short values, and the RSC payload carries no copy twice.
- **Mount effect** (one `useEffect`, deps `[slug, restUrl, apikey, serverNow]`; equivalent to running once, because the props are fixed per page load and never change while the page is open), in this order:
  1. `window.WpTvBoardStarted = true`;
  2. `offsetRef.current = clockOffsetMs(serverNow, Date.now())`;
  3. create the poller: `createPoller({ restUrl, apikey, slug }, { now: () => Date.now(), setTimeout: (f, ms) => window.setTimeout(f, ms), clearTimeout: (h) => window.clearTimeout(h as number), fetch: (u, i) => window.fetch(u, i), isHidden: () => document.hidden === true }, onSnapshot)`, where `onSnapshot` stores the snapshot in state;
  4. `poller.start()`;
  5. `document.addEventListener('visibilitychange', h)` with `h = () => { if (document.hidden !== true) { poller.onVisible(); tick(); } }` (the view is recomputed at once on return, so a board whose last good read is older than 2 × interval shows stale without waiting for the next 1 s tick, UX S11; polling is unchanged, AC-7);
  6. `window.addEventListener('online', () => poller.onOnline())`;
  7. start the UI tick `window.setInterval(tick, 1000)` and call `tick()` once at once.

  Cleanup stops the poller, removes both listeners and clears the interval. `fetch` is wrapped in an arrow on purpose, because an unbound `window.fetch` throws "Illegal invocation".
- **UI tick:** `tick()` computes `t = Date.now()` and `next = { ...displayState(snapshot, t), nowMs: t + offset }` and calls `setView(next)` only if `state`, `connection` or `istTime(next.nowMs, false)` differs from the current view (so the 1 s tick causes no React commit while the shown text is unchanged). A new snapshot (good or failed read) recomputes `view` at once in the same way. Before the first tick, `view` is `{ state: 'starting', connection: 'connecting', nowMs: null }`, so the client's first render equals the server HTML.
- **`data-state`:** the root is `<main id="tv-board" data-testid="tv-board" data-state={view.state} suppressHydrationWarning>`. One `useEffect` on `[view.state]` (which also runs on mount) does `rootRef.current?.setAttribute('data-state', view.state)`. This repairs the watchdog's `fallback` on a late start, because React does not patch attributes it believes unchanged. The value is never `fallback`. `suppressHydrationWarning` covers the case where the watchdog changed the attribute before hydration. **Decision (answers the designer's §5a point):** `TvBoard` writes the attribute itself in this effect.
- **Render** (all inside `main`):
  - header: eyebrow, h1, and `<Clock nowMs={view.nowMs} />` (server-corrected time, `null` before the first tick);
  - for `state` `live`: both columns from `buildColumns(snapshot.rows ?? [], TV_ROWS_PER_COLUMN)`, with rows, `tv-empty-*` when a column has 0 rows, and `tv-overflow-*` always present (empty text when `more` is 0);
  - for `starting`: the starting panel and no rows, empty lines or overflow lines;
  - for `stale`: the stale panel and none of them;
  - the hidden fallback block (`data-testid="tv-fallback"`, shown only by CSS under `[data-state="fallback"]`);
  - the connection line from `tvConnectionText(view.connection, snapshot.lastOkAt === null ? null : istTime(snapshot.lastOkAt + offset, true))`.

  Row markup and test ids are exactly as UX §8. The icons are inline SVG JSX per UX §2e, with `aria-hidden="true"` and `focusable="false"`.
- No `console` output, no `aria-live`, no focusable element (UX §6).

### `apps/web/app/tv/[center]/clock.tsx` (changed)
```tsx
'use client';
export function Clock({ nowMs }: { nowMs: number | null }): React.JSX.Element;
// <p data-testid="tv-clock" className="tv-clock">{nowMs === null ? TV_COPY.clockPlaceholder : istTime(nowMs, false)}</p>
```
The 10 s `setInterval`, `new Date()`, `toLocaleTimeString` and the `text-5xl`/`tabular-nums` utility classes are removed. Tabular figures come from `TV_CSS`.

### `apps/web/lib/tv-board-logic.ts` (pure; imports only from `@wp/domain`; no React, no DOM globals)
```ts
export type TvKind = 'tea' | 'shake';
export type TvRow = { token: number; kind: TvKind; state: string };
export type TvColumn = { rows: TvRow[]; more: number };
export type TvColumns = { tea: TvColumn; shake: TvColumn };
export type TvDisplayState = 'starting' | 'live' | 'stale';
export type TvConnection = 'connecting' | 'live' | 'reconnecting' | 'reconnectingNoTime';
export type TvPollSnapshot = {
  startedAt: number;            // env.now() at start()
  intervalMs: number;           // current board interval
  lastOkAt: number | null;      // env.now() when the last good board read was accepted
  lastAttemptFailed: boolean;   // the latest finished board read failed
  rows: TvRow[] | null;         // rows of the last good board read (never merged with older reads)
};
export type TvPollConfig = { restUrl: string; apikey: string; slug: string };
export type TvPollEnv = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  fetch(url: string, init: RequestInit): Promise<Response>;
  isHidden(): boolean;
};
export type TvPoller = { start(): void; stop(): void; onVisible(): void; onOnline(): void; snapshot(): TvPollSnapshot };

export const TV_BOARD_SELECT = 'token_no,kind,state';
export function requestTimeoutMs(intervalMs: number): number;                 // min(10000, max(3000, intervalMs))
export function istTime(epochMs: number, withSeconds: boolean): string;      // 'HH:MM' | 'HH:MM:SS', (epochMs + 19_800_000) mod day, zero-padded, 24 h
export function clockOffsetMs(serverNowIso: string, deviceNowMs: number): number; // Date.parse(serverNowIso) − deviceNowMs; NaN → 0
export function parseRows(body: unknown): TvRow[] | null;                    // rules under "API: board read"
export function buildColumns(rows: readonly TvRow[], rowsPerColumn: number): TvColumns;
export function displayState(s: TvPollSnapshot, nowMs: number): { state: TvDisplayState; connection: TvConnection };
export function boardRequest(cfg: TvPollConfig, signal: AbortSignal): { url: string; init: RequestInit };
export function settingsRequest(cfg: TvPollConfig, signal: AbortSignal): { url: string; init: RequestInit };
export function createPoller(cfg: TvPollConfig, env: TvPollEnv, onChange: (s: TvPollSnapshot) => void): TvPoller;
```
- **`buildColumns`:**
  1. Split the rows by `kind`, keeping the returned order.
  2. Tea only: stable-move every row with `state === 'served'` before all other tea rows. Shake is unchanged.
  3. Each column shows the first `rowsPerColumn` rows.
  4. `more` = the hidden rows of that column whose state is `queued` or `preparing`.

  This is exactly UX §5 "Row order" and UX-AC-31/32.
- **`displayState`** (`i = s.intervalMs`). The state machine maps to UX §5 as follows; `fallback` is never produced here, only the watchdog sets it.

  | Condition (first match) | `state` | `connection` | UX |
  |---|---|---|---|
  | `lastOkAt === null` and `now − startedAt > 2i` | `stale` | `reconnectingNoTime` | S7 (never a good read) |
  | `lastOkAt === null` and `lastAttemptFailed` | `starting` | `reconnectingNoTime` | S1 after a failed read (C-8) |
  | `lastOkAt === null` | `starting` | `connecting` | S1 |
  | `pollIsStale(lastOkAt, now, i)` | `stale` | `reconnecting` | S7 |
  | `lastAttemptFailed` | `live` | `reconnecting` | S6 (rows of the last good read stay) |
  | otherwise | `live` | `live` | S2–S5, S8 |
- **`createPoller`** (internal: `boardCtl`, `boardStart`, `boardTimer`, `settingsCtl`, `settingsTimer`, `stopped`):
  - `start()`: set `startedAt = now()`, `intervalMs = DEFAULT_POLL_INTERVAL_MS`, then `readSettings()`, `readBoard()`, and `settingsTimer = setTimeout(refresh, SETTINGS_REFRESH_MS)`. `refresh` calls `readSettings()` and re-arms itself with `SETTINGS_REFRESH_MS`.
  - `readBoard()`: returns at once if `stopped`, `boardCtl !== null` or `isHidden()`. Otherwise:
    1. Clear `boardTimer` and set `boardStart = now()`.
    2. Create a new `AbortController` and start a timer of `requestTimeoutMs(intervalMs)` that calls `abort()`.
    3. Call `env.fetch(...boardRequest(cfg, signal))`.
    4. On `res.status === 200`, await `res.json()` and run `parseRows`. If that gives an array, set `lastOkAt = now()`, `rows = <it>`, `lastAttemptFailed = false`.
    5. Every other outcome (non-200, rejection, abort, JSON or parse failure) sets `lastAttemptFailed = true` and leaves `lastOkAt` and `rows` unchanged.
    6. In `finally`: clear the abort timer, set `boardCtl = null`, call `onChange(snapshot())`, then `scheduleBoard()`.
  - `scheduleBoard()`: unless `stopped`, `boardTimer = setTimeout(readBoard, max(0, boardStart + intervalMs − now()))`. A timer that fires while the page is hidden does nothing (`readBoard` returns), so polling pauses until `onVisible()`.
  - `readSettings()`: returns at once if `stopped`, `settingsCtl !== null` or `isHidden()`. It uses its own `AbortController` and a timer of `requestTimeoutMs(intervalMs)`. On 200 with JSON parsed, `intervalMs = normalizePollInterval(value)`; otherwise it changes nothing. In `finally`, `onChange(snapshot())`.
  - `onVisible()`: `readBoard()` then `readSettings()` (each a no-op if one of its kind is in flight).
  - `onOnline()`: `readBoard()`.
  - `stop()`: `stopped = true`, abort both controllers, clear every timer, no `onChange` after that.
  - The poller never reads `navigator.onLine`, never backs off, and never keeps or merges rows from an older read.

### `apps/web/lib/tv-labels.ts`
```ts
import type { TvConnection, TvKind } from './tv-board-logic';
export const TV_ROWS_PER_COLUMN = 6;          // owner 11 Dec; 5 only if UX-AC-30 fails (with the 10vh token size in TV_CSS)
export const TV_START_WATCHDOG_MS = 20_000;
export const TV_SERVED_TEA_LABEL = 'Ready – please collect';   // the one A3 constant; U+2013 EN DASH, one space each side
export const TV_COPY: {
  readonly title: 'Token board · Wellness Pass'; readonly eyebrow: 'Wellness Pass'; readonly heading: 'Token board';
  readonly columnTea: 'Tea'; readonly columnShake: 'Shake';
  readonly stateQueued: 'Waiting'; readonly statePreparing: 'Preparing';
  readonly stateServedTea: typeof TV_SERVED_TEA_LABEL; readonly stateServedShake: 'Served'; readonly stateUnknown: 'Ask at the counter';
  readonly srPrefix: 'Token '; readonly empty: 'No tokens waiting';
  readonly connConnecting: 'Connecting…'; readonly connReconnectingNoTime: 'Reconnecting…';
  readonly panelStartingTitle: string; readonly panelStartingBody: string;
  readonly panelStaleTitle: string; readonly panelStaleBody: string; readonly panelStaleHelp: string;
  readonly fallbackTitle: string; readonly fallbackBody: string; readonly fallbackStaff: string;
  readonly clockPlaceholder: '--:--';
};                                              // every value verbatim from "UX flows & screens" §4
export type TvIcon = 'queued' | 'preparing' | 'served' | 'unknown';
export function tvStateDisplay(kind: TvKind, state: string): { label: string; icon: TvIcon };
  // queued → Waiting/queued; preparing → Preparing/preparing; served → tea TV_SERVED_TEA_LABEL / shake 'Served', icon served;
  // anything else → 'Ask at the counter' / unknown
export function tvOverflowText(n: number): string;                                  // `+${n} more waiting`
export function tvConnectionText(c: TvConnection, lastOkIst: string | null): string;
  // connecting → 'Connecting…'; live → `Live · updated ${t}`; reconnecting → `Reconnecting… · last updated ${t}`
  // (t = lastOkIst; if null, 'Reconnecting…'); reconnectingNoTime → 'Reconnecting…'
export const TV_CSS: string;            // all board CSS, plain and unlayered, per UX §2, §3, §5a, §5c (px then vh)
export const TV_NOSCRIPT_CSS: string;   // hides the starting panel, the column sections and the connection line
export const TV_WATCHDOG_JS: string;    // exactly the text below
```
- `TV_WATCHDOG_JS` is exactly `'(function(){setTimeout(function(){if(window.WpTvBoardStarted!==true){var b=document.getElementById("tv-board");if(b){b.setAttribute("data-state","fallback");}}},' + TV_START_WATCHDOG_MS + ');})();'`. It is ES3 (no `const`, arrow, `classList` or `dataset`), and it only changes the attribute; `TV_CSS` rules keyed on `[data-state="fallback"]` do the rest (UX §5a).
- The dash: the technical sections, the constant and the tests use one character, U+2013, written in source as `–` so no editor or font can change it. The owner-decisions block above quotes the gate summary's em dash; the owner's own words (intent O-6) and the designer's §4 use the en dash, and the orchestrator confirmed U+2013 for this pass. A change is a one-constant edit plus the test strings.
- **No** `TvServedWording`, wording switch, `TV_PIXEL_SHIFT` or `TV_RELOAD` (owner decisions 2 and 5).

## Existing code affected
- `apps/web/app/tv/[center]/page.tsx` and `clock.tsx` are changed (not deleted). Their only test is `e2e/tv.spec.ts`, which owner ruling O-11 replaces.
- From now on `/tv/demo` returns 404: `demo` is a reserved slug [Certain: `RESERVED_SLUGS`, centers CHECK]. Only the replaced `tv.spec.ts` used it.
- The TV page keeps the root layout and `globals.css`; its own CSS is unlayered and prefixed `tv-` (UX §3).
- Client-side Sentry runs on the TV page as on every page (see Security → Sentry). An uncaught client error is reported (scrubbed) when a DSN is set.
- `.github/workflows/ci.yml`: the db-job steps above.
- No change to `proxy.ts`, `next.config.ts`, `@wp/domain`, Edge Functions, the mobile app, `apps/web/package.json`, the tsconfig or eslint files.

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
- **UX-AC-26 Fallback when the board does not start.** Given JS enabled but every script request under `/_next/static/` aborted (`page.route`; Next's client chunks are content-hashed and not grouped by route, so all of Next's client JavaScript is blocked; the inline watchdog still runs; variant R), then at load + 19 s `tv-panel-starting` is visible and no `tv-fallback` is visible; when load + 20 s has passed (checked within 1 s), then `tv-board` has `data-state="fallback"`, a `tv-fallback` is visible with the three UX-AC-25 lines, `tv-panel-starting` and `tv-connection` are not visible, and there are no token rows. Given the chunks load normally, then no `tv-fallback` is visible at any time after the board starts.
- **UX-AC-26b Late start takes over.** Given every script request under `/_next/static/` held until the page clock has passed load + 25 s and then served, and good reads mocked, when the board starts (after the fallback has shown), then within 2 × interval + 1 s no `tv-fallback` is visible, `data-state` is `live` and the mocked rows show.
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
Tester, 11 Dec 2026, synced to variant R and the owner decisions of 11 Dec 13:53; aligned with the plan's architect review (point 2: down SQL in M1; A-4 sweep rules; A-6/R-3) in the plan annotation pass. No test is written yet. Every test below is written red before its step's code (D-44 fast lane). Terms: "PR" = PR CI on the ephemeral stack (`next build` + `next start`, Turbopack). "Hosted" = `regression.yml` against dev (nightly) or staging (release). "Mocked" = Playwright `page.route` answers the two Supabase calls, so the test needs no data and runs on every target. "Real stack" = service key needed, so local and hosted dev only. "Prod" = in `--grep @smoke --no-deps` (read-only, no sign-in, no service key).

### 1. AC → test map
| AC | Type | File | PR | Hosted | Prod |
|---|---|---|---|---|---|
| AC-1 Grants + anon catalog sweep | pgTAP | `supabase/tests/0040_tv_anon_06.test.sql`; changes #1, #2 | yes | no (DB) | no |
| AC-2 Anon behaviour | pgTAP + Playwright API | 0040; change #3; change #4 (`smoke.spec.ts`) | yes | yes | smoke rows |
| AC-3 Server HTML | Playwright raw GET + Vitest on constants | `apps/web/e2e/tv.spec.ts` (replaced, `@smoke`); `apps/web/lib/tv-labels.test.ts` | yes | yes | yes |
| AC-4 Headers | Playwright raw GET | `tv.spec.ts` `@smoke` | yes | yes | yes |
| AC-4b Invalid / reserved slug → 404 | Playwright | `tv.spec.ts` `@smoke` (with UX-AC-33) | yes | yes | yes |
| AC-5 Poll request | Vitest + Playwright mocked | `apps/web/lib/tv-board-logic.test.ts`; `apps/web/e2e/tv-board.spec.ts` | yes | yes | no |
| AC-5b Settings | Vitest (injected env, fake timers) | `tv-board-logic.test.ts` | yes | — | — |
| AC-6 One in flight, cadence | Vitest | `tv-board-logic.test.ts` | yes | — | — |
| AC-7 Hidden | Vitest + Playwright mocked | `tv-board-logic.test.ts`; `tv-board.spec.ts` (with UX-AC-16) | yes | yes | no |
| AC-8 Offline flag ignored | Vitest | `tv-board-logic.test.ts` | yes | — | — |
| AC-9 Errors, no backoff | Vitest | `tv-board-logic.test.ts` | yes | — | — |
| AC-10, AC-11 | withdrawn (variant E) | no test | — | — | — |
| AC-12 CI visibility | Playwright real stack, real clock | `apps/web/e2e/tv-visibility.spec.ts` | yes | skip (localhost only) | no |
| AC-13 Privacy on the wire | Playwright real stack | `apps/web/e2e/tv-real.spec.ts` | yes | dev | no |
| AC-14 Vercel protection | Playwright API, fresh context | `apps/web/e2e/tv-protection.spec.ts` `@smoke` | "open" | dev/staging "protected" | "open" |
| AC-15 T15/T16 | timing gate + stub guards | (append) `scripts/tests/volume-timing.test.sh`; (append) `scripts/tests/seed-volume-guard.test.ts` | stubs + self-test | dev nightly | no |
| AC-16 Isolation (anon) | pgTAP | change #3 (0030 part 6, additive cells) | yes | no | no |
| AC-17 Staging TV stopwatch | manual, release gate | `sdlc/releases/R1/` | — | release | — |
| AC-18 Down migration | shell on ephemeral stack | `supabase/tests/migrations/06_down.test.sh` | yes (`db`) | no | no |
| AC-19 Down test wiring | shell | `scripts/tests/regression-wiring.test.sh` (change #6 + 2 new cases) | yes (`unit`) | — | — |
| UX-AC-1 Title, lang | Playwright, real page, unknown valid slug | `tv.spec.ts` `@smoke` | yes | yes | yes |
| UX-AC-2 Header, minute flip | Playwright, real page + mocked minute flip | `tv.spec.ts` `@smoke`; `tv-board.spec.ts` (flip) | yes | yes | header only |
| UX-AC-2b Clock corrected | Playwright mocked + `page.clock` −3 h; Vitest `clockOffsetMs` | `tv-board.spec.ts`; `tv-board-logic.test.ts` | yes | yes | no |
| UX-AC-3, 3b Starting | Playwright mocked (held / 500) + `page.clock` | `tv-board.spec.ts` | yes | yes | no |
| UX-AC-4, 5, 6, 7 Rows, format, unknown, empty | Playwright mocked | `tv-board.spec.ts` | yes | yes | no |
| UX-AC-8 No oracle | Playwright real stack | `tv-real.spec.ts` | yes | dev | no |
| UX-AC-9, 10, 11, 12 Overflow, served, order | Playwright mocked (+ Vitest `buildColumns` tables) | `tv-board.spec.ts`; `tv-board-logic.test.ts` | yes | yes | no |
| UX-AC-13, 14, 15, 16, 17 Freshness, hidden, connection line | Playwright mocked + `page.clock` | `tv-board.spec.ts` | yes | yes | no |
| UX-AC-18, 19, 20 Contrast, size, no scroll (2 viewports) | Playwright mocked | `tv-board.spec.ts` | yes | yes | no |
| UX-AC-21 No personal data | Playwright real stack; prod: regexes on an unknown slug | `tv-real.spec.ts`; `tv.spec.ts` `@smoke` (partial) | yes | dev | partial |
| UX-AC-22, 23, 24 No live region / focus, names, motion | Playwright mocked | `tv-board.spec.ts` | yes | yes | no |
| UX-AC-25 No-JS fallback | Playwright `javaScriptEnabled: false` | `tv.spec.ts` `@smoke` | yes | yes | yes |
| UX-AC-26, 26b Watchdog, late start | Playwright, Next scripts aborted / held (§5) + `page.clock` | `tv-board.spec.ts` | yes | yes | no |
| UX-AC-27 No tokens in server HTML | Playwright real stack raw GET; prod: raw GET of an unknown slug | `tv-real.spec.ts`; `tv.spec.ts` `@smoke` (partial) | yes | dev | partial |
| UX-AC-28 Narrow | Playwright mocked 390×844 | `tv-board.spec.ts` | yes | yes | no |
| UX-AC-29 | withdrawn (pixel shift cut) | no test | — | — | — |
| UX-AC-30 Real TV | manual, release gate | `sdlc/releases/R1/` | — | release | — |
| UX-AC-31, 32 Collect rows first, overflow with collect | Playwright mocked + Vitest `buildColumns` | `tv-board.spec.ts`; `tv-board-logic.test.ts` | yes | yes | no |
| UX-AC-33 Invalid slug 404 | Playwright | `tv.spec.ts` `@smoke` (with AC-4b) | yes | yes | yes |

**Live ACs: 54** (19 technical, 35 UX incl. UX-AC-2b, 3b, 26b; AC-10, AC-11, UX-AC-29 withdrawn). **By primary type:** pgTAP 3 (AC-1, 2, 16) · shell 2 (AC-18, 19) · Vitest 6 (AC-5, 5b, 6, 7, 8, 9) · Playwright mocked 27 (UX-AC-2b, 3, 3b, 4–7, 9–20, 22–24, 26, 26b, 28, 31, 32) · Playwright real page, no data 7 (AC-3, 4, 4b, UX-AC-1, 2, 25, 33) · Playwright real stack 5 (AC-12, 13, UX-AC-8, 21, 27) · Playwright protection 1 (AC-14) · timing gate 1 (AC-15) · manual 2 (AC-17, UX-AC-30). In the prod smoke: AC-2 rows, AC-3, AC-4, AC-4b, AC-14, UX-AC-1, 2, 25, 33, parts of UX-AC-21 and 27.

### 2. What each new file holds
- **0040** (pgTAP, one rolled-back transaction, `test-utils/isolation_prelude_05.psql` + `pg_temp.seed05()`, +91 90000 030xx). Anon = `set local role anon` + `request.jwt.claims` `{"role":"anon"}`. Every call goes through a null-safe wrapper (05 `q05` pattern), so before the migration each line is one not-ok, never a file abort. AC-1: attributes and ACL of `tv_settings()` and `tv_board(text)`; the **anon catalog sweep, exactly per architect review A-4 (plan.md)**:
  - (a) `has_table_privilege('anon', …)` for exactly the 7 AC-1 privileges (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER) only on `relkind in ('r','p','v','m','f')`; on `relkind = 'S'` additionally `has_sequence_privilege` USAGE / SELECT / UPDATE; indexes and composite types skipped; schemas `public` + `private`;
  - (b) columns: `has_column_privilege` on `attnum > 0 and not attisdropped` only (`profiles` keeps the dropped 02-M4 `app_role`);
  - (c) extension members excluded (`pg_depend deptype 'e'`, as 0009 l.68);
  - (d) non-vacuity: ≥ 24 relations swept in `public` (16 tables + 8 views today) and ≥ 1 sequence (`audit_events_id_seq`), else not ok;
  - (e) exactly the 7 privileges: **no `MAINTAIN`** (PG 17; anon probably holds it on `profiles`, pre-06, architect O-B). At most one non-gating `diag()` lists the relations where anon has MAINTAIN; it is never a test line;
  - (f) local-stack ACLs only; hosted default privileges stay covered by nightly (a) drift.

  The sweep is a **regression guard expected ok before and after M1** (M1 changes no relation privilege), not red evidence; the verifier records "ok before and after". If it is not ok on the red run for a pre-06 object, that line goes to the architect as a pre-existing finding (AC-1 note). "No new sequence" is proven by the verifier's byte-diff of M1 against the spec SQL (no `create sequence`, identity or `serial`) plus the sweep's sequence lines; no pgTAP line pins the sequence list (a later feature adding a sequence would otherwise have to change 0040). AC-2: guard first (owner: `tv_board('e2e-iso3-a')` ≥ 1 row; inactive C has an open order today); anon `tv_board('e2e-iso3-a')` = owner result (`array_agg(row(t.*)::text order by ordinality)`); `zz-none-06`, `BAD_`, `repeat('a', 10240)`, `e2e-iso3-%`, inactive `e2e-iso3-c` → 0 rows, no error; `tv_settings()` = 2000, then 3000 after the 0039-style owner update in the transaction; anon SELECT on the six relations → 42501 (guards, ok before and after); the 11 authenticated personas calling `tv_settings()` → 42501.
- **Module loading in both Vitest files** (05 precedent, `centers-query.test.ts` l.38–42): a non-literal specifier (`const LOGIC_MODULE: string = '@/lib/tv-board-logic'`), a local module type in the test, and a per-test `load()` = `(await import(/* @vite-ignore */ LOGIC_MODULE)) as LogicModule`. No literal `import('./tv-board-logic')` and no `import type` from the new modules: `tsconfig` includes `**/*.ts`, so a literal specifier would make `typecheck` **and `next build`** (hence `build` and `web e2e`) red with TS2307 for a reason that is not the step's.
- **`tv-labels.test.ts`** (Vitest, node). Every `TV_COPY` value equals the UX §4 text, typed in the test from the spec (never read from the module). `TV_SERVED_TEA_LABEL` char at index 6 is U+2013, one space each side (indices 5 and 7). `TV_ROWS_PER_COLUMN` = 6, `TV_START_WATCHDOG_MS` = 20000. `tvStateDisplay` table (2 kinds × queued/preparing/served/`''`/`'cancelled'`), `tvOverflowText(1)`/`(3)`, `tvConnectionText` for all four connections with and without a time. `TV_WATCHDOG_JS` equals the spec string exactly; it has no `=>`, `const`, `let`, `class`, `` ` ``, `classList`, `dataset`; `new vm.Script` compiles it; run in a `vm` context with a fake `setTimeout` and `document`, it sets `data-state="fallback"` only when `WpTvBoardStarted !== true` and only after 20000 ms. `TV_CSS`: no `@layer`, no `@import`, no `animation`/`transition` other than `none`/`0s`; every `vh` declaration has a `px` declaration of the same property just before it; it holds `[data-state="fallback"]` rules and the `@media (max-width: 639px), (orientation: portrait)` block; every class selector starts `tv-`. `TV_NOSCRIPT_CSS` classes start `tv-`.
- **`tv-board-logic.test.ts`** (Vitest, node, `vi.useFakeTimers()`; env = `{ now: () => Date.now(), setTimeout, clearTimeout, fetch: <double>, isHidden: () => hidden }`; the fetch double returns deferred `Response`s the test resolves, rejects or never settles). Covers `requestTimeoutMs` (999→3000, 2000→3000, 5000→5000, 30000→10000), `istTime` (00:00Z → `05:30`; 18:30Z → `00:00`; seconds; zero padding), `clockOffsetMs` (`'not a date'` → 0), `parseRows` (every rule under "API: board read"), `buildColumns` (UX-AC-9, 10, 12, 31, 32 (a)–(e) as tables), `displayState` (all six rows, boundaries 2i and 2i + 1), `boardRequest`/`settingsRequest` (exact URL and `init`, no `Authorization`, `Prefer`, `mode`, `keepalive`), and `createPoller`: AC-5b, AC-6 (held read → no second request for 60 s; next start = `max(t, start + interval)`; abort at `requestTimeoutMs`), AC-7, AC-8 (a `navigator` getter that counts reads stays at 0), AC-9, rows never merged with an older read, `stop()` → no `onChange` and no request after it.
- **`tv.spec.ts`** (replaced, every test `@smoke`, slug `zz-smoke-06`, no data, no mocks): AC-3, AC-4, AC-4b/UX-AC-33, UX-AC-1, UX-AC-2 (header, `data-state="live"` within 2 × 2000 + 1000 ms), UX-AC-25, prod-safe parts of UX-AC-21/27 (no `+91`, `\b[6-9]\d{9}\b`, UUID in the raw HTML; no `tv-row-`). Every old assertion is kept (change #5).
- **`tv-board.spec.ts`** (mocked; slug `e2e-center`; no request reaches Supabase): every mocked UX-AC, AC-5 (method, URL, body, headers on the POST), AC-7 page half.
- **`tv-real.spec.ts`** (real stack, `test.skip(!hasServiceKey())`): AC-13, UX-AC-8, UX-AC-21, UX-AC-27.
- **`tv-visibility.spec.ts`** (AC-12; skipped only when the resolved base URL is not localhost, i.e. `WP_BASE_URL` set to a hosted URL; PR CI leaves `WP_BASE_URL` unset and the config defaults to `http://localhost:3000`, so a "skip unless `WP_BASE_URL` is localhost" test would skip on every PR and never be red or green): after the `tv-board` guard, a guard reads anon `tv_settings()` = 2000 first. 2 check-ins at a throwaway center × 5 advances (tea → preparing → served → completed (tea row leaves, shake row joins) → shake preparing → served) = 10 samples, each at a random 0–2000 ms offset. An init-script MutationObserver records `Date.now()` for each expected DOM change; delay = DOM time − Node time when `postQueueAction` answered (same host clock). Every sample is printed; gate max ≤ 3000 ms.
- **`tv-protection.spec.ts`** as under Security → Vercel protection: `request.newContext({ storageState: { cookies: [], origins: [] }, maxRedirects: 0 })`; the bypass header only on the dev/staging second request; the secret is never printed or put in a message. "Local" = the resolved base URL is localhost (`WP_BASE_URL` unset in PR CI); the branch is chosen from `TARGET` and that URL, never from the response. On the "open" branch (PR, prod) the first assertion is the raw-GET guard (`'06 TV board not built'`); on the "protected" branch it is the refusal, which no PR run reaches.
- **`06_down.test.sh`** exactly as "Data model changes → Down test", with the 05 helpers, guard first, cleanup trap.

### 3. Existing tests that must change
None is a deletion. Each change keeps every other assertion and pins the new state exactly.

| # | File:line | Current | Proposed (exact) | Why not a weakening | Ruling |
|---|---|---|---|---|---|
| 1 | `supabase/tests/0009_grants_02.test.sql:65–72` (section count, `plan(67)` → `plan(68)`) | no public definer has EXECUTE for PUBLIC, anon or authenticated | (a) same `is_empty` for PUBLIC and authenticated; (b) `is(<sorted array of public definers with anon EXECUTE>, array['public.tv_board(text)', 'public.tv_settings()'])` | PUBLIC/authenticated still none; anon goes from none to an exact set, so a third function, a missing one or an overload fails | **approved** (owner 11 Dec 13:53, decision 3) |
| 2 | `supabase/tests/0037_grants_05.test.sql:410–416` (header l.38–40) | `tv_board`: EXECUTE service_role only | EXECUTE service_role and anon; none for PUBLIC, authenticated; l.417–424 unchanged | the anon flip is the design and is pinned exactly by #1 | **approved** (decision 3) |
| 3 | `supabase/tests/0030_isolation_05.test.sql:656–684` (header l.33–36, plan count) | 12 personas incl. anon → 42501 | 11 authenticated → 42501 (unchanged); anon = owner rows, with an owner non-vacuity guard; plus AC-16 cells (anon A vs B). **Tokens are per center per day: in `seed05()` both A and B show tokens 1 and 2 today** (A: tea 1 preparing, shake 2 queued; B: tea 1 and tea 2 queued), so "none of A's tokens" is checked as A's `(token_no, kind, state)` rows, never as token numbers (a number check would be red after M1 by construction); a new owner guard asserts the A and B row sets are each non-empty and disjoint. A wrapper error counts as not ok, never as "no overlap" | a row-exact check is stronger than a status; the guard fails on an empty prelude | **approved** (decision 3) |
| 4 | `apps/web/e2e/smoke.spec.ts:177–213` | anon `tv_board` and `admin_set_platform_settings` → refused | split: (i) `admin_set_platform_settings` unchanged; (ii) `tv_board` `zz-smoke-06` + `select=token_no,kind,state` → 200 `[]`; no `select`, `e2e-center` → 200 array, row keys exactly `token_no, kind, state, queued_at, state_changed_at`; `select=<c>` for `id, visit_id, center_id, membership_id, member_name, display_name, phone, balance, label` → 4xx (< 500), no array; `tv_settings` `{}` → 200, one integer 1000–30000 | refusal of the admin function untouched; `tv_board` pinned to the TV columns without data, so prod-safe | **approved** (O-11) |
| 5 | `apps/web/e2e/tv.spec.ts:5–15` | `/tv/demo` placeholder | replaced by §2 `tv.spec.ts`; every old assertion kept on `/tv/zz-smoke-06` (phone regex now on `outerHTML`, stricter); `/tv/demo` → 404 | `demo` is reserved (OQ-8); its 404 replaces its placeholder | **approved** (O-11) |
| 6 | `scripts/tests/regression-wiring.test.sh:251–255` (case #12, db job; header l.199–203; labels l.251, l.254) | l.252: `for m in 02_app_role 03_down 04_down 05_down` and l.253 `test "$2" = 4`; l.255: `"$n_cron" = 5`; labels say "the 4 migration-test steps" and "(= 5)" | l.252: `for m in 02_app_role 03_down 04_down 05_down 06_down`; l.253: `test "$2" = 5`; l.255: `"$n_cron" = 6`; labels "the 5 … 06_down" and "(= 6)"; header comment updated to match. Every other line of #12 unchanged | the check still requires every earlier step, exactly one start step, and a switch-off after each migration test; it now also requires the 06 step and one more switch-off. A missing 06 step or a missing re-disable fails | **NEEDED** (decision 3 says "no other existing test may change"; this is a direct consequence of decision 4) |
| 7 | `scripts/tests/volume-timing.test.sh` (append only) | T1–T14, reconciliation | header 5j/5k, constants, self-test verdict lines, T15 and T16 blocks after `reconcile05` | additive | none (append) |
| 8 | `scripts/tests/seed-volume-guard.test.ts` (append + additive stub options) and `scripts/tests/__fixtures__/curl-stub/curl` (additive opt-in kind) | stubs for T10–T14; the curl stub counts every `*/rest/v1/*` call as kind `rest` in `CURL_STUB_LOG` | new tests at the end; new optional fields in `TimingStubs` (`t16`, `tvStatus`/`tvBody`/`tvTime`/`tvTimeNth`), default-pass replies in `runTiming` (`T16.out` = `t16|150` + 3 + 30 fast EXPLAIN lines; `tv-board` 200 `[]`, 0.010 s), a `log06` field in `TimingRun`; the curl stub gets kind `tv-board` for `*/rest/v1/rpc/tv_board*`, written to `$CURL_STUB_06_LOG` when set (05 A19 pattern for `queue-action`/`staff-queue`). Without the separate log the existing exact counts (`2 + 50 + 20 + 20` curl calls, l.802 and l.1177; 40 `log05` lines) would turn red once T15 sends 20 POSTs | additive; no existing assertion, default or count changes; every existing test stays green before and after the T15/T16 blocks | none (additive helper fields, as 05 A19) |

**Searched for other breakage (grep of `scripts/tests`, `supabase/tests`, `apps/web/e2e` for `ci.yml`, step counts and job lists) [Certain]:** only `regression-wiring.test.sh` reads `ci.yml`. Cases #9/#10 and #13/#14 count only `04_down`/`05_down` lines and order them; a later 06 step and a sixth JUnit line leave them green. Case #17 (unit job), #18 (scripts-volume), #19 (summary `needs`) are untouched by a db-job step. No other test counts db-job steps or jobs.

**maint `nightly-green` vs case #12 [Certain: `git show origin/maint/nightly-green:sdlc/maint/nightly-green.md` §10–11]:** it changes neither `ci.yml` nor any existing regression-wiring case ("new cases are added, never edited"). It appends new cases. So no collision on #12. Only numbering collides: whichever merges second renumbers its new cases. nightly-green merges first, so the two 06 cases take the next free numbers after its last case. Its doc says "cases 17+"; 17–21 already exist (05 A19b), so expect its cases at 22+ and 06's after them.

**Checked and unchanged:** 0001 l.47; 0004; 0009 l.73–77, l.98–103, l.138; 0010/0011/0014/0015/0022/0028 anon checks; 0037 l.235–261 and l.417–424; 0030 part 2; 0038 l.397–413 and its row tests; 0039; `smoke.spec.ts` l.111–175; `05_down.test.sh` (compares at `--version 20261211000001`; final reset checks only 05 objects); `checkin-landing.spec.ts`; Deno function tests (none calls `tv_board`).

### 4. Tests-first order and step split (for the planner)
| Step | Kind | Tests written first | Job read for red | Red for the expected reason |
|---|---|---|---|---|
| P1 probe | trivial, no test | — | — | — |
| M1 migration (plan step 2: **up and down SQL**, architect review point 2) | **single** | 0040; changes #1–#3; change #4 | `db` (~2 min); `web e2e` for #4 | 0040: `tv_settings` lines not ok with 42883 "function public.tv_settings() does not exist"; anon `tv_board` lines not ok with 42501; the catalog sweep ok (guard, ok before and after; if it is not ok, that is a pre-06 finding for the architect, AC-1 note). 0009 (b): have `{}`. 0037: the anon line. 0030: anon cell 42501, not rows; AC-16 cells 42501. Smoke #4 (ii): `tv_board` 401/42501, not 200 `[]`; `tv_settings` 404 PGRST202. Every other line in these files ok. The builder ships `20261211000002_tv_anon_read.sql` **and** `down/20261211000002_tv_anon_read.down.sql` in this step: `02_app_role.test.sh` l.22–27 and l.142–144 fail "every migration newer than M4 needs a down script" for an up without its down, so the down SQL cannot wait for M1b. On the red run `02_app_role` is green (no new migration yet); on the green run it rolls the 06 down back first |
| M1b down test + CI step (plan step 3) | **single** (CI change) | `06_down.test.sh`; change #6; new cases "06 downs step" and "06 downs JUnit" | `unit` (~1 min) | #12: "has the 5 migration-test steps … 06_down" not ok and "(= 6)" not ok; new cases: "no Migration test 06 downs step", JUnit line missing. `06_down.test.sh` cannot be red in CI: nothing runs it until the builder adds the step (ci.yml is not a test path). Its first run is the builder's green commit; its own non-vacuity lines (05 snapshot non-empty, F06 ≠ F05, anon flag flipped) stand in, and the verifier reads its TAP (`junit-db-migrations-06.xml`) for spec steps 1–6. The builder's diff in this step is `ci.yml` alone (the down SQL shipped in M1). Blocked until change #6 is ruled (plan R-1) and until 06 has merged main after maint `nightly-green` (plan step 0(b)) |
| W1 logic + labels | batchable (web) | `tv-board-logic.test.ts`, `tv-labels.test.ts` | `unit` | Each test calls `load()` (non-literal specifier + `/* @vite-ignore */`, §2) inside its body, so each test fails alone with Vitest's missing-module error naming the module ("Cannot find module …/tv-board-logic" or "Failed to load url …/tv-board-logic"; the same for `tv-labels`), not one file abort. Any other message is a wrong-reason red. `typecheck`, `lint` and `build` stay **green** on the red commit (no TS2307; replaces the earlier "typecheck red" note) |
| W2 page + board | batchable (web) | `tv.spec.ts` (replaced), `tv-board.spec.ts`, `tv-real.spec.ts`, `tv-visibility.spec.ts`, `tv-protection.spec.ts` | `web e2e` | Named guard first in every test. Page tests: `await expect(page.getByTestId('tv-board'), '06 TV board not built').toBeAttached()`. Raw-GET tests: `expect(body, '06 TV board not built').toContain('data-state="starting"')`. 404 tests (AC-4b/UX-AC-33): first assertion `expect(res.status(), '06 slug check not built').toBe(404)`, today 200 (placeholder). Today `/tv/<slug>` is the 01 placeholder: 200, no `tv-board`, no `data-state`. A failure whose message is not one of these three is a wrong-reason red. Tests that need a mock first assert their route was hit after the guard |
| T timing | **single** (script receives `DEV_DB_URL`) | #8 (red: new tests + additive stub fields + curl-stub kind), then, by a separate tester session, the volume-timing blocks #7 | `scripts volume (2/2)` | Stub `--full` run: no `T15 …` / `T16 …` line in `timing.txt`; no `curl call tv-board` in `log06`; no psql step `T16`. New test names must not contain `T10`–`T14` or `catalog` (`VOLUME_SHARD_RE = 'T1[0-4]|catalog'`, substring match), so they land in shard 2. Starts only after nightly-green merges and 06 merges main (plan step 0(b)) |

W1 and W2 may be one batch (one `test:` commit, one red run). I recommend two loops: W2's builder depends on W1's modules, and a Playwright failure is easier to read once the logic is green.

**T: what can be proven before merge.** Only stubs and self-tests: `volume-timing.test.sh --self-test` (T15 verdict 1000 ms pass / 1001 fail, 20 calls; T16 50.0 ms pass / 50.1 fail, 30 runs) and the `seed-volume-guard.test.ts` stub run of `--full`: T15 sends exactly 20 POSTs to `rpc/tv_board?select=token_no,kind,state` with `apikey` only (no `Authorization`), body `{"p_center_slug":"vol-a"}`; one non-200 or non-array reply → FAIL; T16 is its own psql step `T16`, one transaction ending in its only `rollback`, builds the 150-visit queue (members 0032–0181), `t16|149` → FAIL (vacuous), `set local role anon`, 3 warm-ups + 30 EXPLAIN; T10's stdout contract and its stub tests unchanged. **T16 re-measure (plan R-3, pending the owner ruling):** if R-3 = yes and nightly-green has landed its confirm-on-breach helper, T16 calls it exactly as T10 does after the merge-in; if T10's re-measure rebuilds the 150-visit queue in a fresh transaction, T16 does too; every measurement, the re-measure included, prints its own `t16|150` line from its own built queue, else FAIL (a re-measure never runs on the empty post-rollback queue); stub cases: breach then pass → PASS with two `t16|150` lines, breach twice → FAIL, re-measure without its own `t16|150` → FAIL. If R-3 = no, or nightly-green merges without the helper, T16 is single-shot per AC-15. T15 (HTTP) is single-shot either way, as T6/T8/T12/T14. New test names avoid `T10`–`T14` and `catalog`, so they run in shard 2 (`VOLUME_SHARD_RE` = `T1[0-4]|catalog`). Hosted proof (real p95 on dev) comes only from the first nightly after merge, once nightly-green makes the nightly reliable.

**Protection and smoke rows** are written in W2 (`tv-protection.spec.ts`, `tv.spec.ts` `@smoke`) and M1 (change #4). On PR they prove the "open" branch and the API rows. The dev/staging "protected" branch is proven by the first nightly after merge; the prod rows by the release smoke.

### 5. R-4 decision: blocking the TV client's JS (UX-AC-26, 26b)
- **Decision:** do not match chunk names. Before `goto`, register `page.route('**/_next/static/**', h)`, where `h` aborts (UX-AC-26) or holds (UX-AC-26b) every request with `route.request().resourceType() === 'script'` and calls `route.continue()` for anything else. The document request is not matched, so the HTML always loads and its inline scripts (watchdog, RSC flight data) run. Turbopack's content-hashed, route-agnostic chunk names do not matter. CSS that Turbopack puts under `chunks/` still loads, and the board does not need it anyway (inline `TV_CSS`).
- This models "the engine cannot run Next's runtime at all", which is the case the watchdog is for.
- **Non-vacuity guard:** the test counts blocked script requests and first asserts `> 0` with the message `no Next script blocked`. At load + 19 s it asserts `window.WpTvBoardStarted !== true`.
- **26b mechanics:** the handler parks each script route on a promise. The test advances `page.clock` past load + 25 s (`runFor`, so no real 25 s wait), checks the fallback shows, then releases the routes (`route.continue()`), and runs the clock for 2 × interval + 1 s with mocked good reads.
- 26 does not assert "no console errors" (blocked scripts log `net::ERR_FAILED`).
- **The designer's wording must change** (designer's section; not edited here). Proposed:
  - UX-AC-26: "Given JS enabled but every script request under `/_next/static/` aborted (`page.route`; Next's client chunks are content-hashed and not grouped by route, so all of Next's client JavaScript is blocked; the inline watchdog still runs), then …" (rest unchanged).
  - UX-AC-26b: "Given every script request under `/_next/static/` held until the page clock has passed load + 25 s and then served, and good reads mocked, when …" (rest unchanged).

### 6. Mocking rules (Playwright)
- **Routes:** `page.route('**/rest/v1/rpc/tv_board**', …)` and `page.route('**/rest/v1/rpc/tv_settings', …)`, host-agnostic, so the same tests run against any build. One helper per spec file. It fulfils, holds (a never-resolved promise), returns an error status, or calls `route.abort()`. A request to `/rest/v1/` that matches neither route fails the test (`page.on('request')`).
- **CORS:** the page origin and the Supabase URL differ (CI: `localhost:3000` vs `127.0.0.1:54321`), and the request carries `apikey` and `content-type: application/json`, so Chromium preflights. The helper answers `OPTIONS` with 204, `access-control-allow-origin: *`, `access-control-allow-methods: POST`, `access-control-allow-headers: apikey, content-type, accept`. Every fulfilled POST carries `access-control-allow-origin: *`. Whether Chromium passes the preflight to the route handler or answers it itself under interception is [Uncertain]; the helper is correct either way. Header checks (AC-5) read the POST only (`request.method() === 'POST'`).
- **Clock:** `page.clock.install({ time })` before `goto`. Tests wait until `tv-board` is `data-state="live"` (or the expected start state) before `pauseAt`/`runFor`/`fastForward`. UX-AC-2b installs real time − 3 h; `serverNow` comes from the real server.
- **Hidden page (AC-7, UX-AC-16):** an init script defines configurable getters on `document` for `hidden` and `visibilityState`, backed by `window.__wpHidden`. The test sets the flag and dispatches `new Event('visibilitychange')` on `document`. While hidden, the route helper counts requests and must count 0 over 5 × interval; on visible, exactly one board and one settings request start at once.
- **Selecting the fallback:** `tv-fallback` is in the DOM twice; tests use `getByTestId('tv-fallback').locator('visible=true')`. In the raw HTML (AC-3) the count of `data-testid="tv-fallback"` is 2, one inside `<noscript>`.
- **Copy:** tests type every expected string from the spec (UX §4), never import it. Only AC-3 compares the `<style>` and inline `<script>` text with `TV_CSS`/`TV_WATCHDOG_JS`. It does so by a lazy `await import('../lib/tv-labels')` inside the test, after the guard, so a missing module never aborts the spec file.

### 7. Fixtures and data hygiene
- **Mocked tests:** slug `e2e-center`; every board and settings call is routed; rows are test-made tokens only.
- **Real-stack tests** use only existing helpers. `checkinCenter()` makes throwaway centers `e2e-tmp-<runId>-<n>` with the test menu, deactivated in `afterAll`. `freshCheckInMember()` uses pool members +91 90000 6xxxx–9xxxx (D-38, never deleted) with their own grant. `checkIn()`, `freshPoolStaff()` and `postQueueAction()` do the writes. Fixture `E2E Center` and the fixture wallets (10/5/3) are never checked in or written (04 H-1/H-3).
- **UX-AC-8 inactive center:** the e2e seed has **no inactive center** [Certain: `seed-fixtures.ts` upserts both fixture centers `is_active: true`]. The test makes its own: `checkinCenter()`, one `checkIn()` by a fresh pool member (so it holds an open order today, which makes the case non-vacuous), then `setCenterActive(id, false)` (admin-db, service role). The other two: a second throwaway center with an empty queue, and an unknown valid slug `zz-none-<runId>`. No fixture wallet is touched.
- **Service key:** real-stack tests `test.skip(!hasServiceKey())`: local and hosted dev only, never staging or prod (`assertSafeTarget`).
- **Prod:** only `@smoke` in `tv.spec.ts`, `tv-protection.spec.ts` and the `smoke.spec.ts` rows. GETs of `/tv/<unknown slug>` and anon RPC reads with unknown slugs or `{}`; no sign-in, no write.
- **pgTAP:** one rolled-back transaction (05 prelude, +91 90000 030xx). T16 builds its queue in a rolled-back transaction (volume members 0032–0181, as T10).
- **Pitfalls:** wrap any reused postgrest builder in `Promise.resolve(builder)` once; never `JSON.stringify` a DOM or tree without a cycle-safe replacer. The RNTL and Maestro items do not apply.

### 8. Hosted, nightly and release
- **T15/T16** run in `volume-timing.test.sh --full`, which regression.yml step (b) already runs on dev; no workflow change. Gates as AC-15.
- **Protection** (`tv-protection.spec.ts`): "protected" on dev/staging, "open" on prod and on PR (`TARGET` unset, localhost base URL).
- **Prod smoke rows:** `/tv/zz-smoke-06` → 200, board marker, AC-4 headers, no personal data; `/tv/BAD_` → 404; no-JS fallback; change #4 rows; `admin_set_platform_settings` refused; protection "open" (answers OQ-6 on every release).
- **Manual release gate:** UX-AC-30 and AC-17 as specified, plus the egress reading with a TV running; evidence in `sdlc/releases/R1/`.
- **Rebase on nightly-green:** 06 appends only. In `volume-timing.test.sh`: header 5j/5k, constants after the 05 block, self-test lines after T14's, run blocks after `reconcile05`. In `seed-volume-guard.test.ts`: appends at the end. In `regression-wiring.test.sh`: change #6 and two new cases after nightly-green's.

### 9. Android
- 06 test paths: `supabase/tests/0040_tv_anon_06.test.sql`, 0009/0030/0037, `supabase/tests/migrations/06_down.test.sh`, `apps/web/lib/tv-board-logic.test.ts`, `apps/web/lib/tv-labels.test.ts`, `apps/web/e2e/tv*.spec.ts` (5) and `smoke.spec.ts`, `scripts/tests/volume-timing.test.sh`, `scripts/tests/seed-volume-guard.test.ts`, `scripts/tests/__fixtures__/curl-stub/curl`, `scripts/tests/regression-wiring.test.sh`. **None is an input of `scripts/ci/android-e2e-fingerprint.sh`** [Certain: `INPUTS` = `apps/mobile packages package.json pnpm-lock.yaml pnpm-workspace.yaml .nvmrc .npmrc tsconfig.base.json patches .github/workflows/android-e2e.yml` and the script itself]. Nothing goes under `packages/**` or `apps/mobile/**`.
- Under D-07 the 06 PR needs **no `mobile-e2e` label**: no mobile code, no native change, no fingerprint input. `mobile-native-unchanged` still runs in `unit`.

### 10. Testability IDs for the builder (10 Dec rule)
The builder adds exactly these, in the W2 pass. Put each on the element whose own text the test reads.

| ID / hook | Element | Screen / state |
|---|---|---|
| `tv-board` (+ `id="tv-board"`, `data-state` = `starting` / `live` / `stale`; `fallback` only from the watchdog) | `main` root in `TvBoard` | all |
| `tv-clock` | the `p` whose text is `HH:MM` / `--:--` (`Clock`) | all |
| `tv-column-tea`, `tv-column-shake` | column `section` | starting, live, stale (hidden by CSS in fallback) |
| `tv-row-tea-<token>`, `tv-row-shake-<token>` | row `li`; `<token>` = `formatToken` text | live (incl. reconnecting) |
| `tv-token` | element whose own text is the digits only (not the hidden `Token ` prefix) | live |
| `tv-status` | element whose own text is the status word | live |
| `tv-status-icon` (+ `data-icon` = `queued` / `preparing` / `served` / `unknown`) | the row's `svg` | live |
| `tv-empty-tea`, `tv-empty-shake` | element with text `No tokens waiting` | live, 0 rows in that column |
| `tv-overflow-tea`, `tv-overflow-shake` | overflow line element, empty text when nothing is hidden | live only (absent in starting, stale) |
| `tv-connection` | element whose text is exactly the connection copy (icon `svg` inside is fine) | starting, live, stale |
| `tv-panel-starting` | starting panel | starting |
| `tv-panel-stale` | stale panel | stale |
| `tv-fallback` | fallback block: once in `TvBoard` (hidden by CSS unless `fallback`), once inside `<noscript>` (rendered by `page.tsx`) | fallback, no JS |
| `window.WpTvBoardStarted = true` | set in `TvBoard`'s mount effect | client started |

No other ID, and no accessibility prop is added for tests (UX-AC-23 uses the structure in UX §6).

### 11. ACs needing a spec change
1. **UX-AC-26 / 26b wording** (designer): as §5. Without it the AC names a pattern that may match nothing under Turbopack.
2. **T16 and nightly-green's confirm-on-breach** (architect, then owner; plan **R-3**, pending): nightly-green decision 6 (owner 11 Dec) makes T1–T5, T7, T10 and T11 re-measure once on a breach. T16 is a new DB gate of the same kind, and AC-15 says nothing. Recommend: T16 uses the same helper, called exactly as T10 calls it after the merge-in, each measurement printing its own `t16|150` line (§4 "T: what can be proven"). Without a ruling, or without the helper on main, T16 measures once as AC-15 states. T15 is an HTTP gate and measures once either way.

Nothing else blocks a test. AC-10, AC-11, UX-AC-29 are withdrawn and get no test.

### 12. Risks and gaps in testability
1. **`page.clock` with Next 16 hydration and held scripts** [Uncertain]: Playwright fakes `setTimeout`, `setInterval`, `Date` and `performance`; React's scheduler uses `MessageChannel`, which is not faked [Likely]. If hydration stalls under the fake clock, the W2 red/green shows it at once; the fix is in the tests (install later, `pauseAt` after `live`), never in the AC.
2. **Mocked CORS** [Uncertain until the first W2 run]: the helper answers the preflight either way (§6).
3. **Wrong-reason red in W2**, many tests failing at once: each starts with a named guard, so the verifier checks one message per test [Likely enough].
4. **W1 module loading:** the non-literal specifier (§2) keeps `typecheck`, `lint` and `build` green on the W1 red commit; a literal `import('./tv-board-logic')` would make `next build` (which type-checks `lib/**/*.test.ts` and `e2e/**`) and so `web e2e` red for a wrong reason. Every W2 spec must also type-check (`pnpm typecheck` locally before the push), or `next build` fails the whole `web e2e` job.
5. **`06_down.test.sh` has no CI red**; its first run is the builder's commit. Non-vacuity lines inside it guard against a vacuous pass.
6. **Change #6 is not yet ruled.** M1b (and the owner's decision 4) cannot complete without it.
7. **AC-12 headroom** on a shared runner: real clock, 2 s interval, max ≤ 3 s. Every sample is printed, so a flake is visible [Likely low].
8. **Hosted proof comes late:** T15, T16 and the "protected" branch first run on the first nightly after merge, and are trustworthy only once nightly-green is in. Before merge: stubs and self-tests only.
9. **Privacy regexes on raw HTML** see the anon key (a JWT or `sb_publishable_…`) and chunk hashes in the RSC payload. `\b` boundaries make a false hit unlikely; any hit is deterministic per build, not a flake [Likely].
10. **Old TV engines, TLS roots** are unprovable in CI. Only UX-AC-30 proves them.
11. **Rebase with nightly-green**: case numbers in `regression-wiring.test.sh` and helper names in `volume-timing.test.sh` (confirm-on-breach). 06 appends only, after that item merges.
12. **Staging has no service key**: real-stack tests skip there. Staging coverage = mocked + `@smoke` + the manual gate.
13. **W2 needs M1 on the branch:** `tv-real.spec.ts`, `tv-visibility.spec.ts` and the `tv.spec.ts` "live" checks read the real local stack as anon, so the W2 `test:` commit lands only after step 2 is ticked; otherwise their green run would fail on 401/42501 after the guard.
14. **Smoke #4 key check is vacuous on an empty board:** `e2e-center` usually has no orders on PR and prod, so "row keys exactly …" may see 0 rows. The row shape is proven by 0040 AC-2 (owner = anon rows), 0038 and `tv-real.spec.ts` AC-13; smoke #4 pins status, array type and the refused non-TV columns.
15. **`web e2e` duration:** W2 adds ≈ 30 tests; the guard of each red test waits the 5 s local expect timeout (≈ 2.5 min on the red run); AC-12 (≈ 10 real-clock samples) and UX-AC-26/26b (fake clock) add ≈ 1–2 min to the green run. Measured on the W2 green run against the ≤ 10 min PR target.

## Existing tests contradicted
Rulings: the owner approved #1–#3 at the spec gate (decision 3), and O-11 covers #4–#5. #6 follows from decision 4 (add the down test with a `ci.yml` step), but decision 3 also says "no other existing test may change", so #6 needs one explicit owner OK before the tester commits it.
| # | File:line | Current assertion | Approved / proposed assertion | Ruling |
|---|---|---|---|---|
| 1 | `supabase/tests/0009_grants_02.test.sql:65–72` | `is_empty`: every SECURITY DEFINER function in `public` has no EXECUTE for PUBLIC, anon or authenticated | Split into two, same strictness for every other function: (a) `is_empty`: no public definer has EXECUTE for PUBLIC or authenticated; (b) `is`: the public definers with anon EXECUTE are exactly `{public.tv_board(text), public.tv_settings()}` (sorted array equality, so a third one fails) | **approved** (owner decision 3) |
| 2 | `supabase/tests/0037_grants_05.test.sql:410–416` (+ header comment l.38–40) | `public.tv_board(text)`: EXECUTE for service_role only; none for PUBLIC, anon, authenticated | EXECUTE for service_role **and anon**; none for PUBLIC and authenticated. The attribute check l.417–424 is unchanged | **approved** (decision 3) |
| 3 | `supabase/tests/0030_isolation_05.test.sql:656–684` (part 6; header l.33–36) | 12 cells: each client persona, anon included, `select count(*) from public.tv_board('e2e-iso3-a')` → 42501 | 11 authenticated personas → 42501 (unchanged). The anon cell → exactly the owner's rows for the same call, with an owner-side non-vacuity guard. The guard l.661–665 is unchanged. Added (additive, AC-16): anon `tv_board` of B's slug = owner result for B, with none of A's tokens | **approved** (decision 3) |
| 4 | `apps/web/e2e/smoke.spec.ts:177–213` (`tv_board` entry, l.188) | anon `rpc/tv_board` → 4xx, 42501/PGRST202, no rows | As "Test strategy" §2 #4: the `admin_set_platform_settings` half unchanged; `tv_board` with an unknown slug → 200 `[]`, a non-TV column in `select` → 4xx; `tv_settings` → 200 integer 1000–30000 | approved (O-11) |
| 5 | `apps/web/e2e/tv.spec.ts:5–15` | `/tv/demo` shows heading "Token board", "Wellness Pass", `tv-clock`, no phone, no console errors | Replaced by `@smoke` tests on a valid unknown slug (every old assertion kept, plus UX-AC-1/2/25 and the prod-safe parts of UX-AC-21/27); `/tv/demo` → 404 (reserved slug, OQ-8) | approved (O-11) |
| 6 | `scripts/tests/regression-wiring.test.sh:250–254` (case #12, `ci.yml` job `db`; header comment l.198–202) | the db job has exactly the 4 migration-test steps `02_app_role 03_down 04_down 05_down` and 1 + 4 = 5 cron switch-off steps | the list gains `06_down` (5 steps) and the switch-off count is 1 + 5 = 6; every other line of #12 unchanged. Not a weakening: the check still requires each named step and a switch-off after each one, and it now also requires the 06 step | **needed** (consequence of decision 4; one-line owner OK) |

**Still valid, unchanged (checked):**
- 0009 l.73–77 (service_role on every public definer: `tv_settings` grants it), l.98–103 (no private function for anon: none added), l.138 (anon has no USAGE on `private`);
- 0037 l.235–261 (`platform_settings` privileges, anon none);
- 0030 part 2 (`platform_settings` anon 42501);
- 0038 l.397–413 (`tv_board` result columns, argument, privacy names) and all its row tests;
- smoke.spec.ts l.111–155 (anon on staff views and `platform_settings` → 42501);
- `05_down.test.sh`: it compares catalogs at `--version 20261211000001`, and its final full reset only checks that 05 objects exist [Certain: l.529–543];
- regression-wiring #13/#14 (05 step): they count only `05_down` lines;
- `checkin-landing.spec.ts` (`/c/<slug>`): unchanged, and UX-AC-33 compares against it.

No Deno function test calls `tv_board` [Certain: grep].

## Backward compatibility & deploy order
- **Order per environment** (deploy.yml already does it): `db push` (06-M1) → functions (unchanged) → seeds → web → EAS (no 06 change) [Certain: deploy.yml step order]. So on a normal deploy the new page never meets a DB without the grant.
- **Web first by mistake** (e.g. a manual promote): every read gets 401/42501 or 404/PGRST202, so the board shows "Reconnecting…" and never tokens. It fails closed.
- **Old cached page:** the 01 placeholder polls nothing. A TV showing it keeps a title and a clock until someone reloads. Harmless.
- **Old 06 page after a later deploy:** there is no automatic reload in R1 (FR-8 withdrawn). A TV keeps the client it loaded until someone reloads the page or the TV restarts. The page is `no-store`, and Next's chunk URLs are content-hashed, so any reload gets the new release. Vercel serves the previous deployment's chunks only as long as it keeps them. The running client never fetches chunks again after start [Likely]. **The contract that running TVs call (`tv_board` as anon with `select=token_no,kind,state`, `tv_settings()` returning one integer) must stay compatible across releases. Any change to these two functions is a contract change for running TVs.**
- **Down:** see the down script; dev/staging only. TVs fall back to "Reconnecting…".
- **05 consumers:** none of `tv_board`; 06 is the first [Certain: intent]. Staff app, member app and console are untouched.
- **Merge order:** the nightly repair maint item merges first (owner O-12 (b)), and 06 rebases on it. 06 does not touch regression.yml. It overlaps the repair in `scripts/tests/volume-timing.test.sh` (T15/T16 appends) and possibly in `scripts/tests/regression-wiring.test.sh` (#12 and the new cases) [Uncertain: repair scope]. In both files 06 makes the edits above only.

## Proposed architecture changes (applied to architecture.md in the 06 architecture commit; variant R form)
1. **Stack → apps/web**, append after "Active center = `wp_active_center` cookie, a UI preference, never authZ.":
   > The TV board `/tv/<slug>` (06) is an App Router page, rendered per request, with one client component that polls Supabase directly as anon with `fetch` (D-60, D-61). It reads no database on the server, never puts token data in the HTML or the RSC payload, styles itself with plain unlayered CSS, and shows a static fallback if the client has not started within 20 s (`<noscript>` and an inline ES3 watchdog).
2. **Stack → Backend, "Polling only in R1 (D-57)" sentence:** replace "the TV polls `tv_board`" with "the TV browser polls `tv_board` as anon through PostgREST (D-60)".
3. **Cross-cutting rules → TV board bullet:** replace "The TV board reads only `tv_board(slug)` (05; service role in 05, 06 picks its access path):" with
   > The TV board reads only `tv_board(slug)` and its poll interval from `tv_settings()`, both as anon through PostgREST from the TV's browser (D-60; the client requests only `token_no, kind, state`; emergency control = revoke anon EXECUTE, TVs fail closed):
4. **Cross-cutting rules → Database grants**, after "SECURITY DEFINER and trigger functions: revoke EXECUTE from public/anon/authenticated.", insert:
   > Exception (D-60): anon holds EXECUTE on exactly `public.tv_board(text)` and `public.tv_settings()`; pgTAP 0009 pins that set, and no other public definer is callable by anon.
5. **Decision log, D-59**, append:
   > **Amended 2026-12-11 (06, D-60):** the TV reads only `tv_poll_interval_ms`, through `public.tv_settings()` (sql stable definer, no argument, EXECUTE anon + service_role) as anon, not through the service role; anon never reads the table. `tv_served_linger_s` stays server-side in `tv_board`.
6. **Decision log, D-57**, append:
   > **Amended 2026-12-11 (06):** the TV ignores `navigator.onLine` (old TV engines misreport it): it polls whenever the page is visible, with no backoff, so it recovers by itself; staleness is by the last good read as before. Request time limit `min(10 s, max(3 s, interval))`.
7. **New decision D-60** (11 Dec, feature 06):
   > D-60 TV access path: the TV's own browser calls `tv_board(slug)` and the new `tv_settings()` as anon through PostgREST with the public anon key (POST, `apikey` header only, no session, no cookie). anon EXECUTE on exactly these two definer functions; no anon table or view read. | Owner O-2 (b), 11 Dec: no service key in Vercel, no Vercel call per poll, no new Edge Function; the read was designed public-safe in 05 (no ids, no oracle, cap 200). Accepted (owner, spec gate 11 Dec): anyone with the public key can poll any slug with no rate limit beyond the platform's (pool DoS risk shared with every anon endpoint; emergency control = a migration revoking anon EXECUTE, TVs fail closed); an active center with orders today is visibly active (slug already public, D-47). | 06
8. **New decision D-61:**
   > D-61 TV client = variant R: `/tv/<slug>` is a standard App Router page (per request) with one client component; `@wp/domain` imported directly; plain `fetch` (no supabase-js on the TV); plain unlayered CSS with px fallbacks (no Tailwind utilities on the board); clock UTC + 05:30 by arithmetic, corrected by the server time passed to the client; no token data in the server HTML or RSC payload; `<noscript>` + inline ES3 watchdog (20 s) show a static fallback. Browser floor = Next 16 defaults. | Owner 11 Dec (spec gate): TV model unknown; R is ≈ 2–3 days cheaper than an ES5 client. Accepted risk: an old built-in TV browser (engine below the Next 16 floor, or an outdated TLS root store, which no client fixes) may not run the board; the owner opens the dev URL on the real TV as soon as it is known; fallback = Android TV / Fire TV stick with a current browser. Variant E (ES5 client) is documented in the 06 spec appendix, not built. | 06
9. **Release & regression policy:**
   - (2)(b), after the T14 sentence: "06: T15 `tv_board` anon HTTP read p95 ≤ 1 s (20 calls of the TV's exact request, median reported) and T16 `tv_board` DB p95 ≤ 50 ms as anon over a 150-visit queue built and rolled back in its own transaction;".
   - (2)(d): replace "Vercel protection from 06" with "Vercel protection (06): `/tv/<slug>` without a bypass is refused on dev/staging and served with it; on prod it is served with no bypass (`tv-protection.spec.ts`)".
   - (3)(c), append: "from 06: the real-TV check (06 spec UX-AC-30, incl. the viewing distance) on the pilot TV, the TV stopwatch (06 spec AC-17: staff tap → TV, ≥ 20 samples, p95 ≤ interval + 1 s; access per 06 OQ-3), and an egress check with a TV running."
   - (3) Prod smoke, replace "anon `rpc/tv_board` and `rpc/admin_set_platform_settings` → refused (4xx, 42501 or PGRST202), no rows, nothing executed" with: "anon `rpc/admin_set_platform_settings` → refused (4xx, 42501 or PGRST202), nothing executed; from 06: anon `rpc/tv_board` with an unknown slug → 200 `[]` and a non-TV column in `select` → 4xx; anon `rpc/tv_settings` → 200 integer 1000–30000; `/tv/<slug>` served with no bypass, no personal data; `/tv/BAD_` → 404".
10. **Core entities:** no change (no new table).
11. **Release & regression policy (1):** no text change; the 06 down test joins the existing `db` job like 03–05.

## Risks & areas of concern (ranked)
1. **The pilot TV's browser cannot run the board, or cannot open HTTPS to Vercel/Supabase** (engine below the Next 16 floor, old trust store). [Uncertain until OQ-2.] Accepted by the owner (D-61). The shell and the fallback still render. Fallback: an Android TV / Fire TV stick with a current browser (owner cost, not a code change); variant E covers the engine half only, not TLS.
2. **Anon flood on a public endpoint** can starve the PostgREST pool and slow staff actions. No rate limit in R1. [Likely low for a pilot.] Control: emergency revoke; later an Edge Function with a limit.
3. **Vercel protection blocks the staging real-TV stopwatch.** A TV browser has no bypass cookie. Options are in OQ-3; until the owner decides, metric 1's real chain is unproven on a real TV.
4. **CORS preflight behaviour unknown** (allowed headers, max-age). [Uncertain.] Probe P1 is the first plan step; a refusal stops the build before any web code.
5. **Hydration and the watchdog:** React 19 is assumed to neither run the hydrated inline script again nor log a production error when the watchdog changed `data-state` before hydration [Likely]. UX-AC-26/26b and the console-error checks prove it in Chromium. If they fail for that reason, the step returns to the architect (no builder workaround; the `data-state` contract is the tests').
6. **Sentry trace headers on the board request** on hosted only (Security → Sentry). [Likely not.] P2 checks it after the first dev deploy.
7. **A mistyped valid slug shows an empty board** (owner D-3), by the no-oracle rule; caught by set-up sheet step 5.
8. **Egress on free tiers:** a TV left on 24 h on dev uses up to ≈ half of the 5 GB monthly quota.
9. **Wrong TV clock or NTP jumps:** the displayed time is corrected by the server offset. A jump in the device clock during a run can cause one false "Reconnecting…" or a late stale state for one interval. [Likely rare.]
10. **Running TVs keep an old client** until reloaded (no auto-reload). Any change to `tv_board`/`tv_settings` must stay compatible (Backward compatibility).
11. **Future nonce-based CSP** would block the inline watchdog and style until they get the nonce.
12. **Hosted nightly is red** until the maint repair merges. Before that, T15/T16 and the protection check cannot be proven green on hosted dev.
13. **Accepted note: T15 always times an empty board on dev.** vol-a has no committed orders, so every T15 reply is `[]`; the full payload is capped at ≈ 10 KB (200 rows), and T16 covers the DB side over a 150-visit queue.
14. **Accepted note: builder deviations W1/W2 (accepted by the verifier) that differ from the text above.** A board read that is already due starts directly, not through a 0 ms timer; an answer that arrives after the read's own abort counts as failed; the served-row class is `tv-served`.

## Open questions for the owner (still open; none blocks the plan)
1. **OQ-2 TV facts:** brand, model, year, TV OS version, the browser's user-agent text, whether it opens the dev URL without a certificate error, screen size and queue-line distance. They decide whether variant R runs on it (else a streaming stick) and feed UX-AC-30. Needed before the release gate at the latest.
2. **OQ-3 Real-TV access to staging (protected).** Owner decision O-4 ("laptop on HDMI") stands until the owner re-rules it. Options as before: (a) a Vercel shareable link opened once on the TV; (b) the automation bypass typed on the TV (not recommended: it puts a CI secret on a shared screen); (c) laptop on HDMI (does not test the TV's engine); (d) staging protection off for the test session and back on (fixtures only); (e) engine check on prod before go-live with an empty board, stopwatch on staging with a laptop. Architect recommendation unchanged: (d), with the off/on times in the evidence.
3. **OQ-6 Prod protection:** confirm on the Vercel project that the production domain is **not** protected, or the TV cannot open the prod board. `tv-protection.spec.ts` asserts "open" on prod at every release smoke. A fact check before release.
4. **Q5 Set-up sheet and final domain:** who writes and prints the sheet (the designer drafts the text with the release checklist), and the final web domain (D-47 open item), which must be known first.
5. **Ruling for existing-test change #6** (regression-wiring #12 count), above: a one-line OK, needed before the tester commits the down-test step.

## Answers to the designer's questions ("UX flows & screens" §11)
- **Q1 Old-engine build: decided by variant R** (owner decision 1). The board's styles are plain unlayered CSS (`TV_CSS`) with px fallbacks, so the shell and the fallback render on any engine that parses the page. The clock is UTC + 05:30 by arithmetic (`istTime`; IST has no DST, so this is exact), corrected by `serverNow`. Tokens are never in the server HTML or the RSC payload. `<noscript>` shows the fallback at once; the inline ES3 watchdog sets `data-state="fallback"` after 20 s if `window.WpTvBoardStarted` is not `true`.
- **Q2 `navigator.onLine`: decided, ignored** (owner decision 5). The TV keeps polling at the interval; the `online` event only triggers one immediate read (AC-8).
- **§11 last bullet (AC-4b, AC-3, AC-10, AC-11, FR-6):** done. AC-4b and AC-3 are rewritten for R, AC-10/11 are withdrawn, and FR-6 keeps "no `Intl`" by choice.

## Conflicts with "UX flows & screens"
All earlier items C-1…C-10 are resolved and adopted in the UX section (§10). The designer's variant-R update raises these points; each is decided here and none is open:
- **R-1 `data-state` after the watchdog (UX §5a "late start").** Decided: `TvBoard` writes `data-state` itself in an effect on `[view.state]` that also runs on mount, and `main` carries `suppressHydrationWarning` (API → `tv-board.tsx`). This agrees with UX-AC-26b.
- **R-2 Copy reaches `TvBoard` by import, not by props.** UX §3 lists "copy from `tv-labels.ts`" among the props. Here `TvBoard` imports `tv-labels.ts` itself, and the props are only slug, REST URL, key and `serverNow`. UX behaviour and the RSC privacy rule are unchanged; the payload is smaller.
- **R-3 Local components live inside `tv-board.tsx`.** UX §3 leaves "this file or siblings" to the builder; the file list is closed, so they live in `tv-board.tsx`.
- **R-4 UX-AC-26 chunk pattern.** UX-AC-26 blocks `/_next/static/chunks/app/tv/**`. Next 16 builds with Turbopack by default, and its chunk names are content hashes that are not grouped by route [Likely]. That pattern may then match nothing, and the test would fail for the wrong reason. Architect recommendation to the tester (Test strategy is theirs): block or hold every `/_next/static/chunks/**` script, which models an engine that cannot run Next's runtime at all; UX-AC-26b holds the same set. The AC's intent is unchanged; the designer may update the parenthesis.
- **R-5 AC-3/UX-AC-27 scope.** "Server HTML" includes the RSC payload Next embeds (UX §5a, UX-AC-27). AC-3 adds the structural checks; there is no overlap or contradiction.

**Note for the tester (Test strategy is theirs; not edited here):** §1 rows AC-3 (now Playwright raw GET + a Vitest check of the constants), AC-4 (no `x-wp-release`, no HEAD), AC-6–AC-9 (`tv-board-logic.test.ts` with an injected env, not `node:vm`), AC-10/AC-11 (withdrawn), UX-AC-29 (withdrawn); §3 W1 files (`tv-board-logic.test.ts`, `tv-labels.test.ts` instead of `tv-page`/`tv-board`/`es5`/`parity`/`build` tests); the W2 red guard (no `x-wp-release`; use `getByTestId('tv-board')` attached, or `data-state="starting"` in the raw HTML, which the 01 placeholder lacks); §3 "ES5 check" and "Parity" paragraphs (now appendix-only); §7 test hooks (`#tv-config`, `window.WpTvBoard` do not exist in R; `window.WpTvBoardStarted` does); §8 #9 (ruled: (a)); M1b row (no longer conditional); the regression-wiring case changes (#6 above).

## Owner decisions (11 Dec 2026, 13:53 IST; spec gate)
Owner: "I approve the spec with your recommendation" (orchestrator's recommendations as presented at the gate).
1. **Client design: variant R (standard React client page), D-61 in its R form.** The owner does not know the TV brand yet ("assume it has a browser to run with a wifi connection"). Accepted risk [Likely]: an old built-in TV browser may not run the page (engine below the Next.js 16 floor, or an outdated TLS root store, which variant E would not fix either). Mitigation: the owner opens the dev URL on the real TV as soon as it is known (before the release gate at the latest); if it fails, the fallback is an Android TV / Fire TV stick with a current browser; variant E stays in this spec as a documented fallback design, not built.
2. **Served wording: A3.** Tea `served` → "Ready — please collect"; shake `served` → "Served"; queued "Waiting"; preparing "Preparing". Labels only; no new order state in 06 (option B is a possible later feature after pilot feedback).
3. **Existing tests (OQ-1): approved** as the tester specified: 0009 l.65–72 (anon EXECUTE set exactly `tv_board(text)`, `tv_settings()`; PUBLIC/authenticated none), 0037 l.410–416, 0030 l.656–684 (anon cell + AC-16 cells). O-11 already covers smoke.spec.ts and tv.spec.ts. No other existing test may change.
4. **OQ-11 down test: add** `06_down.test.sh` with one ci.yml db-job step (single step, never batched).
5. **As recommended:** no auto-reload in R1 (FR-8 cut); pixel shift cut (FR-9, UX-AC-29); T16 kept (own rolled-back transaction); invalid-format or reserved slug → 404 (OQ-8); the TV keeps polling when `navigator.onLine` is false (OQ-9); 8vh / 6 rows, confirmed on the real TV (UX-AC-30 pass line); a mistyped valid slug shows an empty board (set-up sheet step); anon exposure accepted for the pilot with revoke as the emergency control (OQ-7, D-60).
6. **Still open (not blocking the plan):** OQ-3 real TV on protected staging (O-4 "laptop on HDMI" stands until the owner re-rules); OQ-6 prod not behind Vercel protection (fact check before release); TV facts (OQ-2); set-up sheet owner and final domain (Q5).


## Appendix: variant E (fallback design, not built)
**Non-normative.** Nothing in this appendix is planned, built or tested in 06. It records the ES5 design that was offered at the spec gate (owner chose variant R, decision 1), so that it can be picked up without a new design round if the real TV cannot run variant R and the owner prefers code over a streaming stick. Picking it up needs an owner decision, a new plan and its own test rulings. Owner cuts apply to it as well: no reload (FR-8) and no pixel shift (FR-9), so `pixelShift`, `reload`, `HEAD` release checks and `x-wp-release` below are historical. The A3 wording replaces `TvServedWording` (one `TV_SERVED_TEA_LABEL` constant, as in R). The migration, request contract, polling rules, test IDs and UX are shared with R.

### E · Summary
`/tv/<slug>` becomes a **Route Handler** that returns one small server-built HTML document (inline plain CSS, no React and no Next.js client runtime on the TV). One **ES5** script, `apps/web/public/tv-board.js` (written in TypeScript under `apps/web/tv-client/` and compiled to ES5 by the already-installed `typescript`; output committed), polls PostgREST with `XMLHttpRequest`, renders the board and runs the freshness rules. `normalizePollInterval`, `pollIsStale` and `formatToken` are mirrored in the script and pinned to `@wp/domain` by a parity test. An inline watchdog shows the fallback if the script has not started within 20 s. Planner sizing at the gate: E ≈ 8–10 days vs R ≈ 6–7 days.

### E · Files
`apps/web/app/tv/[center]/page.tsx` and `clock.tsx` deleted (a segment cannot have both `page` and `route`); new `apps/web/app/tv/[center]/route.ts`, `apps/web/lib/tv-page.ts` (config + HTML builder), `apps/web/lib/tv-labels.ts`, `apps/web/tv-client/tv-board.ts` (script, no import/export, one IIFE), `apps/web/tsconfig.tv.json`, generated and committed `apps/web/public/tv-board.js`; `apps/web/tsconfig.json` `exclude` gains `"tv-client"`; `apps/web/package.json` `scripts.typecheck` → `tsc --noEmit && tsc -p tsconfig.tv.json --noEmit` (scripts only); `eslint.config.mjs` `ignores` gains the generated file. Tests: `tv-page.test.ts`, `tv-board.test.ts` (`node:vm` with doubles), `tv-board-es5.test.ts`, `tv-board-parity.test.ts`, `tv-board-build.test.ts` (drift + no TS helpers in the output). No fingerprint input either. Consequences: the root layout, `globals.css` and client Sentry do not apply to `/tv/*` (Route Handlers bypass layouts; no Next client bundle).

### E · Acceptance criteria that differ from R
- **AC-3 (E) HTML.** `renderTvHtml` output (Vitest): doctype, `<html lang="en">`, the title, one `<script type="application/json" id="tv-config">` with exactly the client-config keys, `<script src="/tv-board.js?v=<release7>">`, the inline watchdog, `<noscript>`, the pre-JS test IDs, no `tv-row-` id. Escaping: inside the config JSON every `<` is written as `<`; the text between `<script type="application/json" id="tv-config">` and the next `</script>` contains no `<`, and `JSON.parse` of it equals the config (the escaper is also called directly on `a</script><b`). Styles: every class used is defined in the one inline `<style>`; no `/_next/` URL; no `<link rel="stylesheet">`.
- **AC-4 (E) Headers.** `Cache-Control: no-store`, `Content-Type: text/html; charset=utf-8`, `X-Robots-Tag: noindex`, `x-wp-release: <release7>`, plus the `next.config.ts` security headers.
- **AC-4b (E).** Invalid or reserved slug → 404 with `renderTvNotFoundHtml()` (no `<script src`, no `tv-config`, the AC-4 headers). `HEAD` → same status and headers, empty body.
- **AC-10 ES5 baseline.** `public/tv-board.js` parses as ES5.1 script and uses no API on the deny list below (Vitest AST check with the installed `typescript`, plus a run in a `vm` context with the denied globals deleted).
- **AC-11 Parity.** On a fixed input table the script's `normalizePollInterval`, `pollIsStale` and `formatToken` equal `@wp/domain`'s (for `formatToken`: same string for 1–9999; `''` where the domain throws).
- **UX-AC-26 (E)** blocks `/tv-board.js` instead of Next's chunks.

### E · Browser floor
- **What our build targets today:** `apps/web` has no `browserslist` [Certain: package.json, no `.browserslistrc`]. Next.js 16's default targets are modern evergreen browsers (Chrome/Edge/Firefox ≈ 111+, Safari ≈ 16.4+) [Uncertain: from the Next.js 16 release notes as I recall them; `node_modules` is not installed here, so I could not read Next's own config]. Tailwind v4 output needs cascade layers (`@layer`) and similar features, roughly the same floor [Likely]. An engine without `@layer` drops every layered rule, so the page would be unstyled [Likely]. Next's client runtime is pre-compiled and is not lowered by a browserslist [Likely]. Many built-in TV browsers from 2017–2021 run Chromium 38–79 or old WebKit [Likely]. **So the standard React page would likely fail on an old TV.** That is why the TV page has no React, no Next client runtime and no Tailwind.
- **Floor of the 06 design** (what `tv-board.js` and the HTML may use):
  - Syntax: ES5.1, `'use strict'` inside one IIFE. No `let`/`const`, arrow functions, classes, template literals, destructuring, spread, default parameters, `for…of`, getters in literals, trailing commas in calls.
  - Allowed APIs: `XMLHttpRequest` (`open`, `setRequestHeader`, `send`, `abort`, `status`, `responseText`, `getResponseHeader`, `onreadystatechange`), `JSON.parse`/`stringify`, `Date.now`, `Date.parse` (ISO, with an `isNaN` fallback to offset 0), `Array.prototype.forEach/map/filter/join/push/slice`, `String(…)`, `Math`, `document.getElementById/createElement/createTextNode`, `cloneNode`, `appendChild/removeChild/insertBefore`, `textContent`, `setAttribute/getAttribute`, `addEventListener`, `setTimeout/clearTimeout/setInterval`, `document.hidden`/`webkitHidden`, `location.reload`.
  - Deny list (AC-10): `fetch`, `Promise`, `async`/`await`, `Map`, `Set`, `WeakMap`, `Symbol`, `Proxy`, `Reflect`, `Intl`, any `toLocale*`, `Object.assign`, `Object.entries/values`, `Array.from/of`, `.includes`, `.find`, `.findIndex`, `.padStart`, `.padEnd`, `.startsWith`, `.endsWith`, `.repeat`, `classList`, `dataset`, `URL`, `URLSearchParams`, `AbortController`, `requestAnimationFrame`, `queueMicrotask`, `structuredClone`, `XMLHttpRequest.timeout` (own timer instead).
  - CSS: CSS 2.1 + flexbox (`display:flex` with `-webkit-` prefixes), `vh`/`vw` each with a `px` fallback declared first (UX rule 3), `@media` queries. No custom properties, no `@layer`, no grid, no flex `gap`, no `calc()` without a fallback, no animations or transitions, system fonts only.
  - HTTPS: TLS 1.2 to `*.vercel.app` (or the final domain) and `*.supabase.co`. Old TV trust stores may lack the current roots (e.g. ISRG Root X1 for Let's Encrypt certificates) [Uncertain: depends on the model and its firmware]. **No code can fix that**; only the real-TV check shows it.

### E · `apps/web/app/tv/[center]/route.ts`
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

### E · `apps/web/lib/tv-labels.ts`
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

### E · `apps/web/lib/tv-page.ts`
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

### E · Client build: TypeScript compiled to ES5 (architect decision (b))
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

### E · `apps/web/public/tv-board.js` (generated ES5, one IIFE, exports `window.WpTvBoard`; source `apps/web/tv-client/tv-board.ts`)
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

### E · `eslint.config.mjs` (variant E only; lint scope only; not a fingerprint input)
Add `'apps/web/public/tv-board.js'` to the existing `ignores` list (generated file). The TS source `apps/web/tv-client/tv-board.ts` is linted by the existing typescript-eslint config like any other `.ts` file. ES5 conformance of the output is enforced by AC-10 (Vitest), not by ESLint: switching one file to espree with `ecmaVersion: 5` needs a direct `espree` dependency, which would change the lockfile.
