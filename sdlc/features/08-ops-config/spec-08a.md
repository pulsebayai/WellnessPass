# Spec 08-A: Queue monitor, daily counts, settings form, centers list
Intent: ./intent.md (approved, owner 16 Dec 2026 ~12:00 IST: O-1 (b), O-2 (b), O-3 (b), O-4 approved, O-5 fixed; P-1..P-8 accepted) · Status: **draft** · Date: 2026-12-16
Drafted by sdlc-architect (technical sections). UX: designer, separately (placeholder heading below). Test strategy: tester, after the UX merge.
Locks: 07 holds the schema lock and the architecture lock until its B16 close-out (roadmap.md l.2). **08-A adds no migration and does not edit architecture.md, roadmap.md or `regression.yml`.** Cross-cutting items are listed under "Proposed architecture changes" for later application.
Evidence tags: [Certain] (file:line, read on `feat/08-ops-config` at ef0e8cb) · [Likely] · [Uncertain]. Migration short names as 07: "M 0610" = `20261206000001_visits_orders.sql`, "M 0420" = `20261204000001_memberships_ledger.sql`, "M 1001" = `20261210000001_queue_states.sql`, "M 1002" = `20261210000002_queue_functions.sql`, "M 1202" = `20261212000002_credit_adjustment.sql`, "M 1501" = `20261215000001_guest_visits.sql`, "M 1502" = `20261215000002_guest_functions.sql`. "web" = `apps/web/`.

## Conflicts with the intent or architecture (read first)
- **None blocking.** Three spec-level refinements of the intent, each decided below or put to the owner:
  1. **The intent's "validation bounds from @wp/domain" applies only to the two intervals.** `POLL_INTERVAL_MIN_MS`/`POLL_INTERVAL_MAX_MS` are in `@wp/domain` [Certain: packages/domain/src/queue.ts:38–39]. The linger bounds 0–600 exist only in SQL [Certain: M 1001 l.401; M 1002 l.56]. Adding them to `@wp/domain` would change `packages/**` and cost a cold Android E2E build, which the intent excludes (Constraints, "Android build reuse"). So the linger bounds become web-local constants in `web/lib/platform-settings.ts`, with a comment naming the SQL CHECK. [Certain]
  2. **O-4's change to centers-query case (a) is avoidable** (decision A-2). If `loadCenters()` keeps its current behaviour and gains an optional `{ activeOnly }` argument, case (a) at `web/lib/centers-query.test.ts:109–139` stays green without an edit. The owner approved the change. This spec recommends not using that approval.
  3. **Where the daily counts live** is not stated in the intent. P-5 adds only "Queue" and "Settings" to the nav. This spec puts the counts on their own route under Queue, with no new nav entry (decision A-1).
- **Order embedding trap (not a conflict, but load-bearing).** `orders` has two FKs to `visits`: `orders_visit_fk (visit_id, user_id, center_id)` [Certain: M 0610 l.64–65] and `orders_visit_center_fk (visit_id, center_id)` [Certain: M 1501 l.21–22]. A PostgREST embed without a hint is ambiguous (PGRST201) [Likely]. An embed hinted to `orders_visit_fk` joins on `user_id`, which is null for guest orders, so **guest orders would silently disappear** [Certain: SQL equality on null; Likely: PostgREST joins on every FK column]. Every read below therefore names `orders!orders_visit_center_fk`.

## User stories & acceptance criteria (08-A)
Personas: CA@A (center admin of active center A), CA@B, PA (platform admin with no center role), S@A (staff of A; not admitted to the console), M (member). Fixture day D at A holds member and guest visits in every outcome, one `refund` and one visit-linked `adjustment`. "No names" means the response, the HTML and the RSC payload contain no display name, phone, `user_id` or `membership_id`.

**Queue monitor `/console/queue`**
- **AC-A1 Open orders.** Given CA@A with active center A, when they open `/console/queue`, then they see every tea and shake order of A's current center-local service day in state `queued` or `preparing` (the TV's open set), grouped by counter (order kind). Each row shows token (`formatToken`), a guest marker when `visits.kind = 'guest'`, state, and time waiting since `orders.queued_at`. Each counter is sorted by `queued_at` ascending (longest wait first, ties by token) and shows open counts (queued, preparing). Two counts are shown but not listed as rows: teas in `served` (waiting for Tea done) and shakes in `locked` (waiting for their tea), both from active visits of today (UX-3). The monitor offers no action, never lists `locked`, `served`, `completed` or `cancelled` orders as rows, and shows nothing from an earlier service day.
- **AC-A2 No names, no ids.** The monitor's server render and every refresh response contain only the fields in API §1 (center id and name, token, visit kind, order kind, state, `queued_at`, server time, counts). They contain no visit, order or user id, no name and no phone.
- **AC-A3 Refresh (O-3 (b)).** Given the monitor is open and visible, it re-reads every 30 s and on a manual "Refresh", with at most one read in flight. When the tab is hidden it stops reading, and it reads once when the tab is shown again. A staff `advance` at A shows on the monitor within 30 s + 1 s (intent metric 4).
- **AC-A4 Stale.** If the last good read is older than 2 × 30 s (`pollIsStale`), the monitor marks itself stale and never shows old rows as current. A failed read never clears the last good rows.
- **AC-A5 Center named, never substituted (D-30 for reads).** Each refresh sends the `centerId` the page was rendered for. If the server's current active center (cookie resolved against `access.centers`) is a different center, the answer is 409 `center_changed` with that center's name, no rows are returned, and polling stops. The server never reads the other center instead.
- **AC-A6 Isolation and availability.** Given CA@A, a refresh naming B's id answers 403 `center_unavailable` with no rows (the same answer as a deactivated center or a removed role, so it reveals nothing about B). Given PA, the monitor works for any active center they pick (RLS `is_platform_admin`). A signed-out or no-longer-admitted caller gets 401 `unauthorized`, and the page goes to `/console/access-changed`. S@A and M are never admitted (existing console admission).

**Daily counts `/console/queue/counts?day=YYYY-MM-DD`**
- **AC-A7 Day window (O-2 (b)).** Given CA@A, the page offers A's current center-local service day T and the six days before it. `day` defaults to T. A missing, malformed or out-of-window `day` falls back to T and is never echoed.
- **AC-A8 Visits and outcomes by kind.** For A and day D the page shows, per kind (`member`, `guest`): total visits, served (`status completed`), staff-cancelled (`cancelled`/`staff_cancelled`), day-closed (`cancelled`/`day_closed`), and still active. Each equals the SQL count over `visits where center_id = A and service_day = D` (intent metric 3). The four outcomes add up to the total.
- **AC-A9 Credit-backs (member visits only).** "Credit-backs" = the number of member visits of D that have a `credit_ledger` row with `entry_type in ('refund','adjustment')` and that `visit_id`, matching the D-63 "refunded" flag. It is also shown split into refund and visit-linked adjustment. Guest visits never count, and unlinked adjustments never count.
- **AC-A10 Drinks served without a credit.** Guest teas served = guest tea orders in `served` or `completed`. Guest shakes served = guest shake orders in `served`. Both equal SQL counts.
- **AC-A11 Waits (P-6, O-1).** Tea wait = `served_at − queued_at` of tea orders with `served_at` set. Shake wait = `served_at − queued_at` (unlock to served) of shake orders with `served_at` set. Both cover members and guests together. For each center-local hour of `queued_at` with at least one sample, the page shows n, median and p90 by the nearest-rank rule (API §2.4), plus the whole-day median and p90. Every value equals the SQL check in API §2.4 at millisecond precision (intent metric 2).
- **AC-A12 Signals (P-7).** Tokens used = `max(token_no)` of D (0 if none), shown "of 9999". Visits per center-local hour of `accepted_at` are shown by kind. The peak hour is the hour with the most visits (members and guests), earliest on a tie. No threshold, colour or alert is attached to any of these.
- **AC-A13 Above 1000 visits.** On a day with 1,200 visits at A (CI fixture), every count equals SQL: the read pages past PostgREST `max_rows` 1000.

**Settings `/console/settings` (platform admin)**
- **AC-A14 Read and save.** Given PA, the page shows the three current values from `platform_settings`. Saving changed, valid values through `platform.settings` writes exactly one `platform.settings_changed` audit row and updates the row. Saving identical values answers `noop` and writes no audit row (intent metric 6). A note says devices pick a change up within 10 minutes (`SETTINGS_REFRESH_MS`).
- **AC-A15 Bounds before any call.** A non-integer value, an interval outside 1000–30000 or a linger outside 0–600 is refused in the form and again in the server action, and no `console-admin` request is sent.
- **AC-A16 Changed meanwhile.** If the stored values differ from the values the form was opened with, the save is refused with `settings_changed`, nothing is sent to `console-admin`, and the page shows the current values.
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
- **FR-2 Service day.** Today T = the center-local calendar date of the Vercel clock in `centers.timezone`, computed in JS with `Intl.DateTimeFormat('en-CA', { timeZone })`. This matches `private.service_day` = `(now at time zone tz)::date` [Certain: `supabase/migrations/20261206000002_checkin_functions.sql:9–13`] and the `staff_queue` filter [Certain: M 1502 l.470]. An invalid or empty timezone falls back to `Asia/Kolkata`, as the audit page does (`web/app/console/audit/page.tsx:19–31,111–114`). Clock skew near midnight: see Risk 4.
- **FR-3 Center.** Pages use `access.activeCenter` (server-side, already checked against `access.centers` by `resolveActiveCenter`, `web/lib/active-center.ts:25–34`). The refresh endpoint takes `centerId` explicitly. It answers `center_unavailable` for any id not in `access.centers` (for a PA that list holds all active centers [Certain: `web/lib/access.ts:67–75`]), and `center_changed` when the id is eligible but is not the current `access.activeCenter`. It never reads a center other than the one named. RLS remains the boundary.
- **FR-4 Monitor refresh.** The client polls at `MONITOR_REFRESH_MS = 30_000` (web-local) while `document.visibilityState === 'visible'`, with one request in flight and a client time limit of 10 s. Staleness uses `pollIsStale(lastOkAt, now, 30_000)` from `@wp/domain` (import only). The pure state logic sits in `web/lib/queue-monitor-logic.ts`, modelled on `web/lib/tv-board-logic.ts` (testable without a browser).
- **FR-5 Counts are read per request.** They are server-rendered on each navigation, with no auto-refresh (one day can be up to 10 pages). A manual "Refresh" reloads the route.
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
  - Least data (principle 5, P-3). Select lists exclude `user_id`, `membership_id`, names, phones, labels and ids beyond what aggregation needs. Ids used for aggregation (`visits.id`, `credit_ledger.visit_id`) stay on the server and are never serialised to the client. The monitor payload has no ids at all.
  - Platform admins see no names because none are selected. No profile or membership table is read.
  - URL params (`day`, `show`, `center`) are untrusted. They are validated and fall back to a default, and their text is never rendered.
  - The refresh endpoint is GET, read-only, `Cache-Control: no-store`, sends no CORS headers and is same-origin, behind `proxy.ts` (`matcher: ['/console/:path*']`, `web/proxy.ts:38`).
  - Settings: the PA check in the action, bounds and the expected-values check before any call; SQL re-checks gate and bounds. The action never logs its input.
- **Accessibility handoff (designer).** State is shown with text + icon, never colour alone (architecture "Accessibility"). The guest marker is text ("Guest"), not colour. Counts and waits are real `<table>`s with captions and `scope` headers. Refresh status (stale, failed) is announced via `role="status"` without stealing focus. The 30 s update must not re-announce the whole table (polite live region on the summary only). Settings fields have labels, units (ms / s) and inline errors tied by `aria-describedby`. The centers toggle is a link or a pressed-state button. An axe test is needed on each new page (tester).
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
- Aggregation: rows = orders with `state in ('queued','preparing')`, with `visitKind` from `visits.kind`, each kind sorted by `queued_at` ascending then `token_no` ascending. `open` = row counts by state. `context.teaServed` = tea orders in `served`. `context.shakeLocked` = shake orders in `locked`. `serverNow` = `new Date().toISOString()` at read time (the client shows waiting time from `serverNow − queuedAt`, ticking locally from receipt, so the client clock is not trusted).
- Each read carries `.abortSignal(AbortSignal.timeout(8_000))`. Any error or null data → null.

### 1a. Monitor refresh endpoint — `web/app/console/queue/live/route.ts` (decision A-3; recommended over a server action)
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
- The client calls with `fetch(url, { cache: 'no-store', redirect: 'manual', signal })`. An opaque redirect (from `proxy.ts` sign-out handling) or a 401 → navigate to `/console/access-changed`. 403 → UX "no longer available" card, polling stops. 409 → UX "center changed" card with `activeCenterName`, polling stops. 400/503, a 10 s timeout or a network error → a failed attempt (stale logic, AC-A4). A non-JSON body counts as a failed attempt.
- The page `web/app/console/queue/page.tsx` renders the first snapshot on the server through the same `loadQueueMonitor`, then hands `centerId`, the center name and the snapshot to the client component.
- **The center id in the browser (orchestrator question 3): allowed.** The poller holds the center UUID as a prop and sends it as `?center=`. Reasons:
  1. D-30 needs the request to name its center, so the id (or something equivalent) has to come back from the browser on every poll.
  2. A server action does not avoid this. Arguments bound with `.bind(null, centerId)` are serialised into the client payload in the clear, and only closure captures of inline actions are encrypted [Likely: Next.js server-action docs]. Even an encrypted capture is still a value carried by the client.
  3. A center UUID is not personal data (principle 5 is about members). It is already a client prop in 07's own write dialog (`web/components/console/AdjustCreditsDialog.tsx:58,69`, `centerId` prop, D-30).
  4. The 07 review fix #4 (07 spec.md l.617) kept ids out of `AuditFilters` because that component needed none. It was least data for that component, not a ban.
  5. Tampering gains nothing: rows 4–5 and RLS decide. The id stays out of visible text and accessible names (UX rule 2).

### 2. Daily counts read — `web/lib/daily-counts-query.ts`
```ts
export type KindCounts = { total: number; served: number; staffCancelled: number; dayClosed: number; active: number };
export type WaitStats = { n: number; medianMs: number; p90Ms: number };
export type DailyCounts = {
  serviceDay: string; days: string[];                    // days = [T, T-1, …, T-6]
  member: KindCounts; guest: KindCounts;
  creditBacks: { total: number; refund: number; adjustment: number };
  guestServed: { tea: number; shake: number };
  waits: { tea: { day: WaitStats | null; byHour: Record<number, WaitStats> }; shake: { day: WaitStats | null; byHour: Record<number, WaitStats> } };
  tokensUsed: number;                                    // of TOKEN cap 9999
  visitsByHour: Record<number, { member: number; guest: number }>;
  peakHour: number | null;
};
export function parseCountsDay(raw: unknown, today: string): string;   // window check, fallback = today
export async function loadDailyCounts(centerId: string, day: string): Promise<DailyCounts | null>;
export function aggregateDailyCounts(input: { visits: VisitRow[]; creditBacks: CreditBackRow[]; timezone: string; day: string; days: string[] }): DailyCounts; // pure, unit-tested
```
**2.1 Reads**
- `centers` `select('timezone').eq('id', centerId).maybeSingle()`.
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
- **The bucket rule is the same for every per-hour wait column.** The UX's per-hour "Teas served" / "Shakes served" columns are the sample counts `n` of the wait buckets, so they are bucketed by the hour the order **joined its queue** (`queued_at`), not by the hour it was served. The UX note "served counts sit next to the waits" relies on this. The column header or footnote should say so (designer; see "Answers to the UX draft" item 4).
- **Method: nearest rank (= `percentile_disc`), not `percentile_cont`** (decision A-5). Metric 2's exact-match test uses the SQL above verbatim.

**2.5 Signals**: `tokensUsed = max(token_no)` (0 if none). `visitsByHour` = center-local hour of `visits.accepted_at`, per kind. For a member that is the check-in time; for a guest it is the creation time (the guest insert sets `accepted_at`, M 1502 l.111). `peakHour` = argmax of member + guest, earliest hour on a tie, null if no visits.

**2.6 Guest drinks served**: tea orders of guest visits with `state in ('served','completed')`; shake orders of guest visits with `state = 'served'`.

**2.7 Page** `web/app/console/queue/counts/page.tsx`: `requireConsoleAccess()`, no active center → designer's "Create a center first" state. `day = parseCountsDay(searchParams.day, T)`. Renders `loadDailyCounts(access.activeCenter.id, day)`. null → "couldn't load" card with a retry link built from the parsed day.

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
- Steps: `admit()` → not PA → `forbidden`. Key not a UUID → `invalid_request`. `settingsError(expected)` or `settingsError(next)` → `invalid_value`. `loadPlatformSettings()` null → `error`. Current ≠ `expected` → `settings_changed` + `current` (web-local code, not in `ERROR_CODES`, so `packages/**` is untouched). Then `call('platform.settings', { idempotencyKey, staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS })` [Certain body keys: `supabase/functions/console-admin/index.ts:217–228`]. Success → `{ok:true, noop: r.noop === true, saved}`.
- Failure codes passed through: `invalid_value`, `forbidden`, `idempotency_conflict`, `rate_limited`, `error`. `unauthorized`/`pin_change_required` redirect via `call()` (`web/app/console/actions.ts:42–46`). Idempotency keys follow D-48 as 07 amended it (13 Dec): the same key only after no answer (network, timeout, 5xx), a new key after any definite answer or a changed value (UX §3b).
- `ConsoleAction` in `web/lib/supabase-server.ts:123` gains `'platform.settings'` (P-8). `ledger.adjust` is left as 07 left it.
- Page: PA only (CA → `redirect('/console')`). null → "couldn't load" card.
- Units (UX-2 (a), whole seconds): the form shows and accepts whole seconds. The action receives **milliseconds** for the intervals (`seconds × 1000`) and seconds for linger, exactly the `platform.settings` body. `settingsError` validates the ms/s values, so a stored non-whole-second interval (possible only from an old raw call) is still a valid `expected` value.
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

## Existing code affected
| File | Change | Tests touching it today |
|---|---|---|
| `web/components/console/nav.ts:31–35` | Queue + Settings links, two `soon` rows removed | `web/lib/console-nav.test.ts` (all cases); `e2e/console-shell.spec.ts` nav cases (l.~455–485: Members, unaffected [Likely]) |
| `web/lib/centers-query.ts:17–32` | optional `{ activeOnly }` | `web/lib/centers-query.test.ts` (a)–(e), l.250 source check |
| `web/components/console/CentersTable.tsx:49–80` | `showInactive` prop, toggle link, empty-state variant | centers-query.test.ts l.250 (import check, still satisfied); `e2e/centers.spec.ts`, `e2e/console-a11y.spec.ts:37–54`, `e2e/console-shell.spec.ts:245,350`, `e2e/offline.spec.ts:115,128`, `e2e/error-copy.spec.ts:137` (all use active fixture centers or create a new active one [Certain for the lines read]) |
| `web/app/console/centers/page.tsx`, `web/app/console/page.tsx` | pass `showInactive` from `searchParams.show` | same as above |
| `web/lib/supabase-server.ts:123–137` | `ConsoleAction` + `'platform.settings'` | none direct |
| `web/app/console/actions.ts` | new export `savePlatformSettings` | `web/lib/console-actions-*.test.ts` (existing exports unchanged) |
| new: `web/lib/queue-monitor-query.ts`, `web/lib/queue-monitor-logic.ts`, `web/lib/daily-counts-query.ts`, `web/lib/platform-settings.ts`, `web/app/console/queue/page.tsx`, `web/app/console/queue/live/route.ts`, `web/app/console/queue/counts/page.tsx`, `web/app/console/settings/page.tsx`, `web/components/console/QueueMonitor.tsx` (client), `DailyCountsView.tsx`, `SettingsForm.tsx` (client) | — | — |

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
_Placeholder for the tester (after the UX merge). Architect's pointers: unit (Vitest) for `aggregateDailyCounts`, `parseCountsDay`, `settingsError`, `queue-monitor-logic` and the query builders with a fake client (the centers-query.test pattern), including µs timestamps, hour boundaries in `Asia/Kolkata`, the nearest-rank percentile at n = 1, 2, 10, and paging at 1000/1001; e2e on the ephemeral stack for AC-A1..A20 with a SQL-counted fixture day (guest visits via `queue-action` `guest` or the local SQL helpers, never a hosted fixture center's live queue), AC-A13 with 1,200 visits (local only), the guest-order embed (the hint trap) and isolation CA@A vs B (403 `center_unavailable`), the 409 `center_changed` path (cookie switched in a second tab); settings e2e local only, restoring defaults; axe on the three new pages; no pgTAP change is needed (RLS unchanged; existing pgTAP 0051 and the 05 isolation tests already cover CA/PA reads of visits/orders) [Likely; tester confirms]._

## Proposed architecture changes (flag for architecture.md; 07 holds the lock, so none are applied in 08-A)
To be applied in one `arch:` commit when 08 next holds the architecture lock (08-B start, after 07 B16), or by the owner on main:
1. **Stack → apps/web:** "From 08 the console Queue monitor (`/console/queue`, 30 s, through Vercel) and daily counts read the base tables `visits`/`orders`/`credit_ledger` under the viewer's RLS (CA own centers, PA all). No view or RPC; no names or ids to the client."
2. **D-56 amendment:** console read path for CA/PA = base tables, because `staff_queue` is staff/CA-scoped and returns 0 rows to a PA without a center role. `staff_queue` stays the staff app's read.
3. **D-57 amendment:** the console monitor polls a Vercel route at 30 s (not the platform interval), pauses when hidden, and is stale after 60 s.
4. **D-59 amendment:** "edit UI in 08" is done: `/console/settings` (PA). It refuses if the row changed since the form opened. Remove "Until 08 (R-10 (a))…".
5. **D-62:** propose dropping the hosted `/console/centers` 90 s axe relaxation once one nightly after 08's merge shows the active-only render well inside 60 s (evidence: the `centers rows scanned` annotation, `e2e/console-a11y.spec.ts:48–51`). This needs the owner's OK and a test change.
6. **Release policy 3(c):** the 07-B paper tally gains the O-1 "member / walk-in" column, and R1.md compares member + guest visits per day with the paper total (adoption). The paper peak-wait baseline uses the O-1 spans.
7. **Nightly (b), optional:** T19 = console daily-counts read DB p95 ≤ 50 ms over a 300-visit day as CA and PA, built and rolled back. **Not proposed for 08** (P-4). Listed so the number is reserved if the owner wants it later.
8. **product.md (owner):** define "Adoption" per O-1 (b) in the metrics table (not architecture.md).

## Answers to the UX draft (`ux-08a.md`, orchestrator questions 16 Dec)
1. **Open orders = `queued` + `preparing` (the TV's open set): confirmed.** Served teas (`tea.state = 'served'`, waiting for Tea done) and locked shakes (`shake.state = 'locked'`, waiting for their tea) become count lines only (`context.teaServed`, `context.shakeLocked`, API §1). They come from the same read: every such order belongs to an active visit of today [Certain: architecture "Order states"]. One correction to the wording: "Also k shakes waiting for their tea" counts **every** locked shake, including those whose tea is still in queue. So the number usually equals the open tea visits plus the served teas. It is true as written, but the designer may want "Also k shakes locked until their tea is done" (UX-3 owner call).
2. **Refresh API = GET route handler `/console/queue/live?center=<uuid>`** (decision A-3 (a)). Definite answers: 200 snapshot; 409 `center_changed` + `activeCenterName` (another tab switched the active center); 403 `center_unavailable` (deactivated, role removed, or never eligible: one answer, no oracle); 401 `unauthorized` (or an opaque redirect from `proxy.ts`) → `/console/access-changed`; 400 `invalid_request`; 503 `error` (transient → stale logic). It never falls back to the cookie's center: the cookie only tells the server *that* the center changed (API §1a table).
3. **Center id in the browser: allowed.** The poller holds the UUID and sends it on each poll. A server action would carry it through the client too (bound arguments are not encrypted), the id is not personal data, 07's own `AdjustCreditsDialog` already takes `centerId` as a prop (D-30), and 07 fix #4 was least data for a component that needed no id. Reasons in full under API §1a.
4. **Hour buckets and percentile.** Visits and Guests by the center-local hour of `visits.accepted_at` (member check-in, guest creation). Waits **and the per-hour "Teas served"/"Shakes served" columns** by the center-local hour of `orders.queued_at` (tea: check-in; shake: unlock), because those columns are the samples behind the waits. Percentile = **nearest rank** = Postgres `percentile_disc(p)`: sort ascending, take `value[ceil(p·n) − 1]`. Waits in whole ms on both sides (`floor(epoch·1000)` difference). The exact SQL is in API §2.4. The UX formats seconds afterwards (rounding is display only and never enters the comparison; the tester compares the data layer, `aggregateDailyCounts`, to SQL, and the page to the formatted value).
5. **UX-5 setting names: recommend (b)**, the existing audit labels "Staff refresh", "TV refresh", "TV keeps served orders" (`web/lib/audit-copy.ts:154–158`). That keeps `audit-copy.ts` and its unit test untouched, which stays inside O-4's three approved test changes. (a) would be a fourth existing-test change that needs a new owner ruling.
6. **Settings audit link:** `/console/audit?scope=platform&category=center` is correct. `platform.*` actions fall in category `center` [Certain: `supabase/migrations/20261212000003_audit_read.sql:14,31`].
7. **UX-2 whole seconds:** compatible. API §3 sends ms for intervals, and a stored non-whole-second value stays a valid "expected" value.
8. **Centers result line "Showing {n} active centers"** needs only the list length (no count query). AC-A19's extra one-row probe runs only when the active list is empty.

## Decisions for the owner (A-*)
- **A-1 Where the daily counts live.** (a) Their own route `/console/queue/counts`, linked from the Queue page (tab/link), no new nav item, no auto-refresh. (b) The same page below the monitor: the 30 s refresh would then either re-read a whole day every 30 s or refresh only half the page, which is confusing. (c) A new nav entry "Daily counts": outside P-5. **Recommend (a).**
- **A-2 Centers loader signature.** (a) `loadCenters({ activeOnly })`, with the no-argument call unchanged: 0 edits to `centers-query.test.ts`, and the new cases are added by the tester. (b) Change the default to active-only and use the O-4 approval for case (a). **Recommend (a)**: fewer test edits, same behaviour.
- **A-3 Monitor refresh transport.** (a) GET route handler `/console/queue/live?center=` (abortable with `AbortController`, not queued behind other server actions, plain HTTP status codes for the stale, `center_changed`, `center_unavailable` and signed-out states; the center id travels in the URL). (b) A server action returning the snapshot (matches the console's write pattern, but Next.js runs server actions one at a time per client and the browser cannot abort one, so a slow poll delays any other action on the page and needs a client-side "ignore late result" timer). (c) `router.refresh()` every 30 s (re-renders the whole layout, including admission, gives no clean success/failure signal for staleness, and causes focus/scroll churn for screen readers). **Recommend (a).**
- **A-4 Settings "changed meanwhile" guard.** (a) Re-read before the call and refuse with `settings_changed` (web-only, narrows the race, no migration). (b) No guard: the last writer wins, and the audit row shows it. (c) A real compare-and-set in SQL: a migration, so not possible in 08-A. **Recommend (a).**
- **A-6 Setting labels (= UX-5).** (a) New form labels, with the audit Details labels changed to match (a fourth existing-test change outside O-4). (b) Reuse the audit labels "Staff refresh", "TV refresh", "TV keeps served orders". **Recommend (b).**
- **A-5 Waits percentile rule.** (a) Nearest rank (= `percentile_disc`): always a real observed wait, easy to match exactly in SQL. (b) Interpolated (= `percentile_cont`): smoother, but a JS/SQL float mismatch risk in the exact-match test. **Recommend (a).**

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
