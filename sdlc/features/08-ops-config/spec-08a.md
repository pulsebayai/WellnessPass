# Spec 08-A: Queue monitor, daily counts, settings form, centers list
Intent: ./intent.md (approved, owner 16 Dec 2026 ~12:00 IST: O-1 (b), O-2 (b), O-3 (b), O-4 approved, O-5 fixed; P-1..P-8 accepted) · Status: **approved** (owner default under the owner standing instruction 16 Dec 11:47, applied by the orchestrator 16 Dec after reconciliation at 7d4484a/ee46eeb; owner may reverse any default; owner defaults D1–D9 applied; planner items (b)–(h) and tester flags T-A1..T-A10 answered) · Date: 2026-12-16
Drafted by sdlc-architect (technical sections). UX: designer, separately (placeholder heading below). Test strategy: tester, after the UX merge.
Locks: 07 holds the schema lock and the architecture lock until its B16 close-out (roadmap.md l.2). **08-A adds no migration and does not edit architecture.md, roadmap.md or `regression.yml`.** Cross-cutting items are listed under "Proposed architecture changes" for later application.
Evidence tags: [Certain] (file:line, read on `feat/08-ops-config` at ef0e8cb) · [Likely] · [Uncertain]. Migration short names as 07: "M 0610" = `20261206000001_visits_orders.sql`, "M 0420" = `20261204000001_memberships_ledger.sql`, "M 1001" = `20261210000001_queue_states.sql`, "M 1002" = `20261210000002_queue_functions.sql`, "M 1202" = `20261212000002_credit_adjustment.sql`, "M 1501" = `20261215000001_guest_visits.sql`, "M 1502" = `20261215000002_guest_functions.sql`. "web" = `apps/web/`.

## Conflicts with the intent or architecture (read first)
- **None blocking.** Three spec-level refinements of the intent, each decided below or put to the owner:
  1. **Where the form's bounds come from.** The intent says the settings form "validates bounds itself and uses web-local copy" (intent l.65, Constraints, "Android build reuse"); it does not name a source for the bounds. The two interval bounds are imported from `@wp/domain` (`POLL_INTERVAL_MIN_MS`/`POLL_INTERVAL_MAX_MS`, import only) [Certain: packages/domain/src/queue.ts:38–39]. The linger bounds 0–600 exist only in SQL [Certain: M 1001 l.401; M 1002 l.56]; adding them to `@wp/domain` would change `packages/**` and cost a cold Android E2E build, which l.65 excludes. So the linger bounds are web-local constants in `web/lib/platform-settings.ts`, with a comment naming the SQL CHECK. [Certain]
  2. **O-4's change to centers-query case (a) is not used** (A-2 (a) = D2, owner default (16 Dec 11:47)). `loadCenters()` keeps its current behaviour and gains an optional `{ activeOnly }` argument, so case (a) at `web/lib/centers-query.test.ts:109–139` stays green without an edit.
  3. **Where the daily counts live** is not stated in the intent. P-5 adds only "Queue" and "Settings" to the nav. The counts sit on their own route `/console/queue/counts` behind a "Daily counts" tab under Queue, with no new nav entry (A-1 (a) = D1, owner default (16 Dec 11:47)).
- **Order embedding trap (not a conflict, but load-bearing).** `orders` has two FKs to `visits`: `orders_visit_fk (visit_id, user_id, center_id)` [Certain: M 0610 l.64–65] and `orders_visit_center_fk (visit_id, center_id)` [Certain: M 1501 l.21–22]. A PostgREST embed without a hint is ambiguous (PGRST201) [Likely]. An embed hinted to `orders_visit_fk` joins on `user_id`, which is null for guest orders, so **guest orders would silently disappear** [Certain: SQL equality on null; Likely: PostgREST joins on every FK column]. Every read below therefore names `orders!orders_visit_center_fk`.

## User stories & acceptance criteria (08-A)
Personas: CA@A (center admin of active center A), CA@B, PA (platform admin with no center role), S@A (staff of A; not admitted to the console), M (member). Fixture day D at A holds member and guest visits in every outcome, one `refund` and one visit-linked `adjustment`. "No names" means the response, the HTML and the RSC payload contain no display name, phone, `user_id` or `membership_id`.

**Queue monitor `/console/queue`**
- **AC-A1 Open orders.** Given CA@A with active center A, when they open `/console/queue`, then they see every tea and shake order of A's current center-local service day in state `queued` or `preparing` (the TV's open set), grouped by counter (order kind). Each row shows token (`formatToken`), a guest marker when `visits.kind = 'guest'`, state, and time waiting since `orders.queued_at`. Each counter is sorted by `queued_at` ascending (longest wait first, ties by token) and shows open counts (queued, preparing). Two context lines are shown but not listed as rows, each only when non-zero: teas in `served` ("Also {k} teas served, waiting for Tea done.") and shakes in `locked` ("Also {k} shakes locked until their tea is done."), both from active visits of today (UX-3 (a) = D8, owner default (16 Dec 11:47); singular forms in `ux-08a.md` §1b/§7). The monitor offers no action, never lists `locked`, `served`, `completed` or `cancelled` orders as rows, and shows nothing from an earlier service day.
- **AC-A2 No names, no ids.** The monitor's server render and every refresh response contain only the fields in API §1 (center id and name, token, visit kind, order kind, state, `queued_at`, server time, counts). They contain no visit, order or user id, no name and no phone.
- **AC-A3 Refresh (O-3 (b)).** Given the monitor is open and visible, it re-reads every 30 s and on a manual "Refresh now" (the counts page's button stays "Refresh", FR-5), with at most one read in flight. When the tab is hidden it stops reading, and it reads once when the tab is shown again. A staff `advance` at A shows on the monitor within 30 s + 1 s (intent metric 4).
- **AC-A4 Stale.** When at least 2 × 30 s = 60,000 ms have passed since the last good read (`now − lastOkAt ≥ 60_000`, inclusive; `monitorIsStale`, API §1b), the monitor marks itself stale and never shows old rows as current. 60,000 ms is stale, 59,999 ms is not (matches the UX "after 60 s" / "≥ 60 s"). A failed read never clears the last good rows. Offline: auto-refresh is paused and "Refresh now" is disabled (FR-4); staleness still runs on the clock.
- **AC-A5 Center named, never substituted (D-30 for reads).** Each refresh sends the `centerId` the page was rendered for. If the server's current active center (cookie resolved against `access.centers`) is a different center, the answer is 409 `center_changed` with that center's name, no rows are returned, and polling stops. The server never reads the other center instead.
- **AC-A6 Isolation and availability.** Given CA@A, a refresh naming B's id answers 403 `center_unavailable` with no rows (the same answer as a deactivated center or a removed role, so it reveals nothing about B). Given PA, the monitor works for any active center they pick (RLS `is_platform_admin`). A signed-out or no-longer-admitted caller gets 401 `unauthorized`, and the page goes to `/console/access-changed`. S@A and M are never admitted (existing console admission).

**Daily counts `/console/queue/counts?day=YYYY-MM-DD`**
- **AC-A7 Day window (O-2 (b)).** Given CA@A, the page offers A's current center-local service day T and the six days before it. `day` defaults to T. A missing, malformed or out-of-window `day` falls back to T and is never echoed.
- **AC-A8 Visits and outcomes by kind.** For A and day D the page shows, per kind (`member`, `guest`): total visits, served (`status completed`), staff-cancelled (`cancelled`/`staff_cancelled`), day-closed (`cancelled`/`day_closed`), and still active. Each equals the SQL count over `visits where center_id = A and service_day = D` (intent metric 3). The four outcomes add up to the total.
- **AC-A9 Credit-backs (member visits only).** "Credit-backs" = the number of member visits of D that have a `credit_ledger` row with `entry_type in ('refund','adjustment')` and that `visit_id`, matching the D-63 "refunded" flag. It is shown split into refunds and visit-linked adjustments, and as a percentage of D's member visits ("—" when there are none) (UX-4 (a) = D9, owner default (16 Dec 11:47)). Guest visits never count, and unlinked adjustments never count.
- **AC-A10 Drinks served without a credit.** Guest teas served = guest tea orders in `served` or `completed`. Guest shakes served = guest shake orders in `served`. Both equal SQL counts.
- **AC-A11 Waits (P-6, O-1).** Tea wait = `served_at − queued_at` of tea orders with `served_at` set. Shake wait = `served_at − queued_at` (unlock to served) of shake orders with `served_at` set. Both cover members and guests together. Samples are bucketed by the center-local hour of `queued_at` (the per-hour "Teas served"/"Shakes served" columns are these sample counts; `ux-08a.md` §2 footnote). The data layer returns only hours that hold data; the page shows every hour from the first to the last hour with data (a visit or a served order), empty hours in between with 0 and "—" (UX-AC-A32). Each hour shows n, median and p90 by the nearest-rank rule (A-5 (a) = D5, owner default (16 Dec 11:47); API §2.4), plus the whole-day median and p90. Every value equals the SQL check in API §2.4 at millisecond precision (intent metric 2), exposed per wait cell as `data-ms` (API §2.8).
- **AC-A12 Signals (P-7).** Tokens used = `max(token_no)` of D (0 if none), shown "of 9999". Visits per center-local hour of `accepted_at` are shown by kind. The peak hour is the hour with the most visits (members and guests), earliest on a tie. No threshold, colour or alert is attached to any of these.
- **AC-A13 Above 1000 visits.** On a day with 1,200 visits at A (CI fixture), every count equals SQL: the read pages past PostgREST `max_rows` 1000.

**Settings `/console/settings` (platform admin)**
- **AC-A14 Read and save.** Given PA, the page shows the three current values from `platform_settings`. Saving changed, valid values through `platform.settings` writes exactly one `platform.settings_changed` audit row and updates the row. Saving identical values answers `noop` and writes no audit row (intent metric 6). A note says devices pick a change up within 10 minutes (`SETTINGS_REFRESH_MS`).
- **AC-A15 Bounds before any call.** A non-integer value, an interval outside 1000–30000 or a linger outside 0–600 is refused in the form and again in the server action, and no `console-admin` request is sent.
- **AC-A16 Changed meanwhile (A-4 (a) = D4, owner default (16 Dec 11:47)).** If the stored values differ from the values the form was opened with, the save is refused with `settings_changed`, nothing is sent to `console-admin`, and the page shows the current values with the designer's alert (`ux-08a.md` §3c, UX-AC-A31).
- **AC-A17 Access.** CA opening `/console/settings` is redirected to `/console` (the centers-page pattern, `web/app/console/centers/page.tsx:8`). The server action answers `forbidden` for a non-PA before any call. SQL stays the authority (`admin_set_platform_settings` gate, M 1002 l.44–52).

**Centers list (P-2)**
- **AC-A18 Active by default.** Given PA, `/console/centers` and the PA `/console` landing list only active centers. With `?show=inactive`, both list all centers in the existing order (active first, then name, then id). Inactive center detail pages stay reachable by slug.
- **AC-A19 Empty state.** With 0 active centers and ≥ 1 inactive one, the default list does not say "No centers yet". It offers the inactive view (designer's copy).

**Nav (P-5)**
- **AC-A20** "Queue" (both roles, `needsCenter: 'Create a center first'`) and "Settings" (platform admin only) are links directly after "Audit log". "Credits" stays the only "soon" item, last. 07's Audit-log cases (`web/lib/console-nav.test.ts:63–88`) stay green unedited.

**Non-regression**
- **AC-A21** Every 01–07 test stays green except the O-4 rows in "Existing code affected". `mobile-native-unchanged` stays green. No change is made under `packages/**`, `apps/mobile/**`, `supabase/**` or `.github/**`, and the lockfile does not change.

## Functional requirements
- **FR-1 Read path.** The monitor and the counts read the base tables `visits`, `orders` and `credit_ledger` and the `centers` row, under the viewer's own RLS session (`supabaseServer()`). There is no view, RPC, service key or new helper. Why not `staff_queue`: it filters on `my_center_ids('{staff,center_admin}')` only [Certain: M 1502 l.469], so a PA without a center role reads 0 rows. The base-table policies admit CA and PA [Certain: M 1001 l.291–304 visits/orders; M 0420 l.379–384 credit_ledger (center_admin + PA; staff excluded, which does not matter here)].
- **FR-2 Service day.** Today T = the center-local calendar date of the Vercel clock in `centers.timezone`, computed in JS with `Intl.DateTimeFormat('en-CA', { timeZone })` by `centerServiceDay` (`web/lib/service-day.ts`, API §6). This matches `private.service_day` = `(now at time zone tz)::date` [Certain: `supabase/migrations/20261206000002_checkin_functions.sql:9–13`] and the `staff_queue` filter [Certain: M 1502 l.470]. **An unreadable timezone (read error, 0 rows, empty, not a string, or rejected by `Intl`) is an error, with no fallback:** the monitor loader and the counts loader return null (monitor: 503 `error` / "couldn't load" card; counts: "couldn't load" card). This is what the audit page does for its active center: `validTz` returns null and the page sets `readFailed` and shows its error card (`web/app/console/audit/page.tsx:22–30,111–113`); its `Asia/Kolkata` constant is only a display placeholder behind that card, not a fallback, and 08-A does not copy it. Clock skew near midnight: see Risk 4.
- **FR-3 Center.** Pages use `access.activeCenter` (server-side, already checked against `access.centers` by `resolveActiveCenter`, `web/lib/active-center.ts:25–34`). The refresh endpoint takes `centerId` explicitly. It answers `center_unavailable` for any id not in `access.centers` (for a PA that list holds all active centers [Certain: `web/lib/access.ts:67–75`]), and `center_changed` when the id is eligible but is not the current `access.activeCenter`. It never reads a center other than the one named. RLS remains the boundary.
- **FR-4 Monitor refresh.** The client polls at `MONITOR_REFRESH_MS = 30_000` (web-local) while the tab is visible **and online**, with one request in flight and a client time limit of 10 s (`MONITOR_TIMEOUT_MS = 10_000`). **Offline** (`navigator.onLine === false`, plus the `offline`/`online` events): auto-refresh is paused, "Refresh now" is disabled with "Connect to the internet to refresh." (UX §1c, UX-AC-A9), no request is sent; staleness keeps running on the clock; on `online` one read runs at once. D-57's "ignore `navigator.onLine`" amendment applies to the TV only (old TV engines misreport it); the console runs on current desktop browsers and the shell already shows "No connection" from the same signal. **Stale** = `now − lastOkAt ≥ 2 × MONITOR_REFRESH_MS` (inclusive, `monitorIsStale`, web-local), deliberately not `pollIsStale` from `@wp/domain`, which is strict `>` (`packages/domain/src/queue.ts:49–50`) and must stay unchanged (no `packages/**` edit). Waiting times do **not** tick in the browser: each row's "Waiting" is computed once per snapshot as `serverNow − queuedAt` and changes only when a new snapshot lands (UX §1b "not a live ticker"). The pure poller logic is `web/lib/queue-monitor-logic.ts` (API §1b), modelled on `web/lib/tv-board-logic.ts` (testable without a browser).
- **FR-5 Counts are read per request.** They are server-rendered on each navigation, with no auto-refresh (one day can be up to 10 pages). A manual "Refresh" (label stays "Refresh" here; the monitor's is "Refresh now") reloads the route.
- **FR-6 Settings save** = new server action `savePlatformSettings` in `web/app/console/actions.ts`, reusing its local `admit()`/`call()` (they cannot be exported from a `'use server'` file without becoming endpoints). It checks: PA, the idempotency key is a UUID, the six values are integers within the bounds, then a fresh read of `platform_settings` equals the `expected` values, and only then `call('platform.settings', …)`.
- **FR-7 Centers.** `loadCenters(opts?: { activeOnly?: boolean })`. With `activeOnly: true` every page adds `.eq('is_active', true)`, and the keyset paging is unchanged. `CentersSection` gets `showInactive: boolean`. Both `/console/centers` and `/console` parse `?show=inactive` (any other value → active only) and pass `activeOnly: !showInactive`.
- **FR-8 Nav** per AC-A20 in `web/components/console/nav.ts`. New `NAV_ITEMS` order: Centers, Staff, Members, Audit log, **Queue**, **Settings**, Credits (soon).

## UX flows & screens
Authoritative UX section (designer, 16 Dec): **[`ux-08a.md`](./ux-08a.md)** — §0 rules and number formats, §1 Queue monitor (Live queue tab), §2 Daily counts (`/console/queue/counts`), §3 Settings, §4 Centers list, §5 nav, §6 components, §7 copy deck, §8 UX-AC-A1..A30, §9 owner decisions UX-1..UX-5, §10 notes answered in API above (open orders = queued + preparing; GET `/console/queue/live?center=`; center id may be held by the browser; hour buckets + nearest-rank percentile).

## Non-functional requirements
- **Performance (pilot, hundreds of visits/day).** Monitor: one `centers` timezone read plus one `visits` read (active visits of today, embedded orders), using the unique index `visits_token_per_day (center_id, service_day, token_no)` [Certain: M 0610 l.45]. Expected well under 50 ms DB time [Likely; not measured, P-4]. Counts: one `centers` read, 1 visits page (+ embeds), 1 credit-back page. Target server render ≤ 1.5 s p95 from Vercel bom1 [Likely].
- **Above 1000 visits/day.** Visits are keyset-paged by `token_no` (unique within center and day) in pages of `POSTGREST_MAX_ROWS` = 1000 (`web/lib/member-roster-query.ts:10`). The cap is 10 pages (tokens ≤ 9999, D-46), so the loop is bounded by construction. Credit-backs are keyset-paged by `id`. Embedded `orders` (exactly 2 per visit) are not cut by `max_rows`, which limits top-level rows [Likely; AC-A13 proves it]. Any page error → the whole result is null → "couldn't load" card, never partial counts (the `loadCenters` rule).
- **No timing gate in 08** (P-4). A one-off EXPLAIN ANALYZE on dev of the monitor read and the counts read over a 300-visit day (members + guests) is built and rolled back as the probe CA and PA and recorded in plan.md. If a gate is wanted later, it is T19 (Proposed architecture changes).
- **Vercel and Supabase load (O-3).** One open monitor tab ≈ 1,200 requests per 10 h day. Each runs admission (`getUser` + `profiles` + `my_role_assignments`, plus `centers` for a PA: 3–4 round trips, `web/lib/access.ts:49–81`) and 2 reads. That is accepted for a monitor, and egress is small (≤ ~40 rows/response) [Likely].
- **Security.**
  - RLS only. No service key in any 08-A path, and no new grant.
  - Explicit `centerId` on the refresh endpoint (D-30 applied to a polled read: the screen keeps the center it was opened for), checked against `access.centers` and then RLS.
  - Least data (principle 5, P-3). Select lists exclude `user_id`, `membership_id`, names, phones, labels and ids beyond what aggregation needs. Ids used for aggregation (`visits.id`, `credit_ledger.visit_id`) stay on the server and are never serialised to the client. The monitor payload has no id except the rendered center's own id (API §1a item 3): **the only UUID in the monitor's HTML, RSC payload and every `/console/queue/live` body is that center id** (T-A10); visible text and accessible names hold none. The counts page serialises no UUID at all except the same center id where a client component needs it (none planned); `data-ms` values are durations.
  - Platform admins see no names because none are selected. No profile or membership table is read.
  - URL params (`day`, `show`, `center`) are untrusted. They are validated and fall back to a default, and their text is never rendered.
  - The refresh endpoint is GET, read-only, `Cache-Control: no-store`, sends no CORS headers and is same-origin, behind `proxy.ts` (`matcher: ['/console/:path*']`, `web/proxy.ts:38`).
  - Settings: the PA check in the action, bounds and the expected-values check before any call; SQL re-checks gate and bounds. The action never logs its input.
- **Accessibility handoff (designer).** State is shown with text + icon, never colour alone (architecture "Accessibility"). The guest marker is text ("Guest"), not colour. Counts and waits are real `<table>`s with captions and `scope` headers. Refresh status (stale, failed) is announced via `role="status"` without stealing focus. The 30 s update must not re-announce the whole table: tables and status text are not live regions, and a separate hidden announcer speaks only the four events of `ux-08a.md` §1f (`MonitorAnnouncement`, API §1b). Settings fields have labels, units (ms / s) and inline errors tied by `aria-describedby`. The centers toggle is a link or a pressed-state button. An axe test is needed on each new page (tester).
- **Privacy in logs.** No new logging. Sentry `scrubEvent` already covers web.

## Data model changes
**None — 08-A adds no migration.** No table, column, index, policy, grant, function or view changes. Every read uses existing RLS (FR-1). The schema lock is not needed.

## API / interfaces
All new code lives in `apps/web`. "Client" means `supabaseServer()` (the viewer's cookie session).

### 1. Queue monitor read — `web/lib/queue-monitor-query.ts`
```ts
export type MonitorRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: 'tea' | 'shake'; state: 'queued' | 'preparing'; queuedAt: string };
export type MonitorSnapshot = {
  serviceDay: string; serverNow: string; timezone: string;
  tea: MonitorRow[]; shake: MonitorRow[];
  open: { tea: { queued: number; preparing: number }; shake: { queued: number; preparing: number } };
  context: { teaServed: number; shakeLocked: number };   // count lines only (UX-3), never rows
};
export async function loadQueueMonitor(centerId: string): Promise<MonitorSnapshot | null>;
```
- Read 1: `centers` `select('timezone').eq('id', centerId).maybeSingle()`. 0 rows → null (an eligible center that RLS hides means a race with deactivation or role removal; it is answered as 503 `error`, and the next poll gets 403 from the admission check).
- Read 2 (paged by `token_no`, 1000 per page, `.gt('token_no', last)`):
  `visits` `select('token_no, kind, orders!orders_visit_center_fk(kind, state, queued_at)')` `.eq('center_id', centerId).eq('service_day', T).eq('status', 'active').order('token_no').limit(1000)`.
  Only active visits can hold a `queued`/`preparing` order, a `served` tea or a `locked` shake: staff cancel, day close and shake served all move every open order out first, and a visit completes only when its shake is served (architecture "Order states"; deferred consistency check, M 1001 header l.6–7) [Certain].
- Aggregation: rows = orders with `state in ('queued','preparing')`, with `visitKind` from `visits.kind`, each kind sorted by `queued_at` ascending then `token_no` ascending. `open` = row counts by state. `context.teaServed` = tea orders in `served`. `context.shakeLocked` = shake orders in `locked`. `serverNow` = `new Date().toISOString()` at read time. The client shows each row's waiting time as `serverNow − queuedAt` of that snapshot, fixed until the next snapshot (no local ticking, FR-4), so the client clock is never used for waits.
- The `timezone` must pass `centerServiceDay` (FR-2); otherwise → null (no fallback). Each read carries `.abortSignal(AbortSignal.timeout(8_000))`. Any error or null data → null.

### 1a. Monitor refresh endpoint — `web/app/console/queue/live/route.ts` (A-3 (a) = D3, owner default (16 Dec 11:47))
- `GET /console/queue/live?center=<uuid>`. Response headers `Cache-Control: no-store`, `content-type: application/json`.
- Checks, in order (first match answers; every refusal carries no rows):

  | # | Condition | Status | Body |
  |---|---|---|---|
  | 1 | `center` missing or not a UUID | 400 | `{ok:false, code:'invalid_request'}` |
  | 2 | `getConsoleAccess()` = null (signed out, session gone, not admitted) | 401 | `{ok:false, code:'unauthorized'}` |
  | 3 | `getConsoleAccess()` = access error (A-30, transient) | 503 | `{ok:false, code:'error'}` |
  | 4 | `center` ∉ `access.centers` (deactivated, role removed, never eligible), or `access.activeCenter` null | 403 | `{ok:false, code:'center_unavailable'}` |
  | 5 | `center` ≠ `access.activeCenter.id` (switched in another tab) | 409 | `{ok:false, code:'center_changed', activeCenterName}` (the name of a center the viewer may already see in the picker) |
  | 6 | `loadQueueMonitor(center)` = null (read error, timeout) | 503 | `{ok:false, code:'error'}` |
  | 7 | otherwise | 200 | `{ok:true, centerId, centerName, ...MonitorSnapshot}` |

  `center_unavailable` and `center_changed` are web-local codes (not `ERROR_CODES`, so `packages/**` is untouched). Rows 4–5 use only the already-loaded admission data: no extra read, and the cookie is used only to say *that* it changed, never to choose what is read (D-30).
- The client calls with `fetch(url, { cache: 'no-store', redirect: 'manual', signal })` (built by `liveRequest`, API §1b). An opaque redirect (from `proxy.ts` sign-out handling) or a 401 → navigate to `/console/access-changed`. 403 → UX "no longer available" card, polling stops. 409 → UX "center changed" card with `activeCenterName`, polling stops. 400/503, any other status, a 10 s timeout or a network error → a failed attempt (stale logic, AC-A4). A non-JSON body, or a 200 body that fails `parseLiveBody`, counts as a failed attempt. The mapping is `classifyLiveResponse` (API §1b).
- The page `web/app/console/queue/page.tsx` renders the first snapshot on the server through the same `loadQueueMonitor`, then hands `centerId`, the center name and the snapshot to the client component.
- **The center id in the browser (orchestrator question 3): allowed.** The poller holds the center UUID as a prop and sends it as `?center=`. Reasons:
  1. D-30 needs the request to name its center, so the id (or something equivalent) has to come back from the browser on every poll.
  2. A server action does not avoid this. Arguments bound with `.bind(null, centerId)` are serialised into the client payload in the clear, and only closure captures of inline actions are encrypted [Likely: Next.js server-action docs]. Even an encrypted capture is still a value carried by the client.
  3. A center UUID is not personal data (principle 5 is about members). It is already a client prop in 07's own write dialog (`web/components/console/AdjustCreditsDialog.tsx:58,69`, `centerId` prop, D-30).
  4. The 07 review fix #4 (07 spec.md l.617) kept ids out of `AuditFilters` because that component needed none. It was least data for that component, not a ban.
  5. Tampering gains nothing: rows 4–5 and RLS decide. The id stays out of visible text and accessible names (UX rule 2).

### 1b. Monitor poller logic — `web/lib/queue-monitor-logic.ts` (T-A2; pure, no React, no Next, no Supabase import)
The `QueueMonitor` client component only renders `state()` and wires browser events to the poller; every decision below lives here and is unit-tested with an injected env and fake timers (the `tv-board-logic.ts` pattern).
```ts
import type { MonitorSnapshot } from './queue-monitor-query';   // type-only import (the query module is server-only at runtime)
export const MONITOR_REFRESH_MS = 30_000;
export const MONITOR_TIMEOUT_MS = 10_000;
export const MONITOR_STALE_MS = 2 * MONITOR_REFRESH_MS;          // 60_000
export type LiveBody = MonitorSnapshot & { centerId: string; centerName: string };
export type MonitorStopReason = 'center_changed' | 'center_unavailable' | 'access_changed';
export type MonitorStatus = 'live' | 'failed' | 'stale' | 'stopped';
export type MonitorAnnouncement = 'manual_ok' | 'failed' | 'stale' | 'recovered';   // ux-08a.md §1f, in that order
export type MonitorState = {
  body: LiveBody;                    // last good body; never merged with older reads, never cleared by a failure
  lastOkAt: number;                  // env.now() when the last good body was accepted (the server render counts as the first)
  inFlight: boolean;
  manualInFlight: boolean;           // the current read was started by "Refresh now"
  lastAttemptFailed: boolean;
  online: boolean;
  stopReason: MonitorStopReason | null;
  activeCenterName: string | null;   // set only with stopReason 'center_changed'
  announcement: { kind: MonitorAnnouncement; seq: number } | null;   // seq increments per announcement, so equal text can repeat
};
export type MonitorEnv = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  fetch(url: string, init: RequestInit): Promise<Response>;
  isHidden(): boolean;
  isOnline(): boolean;
  navigate(path: '/console/access-changed'): void;
};
export type LiveOutcome =
  | { kind: 'ok'; body: LiveBody }
  | { kind: 'failed' }
  | { kind: 'stop'; reason: MonitorStopReason; activeCenterName?: string };
export type MonitorPoller = {
  start(): void; stop(): void;
  refreshNow(): void;                // no-op while inFlight, offline or stopped (a held read + two presses = 1 request)
  onVisible(): void; onHidden(): void; onOnline(): void; onOffline(): void;
  state(): MonitorState;
};
export function monitorIsStale(lastOkAt: number, now: number): boolean;            // now - lastOkAt >= MONITOR_STALE_MS (inclusive)
export function monitorStatus(s: MonitorState, now: number): MonitorStatus;         // stopped > stale > failed > live
export function nextDelayMs(s: MonitorState, hidden: boolean): number | null;        // null when hidden, offline, stopped or inFlight; else MONITOR_REFRESH_MS
export function waitingMs(row: { queuedAt: string }, serverNow: string): number;    // max(0, Date.parse(serverNow) - Date.parse(row.queuedAt)); fixed per snapshot
export function liveRequest(centerId: string, signal: AbortSignal): { url: string; init: RequestInit };
  // url = `/console/queue/live?center=${encodeURIComponent(centerId)}`; init = { cache: 'no-store', redirect: 'manual', signal, headers: { accept: 'application/json' } }
export function parseLiveBody(json: unknown, centerId: string): LiveBody | null;     // ok === true, centerId equal, every field of API §1 typed and enumerated, rows only queued|preparing; else null
export function classifyLiveResponse(r: { type: string; status: number; json: unknown } | 'timeout' | 'network', centerId: string): LiveOutcome;
  // type 'opaqueredirect' or status 0 with type 'opaqueredirect', or 401 → stop access_changed; 403 → stop center_unavailable;
  // 409 with code 'center_changed' and a string activeCenterName → stop center_changed; 200 + parseLiveBody ok → ok; everything else → failed
export function createMonitorPoller(cfg: { centerId: string; initial: LiveBody; initialAt: number }, env: MonitorEnv, onChange: (s: MonitorState) => void): MonitorPoller;
```
Behaviour (each line is a unit-test row):
- `start()` schedules the first read `MONITOR_REFRESH_MS` after `initialAt` (the server render was the first read) and a stale wake-up at `lastOkAt + MONITOR_STALE_MS`. One read in flight; every read has its own `AbortController` aborted at `MONITOR_TIMEOUT_MS` → `'timeout'` → failed.
- After any answer (ok or failed) the next read is scheduled `MONITOR_REFRESH_MS` after that answer, never overlapping. A manual read replaces the pending timer.
- `onHidden()` clears the read timer (an in-flight read may finish and is applied); `onVisible()` reads once at once (unless inFlight, offline or stopped), then resumes the 30 s cadence.
- `onOffline()` sets `online:false`, clears the read timer, keeps the stale wake-up; `onOnline()` reads once at once. `refreshNow()` is ignored while offline (the button is disabled; the guard is defensive).
- Stale: the stale wake-up fires `onChange` when `monitorIsStale` becomes true, even with no read (hidden, offline, slow); it re-arms after every good read.
- ok → replace `body`, set `lastOkAt`, clear `lastAttemptFailed`. failed → keep `body`, set `lastAttemptFailed`. stop → set `stopReason` (+ `activeCenterName`), clear every timer, never read again; `access_changed` also calls `env.navigate('/console/access-changed')`.
- Announcements (§1f): `manual_ok` when a `refreshNow()` read lands ok; `failed` on the first failure after a good read only; `stale` once when stale begins; `recovered` on the first good read after a failure or a stale period (`recovered` wins over `manual_ok` if both apply). Automatic good reads announce nothing.
- `stop()` (unmount) clears every timer and aborts the in-flight read without changing state.

### 2. Daily counts read — `web/lib/daily-counts-query.ts`
```ts
export type KindCounts = { total: number; served: number; staffCancelled: number; dayClosed: number; active: number };
export type WaitStats = { n: number; medianMs: number; p90Ms: number };
export type DailyCounts = {
  serviceDay: string; days: string[];                    // days = [T, T-1, …, T-6]
  member: KindCounts; guest: KindCounts;
  creditBacks: { total: number; refund: number; adjustment: number };
  guestServed: { tea: number; shake: number };
  waits: { tea: { day: WaitStats | null; byHour: Record<number, WaitStats> }; shake: { day: WaitStats | null; byHour: Record<number, WaitStats> } };   // sparse: only hours with n ≥ 1
  tokensUsed: number;                                    // of TOKEN cap 9999
  visitsByHour: Record<number, { member: number; guest: number }>;   // sparse: only hours with ≥ 1 visit
  peakHour: number | null;
};
export function parseCountsDay(raw: unknown, today: string): string;   // window check, fallback = today
export function countsDays(today: string): string[];                  // [T, T-1, …, T-6], pure calendar arithmetic on YYYY-MM-DD (UTC date math, no timezone)
export function hourRows(c: DailyCounts): number[];                   // UI gap fill: every hour from min to max of the keys of visitsByHour ∪ waits.*.byHour, ascending; [] when none
export async function loadDailyCounts(centerId: string, day: string): Promise<DailyCounts | null>;
export function aggregateDailyCounts(input: { visits: VisitRow[]; creditBacks: CreditBackRow[]; timezone: string; day: string; days: string[] }): DailyCounts; // pure, unit-tested
```
**2.1 Reads**
- `centers` `select('timezone').eq('id', centerId).maybeSingle()`. Error, 0 rows or a timezone that `centerServiceDay` rejects → null (FR-2: no `Asia/Kolkata` fallback). The page computes T with the same helper; null there → the "couldn't load" card.
- Visits (paged by `token_no`):
  `visits` `select('id, kind, status, end_reason, token_no, accepted_at, orders!orders_visit_center_fk(kind, state, queued_at, served_at)')` `.eq('center_id', centerId).eq('service_day', day).order('token_no').limit(1000)` [+ `.gt('token_no', last)`].
- Credit-backs (paged by `id`):
  `credit_ledger` `select('id, visit_id, entry_type')` `.eq('center_id', centerId).in('entry_type', ['refund','adjustment']).not('visit_id', 'is', null).gte('created_at', <day − 1>T00:00:00Z).order('id').limit(1000)` [+ `.gt('id', last)`].
  The lower bound `<day − 1>T00:00:00Z` lies at or before the center-local midnight of `day` for every UTC offset from −12 to +14, and a credit-back is always written after its visit. It is a superset, filtered in JS to `visit_id ∈ member visits of the day`, so no timezone arithmetic is needed. It uses `credit_ledger_center_time (center_id, created_at desc)` [Certain: M 0420 l.85]. Volume is bounded by one credit-back per visit (`credit_ledger_one_credit_back_per_visit`, M 1202 l.27–28).
  Why not embed `credit_ledger` in the visits read: its FK is composite `(visit_id, membership_id) → visits (id, membership_id)` [Certain: M 0610 l.204–205]. The embed probably works [Likely], but the separate read has plain semantics. Why not `visit_id=in.(…)`: 1000 UUIDs ≈ 37 KB of URL.

**2.2 Outcomes** (per kind from `visits.kind`): `active` = `status='active'`; `served` = `status='completed'` (always `end_reason='served'`, CHECK `visits_end_reason`, M 1001 l.26–29); `staffCancelled` = `status='cancelled' and end_reason='staff_cancelled'`; `dayClosed` = `status='cancelled' and end_reason='day_closed'`; `total` = all.

**2.3 Credit-backs** = distinct `visit_id` in the filtered credit-back rows whose visit is `kind='member'` of this day (guest visits can hold none: D-65 DB backstop; the filter is defensive). `refund`/`adjustment` = split by `entry_type` (≤ 1 row per visit, so `total = refund + adjustment`).

**2.4 Waits** (members and guests together):
- Samples: tea orders with `served_at` not null → `wait = trunc_ms(served_at) − trunc_ms(queued_at)`; shake orders likewise (`queued_at` = unlock time, D-58). Cancelled orders never have `served_at` (no edge from served to cancelled) [Certain: architecture "Order states"]. `trunc_ms` = `Date.parse` of the PostgREST timestamp, which keeps ms and drops µs [Likely; the tester pins it with a µs fixture].
- Hour = center-local hour (0–23) of `queued_at` (`Intl.DateTimeFormat(…, { timeZone, hour: 'numeric', hourCycle: 'h23' })`).
- Percentile = **nearest rank**: sort ascending, `value[ceil(p × n) − 1]` (p = 0.5, 0.9). This equals Postgres `percentile_disc(p) within group (order by wait)` [Certain: definition]. The SQL check for tests:
  `percentile_disc(0.5|0.9) within group (order by floor(extract(epoch from o.served_at)*1000) - floor(extract(epoch from o.queued_at)*1000))` grouped by `extract(hour from o.queued_at at time zone c.timezone)`, over `orders o join visits v on v.id = o.visit_id join centers c on c.id = v.center_id where v.center_id = A and v.service_day = D and o.kind = K and o.served_at is not null`.
- `day` = the same over all samples of the kind. `null` / absent hour when n = 0.
- **Sparse in the data layer, filled in the UI.** `aggregateDailyCounts` returns `byHour` and `visitsByHour` with keys only for hours that hold at least one sample / visit; it never invents empty hours and never extends to the current hour. The page renders `hourRows(counts)`: every hour from the first to the last hour present in any of the three maps, empty hours in between shown with 0 and "—" (UX §2 rows rule, UX-AC-A32). Tests compare the data layer with SQL (which also returns only non-empty groups) and the page with the filled rows.
- **The bucket rule is the same for every per-hour wait column.** The UX's per-hour "Teas served" / "Shakes served" columns are the sample counts `n` of the wait buckets, so they are bucketed by the hour the order **joined its queue** (`queued_at`), not by the hour it was served. The designer states this in the footnote under the table (`ux-08a.md` §2, l.164: "Teas served and Shakes served are counted in the hour the order joined its queue, the same hour as its wait."; planner check (g)); column names stay short.
- **Method: nearest rank (= `percentile_disc`), not `percentile_cont`** (A-5 (a) = D5, owner default (16 Dec 11:47)). Metric 2's exact-match test uses the SQL above verbatim.

**2.5 Signals**: `tokensUsed = max(token_no)` (0 if none). `visitsByHour` = center-local hour of `visits.accepted_at`, per kind. For a member that is the check-in time; for a guest it is the creation time (the guest insert sets `accepted_at`, M 1502 l.111). `peakHour` = argmax of member + guest, earliest hour on a tie, null if no visits.

**2.6 Guest drinks served**: tea orders of guest visits with `state in ('served','completed')`; shake orders of guest visits with `state = 'served'`.

**2.7 Page** `web/app/console/queue/counts/page.tsx`: `requireConsoleAccess()`, no active center → designer's "Create a center first" state. `day = parseCountsDay(searchParams.day, T)`. Renders `loadDailyCounts(access.activeCenter.id, day)`. null → "couldn't load" card with a retry link built from the parsed day. Credit-backs percentage = `creditBacks.total / member.total` formatted by `formatPercent` ("—" when `member.total` = 0), with "{r} refunds · {a} adjustments" (UX-4 (a) = D9).

**2.8 `data-ms` on wait cells (T-A1, accepted).** Every wait `<td>` of the counts page (median and p90, every hour row and "Whole day", tea and shake) carries `data-ms="<integer>"` = the exact `medianMs`/`p90Ms` from `aggregateDailyCounts`; cells showing "—" carry none. It is a testability attribute, not visible and not read by assistive technology (no ARIA change). It holds a duration only, no id or personal data, so it is allowed in the HTML/RSC payload (NFR Security). The visible text is `formatWaitStat(ms)` (API §7).

### 3. Settings — `web/lib/platform-settings.ts`, `web/app/console/settings/page.tsx`, `web/app/console/actions.ts`
```ts
// web/lib/platform-settings.ts
export const LINGER_MIN_S = 0; export const LINGER_MAX_S = 600;   // = platform_settings CHECK (M 1001 l.401)
export type PlatformSettings = { staffPollIntervalMs: number; tvPollIntervalMs: number; tvServedLingerS: number };
export function settingsError(s: PlatformSettings): null | { field: keyof PlatformSettings; code: 'invalid_value' }; // intervals: Number.isInteger && POLL_INTERVAL_MIN_MS..POLL_INTERVAL_MAX_MS (@wp/domain); linger: LINGER_MIN_S..LINGER_MAX_S
export async function loadPlatformSettings(): Promise<PlatformSettings | null>;
// read: platform_settings select('staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s').maybeSingle() — the 3-column grant (M 1001 l.412); 0 rows or error → null

// web/app/console/actions.ts (new export)
export type SaveSettingsInput = { idempotencyKey: string; expected: PlatformSettings; next: PlatformSettings };
export type SaveSettingsResult = { ok: true; noop: boolean; saved: PlatformSettings } | ActionFailure | { ok: false; code: 'settings_changed'; current: PlatformSettings };
export async function savePlatformSettings(input: SaveSettingsInput): Promise<SaveSettingsResult>;
```
- Guard (A-4 (a) = D4, owner default (16 Dec 11:47)). Steps: `admit()` → not PA → `forbidden`. Key not a UUID → `invalid_request`. `settingsError(expected)` or `settingsError(next)` → `invalid_value`. `loadPlatformSettings()` null → `error`. Current ≠ `expected` → `settings_changed` + `current` (web-local code, not in `ERROR_CODES`, so `packages/**` is untouched). Then `call('platform.settings', { idempotencyKey, staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS })` [Certain body keys: `supabase/functions/console-admin/index.ts:217–228`]. Success → `{ok:true, noop: r.noop === true, saved}`.
- Failure codes passed through: `invalid_value`, `forbidden`, `idempotency_conflict`, `rate_limited`, `error`. `unauthorized`/`pin_change_required` redirect via `call()` (`web/app/console/actions.ts:42–46`). Idempotency keys follow D-48 as 07 amended it (13 Dec): the same key only after no answer (network, timeout, 5xx), a new key after any definite answer or a changed value (UX §3b).
- `ConsoleAction` in `web/lib/supabase-server.ts:123` gains `'platform.settings'` (P-8). `ledger.adjust` is left as 07 left it.
- Page: PA only (CA → `redirect('/console')`). null → "couldn't load" card.
- Units (UX-2 (a) = D7, owner default (16 Dec 11:47), whole seconds): the form shows and accepts whole seconds. The action receives **milliseconds** for the intervals (`seconds × 1000`) and seconds for linger, exactly the `platform.settings` body. `settingsError` validates the ms/s values, so a stored non-whole-second interval (possible only from an old raw call) is still a valid `expected` value.
- The expected-values check narrows but does not close a lost update between the read and the SQL update. SQL has no compare-and-set on settings [Certain: M 1002 l.67–79]. Accepted: one platform-wide row, a handful of PAs, and the audit row records before/after (Risk 6).

### 4. Centers — `web/lib/centers-query.ts`, `web/components/console/CentersTable.tsx`
- `loadCenters(opts: { activeOnly?: boolean } = {})`: `activeOnly` true → `.eq('is_active', true)` on every page. Otherwise byte-for-byte the current query (`web/lib/centers-query.ts:17–32`).
- `CentersSection({ retryHref, showInactive })` calls `loadCenters({ activeOnly: !showInactive })`. Toggle link: `?show=inactive` ↔ none. The retry link keeps the parsed toggle.
- AC-A19: when `activeOnly` returns 0 rows, the section needs to know whether inactive centers exist. That is one extra `centers` `select('id').eq('is_active', false).limit(1)` only in that case.

### 5. Nav — `web/components/console/nav.ts`
```ts
{ kind: 'link', label: 'Queue', href: '/console/queue', roles: ['platform_admin', 'center_admin'], needsCenter: 'Create a center first' },
{ kind: 'link', label: 'Settings', href: '/console/settings', roles: ['platform_admin'] },
{ kind: 'soon', label: 'Credits' },
```
(inserted after "Audit log"; the two `soon` entries for Queue and Settings are removed.)

### 6. Service day — `web/lib/service-day.ts` (T-A3; pure)
```ts
export function validTimezone(tz: unknown): string | null;              // non-empty string accepted by Intl.DateTimeFormat; else null
export function centerServiceDay(tz: unknown, atMs: number): string | null;   // 'YYYY-MM-DD' of atMs in tz via Intl 'en-CA'; null if validTimezone(tz) is null (FR-2, no fallback)
export function centerHour(tz: string, iso: string): number;           // 0–23, Intl { hour: 'numeric', hourCycle: 'h23' } (API §2.4/2.5)
```
Used by `loadQueueMonitor`, `loadDailyCounts`, `aggregateDailyCounts` and both pages. `parseCountsDay` and `countsDays` live in `daily-counts-query.ts` (they take T as input).

### 7. Number formats — `web/lib/ops-format.ts` (T-A3; pure, web-local per UX §0.6, never `packages/**`)
```ts
export const NO_DATA = '—';
export function formatCount(n: number): string;                 // en-IN grouping, 0 → '0'
export function formatTokensUsed(highest: number): string;      // '{formatCount(highest)} of 9,999'
export function formatMonitorWaiting(ms: number): string;       // floor minutes: 'Under 1 min' | '{m} min' | '{h} h {m} min'
export function formatWaitStat(ms: number | null): string;      // null → NO_DATA; nearest second: '{s} s' | '{m} min {s} s' ('4 min' when s = 0) | '{h} h {m} min'
export function formatPercent(part: number, whole: number): string;   // whole 0 → NO_DATA; >0 and <0.5 % → '<1%'; else whole percent, half up
export function formatHourBucket(hour: number): string;         // '7–8 am', '11 am – 12 pm', '12–1 pm', '11 pm – 12 am'
```
Tokens use `formatToken` from `@wp/domain` (import only). Screen-reader variants (e.g. "token 0 1 5", "no data") are the component's job, from UX §0.6/§7.

### 8. Plan-review additions (architect, 16 Dec, from plan-08a.md P-A3..P-A6)
- `web/lib/centers-query.ts`: `loadCentersList(showInactive: boolean): Promise<{ rows: CenterRow[]; inactiveExist: boolean } | null>` — wraps `loadCenters({ activeOnly: !showInactive })` and sends the §4 probe only when the active list is empty; `inactiveExist` picks the empty-card copy only (P-A3).
- `web/lib/centers-query.ts`: `parseShowInactive(raw: unknown): boolean` — `raw === 'inactive'`, anything else false; used by `/console` and `/console/centers` (P-A3).
- `web/lib/daily-counts-query.ts`: exported `VisitRow` / `CreditBackRow` = the §2.1 select strings as types; order `state` is `OrderState` from `@wp/domain` (type-only import) (P-A4).
- `web/lib/daily-counts-query.ts`: `loadCenterTimezone(centerId: string): Promise<string | null>` — the §2.1 centers read through `validTimezone`; used by `loadDailyCounts` and the counts page to compute T; the double PK read per render is accepted (P-A5).
- `web/components/console/QueueTabs.tsx`, `QueueCounterTable.tsx`, `GuestTag.tsx`, `DayPicker.tsx` — the UX §6 components as their own files; `DailyCountsView.tsx` holds UX §6's "DailyCounts sections"; the confirm dialog lives in `SettingsForm.tsx` (P-A6).

### 9. W1a API rulings (architect, 16 Dec, tester questions while drafting A2–A6)
Binding for tests and builder; they narrow §3/§4/§6/§7/§8, they do not change UX copy.
1. **`formatHourBucket(h)`, h integer 0–23**: label = `{start}–{end} {half}` when start hour h and end hour h+1 are in the same half (am = 0–11, pm = 12–23, with hour 24 counted as "am", next day), else `{start} {halfStart} – {end} {halfEnd}`; 12-hour numbers (0 and 12 → "12"). So **0 → "12–1 am"** (both am; literal same-half rule, UX §0.6), 7 → "7–8 am", **11 → "11 am – 12 pm"**, **12 → "12–1 pm"**, 13 → "1–2 pm", 23 → "11 pm – 12 am". Reason: the UX rule applied literally; only 11 and 23 cross a half.
2. **`formatWaitStat(ms)`**: first `s = Math.round(ms / 1000)` (whole seconds, half up), then split that integer: s < 60 → "{s} s"; s < 3600 → "{m} min {r} s" ("{m} min" when r = 0); else "{h} h {m} min" with `m = Math.floor((s % 3600) / 60)` (remaining seconds dropped, never rounded into minutes). Examples: 59,499 → "59 s"; 59,500 → "1 min" (60 s after rounding, not a minute rounding); 3,599,499 → "59 min 59 s"; 3,599,500 → "1 h 0 min"; **1 h 12 min 40 s (4,360,000) → "1 h 12 min"**; 1 h 12 min 59.6 s → "1 h 13 min" (rounds to 4,380 s first). Reason: one rounding step (to the second) for every range, then pure truncation, the same floor the monitor uses for minutes; no range rounds minutes.
3. **`formatPercent(part, whole)`**: whole 0 → "—"; part > 0 and `part * 100 / whole < 0.5` → "<1%"; else `` `${Math.round(part * 100 / whole)}%` `` (exact half up; 29/200 → "15%", 1/8 → "13%", 1/200 → "1%"). Reason: inputs are non-negative integers, so `part*100/whole` is a correctly rounded IEEE division and an exact .5 stays exact; checked equal to the integer form `floor((200·part + whole) / (2·whole))` for every whole ≤ 5,000.
4. **`settingsError(s)`** with several invalid fields returns the **first** in declaration order: `staffPollIntervalMs`, then `tvPollIntervalMs`, then `tvServedLingerS`. Reason: deterministic, matches the form's field order; the action only needs one `invalid_value`.
5. **`centerHour(tz, iso)`** accepts PostgREST `timestamptz` text as returned (`2026-12-16T09:20:00.123456+00:00`, any 0–6 fraction digits, `+HH:MM` offset or `Z`), parsed with `Date.parse` and formatted with `Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' })` → `Number(...)`, 0–23 (midnight is 0, never 24). Reason: the fraction below a millisecond cannot change the hour; verified on Node (`…18:29:59.999999+00:00` in `Asia/Kolkata` → 23, `…18:30:00+00` → 0).
6. **`loadPlatformSettings()`** makes exactly `from('platform_settings').select('staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s').maybeSingle()` on the server client, with **no `abortSignal`** and no other filter. Reason: the existing 05 read (`apps/mobile/src/lib/queue.ts:43`, `select('staff_poll_interval_ms').maybeSingle()`) has no per-call signal either; its limit comes from the mobile client's global `timedFetch` (D-53, 10 s for `/rest/v1/`). The web server client has no global fetch limit and no console server read sets one (only the `pin-login`/`pin-change`/`console-admin` function fetches use `AbortSignal.timeout(15_000)`); 08-A adds none, consistent with the other console loaders (Vercel's function limit is the backstop).
7. **`parseShowInactive(raw)`** is strict `raw === 'inactive'`; arrays, other case, whitespace, `'1'` → false. Confirmed.
8. **`loadCentersList(true)`** returns `loadCenters({ activeOnly: false })` rows in the existing sort (active first, then name, then id, code-unit comparison; `centers-query.ts:34`), unchanged; `loadCentersList(false)` keeps that sort over active rows. Confirmed.

**W1b (A7–A8) rulings (architect, 16 Dec, tester questions on `queue-monitor-query.test.ts` / `queue-monitor-logic.test.ts`, wp-08-w1b bcfbdc5).** Binding; they narrow §1/§1b.
9. **A rejected (thrown) builder in `loadQueueMonitor` → `null`**, the same as `{error}` or null data, so the route answers 503 `error` (row 6), never 500. The function catches every rejection, `AbortError` from the deadline included, and logs nothing that has row data in it. Reason: §1 already says "any error → null". A 500 would expose a framework error page. A transient failure must feed the client's stale logic (AC-A4), not a crash path.
10. **`queuedAt` is passed through unchanged** (the PostgREST `timestamptz` text). Rows are sorted by `queuedAt` with plain code-unit string comparison (`<`/`>`, not `localeCompare`), then by `tokenNo` ascending. Reason: PostgREST returns `timestamptz` in the session time zone, which is UTC on Supabase (`+00:00`) [Likely: platform default, no role-level override in our migrations]. Postgres trims trailing zeros in the fraction, and `'+'` < `'.'` < `'0'…'9'` in code units, so for one offset string order equals chronological order down to the microsecond. `Date.parse` would drop the µs and turn real differences into ties, which SQL `order by queued_at` does not have. Waiting times keep `Date.parse` (`waitingMs`, ms precision). Fixtures use one offset format; mixed offsets are out of contract.
11. **`parseLiveBody` returns a new object with exactly the `LiveBody` keys.** `ok` is stripped and unknown keys are dropped at every level (top level, each row, `open`, `context`). Rows are rebuilt with their five fields. Reason: `state.body` is typed `LiveBody`. Least data: nothing the server did not promise reaches React state. This also makes the return value deterministic to assert. **Test change:** assert `toEqual(<LiveBody without ok>)` and `not.toHaveProperty('ok')` (not only `toMatchObject`), and add one case where an extra top-level key and an extra row key are dropped.
12. **`parseLiveBody` also rejects (→ null):** (a) a row whose `kind` differs from its list (a shake row in `tea`, a tea row in `shake`); (b) a `tokenNo` that is not an integer in 1–9999 (D-46 cap); (c) `open` counts that differ from the row counts per kind and state. Reason: the server builds `open` from the same rows with no cap (§1 pages every row), so a mismatch can only come from a corrupt or foreign body. Failing closed turns it into a visible failed attempt instead of a wrong board. Each check costs one pass over ≤ 9,999 rows. **Test change:** add these three rejection cases to the `parseLiveBody` table (l.≈420).
13. **After `stop()`**, `state()` is left exactly as it was (`inFlight` included, even when `true`) and `onChange` is never called again. That covers the aborted read's rejection and every later timer. Confirmed (tester's keep). Reason: §1b "without changing state". The component is unmounting and nothing renders the state.
14. **Offline at creation: the poller starts offline** (b). `state().online = env.isOnline()` at `createMonitorPoller`. If it is false, `start()` schedules **no read** and only arms the stale wake-up at `initialAt + MONITOR_STALE_MS`. `refreshNow()` is ignored, and `onOnline()` reads once at once and then resumes the cadence. Reason: the poller then stands alone and does not depend on the component firing `onOffline()` after mount, and it matches the `onOffline()` rule (read timer cleared, stale wake-up kept). **Test change:** add a test (created with `isOnline() → false`, start, advance past 30 s → 0 fetches, `online:false`; stale `onChange` at 60 s; `onOnline()` → 1 fetch at once).
15. **One shared deadline per `loadQueueMonitor` call:** exactly one `AbortSignal.timeout(8_000)` is created at the start of the call, and that same signal goes to every request (the centers read and every visits page). Reason: the 8 s exists to answer before the client's 10 s `MONITOR_TIMEOUT_MS`. A signal per page would let a multi-page read run 8 s × pages after the client has given up. A single deadline caps the whole route at about 8 s. With 1000 rows per page, a pilot day is one page, so nothing is lost. **Test change:** in "every read carries abortSignal" (l.177), tighten to `timeoutSpy` called exactly once with `8_000`, with the same signal instance on all three requests.
16. **The visits select string is matched exactly**, whitespace included: `'token_no, kind, orders!orders_visit_center_fk(kind, state, queued_at)'` (one space after each comma, none inside the parentheses or around `!`). Confirmed. Reason: §1 is the contract text, and an exact match also pins the load-bearing FK hint (Risk 1: `orders_visit_fk` joins on `user_id`, which is null for guest orders).

## Existing code affected
| File | Change | Tests touching it today |
|---|---|---|
| `web/components/console/nav.ts:31–35` | Queue + Settings links, two `soon` rows removed | `web/lib/console-nav.test.ts` (all cases); `e2e/console-shell.spec.ts` nav cases (l.~455–485: Members, unaffected [Likely]) |
| `web/lib/centers-query.ts:17–32` | optional `{ activeOnly }` | `web/lib/centers-query.test.ts` (a)–(e), l.250 source check |
| `web/components/console/CentersTable.tsx:49–80` | `showInactive` prop, toggle link, empty-state variant | centers-query.test.ts l.250 (import check, still satisfied); `e2e/centers.spec.ts`, `e2e/console-a11y.spec.ts:37–54`, `e2e/console-shell.spec.ts:245,350`, `e2e/offline.spec.ts:115,128`, `e2e/error-copy.spec.ts:137` (all use active fixture centers or create a new active one [Certain for the lines read]) |
| `web/app/console/centers/page.tsx`, `web/app/console/page.tsx` | pass `showInactive` from `searchParams.show` | same as above |
| `web/lib/supabase-server.ts:123–137` | `ConsoleAction` + `'platform.settings'` | none direct |
| `web/app/console/actions.ts` | new export `savePlatformSettings` | `web/lib/console-actions-*.test.ts` (existing exports unchanged) |
| new: `web/lib/queue-monitor-query.ts`, `web/lib/queue-monitor-logic.ts` (API §1b), `web/lib/daily-counts-query.ts`, `web/lib/service-day.ts` (API §6), `web/lib/ops-format.ts` (API §7), `web/lib/platform-settings.ts`, `web/app/console/queue/page.tsx`, `web/app/console/queue/live/route.ts`, `web/app/console/queue/counts/page.tsx`, `web/app/console/settings/page.tsx`, `web/components/console/QueueMonitor.tsx` (client), `DailyCountsView.tsx`, `SettingsForm.tsx` (client) | — | — |

**Existing tests that change (owner O-4; nothing else may change):**
1. `apps/web/lib/console-nav.test.ts:11–36`: in the three characterization cases, the loops `for (const label of ['Credits', 'Queue', 'Settings'])` at l.14, l.24 and l.33 shrink to `['Credits']` (the Credits "soon" assertions stay), and the title at l.11 drops "Queue/Settings". New Queue/Settings assertions go in a new describe. Cases l.38–42 and l.47–88 are unedited.
2. `apps/web/lib/centers-query.test.ts:109–139` case (a): **not needed under decision A-2 (a)** (no-argument behaviour unchanged). Needed only if the owner picks A-2 (b): then l.137–138 ("no other filter … `eq`") change to expect `eq('is_active', true)` on every page.
3. `apps/web/e2e/centers.spec.ts:267–268`: `page.goto('/console/centers')` → `page.goto('/console/centers?show=inactive')` before asserting the "○ Inactive" row. The alternative (drop l.267–268 and keep the detail check at l.265) loses list coverage, so it is not recommended.

`e2e/console-a11y.spec.ts:37–44` keeps its 90 s hosted limit unedited in 08-A (its removal is a D-62 change after merge, P-2).

## Backward compatibility
- No schema, function, grant or Edge Function change, so no deploy-order step and no down script. Rollback = revert the web commit [Certain].
- `loadCenters()` with no argument is unchanged (A-2 (a)). The only behaviour change for existing users is the PA centers list and landing hiding inactive centers by default, which the owner approved in P-2.
- `platform.settings` request and response shapes are unchanged. The form is a new client of the existing action.
- Mobile, TV and Edge Functions are untouched, and so is the E2E APK fingerprint (no `packages/**` or lockfile change).
- The shared `platform_settings` row: PR CI runs Playwright with `workers: 1, fullyParallel: false` (`web/playwright.config.ts:21–22`), so 08's settings e2e and `e2e/audit-log.spec.ts:610` (UX-AC-21) never interleave in one run [Certain]. Both must restore 2000/2000/60 and be local-only.

## Test strategy
(tester, 16 Dec 2026, draft for the owner spec gate. Written from AC-A1..A21, FR-1..FR-8, the API §1–§5, NFR, Risks 1–10, decisions A-1..A-6 (tests assume the recommendations: A-1 (a), A-2 (a), A-3 (a), A-4 (a), A-5 (a), A-6 (b)), the designer's UX-AC-A1..A30 (`ux-08a.md` §8), intent metrics 2–7 and O-4, and 07's test strategies (spec.md, spec-07b.md). The architect's names and API win over UX text. Every file:line below was read on `feat/08-ops-config` at 4276de2. Re-aligned by the tester at 7d4484a with the architect's reconciliation: inclusive stale, no timezone fallback, "Refresh now", no local ticking, sparse buckets + `hourRows`, offline pause, API §1b/§6/§7, `data-ms`, settings e2e all L, psql guard.) Suites and places as 07: **vt** Vitest `apps/web/lib/**/*.test.ts` (node; `// @vitest-environment jsdom` for components, the `console-dialogs-redirect.test.ts` harness: react-dom/client + `act`, `createElement`) · **pw** Playwright `apps/web/e2e/` · **pg** pgTAP · **S** `@smoke` (prod-safe, read-only, token-less). Where: **PR** = CI ephemeral stack · **L** = ephemeral only (writes, timezone trick, direct SQL, deactivating every center, real-clock waits) · **N** = also the hosted-dev nightly (read-only; 08-A adds **0 hosted rows**) · **M** = manual (release checklist). Every new test goes red before its step's code (D-44: the tester's handoff records run id, failing test names, reason); vt runs locally first; pw goes red → green in CI only (D-08). Copy is typed from `ux-08a.md` §7, never imported from source.

### 1. Files (all under test paths; no pg, fn, mo or sh file)
New vt (modules loaded with a **non-literal specifier and a local type**, the `centers-query.test.ts` / `tv-board-logic.test.ts` pattern, so `typecheck` and `next build` stay green before the module exists):
- `lib/ops-format.test.ts` — `web/lib/ops-format.ts` (API §7): `NO_DATA`, `formatCount`, `formatTokensUsed`, `formatMonitorWaiting`, `formatWaitStat`, `formatPercent`, `formatHourBucket`, typed from UX §0.6 (never imported expectations). Boundaries: `formatMonitorWaiting` 59,999 ms → "Under 1 min", 60,000 → "1 min", 3,600,000 → "1 h 0 min"; `formatWaitStat` null → "—", 59,499 → "59 s", 59,500 → "1 min", 239,500 → "4 min" (nearest second, s = 0); `formatPercent` whole 0 → "—", 1/201 → "<1%", 1/200 → "1%" (half up); `formatHourBucket` 7, 11, 12, 23 → the four API §7 examples.
- `lib/service-day.test.ts` — `web/lib/service-day.ts` (API §6): `validTimezone`, `centerServiceDay`, `centerHour` (cases in §3 rows A7, A11).
- `lib/daily-counts.test.ts` — `aggregateDailyCounts` (golden day, sparse buckets), `hourRows` (UI gap fill), `parseCountsDay`, `countsDays`, and the two reads of API §2.1 with a fake client (select strings, filters, paging, null on any page error, null on an unreadable timezone).
- `lib/queue-monitor-query.test.ts` — `loadQueueMonitor` reads (fake client) and aggregation (rows, sort, open counts, context counts, key sets, null on an unreadable timezone).
- `lib/queue-monitor-logic.test.ts` — every export and behaviour line of API §1b (`MONITOR_REFRESH_MS`/`MONITOR_TIMEOUT_MS`/`MONITOR_STALE_MS`, `monitorIsStale`, `monitorStatus`, `nextDelayMs`, `waitingMs`, `liveRequest`, `parseLiveBody`, `classifyLiveResponse`, `createMonitorPoller`) with an injected `MonitorEnv` and fake timers (06 `tv-board-logic.test.ts` model).
- `lib/queue-live-route.test.ts` — `GET /console/queue/live`, all 7 rows of the API §1a table (`access-changed-route.test.ts` harness).
- `lib/platform-settings.test.ts` — `settingsError`, `LINGER_MIN_S`/`LINGER_MAX_S`, `loadPlatformSettings` select.
- `lib/console-actions-settings.test.ts` — `savePlatformSettings` (`console-actions-adjust.test.ts` pattern; guard "08 savePlatformSettings not built").
- `lib/settings-form.test.ts` (jsdom) — validation, units, dialog, D-48 keys, redirect rethrow, offline.
- `lib/ops-pages.test.ts` — server pages called as async functions (`audit-filters-props.test.ts` pattern): monitor props, counts error card and `day` fallback, settings redirect for CA.
- `lib/centers-active.test.ts` — `loadCenters({ activeOnly })` and the AC-A19 inactive probe. **A new file, so `centers-query.test.ts` stays byte-identical** (A-2 (a)).
- `lib/console-nav.test.ts` — O-4 edit (§9 #1) plus a new describe "console nav: Queue and Settings (08-A, AC-A20, UX-AC-A1)".

New pw: `e2e/queue-monitor.spec.ts` (real data, L + read-only N), `e2e/queue-monitor-states.spec.ts` (the client states: the page's own `/console/queue/live` answers are routed by `page.route`, `page.clock` steps time; the TV-board pattern, `e2e/tv-board.spec.ts:6`), `e2e/daily-counts.spec.ts`, `e2e/console-settings.spec.ts`, `e2e/centers-active.spec.ts`, `e2e/ops-a11y.spec.ts`; appends to `e2e/smoke.spec.ts`; O-4 edit of `e2e/centers.spec.ts:267`. Helpers: **`e2e/test-utils/local-sql.ts`** (new: runs `execFileSync('psql', [...])` with no shell, `-X -A -t -v ON_ERROR_STOP=1`, against the **constant** `postgresql://postgres:postgres@127.0.0.1:54322/postgres` (never read from the environment); throws before any spawn unless `SUPABASE_URL` is `http://127.0.0.1:<port>` or `http://localhost:<port>` and `WP_BASE_URL` is unset or starts with `http://localhost` (the `local` rule of `playwright.config.ts:4–5`); exports the same check as `isLocalStack()`, and every L test calls `test.skip(!isLocalStack(), …)` before touching it, so the hosted nightly skips L tests instead of failing in the guard; never prints a result row; the web e2e job already has `psql` and that DB URL, `.github/workflows/ci.yml:229–230` step "Disable wp-* cron jobs", so **no CI change**; its own unit cases sit in `lib/local-sql-guard.test.ts` (hosted `SUPABASE_URL` → throws, `WP_BASE_URL=https://…` → throws, look-alike `http://127.0.0.1.evil.test:54321` → throws, `execFileSync` never called on refusal) and `e2e/test-utils/ops.ts` (table reader by `scope` headers, the UX §0.6 formatter re-typed from the UX, the SQL checks of §4).

### 2. Characterization first
None needed as a separate step. Everything 08-A changes is already pinned: nav (`console-nav.test.ts`), the centers loader (`centers-query.test.ts` (a)–(e), l.250), the centers list (`centers.spec.ts`, `console-a11y.spec.ts:37–54`), the settings function (pgTAP `0039_platform_settings`, `audit-log.spec.ts:610`), and the RLS read paths (§6). 08-A writes no SQL.

### 3. AC → test map
| AC | Tests (file: cases) | Where | Plan step type |
|---|---|---|---|
| A1 | vt queue-monitor-query: rows = orders in `queued`/`preparing` only (fixture visit holding every state: `locked`, `served`, `completed`, `cancelled` never rows); `visitKind` from `visits.kind`; per-kind sort `queued_at` asc then `token_no` asc (a shake unlocked later with a lower token sorts after; a tie on the same `queued_at` string → token); `open` counts by state; `context.teaServed` = tea `served`, `context.shakeLocked` = shake `locked`; `serverNow` is an ISO string. vt logic `waitingMs`: `serverNow − queuedAt` in ms, clamped at 0 when `queuedAt` is after `serverNow`, independent of `env.now()` (no client clock). pw states (N, **no local ticking**, FR-4): a routed snapshot with a row queued 4 min before `serverNow` shows "4 min"; `page.clock` advanced 25 s and 29 s with no new snapshot → the text is still "4 min"; the next routed snapshot (new `serverNow`) changes it. pw queue-monitor (L): §5 fixture at throwaway X → tea and shake tables list exactly the expected tokens in that order (row testIDs §13), states "○ In queue" / "◐ Preparing", "◇ Guest" on guest rows only, count lines, the two context lines (UX-AC-A3, A4) | PR | web UI |
| A2 | vt queue-monitor-query: snapshot key set exactly `serviceDay, serverNow, timezone, tea, shake, open, context`, row key set exactly `tokenNo, visitKind, kind, state, queuedAt`; the visits select holds no `id`, `user_id`, `membership_id`. vt queue-live-route: 200 body key set exactly `ok, centerId, centerName` + the snapshot keys. vt ops-pages: the client component's props are exactly `{centerId, centerName, snapshot}` (walk of `props`). pw (L): HTML, RSC payload (`RSC: 1` fetch) and every `/console/queue/live` body contain none of the fixture's visit ids, membership ids, user ids, pool member names or phones (any form: `+91`, 10 digits, spaced), and **the only UUID in them is X's id** (T-A10); visible text and accessible names hold no UUID | PR; L | web UI |
| A3 | vt queue-monitor-logic (API §1b behaviour lines): constants 30 000 / 10 000 / 60 000; `start()` → first read at `initialAt + 30 000` (none at 29 999); next read 30 000 ms after the last answer (ok or failed), never overlapping; one in flight (`refreshNow()` during a read sends nothing; a held read + two presses = 1 request); a manual read replaces the pending timer (no extra automatic read 30 s after the old schedule); `refreshNow()` no-op while stopped; `onHidden()` clears the read timer and an in-flight read is still applied; `onVisible()` → exactly one read at once (none if inFlight, offline or stopped), then 30 s cadence; `nextDelayMs` null when hidden, offline, stopped or inFlight, else 30 000; time limit 10 000 ms aborts the read's own `AbortController` → failed attempt; `liveRequest` exact url (`encodeURIComponent`) and init `{cache:'no-store', redirect:'manual', signal, headers:{accept:'application/json'}}`; `stop()` clears every timer, aborts the in-flight read and leaves `state()` unchanged. pw states (N): button name exactly "Refresh now" (busy "Refreshing…"); cadence by request count with `page.clock` (0 reads while hidden, 1 on return; "Refresh now" pressed twice during a held read → 1 request). pw daily-counts (N): the counts page button is "Refresh" (FR-5), reloads the route with the parsed `day`, and no request is sent by the page during 60 s of `page.clock` (no auto-refresh). pw queue-monitor (L, **metric 4**, real clock): 2 staff advances (pool staff, `queue-action`), sample = DOM change (MutationObserver stamp, `tv-visibility.spec.ts` method) − the staff call's answer; every sample printed; gate max ≤ 31 000 ms; `test.setTimeout(120_000)` | PR; N; L | web UI |
| A4 | vt queue-monitor-logic: `monitorIsStale(lastOkAt, now)` is `now − lastOkAt ≥ 60_000` (web-local, inclusive; T-A7 as answered): 59,999 ms → not stale, 60,000 ms → stale; the source of `queue-monitor-logic.ts` does not import `pollIsStale`; the stale wake-up fires `onChange` at exactly `lastOkAt + 60 000` with no read (hidden, offline, or a read held past it) and re-arms after every good read; `monitorStatus` precedence stopped > stale > failed > live; a failed read keeps `body` and sets `lastAttemptFailed`; a good read replaces `body`, sets `lastOkAt`, clears failed and stale; announcements (§1f): `failed` only on the first failure after a good read, `stale` once per stale period, `recovered` on the first good read after a failure or stale (wins over `manual_ok`), `manual_ok` for a good `refreshNow()` read, nothing for automatic good reads, `seq` increments so equal kinds repeat. **Offline** (FR-4): `onOffline()` sets `online:false`, clears the read timer, keeps the stale wake-up (stale still fires at 60,000 ms offline); `refreshNow()` while offline sends nothing; `onOnline()` → exactly one read at once. pw states (N): 503 → "! Couldn't refresh. Trying again in 30 seconds."; `page.clock` to 59,999 ms after the last good read → no stale line; +1 ms → the stale line and "Last updated {time}"; a good read removes both (UX-AC-A7); offline case in §3a A9 | PR; N | web UI |
| A5 | vt queue-live-route row 5: center eligible but ≠ `access.activeCenter.id` → 409 `{ok:false, code:'center_changed', activeCenterName}` exact, `loadQueueMonitor` **not called** (and never with the cookie's center). vt logic: `classifyLiveResponse` 409 with `code:'center_changed'` and a string `activeCenterName` → `stop center_changed` with that name; 409 without a string name, or with another code → `failed`; the poller then sets `stopReason`/`activeCenterName`, clears every timer and never reads again (`refreshNow`, `onVisible`, `onOnline` send nothing). pw (N): PA, page rendered for E2E Center, a second page of the same context picks E2E Center B in the header, the first page's next refresh → card "The center changed in another tab. Reload to see the queue for E2E Center B.", rows hidden, no further `/console/queue/live` request (UX-AC-A10 first half) | PR; N | web UI |
| A6 | vt route rows 1–4 and 6–7, in table order, each refusal without rows and with `Cache-Control: no-store`, no `access-control-*` header: missing / non-UUID `center` → 400 even when admission would fail (row 1 first); `getConsoleAccess` null → 401; access error → 503 `error`; `center` ∉ `access.centers` or `activeCenter` null → 403 `center_unavailable`; loader null → 503; else 200. vt logic `classifyLiveResponse`: type `opaqueredirect` (status 0) or 401 → `stop access_changed` and the poller calls `env.navigate('/console/access-changed')` once; 403 → `stop center_unavailable`; 200 + valid body → `ok`; 200 with a body `parseLiveBody` rejects, 400, 500, 503, any other status, `'timeout'`, `'network'` → `failed`. `parseLiveBody`: null for `ok !== true`, a `centerId` ≠ the poller's, a missing or mistyped field of API §1, a row state other than `queued`/`preparing`, a `visitKind`/`kind` outside its enum; a valid body is returned unchanged. pw (N): fixture CA …0003 GET with E2E Center B's id → 403 `center_unavailable`, no rows; PA with cookie E2E Center B, GET for B → 200. pw (L): PA watching throwaway X, X deactivated (service role) → "This center's queue is no longer available to you. Reload the page."; a pool CA (throwaway `5xxxx`, signed in through the form, 1 paced pin-login) whose role is revoked → GET 401 and the page goes to `/console/access-changed` (UX-AC-A10 second half). CA isolation: §6 | PR; N; L | web UI |
| A7 | vt daily-counts `parseCountsDay`: T and T−1…T−6 kept; T+1, T−7, `2020-01-01`, `bogus`, `2026-02-30`, `''`, `' 2026-12-16'`, `['2026-12-16']`, `undefined` → T; days list across a month end, a year end and 29 Feb 2028. vt service-day: `centerServiceDay('Asia/Kolkata', …)` at `18:29:59.999Z` vs `18:30:00.000Z` (IST midnight) → consecutive dates; `Pacific/Kiritimati` and `Pacific/Pago_Pago` on one instant give different dates; **an invalid or empty timezone gives null, never an `Asia/Kolkata` date (FR-2, no fallback)**: `validTimezone` and `centerServiceDay` are null for `''`, `'   '`, `'Not/AZone'`, `null`, `undefined`, `123`, `{}`; `validTimezone('Asia/Kolkata')` returns it unchanged. vt queue-monitor-query and daily-counts reads: a `centers` row with timezone `''` or `'Not/AZone'`, 0 rows, or a read error → loader returns null and no `visits`/`credit_ledger` request is sent. vt route: that null → 503 `error` (row 6). vt ops-pages: the monitor page and the counts page with an unreadable timezone (T null) render the "couldn't load" card and call no loader with a guessed day; `?day=bogus` → loader called with T; the raw value is in no prop. pw (N): picker lists Today, Yesterday + 5 dates (center-local), "Yesterday" → `?day=` with `aria-current` and focus on the h1; `?day=2020-01-01` / `bogus` → today, value not in the HTML (UX-AC-A18) | PR; N | web UI |
| A8 | vt daily-counts golden: per kind `total/served/staffCancelled/dayClosed/active`, outcomes sum to total. pw daily-counts (L, **metric 3**): §5 fixture day D, every tile and outcome-table cell = the §4 SQL, in **two snapshots** (before and after the stale-visit job) | PR; L | web UI |
| A9 | vt golden: credit-backs = distinct member visits of the day with a `refund` or linked `adjustment` row; split refund/adjustment; never a guest visit; an unlinked adjustment, a credit-back naming another day's visit and another center's never count; the credit-back read: `.in('entry_type', ['refund','adjustment'])`, `.not('visit_id','is',null)`, `.gte('created_at', '<day−1>T00:00:00Z')` exact (D = 2027-01-01 → `2026-12-31T00:00:00Z`; D = 2028-03-01 → `2028-02-29T00:00:00Z`), keyset `.gt('id', last)` at 1000. pw (L): "Credits given back" = SQL (2: one refund, one linked adjustment; traps present), sub "{x}% of member visits · 1 refund · 1 adjustment" | PR; L | web UI |
| A10 | vt golden: guest tea in `served` or `completed`, guest shake in `served`; member orders never. pw (L): "Teas served to guests" / "Shakes served to guests" = SQL | PR; L | web UI |
| A11 | vt golden (**metric 2**, nearest rank, hand-derived expected values written next to each case): n = 1, 2, 3, 10 (median = 5th, p90 = 9th), 20, 30, unsorted input, duplicates; µs: `served …:15.123999`, `queued …:10.000001` → 5 123 ms exactly (not 5 124, not 5 123.998); `completed` tea counts (has `served_at`), cancelled and locked never; hours: `Asia/Kolkata` `02:29:59.999Z` → 7, `02:30:00.000Z` → 8, `18:29:59.999Z` → 23; `Pacific/Kiritimati`; one `America/New_York` DST day (`centerHour`, service-day.test, same instants); `day` null and hour absent when n = 0. **Sparse data layer:** `byHour` and `visitsByHour` hold keys only for hours with ≥ 1 sample / visit (exact key sets asserted; no zero entries, never extended to the current hour); a tea queued 10:59:59.999 local and served 11:00:30 counts as n in hour 10, not 11 (served counts bucket by `queued_at`). **`hourRows`:** samples/visits in hours 7 and 10 only → `[7, 8, 9, 10]`; keys from different maps (visits in 9, a shake wait in 12) → `[9, 10, 11, 12]`; one hour → `[h]`; none → `[]`; ascending. pw (L): every hour row and the Whole-day row: median and p90 = the verbatim API §2.4 `percentile_disc` SQL at **millisecond** precision through the cells' `data-ms` (T-A1), and the cell text = the test's own UX formatter of the SQL value; "—" (and no `data-ms`) where n = 0; the hourly table's row headers are exactly `formatHourBucket` of first..last hour with data plus "Whole day", gap hours showing 0 and "—" (UX-AC-A32, against the SQL's own non-empty groups), and the footnote "Teas served and Shakes served are counted in the hour the order joined its queue, the same hour as its wait." is shown; real waits of 1–5 s between serves so the formatted values differ | PR; L | web UI |
| A12 | vt golden: `tokensUsed` = max token (0 when none); `visitsByHour` by `accepted_at` per kind, sparse (only hours with ≥ 1 visit); `peakHour` earliest on a tie, null with no visits. pw (L): "{n} of 9,999" = SQL max (UX-AC-A20); "Busiest hour: … ({n} visits)." = SQL; visits/guests per hour = SQL | PR; L | web UI |
| A13 | vt reads: visits paging at exactly 1000 (second request `.gt('token_no', 1000th token)`) and 1001 rows; a short page stops; any page error or null data → null (no partial counts). pw daily-counts (L): throwaway E, **1,200 guest visits** created in one psql statement as owner (`queue_create_guest_visit` in a loop, fresh keys, sha256 hashes, pool staff actor), then: counts page guest total 1,200, active 1,200, tokens "1,200 of 9,999"; monitor tea "1,200 waiting · 1,200 in queue · 0 preparing" (proves the monitor pages too); all 1,200 cancelled in one psql statement (`queue_cancel_visit`, refund false) → reload: staff-cancelled 1,200, active 0, tea "No tea orders waiting." | PR; L | web UI |
| A14 | vt actions: valid change → exactly one `consoleAdmin('platform.settings', {idempotencyKey, staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS})` (exact body); `noop:true` passed through. vt form: seconds → ms for the intervals, seconds for linger; the 10-minute note. pw console-settings (L, **metric 6**): staff 3 → dialog lists only "Staff refresh: 2 s → 3 s" (A-6 (b) labels) → Save (double click) → toast, help "Current: 3 s.", `platform_settings` = 3000/2000/60, exactly 1 new `platform.settings_changed` row (service-role count by actor and time window, read before the restore); restore in `finally` (§5) | PR; L | web UI (single: the only write) |
| A15 | vt `settingsError`: 1000 and 30000 valid, 999, 30001, 1500.5, NaN, Infinity, `'2000'` refused; linger 0 and 600 valid, −1, 601, 0.5 refused. vt actions: invalid `expected` or `next` → `invalid_value`, 0 console-admin calls. vt form: "0", "31", "2.5" → "Fix 3 fields to continue.", range errors, `aria-invalid`, `aria-describedby`, focus on the first field, action not called (UX-AC-A24). pw (L; every settings e2e case is local-only, T-A6 owner default): the same in the browser, 0 server-action POSTs (request watcher on `next-action`) | PR; L | as A14 |
| A16 | vt actions: fresh read ≠ `expected` → `{ok:false, code:'settings_changed', current}`, 0 calls; read null → `error`, 0 calls; check order admit → key → values → read → compare → call. pw (L, UX-AC-A31): two pages opened at 2/2/60; page 1 saves staff 3; page 2 changes TV to 5 and saves → refused, alert exactly "Another admin changed these settings. The current values are shown; review and save again." with focus, no "Settings saved" toast, page 2 shows 3/2/60 with "Current: 3 s." help, values still 3000/2000/60, no extra audit row | PR; L | as A14 |
| A17 | vt actions: CA → `forbidden`, 0 calls; `unauthorized`/`pin_change_required` → redirect `/console/access-changed`; input never logged (`console` spies). vt ops-pages: settings page as CA → `redirect('/console')`. pw (L): CA opening `/console/settings` lands on `/console` (UX-AC-A23) | PR; L | as A14 |
| A18 | vt centers-active: `activeOnly:true` → `.eq('is_active', true)` on **every** page, keyset `.gt('id', last)` unchanged; `activeOnly:false` and `{}` = today's query; no-argument behaviour = `centers-query.test.ts` (a) unedited. pw centers-active (N): default list rows all "● Active" and the count = service-role count of active centers ("Showing {n} active centers."); "Show inactive centers" → `?show=inactive`, inactive after active, "Showing all {n} centers, active first.", "Hide inactive centers", focus on h1; `?show=bogus` → default, not echoed; inactive detail still opens by slug (UX-AC-A28, A29 (new case at a new throwaway center), intent metric 7 on hosted) | PR; N | web UI |
| A19 | vt centers-active: the probe is one `centers` request `select('id').eq('is_active', false).limit(1)`, sent only when the active list is empty, **from `lib/centers-query.ts`** (`centers-query.test.ts:250` forbids a centers query in `CentersTable.tsx`). pw (L): every center deactivated (restore in `finally`, `console-shell.spec.ts:399` pattern) → `/console/centers` and `/console` show "No active centers. Create a center, or show inactive centers to reactivate one." with the toggle link and no "No centers yet. Create the first center…" (UX-AC-A30) | PR; L | web UI |
| A20 | vt console-nav new describe: exact label order per role: CA `Staff, Members, Audit log, Queue, Credits`; PA `Centers, Staff, Members, Audit log, Queue, Settings, Credits`; Queue link both roles, disabled "Create a center first" without a center; Settings link for PA with or without a center, absent for CA; Credits the only "soon", last; 07's l.63–88 unedited and green. pw (N): CA nav has no Settings; `/console/queue/counts` → nav "Queue" and tab "Daily counts" `aria-current="page"` (UX-AC-A1, A2); pw (L): PA with 0 centers → Queue disabled, Settings enabled | PR; N; L | web UI |
| A21 | the whole suite with only §9's rows changed; verifier diff: no path under `packages/**`, `apps/mobile/**`, `supabase/**`, `.github/**`, no lockfile change; `mobile-native-unchanged` green (§8) | all | — |

### 3a. UX-AC → test map (beyond the rows above)
| UX-AC | Tests | Where |
|---|---|---|
| A1, A2 | AC-A20 row | PR; N; L |
| A3, A4 | AC-A1 row (fixture §5; tokens are the fixture's, not the example `015`/`012`) | L |
| A5 | AC-A3 row (metric 4) + "Refresh now" → one read, announcer "Updated. Tea counter {n} waiting, shake counter {m} waiting." | L |
| A6 | §6 isolation + PA header switch to E2E Center B (intro names B) | N |
| A7 | AC-A4 row; recovery announcer "The queue is up to date again." | N |
| A8 | AC-A3 row (visibility via `test-utils/tv.ts` `addHiddenSwitch`/`setHidden`) | N |
| A9 | pw states: `context.setOffline(true)` → "Refresh now" disabled, "Connect to the internet to refresh." under it, 0 `/console/queue/live` requests over 90 s of `page.clock` (auto-refresh paused), the stale line still appears once 60,000 ms have passed since the last good read; `context.setOffline(false)` → exactly 1 request at once. vt logic: offline rows of AC-A4 | N; PR |
| A10 | AC-A5, AC-A6 rows | N; L |
| A11 | pw states: routed 200 with empty lists → both dashed cards and "0 waiting"; vt ops-pages: loader null → "! We couldn't load the queue." + "Try again", no table, no refresh row (the first read is server-side, so it is not reachable from pw) | N; PR |
| A12 | pw states (N): captions, `scope="col"`, row header "token 0 1 5, Guest"-style name (by the fixture token), glyph `aria-hidden`; status text not in a live region; 3 clock-stepped refreshes that change rows → announcer text unchanged and `document.activeElement` unchanged | N |
| A13 | pw states (N): TAB order tabs → "Refresh now" → footer (no stop in tables); ≥ 48 px heights (`boundingBox`); Enter on "Refresh now" keeps focus | N |
| A14, A21, A26 | pw ops-a11y (N): axe 0 serious/critical on the monitor (success, empty, routed error, routed stale, offline), counts (success, empty, scroll region at 800 px); guest-tag border ≥ 3:1 (`contrastRatio` from `test-utils/tv.ts`). Settings axe (page and dialog open, then Cancel: no write) is its own test in the same file, **L only** (T-A6 owner default) | N; L |
| A15 | pw states (N): 1280/1024 side by side, 768/360 stacked, no horizontal page scroll at 360 | N |
| A16–A20, A22 | AC-A8..A12 rows; A22: §6 | L |
| A19 | empty day (a fresh throwaway center, PR) → dashed card only; the read-error card: vt ops-pages (loader null) | PR |
| A23 | AC-A17 row + PA prefilled = service-role read ÷ 1000 (L; T-A6 owner default: every settings e2e case local-only) | L |
| A24 | AC-A15 row; unchanged values → "Nothing changed. Edit a value first.", no dialog (L) | L |
| A25 | AC-A14 row | L |
| A27 | vt settings-form: offline → both buttons disabled with "Connect to the internet to save."; D-48 keys: reject or `{ok:false, code:'error'}` → same key, any definite answer → new key, changed value → new key (adjust-dialog-keys pattern); double click → one action call; a Next redirect error is rethrown, no generic error | PR |
| A28–A30 | AC-A18, A19 rows | N; L |
| A31 | AC-A16 row (copy exact, focus on the alert, no toast, field help shows the current value; restore 2000/2000/60 in `finally`) | L |
| A32 | AC-A11 row (`hourRows` vt cases; pw row headers first..last hour with data, gap rows 0 / "—", no rows up to the current hour, footnote exact) | PR; L |
| A33 | pw daily-counts (L): the "Guest drinks" note reads exactly "Guests use no credit. These are drinks served without a credit." | L |
| Smoke | pw `smoke.spec.ts` append (§7) | S |

### 4. SQL checks (pw L, `test-utils/local-sql.ts`, read-only selects as `postgres` on the ephemeral stack)
Run for center D and day D, output as `key|value` lines parsed by the test (no row data printed): visits per kind × outcome (`status`, `end_reason`); credit-backs `count(distinct l.visit_id)` over `credit_ledger l join visits v on v.id = l.visit_id where v.center_id = D and v.service_day = D and v.kind = 'member' and l.entry_type in ('refund','adjustment')`, split by type; guest teas `state in ('served','completed')`, guest shakes `state = 'served'`; `max(token_no)`; visits per `extract(hour from accepted_at at time zone c.timezone)` and kind; and **the API §2.4 waits SQL verbatim** (per hour and whole day, `percentile_disc(0.5|0.9)`, ms by `floor(extract(epoch …)*1000)`). The page is compared with these, never with a re-computation in the test.

### 5. Fixtures and test-data hygiene (the builder adds the 08-A lines to `docs/test-data.md`)
- **Centers:** throwaway `e2e-tmp-<runId>-<n>` only (`checkinCenter()`, deactivated in `afterAll` and by global-teardown); **no new reusable center**; never E2E Center or E2E Center B for writes; the hosted N cases read E2E Center / E2E Center B and write nothing.
- **People:** fixture CA …0003 and PA …0004 via storageState (0 pin-login); CA …0003 gets a temporary `center_admin` role at D (`assignRole`, `revokeRole` in `finally`, the `console-shell.spec.ts` step-17r precedent) so the counts run under CA RLS; members from the pool (`createPoolMember`, `+91 90000 6xxxx–9xxxx`, never deleted, D-38) with their own grants; pool staff per center (`freshPoolStaff`); one throwaway `5xxxx` CA for the 401 case (no membership). **No fixture wallet is written.**
- **Monitor fixture (X, L):** g1 guest, m2 member, g3 guest, m4 member (`createGuestVisit`, `checkIn`); m2's tea completed before g1's, so the shake queue reads m2 then g1 (sort by `queued_at`, not token); m4's tea preparing; g3's tea served (context "Also 1 tea served, waiting for Tea done.", "Also 2 shakes waiting for their tea.").
- **Counts fixture (D, L):** timezone trick (`audit-log.spec.ts:736` pattern): D at `Pacific/Pago_Pago`; member visits served (one with a linked +1 adjustment), staff-cancelled with refund, one left active, one to be day-closed; guest visits served, staff-cancelled, two left active; then D → `Pacific/Kiritimati`; the to-be-day-closed member checks in again (lazy close, D-54) → **snapshot 1**; then `select private.close_stale_visits()` (psql, owner; L only; the job is global, so expectations are counted from D's own rows) closes the still-active member and guests as `day_closed` → **snapshot 2**. Traps: an unlinked adjustment on a D member; the lazy-close check-in's new visit (day T) cancelled with refund (must count on T, not D); throwaway Y with its own refund (never counted at D). Waits: real pauses of 1–5 s between advances.
- **Every visit ends in its test:** snapshot 2 leaves no active D visit; the day-T visit, X's visits (`endGuestVisit`, staff cancel) and E's 1,200 (psql cancel) are ended in `finally`. Cancel reasons carry `E2E ops <runId>`, never a phone or name.
- **Settings (every e2e case L, reads included; T-A6 owner default; 0 hosted settings rows):** precondition 2000/2000/60 asserted first (fail loudly: TV and staff tests depend on it); restore 2000/2000/60 in `finally` through the service-role `admin_set_platform_settings` (the `audit-log.spec.ts:610` method). Shared-row dependency (Risk 7): the file header states that it relies on `workers: 1, fullyParallel: false` (`playwright.config.ts:21–22`) and on `audit-log.spec.ts:610` restoring its own change; it never counts audit rows by position, only by actor and its own time window.

### 6. Isolation and pg
- **pg: no new pgTAP file.** 08-A adds no table, policy, grant, view or function. The read paths it uses are already pinned: `visits`/`orders` CA-of-own-center and PA-all incl. guest rows (`0030_isolation_05`, `0051_isolation_07b`), `credit_ledger` center_admin/PA (`0020_isolation_03`, `0041_isolation_07`), `platform_settings` column grant and the `admin_set_platform_settings` gate (`0039_platform_settings`). Intent metric 5 = those plus the pw cases below.
- **pw isolation (L):** CA …0003 (E2E Center only) opens monitor and counts: none of X's or D's tokens or counts (expected values read from E2E Center's own rows by service role, never assumed empty); the counts at D as CA equal the counts as PA (same SQL).

### 7. Smoke (prod-safe, `--grep @smoke --no-deps`; append to `smoke.spec.ts`)
- `@smoke signed-out GET /console/queue/live → redirect to /login, no rows`: `request.get('/console/queue/live?center=00000000-0000-4000-8000-000000000000', { maxRedirects: 0 })` → 307/302 to `/login` (proxy, `apps/web/proxy.ts:23–24`) or 401 `{ok:false, code:'unauthorized'}`; never 200, body holds no `tea`/`shake` key. Nothing executes past the proxy. **Green on arrival** (the proxy already redirects every `/console/*`), so it is a pin, recorded as such in the red run, not a red test.
- `@smoke signed-out /console/queue, /console/queue/counts, /console/settings → /login` (pin, same reason).
- No new anon REST row: 08-A adds no database object (the anon rows for `visits`, `orders` and `platform_settings` exist, `smoke.spec.ts:75, 134`).

### 8. Android impact: none (confirmed)
No file under `packages/**` or `apps/mobile/**` changes and the lockfile does not change, so the E2E APK fingerprint (`scripts/ci/android-e2e-fingerprint.sh:35` inputs: `apps/mobile`, `packages`, lockfile, workspace files) is unchanged and the cache stays warm. Every `@wp/domain` symbol 08-A needs already exists: `formatToken` (`checkin.ts:27`), `staffOrderStateLabel` (`orderLabels.ts:69`), `POLL_INTERVAL_MIN_MS`/`MAX_MS`, `SETTINGS_REFRESH_MS` (`queue.ts:38–54`). `pollIsStale` (strict `>`) is **not** used by the monitor (web-local inclusive `monitorIsStale`, FR-4) and stays unchanged. No Maestro flow, no `mobile-e2e` label run needed; `mobile-native-unchanged` stays green. The verifier checks `git diff --name-only origin/main...HEAD -- packages apps/mobile supabase .github pnpm-lock.yaml` is empty.

### 9. Existing tests that change (O-4 as narrowed by the architect; **nothing else**)
| # | Test (file:line) | Change | Ruling |
|---|---|---|---|
| 1 | `apps/web/lib/console-nav.test.ts:11, 14, 24, 33` | the three loops `['Credits', 'Queue', 'Settings']` → `['Credits']`; title l.11 drops "/Queue/Settings"; Credits "soon" assertions stay; new Queue/Settings assertions in a new describe; l.38–42 and l.47–88 unedited (the l.63 comment is left as written) | **O-4 (owner 16 Dec)** |
| 2 | `apps/web/lib/centers-query.test.ts:109–139` (a) | **unchanged** under A-2 (a); the new cases live in `centers-active.test.ts` | O-4 approval not used |
| 3 | `apps/web/e2e/centers.spec.ts:267` | `page.goto('/console/centers')` → `page.goto('/console/centers?show=inactive')`; l.268 unchanged | **O-4 (owner 16 Dec)** |

Conditional (only if the owner rules away from the recommendation): A-2 (b) → #2 changes l.137–138 to expect `eq('is_active', true)`; A-6 (a) → `apps/web/lib/audit-copy.test.ts` (settings labels, l.118–135) changes = a new ruling.

**L-1 sweep: exact-set and catalog pins 08-A could break, all checked and green under the recommendations (builder must keep them so; verifier checklist):**
- `console-nav.test.ts:63–88` — Audit log at Members + 1 and before Credits: true with P-5's order.
- `console-shell.spec.ts:410` — `getByText('No centers yet', { exact: true })` matches the **shell header label** (`components/console/ConsoleShell.tsx:76`), not the list card (whole-string match). Stays green only if the header label is unchanged and no new element has exactly the text "No centers yet" (strict mode). The new empty card ("No active centers. …") is fine.
- `console-shell.spec.ts:399–418` — PA with 0 active centers: h1 "Centers", Staff disabled: unaffected by the empty-card change.
- `console-shell.spec.ts:224–225, 346–349, 411–413, 462–485` — nav link names `'Staff'` exact, `'Centers'` (substring), `/Staff/`, `/Members/`: "Queue" and "Settings" match none.
- `centers-query.test.ts:250` — `CentersTable.tsx` must contain no `.from('centers')`: **the AC-A19 inactive probe must live in `lib/centers-query.ts`**.
- `centers.spec.ts:194` (`centerRow … toHaveCount(0)` after a refused create) and `console-a11y.spec.ts:37–54` (E2E Center B active, 90 s hosted limit unedited) — unaffected.
- `error-copy.test.ts:116–121` — `errorCopy('invalid_value', console)` stays the generic copy: the settings form uses web-local copy (no `packages/**` change).
- `audit-copy.test.ts:118–135` and `audit-log.spec.ts:610` (Details "TV keeps served orders …") — unchanged under A-6 (b).
- `tv-visibility.spec.ts` (real default interval 2000) and the staff/TV specs — depend on 2000/2000/60 on the ephemeral stack: the settings file's restore is load-bearing (§5).
- `console-dialogs-redirect.test.ts:27–34`, `adjust-dialog-keys.test.ts:27–30` — mock `@/app/console/actions` with explicit factories; the new export is not imported by the components they render, so they stay green.
- No test pins the `ConsoleAction` union, the route list or the `actions.ts` export list (grep of `apps/web/lib`, `apps/web/e2e`, `scripts/tests`); `proxy.test.ts` matcher unchanged; no `scripts/tests` wiring names a web spec (the nightly runs all Playwright files, `regression.yml:87`), so new specs need no workflow change.
- pgTAP: no catalog pin is touched (no SQL).

**Totals:** 2 existing assertions-bearing edits (#1, #3, both O-4), 0 conditional under the recommendations. No test is weakened, skipped or deleted (#1 moves the Queue/Settings assertions to the stronger new describe).

### 10. Red reasons by planned step type (D-44 handoff lines)
| Step type | Expected red (CI job) | Not acceptable as red |
|---|---|---|
| vt pure modules (ops-format, service-day, daily-counts, queue-monitor-query/logic, platform-settings) | `unit`: each test fails on Vitest "Cannot find module '@/lib/…'" from its own `load()` | a type or syntax error, a failure in another file |
| vt route / pages / settings action | `unit`: missing module (`app/console/queue/live/route`, pages) or the guard "08 savePlatformSettings not built" | as above |
| vt settings form (jsdom) | `unit`: missing component module | jsdom setup error |
| vt centers-active | `unit`: `activeOnly:true` sends no `eq('is_active', true)` (assertion diff); probe function missing | — |
| vt nav | `unit`: new describe fails (Queue/Settings are `soon`); the O-4-edited cases are green before and after | — |
| pw monitor / counts / settings | `web e2e`: the first assertion of every test is a page guard ("08 queue page not built", "08 counts page not built", "08 settings page not built": h1 missing, the routes are 404) | sign-in, fixture or psql errors |
| pw centers-active | `web e2e`: "Show inactive centers" link missing; default list shows inactive rows | — |
| pw O-4 edit `centers.spec.ts:267`, smoke appends | green on arrival (contract pins), listed as such | — |
| vt `local-sql-guard` (test helper, tester-owned) | green on arrival (it tests a test-path helper written in the same commit, not product code), listed as such | — |

### 11. Flags for the owner / architect (T-A)
- **T-A1 (AC-A11, metric 2 exact match): answered, (a) accepted (API §2.8 `data-ms`; §3 row A11, §13).** Original flag: the page shows waits rounded to seconds, so a page-vs-SQL check alone cannot prove millisecond equality. Proposal (a): each wait cell (hour rows and Whole day) carries `data-ms="<integer>"` (testability attribute, §13); pw compares it with the SQL at ms and the text with the formatter. (b): the pure aggregation moves to a server-import-free `lib/daily-counts-logic.ts` (re-exported from `daily-counts-query.ts`) so pw can feed it rows read under the CA's session; weaker (re-implements the read in the test). **Recommend (a).**
- **T-A2 (FR-4): answered (API §1b; §3 rows A3–A6 test every export and behaviour line).** Original flag: `queue-monitor-logic.ts` has no named API in the spec. Proposal: the architect names it before the tests (06 precedent: `tv-board-logic` contract in the spec): an injected env (`now`, timers, `fetch`, visibility, online) and a snapshot with status `live | failed | stale | stopped`, `stopReason` `center_changed | center_unavailable | access_changed`, last rows, `lastOkAt` and the §1f announcement. The tests assert the behaviour in §3 rows A3–A6.
- **T-A3 (files): answered (API §6 `service-day.ts`, §7 `ops-format.ts`; `lib/service-day.test.ts` added, §3 row A7 now expects null for an invalid or empty timezone, no `Asia/Kolkata` fallback).** Original flag: "Existing code affected" does not list `web/lib/ops-format.ts` (UX §0.6) or an exported service-day helper (FR-2). The tests target both; the architect adds them (names) to the file list.
- **T-A4 (AC-A16):** `ux-08a.md` §3c has no copy for `settings_changed`. Designer to add it (e.g. "The settings changed while you were editing. The current values are shown; check them and try again."); the pw case types whatever is approved.
- **T-A5 (Risk 7):** the spec asks the tester to comment the shared-row dependency "in both files". A comment in `audit-log.spec.ts` is no assertion change but is outside O-4's list. Default: comment only in the new file; add the one comment line to `audit-log.spec.ts` only with the owner's OK.
- **T-A6 (settings on hosted dev): answered, owner default (16 Dec 11:47): every settings e2e case is L**, the read-only ones included; §3 rows A15–A17 and §3a A14/A23/A24 follow.
- **T-A7 (AC-A4 vs UX §1c "≥ 60 s"): answered, inclusive.** Stale when `now − lastOkAt ≥ 60_000` via web-local `monitorIsStale`; 59,999 ms not stale, 60,000 ms stale (§3 row A4). `pollIsStale` is not used and stays unchanged.
- **T-A8 (test infra): confirmed, no CI change; the architect's guard is in §1 (`local-sql.ts`, `isLocalStack()`, L tests skip on hosted).** Original flag: pw reaches SQL through `psql` on the ephemeral stack (new helper, local-only guard, no CI change). It is needed for the metric-2/3 SQL checks, the guest day-close (`private.close_stale_visits` is revoked from `service_role`) and the 1,200-visit day. Architect to confirm.
- **T-A9 (UX-AC-A16):** a guest visit can be day-closed only by the global job, so "every outcome on one day" is proven across two snapshots of the same day (§5). No product change.
- **T-A10 (UX-AC-A3 "no UUID in the RSC payload" vs A-3):** A-3 allows the center id in the client props, so the RSC/HTML/JSON check is "the only UUID is the rendered center's id"; visible text and accessible names hold none.

### 12. Fast-lane batches (proposal; planner decides; nothing here is on the never-batched list)
- **W1 (vt, pure):** ops-format, service-day, daily-counts (logic + reads), queue-monitor-query, queue-monitor-logic, platform-settings, centers-active, nav.
- **W2 (pages + route):** queue-live-route + ops-pages (vt) and pw queue-monitor, queue-monitor-states, daily-counts, centers-active, ops-a11y, smoke appends, the two O-4 edits.
- **Single:** settings (action + form + page; the only write path): console-actions-settings, settings-form (vt), console-settings (pw).
- **Trivial:** the P-4 dev EXPLAIN measurement (no test).

### 13. Testability IDs (builder adds exactly these as `data-testid`, plus `data-ms` per T-A1 (a); no ARIA props)
| ID | Element | Screen |
|---|---|---|
| `queue-row-{kind}-{token}` (e.g. `queue-row-tea-015`, `formatToken`) | the `<tr>` of each open order | Queue (Live queue) |
| `queue-count-tea`, `queue-count-shake` | the count line `<p>` ("{n} waiting · …") | Queue |
| `queue-context-tea`, `queue-context-shake` | the context line `<p>` (only when shown) | Queue |
| `queue-empty-tea`, `queue-empty-shake` | the dashed empty card | Queue |
| `queue-refresh-status` | the status text ("Updated … · refreshes every 30 seconds") | Queue |
| `queue-announcer` | the hidden `role="status"` announcer | Queue |
| `queue-refresh-line` | the lime failure/stale line | Queue |
| `counts-tile-visits`, `counts-tile-credits-used`, `counts-tile-credit-backs`, `counts-tile-tokens` | each tile's number `<dd>` | Daily counts |
| `counts-tile-credit-backs-sub` | the "{x}% of member visits · …" line | Daily counts |
| `counts-guest-tea`, `counts-guest-shake` | the two guest-drinks values | Daily counts |
| `counts-busiest` | the "Busiest hour: …" line | Daily counts |
| `counts-empty` | the no-visits dashed card | Daily counts |
| `data-ms` attribute (not an ID) | each wait `<td>` (median and p90, hour rows and Whole day); absent on "—" cells | Daily counts |
| `centers-result-line` | "Showing {n} active centers." line | Centers |
Tables, tabs, picker, fields, dialog and buttons are found by role, caption, header and label (UX-AC-A12, A21, A26 require those anyway).

## Proposed architecture changes (flag for architecture.md; 07 holds the lock, so none are applied in 08-A)
To be applied in one `arch:` commit when 08 next holds the architecture lock (08-B start, after 07 B16), or by the owner on main:
1. **Stack → apps/web:** "From 08 the console Queue monitor (`/console/queue`, 30 s, through Vercel) and daily counts read the base tables `visits`/`orders`/`credit_ledger` under the viewer's RLS (CA own centers, PA all). No view or RPC; no names or ids to the client."
2. **D-56 amendment:** console read path for CA/PA = base tables, because `staff_queue` is staff/CA-scoped and returns 0 rows to a PA without a center role. `staff_queue` stays the staff app's read.
3. **D-57 amendment:** the console monitor polls a Vercel route at 30 s (not the platform interval), pauses when hidden or offline (the TV's ignore-`onLine` rule stays TV-only), shows waits fixed per snapshot, and is stale at ≥ 60 s since the last good read.
4. **D-59 amendment:** "edit UI in 08" is done: `/console/settings` (PA). It refuses if the row changed since the form opened. Remove "Until 08 (R-10 (a))…".
5. **D-62:** propose dropping the hosted `/console/centers` 90 s axe relaxation once one nightly after 08's merge shows the active-only render well inside 60 s (evidence: the `centers rows scanned` annotation, `e2e/console-a11y.spec.ts:48–51`). This needs the owner's OK and a test change.
6. **Release policy 3(c):** the 07-B paper tally gains the O-1 "member / walk-in" column, and R1.md compares member + guest visits per day with the paper total (adoption). The paper peak-wait baseline uses the O-1 spans.
7. **Nightly (b), optional:** T19 = console daily-counts read DB p95 ≤ 50 ms over a 300-visit day as CA and PA, built and rolled back. **Not proposed for 08** (P-4). Listed so the number is reserved if the owner wants it later.
8. **product.md (owner):** define "Adoption" per O-1 (b) in the metrics table (not architecture.md).

## Answers to the UX draft (`ux-08a.md`, orchestrator questions 16 Dec)
1. **Open orders = `queued` + `preparing` (the TV's open set): confirmed.** Served teas (`tea.state = 'served'`, waiting for Tea done) and locked shakes (`shake.state = 'locked'`, waiting for their tea) become count lines only (`context.teaServed`, `context.shakeLocked`, API §1). They come from the same read: every such order belongs to an active visit of today [Certain: architecture "Order states"]. "Also k shakes locked until their tea is done" counts **every** locked shake, including those whose tea is still in queue (so it usually equals the open tea visits plus the served teas); the designer adopted that wording (UX-3 (a) = D8, owner default (16 Dec 11:47)).
2. **Refresh API = GET route handler `/console/queue/live?center=<uuid>`** (decision A-3 (a)). Definite answers: 200 snapshot; 409 `center_changed` + `activeCenterName` (another tab switched the active center); 403 `center_unavailable` (deactivated, role removed, or never eligible: one answer, no oracle); 401 `unauthorized` (or an opaque redirect from `proxy.ts`) → `/console/access-changed`; 400 `invalid_request`; 503 `error` (transient → stale logic). It never falls back to the cookie's center: the cookie only tells the server *that* the center changed (API §1a table).
3. **Center id in the browser: allowed.** The poller holds the UUID and sends it on each poll. A server action would carry it through the client too (bound arguments are not encrypted), the id is not personal data, 07's own `AdjustCreditsDialog` already takes `centerId` as a prop (D-30), and 07 fix #4 was least data for a component that needed no id. Reasons in full under API §1a.
4. **Hour buckets and percentile.** Visits and Guests by the center-local hour of `visits.accepted_at` (member check-in, guest creation). Waits **and the per-hour "Teas served"/"Shakes served" columns** by the center-local hour of `orders.queued_at` (tea: check-in; shake: unlock), because those columns are the samples behind the waits. Percentile = **nearest rank** = Postgres `percentile_disc(p)`: sort ascending, take `value[ceil(p·n) − 1]`. Waits in whole ms on both sides (`floor(epoch·1000)` difference). The exact SQL is in API §2.4. The UX formats seconds afterwards (rounding is display only and never enters the comparison; the tester compares the data layer, `aggregateDailyCounts`, to SQL, and the page to the formatted value).
5. **UX-5 setting names: (b)** (= A-6 (b) = D6, owner default (16 Dec 11:47)), the existing audit labels "Staff refresh", "TV refresh", "TV keeps served orders" (`web/lib/audit-copy.ts:154–158`). That keeps `audit-copy.ts` and its unit test untouched, which stays inside O-4's three approved test changes. (a) would be a fourth existing-test change that needs a new owner ruling.
6. **Settings audit link:** `/console/audit?scope=platform&category=center` is correct. `platform.*` actions fall in category `center` [Certain: `supabase/migrations/20261212000003_audit_read.sql:14,31`].
7. **UX-2 whole seconds (D7, owner default (16 Dec 11:47)):** compatible. API §3 sends ms for intervals, and a stored non-whole-second value stays a valid "expected" value.
8. **Centers result line "Showing {n} active centers"** needs only the list length (no count query). AC-A19's extra one-row probe runs only when the active list is empty.

## Decisions (owner default (16 Dec 11:47))
Owner standing instruction, 16 Dec 11:47 (plan.md): the recommended option applies until the owner returns; each is logged as "owner default (16 Dec 11:47)" and the owner may reverse any of them. D-numbers are the orchestrator's list; A-/UX- numbers are this spec's and `ux-08a.md` §9.

| D | Spec / UX id | Decision (owner default (16 Dec 11:47)) | Rejected (why) |
|---|---|---|---|
| D1 | A-1 = UX-1 | (a) counts on their own route `/console/queue/counts`, behind a "Daily counts" tab under the one "Queue" nav item; no auto-refresh | (b) below the monitor: a 30 s refresh would re-read a whole day or refresh half a page; (c) a new nav item: outside P-5 |
| D2 | A-2 | (a) `loadCenters({ activeOnly })`; the no-argument call is byte-for-byte unchanged, so `centers-query.test.ts` (a) needs no edit | (b) active-only default: uses the O-4 approval for one more test edit, same behaviour |
| D3 | A-3 | (a) GET route `/console/queue/live?center=` (abortable, not queued behind server actions, plain status codes) | (b) server action: serialised per client, not abortable; (c) `router.refresh()`: re-renders the layout, no success/failure signal, focus churn |
| D4 | A-4 | (a) re-read before the call and refuse `settings_changed` (copy: `ux-08a.md` §3c, UX-AC-A31) | (b) last writer wins; (c) SQL compare-and-set: a migration, not possible in 08-A |
| D5 | A-5 | (a) nearest rank = `percentile_disc` | (b) `percentile_cont`: float mismatch risk in the exact-match test |
| D6 | A-6 = UX-5 | (b) reuse the audit labels "Staff refresh", "TV refresh", "TV keeps served orders"; `audit-copy.ts` and its test unchanged | (a) new labels: a fourth existing-test change outside O-4 |
| D7 | UX-2 | (a) whole seconds in the form; ms to the action for the intervals | (b) one decimal |
| D8 | UX-3 | (a) context lines "Also {k} teas served, waiting for Tea done." and "Also {k} shakes locked until their tea is done." (AC-A1, no longer conditional; cut first if 08-A slips) | (b) leave them out |
| D9 | UX-4 | (a) "Credits given back" with the refund / adjustment split and the % of member visits (AC-A9, no longer conditional) | (b) one number only |

## Planner reconciliations (16 Dec)
- (b) Monitor button "Refresh now"; counts keeps "Refresh" (AC-A3, FR-5).
- (c) Waiting times do not tick locally; they change only when a snapshot lands (FR-4, API §1, `waitingMs` in §1b).
- (e) Unreadable center timezone → error card, no `Asia/Kolkata` fallback; the audit-page citation corrected (FR-2, API §1, §2.1, §6).
- (f) Data layer returns sparse hour buckets; the UI fills from the first to the last hour with data (AC-A11, API §2.4, `hourRows`).
- (g) Served counts are bucketed by `queued_at` hour; the designer's footnote states it (API §2.4, `ux-08a.md` l.164).
- (h) Offline: auto-refresh paused, "Refresh now" disabled; D-57's ignore-`onLine` rule is TV-only (FR-4, AC-A4).
- Conflicts item 1 now quotes intent l.65 correctly ("validates bounds itself").

## Answers to the tester flags (Test strategy §11)
- **T-A1 accepted:** `data-ms` on every wait cell (API §2.8). Testability only, not visible, no ARIA; durations, no ids.
- **T-A2 answered:** `queue-monitor-logic.ts` API and behaviour rows in API §1b (`createMonitorPoller`, `monitorIsStale`, `monitorStatus`, `nextDelayMs`, `classifyLiveResponse`, `parseLiveBody`, `liveRequest`, `waitingMs`).
- **T-A3 answered:** `web/lib/ops-format.ts` (API §7) and `web/lib/service-day.ts` (API §6) are in "Existing code affected". Note for the tester: FR-2 now makes an invalid or empty timezone return **null** (error), not `Asia/Kolkata`; the §3 row A7 expectation "empty or invalid timezone → `Asia/Kolkata`" must follow (Test strategy is the tester's section; not edited here).
- **T-A7 chosen: inclusive `≥`.** Stale when `now − lastOkAt ≥ 60_000` (60,000 ms stale, 59,999 ms not), via web-local `monitorIsStale`; `pollIsStale` (strict `>`) is not used by the monitor and stays unchanged in `packages/**`. UX "after 60 s" / "≥ 60 s" matches with no copy change. The §3 row A4 boundary (60,000 not stale / 60,001 stale) must flip to 59,999 not stale / 60,000 stale (tester).
- **T-A8 confirmed, no CI change.** The `web e2e (Playwright, ephemeral)` job runs on `ubuntu-latest`, which has the `psql` client, and the job already calls `psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres"` in its "Disable wp-* cron jobs" step (`.github/workflows/ci.yml:229–230`) before Playwright runs in the same job (l.256). The DB URL is not exported to the environment (only `SUPABASE_URL`, keys; l.235–244), so the helper hard-codes the local URL, as the cron step does. Guard for `e2e/test-utils/local-sql.ts`: refuse (throw before any spawn) unless `SUPABASE_URL` is `http://127.0.0.1:<port>` or `http://localhost:<port>` and `WP_BASE_URL` is unset or starts with `http://localhost` (the `local` rule of `playwright.config.ts:4–5`; PR CI leaves `WP_BASE_URL` unset); the connection string is a constant, never read from the environment; `execFileSync('psql', [...])` with no shell; print no result rows. On the hosted nightly (`regression.yml`, hosted `SUPABASE_URL`) the guard refuses, so every L test must `test.skip` on the same local check before calling it. It is a test path (`**/test-utils/**`), tester-owned; the builder writes nothing for it.
- **T-A6 owner default (16 Dec 11:47): every settings e2e case is local-only (L)**, the read-only ones included (CA redirect, prefilled values, validation with the 0-POST watcher, dialog open → Cancel), per the intent ("must never run on hosted dev", l.68). 08-A adds 0 hosted settings rows; the hosted nightly covers settings only through `@smoke` pins and unit tests.
- **T-A10 confirmed:** the privacy check is "the only UUID in the client payload (HTML, RSC payload, `/console/queue/live` bodies) is the rendered center's id"; visible text and accessible names hold no UUID (NFR Security).
- T-A4 (designer copy), T-A5, T-A9: no architect change (T-A4 done in `ux-08a.md` §3c / UX-AC-A31).

## Risks & areas of concern (ranked)
1. **Guest orders dropped by a wrong embed** (PostgREST FK hint). Without `!orders_visit_center_fk` the read is ambiguous or, if hinted to `orders_visit_fk`, silently loses every guest order (null `user_id`). Control: the exact select strings above, plus a guest-visit e2e/unit case that fails if guest orders are missing. [Likely → must be tested]
2. **Exact-match metrics.** The JS percentile, hour bucketing and µs truncation must match the SQL check (API §2.4). A mismatch shows up as a flaky CI exact-match. Control: nearest rank (A-5), ms truncation on both sides, timezone via `Intl` against `at time zone`. Asia/Kolkata has no DST, so the pilot risk is low. [Likely]
3. **Performance unmeasured.** There is no gate (P-4), and the volume seed has no visits. Control: the one-off dev EXPLAIN step, bounded paging (≤ 10 pages), and indexes already present. [Uncertain until measured]
4. **Midnight skew.** T comes from the Vercel clock, while `staff_queue`/check-in use the DB clock. For a few seconds around center-local midnight the monitor may show the previous day's (empty) queue for one refresh. Accepted: cosmetic, and corrected on the next refresh. [Likely]
5. **Admission cost per poll.** Each 30 s refresh repeats 3–4 admission round trips. At pilot scale (a few open tabs) this is negligible. Revisit if many admins keep the monitor open (could cache admission per request only, as now). [Likely]
6. **Settings lost update.** The A-4 guard leaves a window of milliseconds between the read and the SQL update. Two PAs saving at once: the last wins, and both audit rows exist. Accepted for R1 (single row, few PAs). [Certain]
7. **Shared settings row in tests.** Safe today because of `workers: 1`. If Playwright parallelism is ever raised, 08's settings e2e and `audit-log.spec.ts:610` would race. Control: both stay local-only and restore defaults, and the tester comments the dependency in both files. [Certain]
8. **PA landing with only inactive centers.** Active-only would show an empty list. AC-A19 covers it, and the designer writes the copy. [Certain]
9. **Credit-back lower bound.** It relies on "a credit-back is never written before its visit", which holds because the ledger rules require the visit (refund on a cancelled visit, adjustment on a completed/cancelled visit) [Certain: architecture "Refund"/"Adjustment"], and `created_at = now()` is a default only. A forged `created_at` would need a definer writer, and none sets it. [Certain]
10. **Scope creep into 08-B / schema.** Any request for a SQL view, RPC or index for counts is a migration and moves to after B16. [Certain]

## Out of scope (08-A)
Any migration, view, RPC, index or grant · architecture.md, roadmap.md or `regression.yml` edits · new nightly timing gates (T19 only reserved) · Android/mobile changes and any `packages/**` change · queue actions from the console (D-56) · names on the monitor (P-3) · CSV export, charts, date ranges beyond today + 6 days · per-center poll overrides · guest caps, thresholds or alerts (D-65 later item) · counts of unlinked adjustments · menu configuration (08-B) · counters and plan templates (Later) · Realtime.

## Sizing
≈ 6.5 working days [Likely]: monitor + endpoint + client logic 2 · counts query + page 2 · settings 1 · centers toggle + empty state 0.5 · nav 0.25 · dev measurement 0.25 · review buffer 0.5. Cut order if it slips (intent): guests per hour and tokens used, then the centers toggle (keep active-only).
